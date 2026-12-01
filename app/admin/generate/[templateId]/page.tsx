'use client';

import React, { useEffect, useState, useRef, use, Suspense } from 'react';
import { createPortal } from 'react-dom';
import { useRouter, useSearchParams, useParams } from 'next/navigation';
import { useSession } from 'next-auth/react';
import {
  ArrowLeft, ArrowRight, Upload, X, Sparkles, Download, Check, Camera, Layers,
  Image as ImageIcon, RotateCw, RotateCcw, Maximize2, Eye, Info, ArrowLeftRight, ZoomIn, ZoomOut, CheckCircle2, AlertCircle, ArrowDown, Loader2, Crop, RefreshCw, Trash2, ChevronLeft, ChevronRight
} from 'lucide-react';
import { Button } from '@/app/components/ui/Button';
import { Input, Textarea } from '@/app/components/ui/Input';
import { Card } from '@/app/components/ui/Card';
import { Badge } from '@/app/components/ui/Badge';
import { StepIndicator } from '@/app/components/ui/StepIndicator';
import useDrivePicker from 'react-google-drive-picker';
import { useGooglePhotosPicker } from '@/app/hooks/useGooglePhotosPicker';
import dynamic from 'next/dynamic';
import type { CollageInputImage } from '@/app/components/CollageCreator';
import { compressImageOnClient } from '@/lib/client-compress';
import { appendGeneratedImageEntry, cleanImageUrl, getGeneratedImageUrl, GeneratedImageEntry } from '@/lib/generated-images';

const PointCropperModal = dynamic(
  () => import('@/app/components/PointCropperModal').then((mod) => mod.PointCropperModal),
  { ssr: false }
);

const SwatchAnalysisModal = dynamic(
  () => import('@/app/components/SwatchAnalysisModal').then((mod) => mod.SwatchAnalysisModal),
  { ssr: false }
);

const CollageCreator = dynamic(
  () => import('@/app/components/CollageCreator').then((mod) => mod.CollageCreator),
  { ssr: false }
);

interface TemplateData {
  id: string;
  name: string;
  slug: string;
  tagline: string | null;
  description: string | null;
  systemPrompt?: string | null;
  negativePrompt?: string | null;
  cameraSettings?: string | null;
  allowModelSelection: boolean;
  defaultModelId: string | null;
  allowedModelIds?: string[] | null;
  imageSlots: { id: string; name: string; description: string | null; isRequired: boolean; sampleImageUrl?: string | null; }[];
  customOptions: { id: string; label: string; optionType: string; choices: string[] }[];
  poses: { id: string; name: string; description: string | null; promptSnippet: string; previewImage?: string | null; category: string; purpose?: string | null; fabricFocus?: string | null; }[];
}

interface AIModelData {
  id: string;
  name: string;
  tagline: string | null;
  imageUrl: string | null;
  skinTone: string | null;
  promptAnchor: string;
  isActive: boolean;
}

function AdminGenerateContent({ templateId }: { templateId: string }) {
  const router = useRouter();
  const { data: session } = useSession();
  const searchParams = useSearchParams();
  const productId = searchParams.get('productId');
  const [product, setProduct] = useState<any>(null);


  const [template, setTemplate] = useState<TemplateData | null>(null);
  const [models, setModels] = useState<AIModelData[]>([]);
  const [loading, setLoading] = useState(true);
  const [currentStep, setCurrentStep] = useState(0);
  const [orderId, setOrderId] = useState<string | null>(null);
  const orderIdRef = useRef<string | null>(null);
  useEffect(() => {
    orderIdRef.current = orderId;
  }, [orderId]);
  const saveOrderQueueRef = useRef<Promise<void>>(Promise.resolve());

  // Step 1: Details & Images
  const [productName, setProductName] = useState('');
  const [stockCode, setStockCode] = useState('');
  const [description, setDescription] = useState('');
  const [uploadedImages, setUploadedImages] = useState<Record<string, string>>({});
  const [zoomModal, setZoomModal] = useState<{ slotId: string; title: string; url: string; zoom: number } | null>(null);
  const [regenerateModal, setRegenerateModal] = useState<{
    poseId: string;
    poseName: string;
    currentImageUrl?: string;
    versions?: { key: string; url: string; versionLabel: string }[];
  } | null>(null);
  const [regenerateSuggestion, setRegenerateSuggestion] = useState<string>('');
  const [pointCropperModal, setPointCropperModal] = useState<{ slotId: string; title: string; url: string } | null>(null);
  const [poseModal, setPoseModal] = useState<{ name: string; url: string; description: string; purpose?: string; fabricFocus?: string; promptSnippet?: string } | null>(null);
  const [swapDropdownSlot, setSwapDropdownSlot] = useState<string | null>(null);
  const [rotationToast, setRotationToast] = useState<string | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [mounted, setMounted] = useState(false);
  const fileInputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  

  // Rotate an uploaded image 90 degrees clockwise (+90) or counter-clockwise (-90) using HTML5 Canvas
  const rotateImageSlot = (slotId: string, angle = 90) => {
    const currentDataUrl = uploadedImages[slotId];
    if (!currentDataUrl) return;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const canvas = document.createElement('canvas');
      const rad = (angle * Math.PI) / 180;
      if (Math.abs(angle) === 90 || Math.abs(angle) === 270) {
        canvas.width = img.height;
        canvas.height = img.width;
      } else {
        canvas.width = img.width;
        canvas.height = img.height;
      }
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.translate(canvas.width / 2, canvas.height / 2);
        ctx.rotate(rad);
        ctx.drawImage(img, -img.width / 2, -img.height / 2);
        const rotatedDataUrl = canvas.toDataURL('image/jpeg', 0.95);
        setUploadedImages(prev => ({ ...prev, [slotId]: rotatedDataUrl }));
        // Update lightbox if currently open
        setZoomModal(prev => prev && prev.slotId === slotId ? { ...prev, url: rotatedDataUrl } : prev);
        // Show confirmation toast
        setRotationToast(`Orientation rotated ${angle > 0 ? '90° clockwise ↷' : '90° counter-clockwise ↶'}. Rotated photo will be sent directly to AI.`);
        setTimeout(() => setRotationToast(null), 4000);
      }
    };
    img.src = currentDataUrl;
  };

  // Crop / trim edges of an uploaded swatch using HTML5 Canvas (removes outer floor, feet, sheets)
  const cropImageSlot = (slotId: string, trimPercent = 12, aspectRatio?: number) => {
    const currentDataUrl = uploadedImages[slotId];
    if (!currentDataUrl) return;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const canvas = document.createElement('canvas');
      let sx = (img.width * trimPercent) / 100;
      let sy = (img.height * trimPercent) / 100;
      let sw = img.width - sx * 2;
      let sh = img.height - sy * 2;

      if (aspectRatio) {
        if (sw / sh > aspectRatio) {
          const newSw = sh * aspectRatio;
          sx += (sw - newSw) / 2;
          sw = newSw;
        } else {
          const newSh = sw / aspectRatio;
          sy += (sh - newSh) / 2;
          sh = newSh;
        }
      }

      if (sw <= 50 || sh <= 50) return;
      canvas.width = sw;
      canvas.height = sh;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
        const croppedDataUrl = canvas.toDataURL('image/jpeg', 0.95);
        setUploadedImages(prev => ({ ...prev, [slotId]: croppedDataUrl }));
        setZoomModal(prev => prev && prev.slotId === slotId ? { ...prev, url: croppedDataUrl } : prev);
        setRotationToast(`✂️ Cropped borders by ${trimPercent}%. Outer background and floor trimmed cleanly!`);
        setTimeout(() => setRotationToast(null), 4000);
      }
    };
    img.src = currentDataUrl;
  };

  // Swap images between two slots
  const swapSlots = (fromId: string, toId: string) => {
    setUploadedImages(prev => {
      const next = { ...prev };
      const temp = next[fromId];
      next[fromId] = next[toId];
      next[toId] = temp;

      // If macro motif slot was swapped, reset analysis so user can re-scan manually
      if (sareeDesignType === 'delicate_buttis') {
        const isFromMacro = fromId === 'macro_motif' || fromId === 'motif';
        const isToMacro = toId === 'macro_motif' || toId === 'motif';
        if (isFromMacro || isToMacro) {
          setSwatchAnalysis(null);
        }
      }
      return next;
    });
  };

  // Step 2: Persona & Model
  const [icp, setIcp] = useState<string>('home_ceo');
  const [occasion, setOccasion] = useState<string>('');
  const [fabricType, setFabricType] = useState<string>('');
  const [sareeDesignType, setSareeDesignType] = useState<string>('');
  const [borderStyle, setBorderStyle] = useState<string>('');
  const [tasselStyle, setTasselStyle] = useState<string>('');
  const [blouseStyle, setBlouseStyle] = useState<string>('');
  const [showGuidelinesModal, setShowGuidelinesModal] = useState<boolean>(false);
  const [selectedModelId, setSelectedModelId] = useState<string>('');

  const isSaree = !!template?.slug?.toLowerCase().includes('saree');

  // Compute active image slots dynamically based on Saree Design Type
  const activeImageSlots = React.useMemo(() => {
    if (!template?.imageSlots) return [];
    if (!isSaree) return template.imageSlots;

    const isDelicate = sareeDesignType === 'delicate_buttis';
    const isComplex = sareeDesignType === 'dual_tier_pleats' || sareeDesignType.startsWith('complex');
    const isLowerOnly = borderStyle === 'lower_border_only' || borderStyle === 'lower_border_borderless' || sareeDesignType === 'lower_border_only';
    const isDualBorders = borderStyle === 'different_borders' || 
      borderStyle === 'dual_contrasting_borders' || 
      sareeDesignType === 'dual_contrasting_borders' ||
      (isComplex && borderStyle !== 'symmetric' && !isLowerOnly);

    const slots = [];
    for (const slot of template.imageSlots) {
      if (slot.id.toLowerCase().includes('body') || slot.id.toLowerCase().includes('garment')) {
        let bodyName = 'Saree Body (Overall Field)';
        let bodyDesc = 'Spread of fabric showing color, weave texture, and motifs.';

        if (isLowerOnly) {
          bodyName = 'Saree Body & Lower Hem Border';
          bodyDesc = borderStyle === 'lower_border_borderless'
            ? 'Body fabric with lower hemline border. Chest wrap is 100% borderless self-fabric; repeating buttis continue seamlessly right to the folded top edge without blank margins.'
            : 'Body fabric with lower hemline border. Top edge has a neat finished border ribbon (~0.5–1 cm); repeating buttis continue seamlessly right to the border ribbon without blank margins.';
        } else if (isDualBorders) {
          bodyName = 'Saree Body & Lower Skirt Border (Hemline)';
          bodyDesc = 'Body fabric with lower hemline border. Renders across skirt, pleats, and feet.';
        }

        if (isComplex) {
          bodyName = 'Upper Body Fabric (Chest & Torso)';
          bodyDesc = 'Upper base pattern (e.g. polka dots, buttas, or plain chest fabric) for bust and waist drape.';
        }

        slots.push({
          ...slot,
          name: bodyName,
          description: bodyDesc,
        });

        // Add Macro Motif slot if Delicate Buttis mode
        if (isDelicate) {
          slots.push({
            id: 'macro_motif',
            name: '🌸 Micro-Motif / Butti Close-Up (Macro Zoom)',
            description: 'Tight crop around 1–2 repeating motifs/buttis showing exact petals, embroidery stitches, and colors.',
            isRequired: false,
          });
        }

        // Add Upper Border slot if Different Borders (Top & Bottom Different)
        if (isDualBorders && !isComplex) {
          slots.push({
            id: 'upper_border',
            name: '🎭 Upper Chest Border (Torso Wrap)',
            description: 'Top edge border swatch. Strictly rendered along the diagonal chest drape across the bust.',
            isRequired: false,
          });
        }

        // Add Pleat Art and Ribbon slots if Complex Saree
        if (isComplex) {
          slots.push({
            id: 'pleat_art',
            name: 'Lower Skirt & Pleat Art (Feet to Knees)',
            description: 'Distinct decorative panel, peacock art, kalamkari, or broad lower pleat band.',
            isRequired: false,
          });
          slots.push({
            id: 'border_ribbon',
            name: 'Border Ribbon / Edge (Optional)',
            description: 'Longitudinal edge ribbon (e.g. woven zari tape or narrow border). Controls chest & hem edge.',
            isRequired: false,
          });
        }
      } else {
        slots.push(slot);
      }
    }
    return slots;
  }, [template?.imageSlots, isSaree, sareeDesignType, borderStyle]);

  // Nano-Banana V2 Clean Pipeline (Defaults to OFF for A/B testing)
  const [nanoBananaV2, setNanoBananaV2] = useState<boolean>(false);
  const [sareeFabricType, setSareeFabricType] = useState<string>('');
  const [bodyDescription, setBodyDescription] = useState<string>('');
  const [borderDescription, setBorderDescription] = useState<string>('');
  const [palluDescription, setPalluDescription] = useState<string>('');
  const [palluSize, setPalluSize] = useState<'small' | 'medium' | 'large'>('medium');
  const [borderWidth, setBorderWidth] = useState<'thin' | 'medium' | 'wide'>('medium');
  const [borderEdges, setBorderEdges] = useState<string>('');
  const [tassels, setTassels] = useState<'none' | 'pallu_end' | 'hem' | 'both'>('none');
  const [tasselColor, setTasselColor] = useState<string>('');
  const [tasselLocation, setTasselLocation] = useState<string>('pallu end');
  const [blouseRule, setBlouseRule] = useState<'match_swatch' | 'plain_contrast' | 'same_as_body'>('match_swatch');
  const [sendPosePreview, setSendPosePreview] = useState<boolean>(false);
  const [includeOriginalSwatches, setIncludeOriginalSwatches] = useState<boolean>(true);
  const [approvedGarmentRefUrl, setApprovedGarmentRefUrl] = useState<string | null>(null);
  const [approvedRearGarmentRefUrl, setApprovedRearGarmentRefUrl] = useState<string | null>(null);
  const [garmentRefPresentationStyle, setGarmentRefPresentationStyle] = useState<'laid_flat' | 'dress_form'>('laid_flat');
  const [generatingGarmentRef, setGeneratingGarmentRef] = useState<boolean>(false);
  const [generatingRearGarmentRef, setGeneratingRearGarmentRef] = useState<boolean>(false);

  // Step: Background Selection
  const [selectedBackground, setSelectedBackground] = useState<string>('');

  const getSuggestedBackgrounds = (occ: string, fab: string): string[] => {
    if (occ) {
      switch (occ) {
        case 'Onam / festival': return ['Mirror or courtyard, warm light', 'Home doorway / living room'];
        case 'Kitty party': return ["Café / friend's living room", 'Living room / dining'];
        case 'Parent-teacher meet': return ['Home entrance w/ bag or car-side', 'Office / car-side / home entrance'];
        case 'Small get-together': return ['Living room / dining', 'Balcony / terrace (open shade)'];
        case 'Workday': return ['Office / car-side / home entrance', 'Home entrance w/ bag or car-side'];
      }
    }
    if (fab) {
      switch (fab) {
        case 'Linen / light cotton': return ['Balcony / terrace (open shade)', "Café / friend's living room"];
        case 'Everyday cotton / ajrakh / print': return ['Home doorway / living room', 'Living room / dining'];
        case 'Tussar / silk / premium': return ['Mirror / dressing corner (warm light)', 'Mirror or courtyard, warm light'];
        case 'Kurti set (any)': return ['Office / car-side / home entrance', 'Home entrance w/ bag or car-side'];
      }
    }
    // Fallback if neither is selected yet
    return ['Living room / dining', 'Home doorway / living room'];
  };

  useEffect(() => {
    const suggested = getSuggestedBackgrounds(occasion, fabricType);
    if (suggested.length > 0 && !suggested.includes(selectedBackground)) {
      setSelectedBackground(suggested[0]);
    }
  }, [occasion, fabricType]);

  // Step 3: Options
  const [selectedOptions, setSelectedOptions] = useState<Record<string, string>>({});

  // Step 4: Generate
  const [generatedImages, setGeneratedImages] = useState<Record<string, GeneratedImageEntry>>({});
  const [generatingPose, setGeneratingPose] = useState<string | null>(null);
  const [generatingPoseIds, setGeneratingPoseIds] = useState<Set<string>>(new Set());
  const generatedImagesRef = useRef(generatedImages);
  useEffect(() => {
    generatedImagesRef.current = generatedImages;
  }, [generatedImages]);
  const [galleryLightbox, setGalleryLightbox] = useState<{
    items: { key: string; url: string; label: string; versionLabel?: string; poseId?: string | null }[];
    activeIndex: number;
    zoom: number;
  } | null>(null);
  const [poseSlideIndex, setPoseSlideIndex] = useState<Record<string, number>>({});

  const openGalleryLightbox = (
    items: { key: string; url: string; label: string; versionLabel?: string; poseId?: string | null }[],
    activeIndex: number = 0
  ) => {
    if (!items || items.length === 0) return;
    const safeIdx = Math.min(Math.max(0, activeIndex), items.length - 1);
    setGalleryLightbox({ items, activeIndex: safeIdx, zoom: 1 });
  };

  useEffect(() => {
    if (!galleryLightbox) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setGalleryLightbox(null);
      } else if (e.key === 'ArrowLeft') {
        setGalleryLightbox(prev =>
          prev && prev.items.length > 1
            ? { ...prev, activeIndex: (prev.activeIndex - 1 + prev.items.length) % prev.items.length, zoom: 1 }
            : prev
        );
      } else if (e.key === 'ArrowRight') {
        setGalleryLightbox(prev =>
          prev && prev.items.length > 1
            ? { ...prev, activeIndex: (prev.activeIndex + 1) % prev.items.length, zoom: 1 }
            : prev
        );
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [galleryLightbox]);
  const [isGeneratingAll, setIsGeneratingAll] = useState(false);
  const [isGeneratingSelected, setIsGeneratingSelected] = useState(false);
  const [selectedPoses, setSelectedPoses] = useState<Set<string>>(new Set());
  const [genStatus, setGenStatus] = useState<string | null>(null);
  const [genError, setGenError] = useState<string | null>(null);
  const [poseErrors, setPoseErrors] = useState<Record<string, string>>({});
  const [exportingGooglePhotos, setExportingGooglePhotos] = useState(false);
  const [googlePhotosSuccess, setGooglePhotosSuccess] = useState<{ albumTitle: string; albumUrl?: string; photosUploaded: number } | null>(null);
  const [googlePhotosError, setGooglePhotosError] = useState<string | null>(null);

  // Cross-Pose Guidance & Swatch Corrections Suggestions Box
  const [promptSuggestions, setPromptSuggestions] = useState<string>('');

  const handlePromptSuggestionsChange = (val: string) => {
    setPromptSuggestions(val);
    if (typeof window !== 'undefined') {
      const storageKey = `couture_suggestions_${productId || template?.id || 'default'}`;
      localStorage.setItem(storageKey, val);
    }
    if (productId) {
      fetch('/api/admin/products/' + productId, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customFields: {
            ...(product?.customFields || {}),
            promptSuggestions: val,
          },
        }),
      }).catch(err => console.warn('Failed to sync prompt suggestions:', err));
    }
  };

  useEffect(() => {
    // Reset photoshoot session order and state when productId changes
    orderIdRef.current = null;
    setOrderId(null);
    generatedImagesRef.current = {};
    setGeneratedImages({});
    setUploadedImages({});
    if (!productId) {
      setProduct(null);
      setProductName('');
      setStockCode('');
      setDescription('');
      return;
    }
    fetch('/api/admin/products/' + productId)
      .then(async r => {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const text = await r.text();
        return text ? JSON.parse(text) : {};
      })
      .then(d => {
        if (!d.product) return;
        setProduct(d.product);
        setProductName(d.product.productName || d.product.title || '');
        setStockCode(d.product.code1 || d.product.stockCode || '');
        setDescription(d.product.productDescription || d.product.description || '');
        if (d.product.linkedOrderId) {
          orderIdRef.current = d.product.linkedOrderId;
          setOrderId(d.product.linkedOrderId);
        }
        if (d.product.generatedImages && typeof d.product.generatedImages === 'object') {
          const rawGen = d.product.generatedImages as Record<string, any>;
          const seen = new Set<string>();
          const dedupedGen: Record<string, GeneratedImageEntry> = {};
          const sortedRaw = Object.entries(rawGen).sort(
            ([, a]: any, [, b]: any) => (a?.order ?? 0) - (b?.order ?? 0)
          );
          let fallbackIdx = 0;
          for (const [k, v] of sortedRaw) {
            const u = getGeneratedImageUrl(v);
            if (u && !seen.has(u)) {
              seen.add(u);
              dedupedGen[k] = typeof v === 'string'
                ? { imageUrl: u, order: fallbackIdx }
                : { ...v, imageUrl: u, order: typeof v.order === 'number' ? v.order : fallbackIdx };
              fallbackIdx++;
            }
          }
          generatedImagesRef.current = dedupedGen;
          setGeneratedImages(dedupedGen);
        }
        if (d.product.referenceImages && Array.isArray(d.product.referenceImages)) {
          const restoredUploads: Record<string, string> = {};
          d.product.referenceImages.forEach((img: any, idx: number) => {
            if (img?.url) {
              const slotKey = img.slotId || `slot_${idx}`;
              restoredUploads[slotKey] = img.url;
            }
          });
          if (Object.keys(restoredUploads).length > 0) {
            setUploadedImages(restoredUploads);
          }
        }
        if (d.product.customFields && typeof d.product.customFields === 'object' && d.product.customFields.promptSuggestions) {
          setPromptSuggestions(d.product.customFields.promptSuggestions);
        } else if (typeof window !== 'undefined' && productId) {
          const cached = localStorage.getItem(`couture_suggestions_${productId}`);
          if (cached) setPromptSuggestions(cached);
        }
      }).catch(console.error);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [productId]);

  // All valid generated & previous images sorted in chronological/display order
  const allGeneratedList = React.useMemo(() => {
    const rawItems = Object.entries(generatedImages)
      .map(([k, v], idx) => {
        const cleanUrl = getGeneratedImageUrl(v);
        if (!cleanUrl) return null;
        const matchedPose = template?.poses.find(p => k === p.id || k.startsWith(`${p.id}_`));
        const groupKey = matchedPose ? matchedPose.id : k;
        const poseName =
          matchedPose?.name ||
          (typeof v === 'object' && v?.poseName ? String(v.poseName) : '') ||
          (k.startsWith('uploaded_') ? 'Uploaded Photo' : 'Previous Generated Photo');
        return {
          id: k,
          url: cleanUrl,
          groupKey,
          matchedPoseId: matchedPose?.id || null,
          poseName,
          order: typeof v === 'object' && typeof v?.order === 'number' ? v.order : idx,
          generatedAt: typeof v === 'object' ? v?.generatedAt : undefined,
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null)
      .sort((a, b) => a.order - b.order);

    const groupCounts: Record<string, number> = {};
    for (const item of rawItems) {
      groupCounts[item.groupKey] = (groupCounts[item.groupKey] || 0) + 1;
    }

    const groupSeen: Record<string, number> = {};
    return rawItems.map((item) => {
      const idxInGroup = (groupSeen[item.groupKey] || 0) + 1;
      groupSeen[item.groupKey] = idxInGroup;
      const totalInGroup = groupCounts[item.groupKey] || 1;
      return {
        ...item,
        versionNumber: idxInGroup,
        totalInGroup,
        isLatestForPose: idxInGroup === totalInGroup,
      };
    });
  }, [generatedImages, template?.poses]);

  const allLightboxItems = React.useMemo(
    () =>
      allGeneratedList.map((item) => ({
        key: item.id,
        url: item.url,
        label: item.poseName,
        versionLabel: item.totalInGroup > 1 ? `v${item.versionNumber} of ${item.totalInGroup}` : undefined,
        poseId: item.matchedPoseId,
      })),
    [allGeneratedList]
  );

  const togglePoseSelection = React.useCallback((poseId: string) => {
    setSelectedPoses((prev) => {
      const next = new Set(prev);
      if (next.has(poseId)) next.delete(poseId);
      else next.add(poseId);
      return next;
    });
  }, []);

  // Collage Creator Modal State
  const [showCollageModal, setShowCollageModal] = useState(false);
  const collageImagesList: CollageInputImage[] = React.useMemo(() => {
    return allGeneratedList.map((item) => ({
      id: item.id,
      url: item.url,
      poseName: item.totalInGroup > 1 ? `${item.poseName} (v${item.versionNumber})` : item.poseName,
    }));
  }, [allGeneratedList]);

  // Step: Image Format
  const [selectedAspectRatio, setSelectedAspectRatio] = useState<string>('3:4');

  // Pre-flight Cloudflare R2 / Permanent Storage Health Check
  const [storageHealth, setStorageHealth] = useState<{
    checked: boolean;
    checking: boolean;
    ok: boolean;
    provider?: string;
    bucket?: string;
    publicUrlConfigured?: boolean;
    missingEnvVars?: string[];
    error?: string | null;
  }>({ checked: false, checking: false, ok: true });

  const checkStorageHealth = React.useCallback(async (force: boolean = false) => {
    setStorageHealth((prev) => ({ ...prev, checking: true }));
    try {
      const res = await fetch(`/api/admin/storage-health${force ? '?force=true' : ''}`);
      const data = await res.json();
      const next = {
        checked: true,
        checking: false,
        ok: Boolean(data?.ok),
        provider: data?.provider,
        bucket: data?.bucket,
        publicUrlConfigured: data?.publicUrlConfigured,
        missingEnvVars: Array.isArray(data?.missingEnvVars) ? data.missingEnvVars : [],
        error: data?.error || (!res.ok ? `Storage health check failed (HTTP ${res.status})` : null),
      };
      setStorageHealth(next);
      return next;
    } catch (err: any) {
      const next = {
        checked: true,
        checking: false,
        ok: false,
        provider: 'none',
        missingEnvVars: [],
        error: err?.message || 'Failed to verify Cloudflare R2 storage on server',
      };
      setStorageHealth(next);
      return next;
    }
  }, []);

  useEffect(() => {
    setMounted(true);
    fetchData();
  }, [templateId]);

  const fetchData = async () => {
    setLoading(true);
    try {
      // Fetch template and models independently so one failure doesn't block the other
      let tData: any = {};
      let mData: any = {};

      // Fetch template data
      try {
        const tRes = await fetch(`/api/admin/templates/${templateId}`);
        if (tRes.ok) {
          tData = JSON.parse(await tRes.text() || '{}');
        } else {
          console.error('Template fetch failed with status:', tRes.status);
        }
      } catch (e) {
        console.error('Error fetching template data:', e);
      }

      // Fetch models data (non-blocking — page can work without models)
      try {
        const mRes = await fetch('/api/admin/models');
        if (mRes.ok) {
          mData = JSON.parse(await mRes.text() || '{}');
        } else {
          console.error('Models fetch failed with status:', mRes.status);
        }
      } catch (e) {
        console.error('Error fetching models data:', e);
      }

      setTemplate(tData.template || null);
      const activeModels = (mData.models || []).filter((m: AIModelData) => m.isActive);

      // Filter models accessible for this garment template
      let accessibleModels = activeModels;
      if (Array.isArray(tData.template?.allowedModelIds) && tData.template.allowedModelIds.length > 0) {
        accessibleModels = activeModels.filter((m: AIModelData) => tData.template.allowedModelIds.includes(m.id));
      }
      setModels(accessibleModels);

      // Auto-select default model or first accessible model
      const preferredDefault = tData.template?.defaultModelId;
      const initialModel = accessibleModels.find((m: AIModelData) => m.id === preferredDefault)?.id || accessibleModels[0]?.id || '';
      if (initialModel) {
        setSelectedModelId(initialModel);
      }
    } catch (err) {
      console.error('fetchData unexpected error:', err);
    } finally {
      // ALWAYS stop loading — even if everything fails, show the UI
      setLoading(false);
    }
  };

  // Dynamic steps based on template config
  const getSteps = () => {
    const steps = [
      { label: 'Details & Photos' },
      { label: 'Background' },
    ];
    if (template?.allowModelSelection) {
      steps.push({ label: 'Choose Model' });
    }
    if ((template?.customOptions?.length || 0) > 0) {
      steps.push({ label: 'Garment Options' });
    }
    steps.push({ label: 'Image Format' });
    steps.push({ label: 'AI Photoshoot' });
    steps.push({ label: 'Gallery & Download' });
    return steps;
  };

  const steps = getSteps();

  // Map logical step index to actual step content
  const getStepContent = () => {
    let stepMap: string[] = ['details', 'background'];
    if (template?.allowModelSelection) stepMap.push('model');
    if ((template?.customOptions?.length || 0) > 0) stepMap.push('options');
    stepMap.push('format');
    stepMap.push('generate');
    stepMap.push('save');
    return stepMap[currentStep] || 'details';
  };

  const currentContent = getStepContent();

  useEffect(() => {
    if (currentContent === 'generate' && !storageHealth.checked && !storageHealth.checking) {
      checkStorageHealth(false);
    }
  }, [currentContent, storageHealth.checked, storageHealth.checking, checkStorageHealth]);
  // Drag & Drop State
  const [dragActiveSlot, setDragActiveSlot] = useState<string | null>(null);
  const [openPicker, authResponse] = useDrivePicker();

  const handleOpenGooglePicker = (slotId: string) => {
    const clientId = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID || '';
    const fallbackAppId = clientId.split('-')[0];
    const token = (session?.user as any)?.accessToken || '';

    openPicker({
      token: token,
      clientId: clientId,
      developerKey: process.env.NEXT_PUBLIC_GOOGLE_API_KEY || '',
      appId: process.env.NEXT_PUBLIC_GOOGLE_APP_ID || fallbackAppId,
      viewId: "DOCS_IMAGES",
      showUploadView: true,
      showUploadFolders: true,
      supportDrives: true,
      multiselect: false,
      callbackFunction: async (data: any) => {
        if (data.action === 'picked') {
          const doc = data.docs[0];
          const token = (authResponse as any)?.access_token || data.oauthToken;
          
          if (doc.id) {
            try {
              const res = await fetch(`https://www.googleapis.com/drive/v3/files/${doc.id}?alt=media`, {
                headers: { Authorization: `Bearer ${token}` }
              });
              if (res.ok) {
                const blob = await res.blob();
                processImageFile(slotId, new File([blob], doc.name || "google_photo.jpg", { type: blob.type }));
                return;
              }
            } catch (err) {
              console.warn("Drive v3 download failed", err);
            }
          }
          if (doc.url) {
            processImageUrl(slotId, doc.url);
          }
        }
      }
    });
  };

  const [activePhotosSlotId, setActivePhotosSlotId] = useState<string | null>(null);

  const {
    openPhotosPicker,
    openAuthorizedPhotosWindow,
    needsClickToOpen: photosNeedsClickToOpen,
    isPicking: isPickingPhotos,
    pickingStatus: photosPickingStatus,
    cancelPicking: cancelPhotosPicking,
  } = useGooglePhotosPicker({
    maxItems: 1,
    onPhotosSelected: async (photos) => {
      if (!photos || photos.length === 0 || !activePhotosSlotId) return;
      const p = photos[0];
      if (!p?.base64 || typeof p.base64 !== 'string') return;
      try {
        const arr = p.base64.split(',');
        const mime = p.mimeType || arr[0]?.match(/:(.*?);/)?.[1] || 'image/jpeg';
        const bstr = atob(arr[1] || arr[0]);
        let n = bstr.length;
        const u8arr = new Uint8Array(n);
        while (n--) {
          u8arr[n] = bstr.charCodeAt(n);
        }
        const file = new File([u8arr], p.filename || 'google_photo.jpg', { type: mime });
        processImageFile(activePhotosSlotId, file);
      } catch (convErr) {
        console.warn('Failed to convert photo base64 to file', convErr);
      }
    },
    onError: (err) => {
      alert(err);
    },
  });

  const handleOpenGooglePhotosPicker = (slotId: string) => {
    setActivePhotosSlotId(slotId);
    openPhotosPicker();
  };
  const [analyzingSwatch, setAnalyzingSwatch] = useState(false);
  const [visionProgress, setVisionProgress] = useState<string>('');
  const [swatchAnalysis, setSwatchAnalysis] = useState<{
    title?: string;
    craft?: string;
    primaryColor?: string;
    bodyMotifs?: string;
    borderDesign?: string;
    palluDesign?: string;
    fabricNotes?: string;
    has_tassels?: boolean;
    tassel_description?: string;
    pallu_hem_features?: any;
    [key: string]: any;
    vision?: {
      isMultiMotif: boolean;
      motifCount: number;
      layoutGrid: string;
      distinctMotifs: Array<{
        name: string;
        archetype: string;
        paletteDescription: string;
        colors: string[];
        cropBase64?: string;
      }>;
      autoCroppedMacroBase64?: string;
      promptDirective: string;
      hasGoldOrTan: boolean;
      modelUsed?: string;
      [key: string]: any;
    };
  } | null>(null);
  const [visionProvider, setVisionProvider] = useState<'kie' | 'google'>('kie');
  const [scanError, setScanError] = useState<{ message: string; raw?: string; status?: number; provider?: string } | null>(null);
  const [showAnalysisModal, setShowAnalysisModal] = useState<boolean>(false);
  const [palluAnalysis, setPalluAnalysis] = useState<any>(null);
  const [analyzingPallu, setAnalyzingPallu] = useState<boolean>(false);

  // Unified image processing (canvas compression to 1024px jpeg)
  // Reusable scanner for Micro-Motif close-up using Kie.ai or Google Gemini Vision
  const scanMacroMotif = async (imgDataUrl: string, selectedProvider: 'kie' | 'google' = visionProvider) => {
    if (!imgDataUrl) return;
    try {
      setAnalyzingSwatch(true);
      setScanError(null);
      setVisionProgress(
        selectedProvider === 'kie'
          ? 'Scanning motifs with Kie.ai (gemini-3-6-flash)...'
          : 'Scanning motifs with Google Gemini (gemini-3.6-flash)...'
      );

      // High-precision Textile & Swatch Analyzer
      const anRes = await fetch('/api/analyze-swatch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: imgDataUrl,
          provider: selectedProvider,
        }),
      });

      const anData = await anRes.json().catch(() => null);

      if (anRes.ok && anData?.success && anData?.analysis?.vision) {
        setSwatchAnalysis(anData.analysis);
        setScanError(null);
      } else {
        // Crucial: do NOT show success / ✓ Analyzed on failure!
        setSwatchAnalysis(null);
        const errMsg = anData?.error || anData?.message || `Server error (${anRes.status})`;
        setScanError({
          message: errMsg,
          raw: anData?.rawOutput || anData?.rawError || (anData ? JSON.stringify(anData, null, 2) : ''),
          status: anRes.status,
          provider: selectedProvider,
        });
      }
    } catch (err: any) {
      console.warn('[Macro Motif Analysis] Error:', err);
      setSwatchAnalysis(null);
      setScanError({
        message: err?.message || 'Network error while contacting analysis server',
        provider: selectedProvider,
      });
    } finally {
      setAnalyzingSwatch(false);
      setVisionProgress('');
    }
  };

  const handleRescanMacroMotif = async (overrideProvider?: 'kie' | 'google') => {
    const targetImg =
      uploadedImages['macro_motif'] ||
      uploadedImages['motif'] ||
      uploadedImages['body'] ||
      uploadedImages['garment'];
    if (!targetImg) {
      setValidationError('Please upload a saree body or Micro-Motif photo first before scanning.');
      return;
    }
    const prov = overrideProvider || visionProvider;
    if (overrideProvider && overrideProvider !== visionProvider) {
      setVisionProvider(overrideProvider);
    }
    await scanMacroMotif(targetImg, prov);
  };

  // High-precision automated Pallu Hem & Tassel Analyzer
  const scanPalluHem = async (imgDataUrl: string) => {
    if (!imgDataUrl) return;
    try {
      setAnalyzingPallu(true);
      const anRes = await fetch('/api/analyze-swatch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: imgDataUrl,
          slotType: 'pallu',
          provider: visionProvider,
        }),
      });
      const anData = await anRes.json().catch(() => null);
      if (anRes.ok && anData?.success && anData?.analysis?.vision) {
        const v = anData.analysis.vision;
        const hasT = Boolean(v.has_tassels);
        setPalluAnalysis(v);
        setTasselStyle(hasT ? 'tassels' : 'none');
        setSwatchAnalysis((prev: any) => ({
          ...(prev || {}),
          has_tassels: hasT,
          tassel_description: v.tassel_description,
          pallu_hem_features: v.pallu_hem_features,
        }));
      }
    } catch (err) {
      console.warn('[Pallu Hem Scan] Error:', err);
    } finally {
      setAnalyzingPallu(false);
    }
  };

  const processImageFile = async (slotId: string, file: File) => {
    if (!file || !file.type.startsWith('image/')) return;
    try {
      const { dataUrl } = await compressImageOnClient(file, {
        maxDimension: 2560,
        quality: 0.94,
        maxSizeBytes: 3.8 * 1024 * 1024,
      });
      setUploadedImages(prev => ({ ...prev, [slotId]: dataUrl }));
      setValidationError(null);
      if (slotId === 'pallu') {
        scanPalluHem(dataUrl);
      }
    } catch (err) {
      console.error('Client compression error, fallback to FileReader:', err);
      const reader = new FileReader();
      reader.onload = (ev) => {
        const res = ev.target?.result;
        if (res) {
          setUploadedImages(prev => ({ ...prev, [slotId]: res as string }));
          setValidationError(null);
        }
      };
      reader.readAsDataURL(file);
    }
  };

  const processImageUrl = async (slotId: string, url: string) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = async () => {
      const canvas = document.createElement('canvas');
      const MAX_DIM = 1024;
      let w = img.width, h = img.height;
      if (w > MAX_DIM || h > MAX_DIM) {
        if (w > h) { h = Math.round(h * MAX_DIM / w); w = MAX_DIM; }
        else { w = Math.round(w * MAX_DIM / h); h = MAX_DIM; }
      }
      canvas.width = w; canvas.height = h;
      canvas.getContext('2d')?.drawImage(img, 0, 0, w, h);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.88);
      setUploadedImages(prev => ({ ...prev, [slotId]: dataUrl }));
      setValidationError(null);
      if (slotId === 'pallu') {
        scanPalluHem(dataUrl);
      }
    };
    img.onerror = () => {
      console.error('Failed to load image from URL:', url);
    };
    img.src = url;
  };

  const handleImageUpload = (slotId: string, e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) processImageFile(slotId, file);
  };

  const handleDragOver = (slotId: string, e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActiveSlot(slotId);
  };

  const handleDragLeave = (slotId: string, e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (dragActiveSlot === slotId) {
      setDragActiveSlot(null);
    }
  };

  const handleDrop = (slotId: string, e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActiveSlot(null);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      processImageFile(slotId, file);
    }
  };

  // Upload image to Cloudflare R2 / Storage helper (returns permanent HTTPS URL)
  // Ensures payload to /api/generate is tiny (<1KB instead of 10MB base64), eliminating HTTP 413 Content Too Large
  const uploadImageToStorage = async (dataUrlOrHttp: string, slotId: string = 'swatch'): Promise<string> => {
    if (!dataUrlOrHttp) return '';
    if (dataUrlOrHttp.startsWith('http://') || dataUrlOrHttp.startsWith('https://')) {
      return dataUrlOrHttp;
    }
    try {
      const res = await fetch('/api/upload-temp-ref', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ file: dataUrlOrHttp }),
      });
      if (res.ok) {
        const d = await res.json();
        if (d?.url) {
          return d.url;
        }
      }
    } catch (err) {
      console.warn('[uploadImageToStorage] Temp upload failed, falling back to dataUrl:', err);
    }
    return dataUrlOrHttp;
  };

  // Compress image for API transmission (Preserves full 2K/2560px quality, guarantees < 3.8MB, avoids multi-compression)
  const compressImageForAPI = (dataUrl: string): Promise<string> => {
    return new Promise((resolve) => {
      if (!dataUrl || !dataUrl.startsWith('data:image/')) {
        return resolve(dataUrl);
      }

      // Calculate approximate binary size from base64 string length
      const approxSizeBytes = (dataUrl.length * 3) / 4;
      const MAX_SIZE_BYTES = 2.2 * 1024 * 1024; // 2.2 MB (guarantees base64 JSON payload stays well under Vercel's 4.5MB serverless limit)
      const MAX_DIM = 2048;

      try {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => {
          try {
            let w = img.width, h = img.height;
            // If already within 2560px and under 3.8MB, DO NOT re-compress!
            // Prevents digital degradation and JPEG generation loss.
            if (approxSizeBytes <= MAX_SIZE_BYTES && w <= MAX_DIM && h <= MAX_DIM) {
              return resolve(dataUrl);
            }

            if (w > MAX_DIM || h > MAX_DIM) {
              if (w > h) { h = Math.round(h * MAX_DIM / w); w = MAX_DIM; }
              else { w = Math.round(w * MAX_DIM / h); h = MAX_DIM; }
            }

            const canvas = document.createElement('canvas');
            canvas.width = w; canvas.height = h;
            const ctx = canvas.getContext('2d');
            if (ctx) {
              ctx.imageSmoothingEnabled = true;
              ctx.imageSmoothingQuality = 'high';
              ctx.drawImage(img, 0, 0, w, h);
            }

            let q = 0.94;
            let resultDataUrl = canvas.toDataURL('image/jpeg', q);
            while ((resultDataUrl.length * 3) / 4 > MAX_SIZE_BYTES && q > 0.70) {
              q -= 0.08;
              resultDataUrl = canvas.toDataURL('image/jpeg', q);
            }
            resolve(resultDataUrl);
          } catch (e) {
            console.warn('[Compress] Canvas error, returning raw:', e);
            resolve(dataUrl);
          }
        };
        img.onerror = () => resolve(dataUrl);
        img.src = dataUrl;
      } catch {
        resolve(dataUrl);
      }
    });
  };

  // Combine multiple images into a single grid canvas (for APIs that only accept 1 image)
  const createGridComposite = (images: string[]): Promise<string> => {
    return new Promise((resolve) => {
      if (!images || images.length === 0) return resolve('');
      if (images.length === 1) return resolve(images[0]); // No need to composite if only 1 image

      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      if (!ctx) return resolve(images[0]);

      // Standardize size to 1024x1024
      canvas.width = 1024;
      canvas.height = 1024;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, 1024, 1024);

      let loadedImages = 0;
      const imgElements: HTMLImageElement[] = [];

      images.forEach((src, idx) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => {
          imgElements[idx] = img;
          loadedImages++;
          if (loadedImages === images.length) {
            // Draw grid
            if (images.length === 2) {
              // 1x2 layout (side by side)
              ctx.drawImage(imgElements[0], 0, 0, 512, 1024);
              ctx.drawImage(imgElements[1], 512, 0, 512, 1024);
            } else if (images.length >= 3) {
              // 2x2 grid
              ctx.drawImage(imgElements[0], 0, 0, 512, 512);
              ctx.drawImage(imgElements[1], 512, 0, 512, 512);
              if (imgElements[2]) ctx.drawImage(imgElements[2], 0, 512, 512, 512);
              if (imgElements[3]) ctx.drawImage(imgElements[3], 512, 512, 512, 512);
            }
            resolve(canvas.toDataURL('image/jpeg', 0.8));
          }
        };
        img.onerror = () => {
          loadedImages++;
          if (loadedImages === images.length) resolve(images[0] || ''); // fallback
        };
        img.src = src;
      });
    });
  };

  // Helper to pre-process, compress, and offload all uploaded fabric swatches to cloud storage
  // Transforms multi-megabyte base64 images into tiny HTTPS URLs (<100 bytes), completely eliminating HTTP 413
  const prepareGenerationImages = async (): Promise<{
    compressedUploaded: Record<string, string>;
    compressedFabric: string[];
    compressedModelFace: string | null;
  }> => {
    setGenStatus('Optimizing and uploading fabric swatches...');
    
    // 1. Gather all fabric images according to active slots
    const allFabricImages: string[] = [];
    const orderedSlots = activeImageSlots?.length ? activeImageSlots.map(s => s.id) : Object.keys(uploadedImages);
    for (const slotId of orderedSlots) {
      if (uploadedImages[slotId]) {
        allFabricImages.push(uploadedImages[slotId]);
      }
    }
    if (allFabricImages.length === 0) {
      allFabricImages.push(...Object.values(uploadedImages).filter(Boolean));
    }

    // 2. Compress and upload uploadedImages dictionary
    const compressedUploaded: Record<string, string> = {};
    for (const key of Object.keys(uploadedImages)) {
      if (uploadedImages[key]) {
        const comp = await compressImageForAPI(uploadedImages[key]);
        compressedUploaded[key] = await uploadImageToStorage(comp, key);
      }
    }

    // 3. Compress and upload fabric images list (reusing any slot URL already processed)
    const compressedFabric: string[] = [];
    for (let i = 0; i < allFabricImages.length; i++) {
      const img = allFabricImages[i];
      const matchingSlotKey = Object.keys(uploadedImages).find(k => uploadedImages[k] === img);
      if (matchingSlotKey && compressedUploaded[matchingSlotKey]) {
        compressedFabric.push(compressedUploaded[matchingSlotKey]);
      } else {
        const comp = await compressImageForAPI(img);
        compressedFabric.push(await uploadImageToStorage(comp, `fabric_${i}`));
      }
    }

    // 4. Compress and upload model face if base64
    const selectedModel = models.find(m => m.id === selectedModelId);
    let compressedModelFace = selectedModel?.imageUrl || null;
    if (compressedModelFace && compressedModelFace.startsWith('data:image/')) {
      const comp = await compressImageForAPI(compressedModelFace);
      compressedModelFace = await uploadImageToStorage(comp, 'model_face');
    }

    return {
      compressedUploaded,
      compressedFabric,
      compressedModelFace,
    };
  };

  // Generate single pose
  const handleGeneratePose = async (
    poseId: string,
    cachedCompressedUploaded?: Record<string, string>,
    cachedCompressedFabric?: string[],
    customPromptOverride?: string,
    asyncMode: boolean = false
  ) => {
    const pose = template?.poses.find(p => p.id === poseId);
    const model = models.find(m => m.id === selectedModelId);
    if (!pose || !template) return;

    setGeneratingPose(poseId);
    setGeneratingPoseIds(prev => new Set(prev).add(poseId));
    setGenError(null);
    setPoseErrors(prev => { const n = { ...prev }; delete n[poseId]; return n; });

    // Pre-flight storage check for single-pose generation (batches check once before launching)
    if (!cachedCompressedUploaded) {
      setGenStatus('Verifying Cloudflare R2 permanent storage...');
      const health = await checkStorageHealth(true);
      if (!health.ok) {
        const missingMsg = health.missingEnvVars?.length
          ? ` Missing server env: ${health.missingEnvVars.join(', ')}.`
          : '';
        const errMsg = `${health.error || 'Cloudflare R2 storage upload check failed.'}${missingMsg} Generation blocked so images do not expire.`;
        setGenError(errMsg);
        setGenStatus(null);
        setPoseErrors(prev => ({ ...prev, [poseId]: errMsg }));
        setGeneratingPose(null);
        setGeneratingPoseIds(prev => {
          const n = new Set(prev);
          n.delete(poseId);
          return n;
        });
        return;
      }
    }

    // Build options string
    const optStr = Object.entries(selectedOptions)
      .map(([id, val]) => {
        const opt = template.customOptions.find(o => o.id === id);
        return opt ? `${opt.label}: ${val}` : '';
      })
      .filter(Boolean)
      .join(', ');

    // Use cached compressed images if passed (from parallel batch) or prepare now
    let compressedUploadedImages = cachedCompressedUploaded;
    let compressedFabricImages = cachedCompressedFabric;
    let finalModelFace = model?.imageUrl || null;

    if (!compressedUploadedImages || !compressedFabricImages) {
      const prepared = await prepareGenerationImages();
      compressedUploadedImages = prepared.compressedUploaded;
      compressedFabricImages = prepared.compressedFabric;
      if (prepared.compressedModelFace) {
        finalModelFace = prepared.compressedModelFace;
      }
    } else if (finalModelFace && finalModelFace.startsWith('data:image/')) {
      const compFace = await compressImageForAPI(finalModelFace);
      finalModelFace = await uploadImageToStorage(compFace, 'model_face');
    }
    const rawGarmentRef = compressedFabricImages[0] || null;
    const validImages = compressedFabricImages;

    // Model Subject & Identity
    const modelSubject = model?.imageUrl
      ? `A stunning, high-fashion Indian female model (with identical facial likeness, natural Indian skin tone, dark eyes, and elegant posture as shown in the selected model persona)`
      : (model?.promptAnchor || 'A radiant Indian female fashion model with natural skin texture, serene facial expression, and elegant posture');

    // Build ultra-specific garment textile description
    let textileDetails = '';
    if (description) {
      textileDetails = `Garment Fabric & Motifs: ${description}`;
    }

    const isSaree = template.slug?.toLowerCase().includes('saree');
    const isKurti = template.slug?.toLowerCase().includes('kurti') || template.slug?.toLowerCase().includes('kurta');
    const isLehenga = template.slug?.toLowerCase().includes('lehenga');
    
    let dynamicStyling = '';
    if (isSaree) {
      const hasBlouseImage = Object.keys(uploadedImages).some(slotId => {
        const slot = activeImageSlots.find(s => s.id === slotId);
        return slot && slot.name.toLowerCase().includes('blouse');
      });

      if (hasBlouseImage) {
        dynamicStyling = optStr ? `Blouse & Custom Styling: Fitted designer blouse accurately matching the provided blouse fabric image with ${optStr}.` : 'Blouse: Perfectly fitted designer blouse accurately matching the provided blouse fabric image.';
      } else {
        dynamicStyling = optStr ? `Blouse & Custom Styling: Automatically generated fitted matching designer blouse complementing the saree body and border with ${optStr}.` : 'Blouse: Automatically generated perfectly fitted matching designer blouse complementing the saree body and border.';
      }
    } else if (isKurti) {
      let kurtiDetails = '';
      const hasPant = !!uploadedImages['kurti_pant'] || !!uploadedImages['bottom_pant'];
      const hasDupatta = !!uploadedImages['kurti_dupatta'];

      if (hasPant && hasDupatta) {
        kurtiDetails = 'Styling: Perfectly matching bottom pant and gracefully draped dupatta matching the provided fabric images.';
      } else if (hasPant) {
        kurtiDetails = 'Styling: Perfectly matching bottom pant matching the provided fabric image, without any dupatta.';
      } else {
        kurtiDetails = 'Styling: Perfectly matching complementary bottom pant designed to match the kurti body, without any dupatta.';
      }
      dynamicStyling = optStr ? `${kurtiDetails} Custom Details: ${optStr}.` : kurtiDetails;
    } else if (isLehenga) {
      dynamicStyling = optStr ? `Lehenga Styling: ${optStr}.` : 'Styling: Perfectly matching choli and gracefully draped dupatta.';
    } else {
      dynamicStyling = optStr ? `Styling: ${optStr}.` : '';
    }

    const isMirrorForBg = pose.name.toLowerCase().includes('mirror') || (pose.promptSnippet && pose.promptSnippet.toLowerCase().includes('mirror'));
    const sanitizedBg = isMirrorForBg
      ? selectedBackground
      : (selectedBackground ? selectedBackground.replace(/mirror\s*(or|\/)?/gi, '').trim() : 'high-end luxury fashion studio');
    const backgroundSetting = sanitizedBg ? `Background Setting: ${sanitizedBg}.` : 'Background Setting: high-end luxury fashion studio.';

    const originalGarmentDrapeDetails = 'CRITICAL INSTRUCTION: You MUST strictly replicate the EXACT patterns, motif scale, shapes, and border placements shown in the provided reference fabric images. Do NOT invent generic patterns. Do NOT mix or blend the patterns from the different uploaded images. The fabric must be fully opaque and flawlessly continuous—absolutely NO skin showing through the fabric, no sheer patches, and no blending artifacts. CRITICAL ALL-OVER MOTIF CONTINUITY (NO BLANK OR SOLID SECTIONS): When the fabric has an all-over print, geometric pattern, or motifs, the pattern MUST cover the entire garment body continuously across the chest, waist, pleats, thighs, and lap. In seated poses, the motifs MUST remain fully visible across the entire lap, thighs, and fanned pleats—never leave the lap or pleats as plain, solid, unprinted blank fabric. Natural fabric texture, authentic crisp folds, and graceful drape. CRITICAL HEM & PALLU FINISH RULE: DO NOT add beads, hanging pearl drops, tassels, pom-poms, latkans, or thread fringes to the bottom hem of the saree or the end of the pallu UNLESS they are clearly and explicitly present in the uploaded reference fabric images. Keep all fabric hems and pallu ends cleanly stitched, flat, and straight without any invented hanging beads, ornaments, or tassels.';

    // Only apply custom draping instructions when an option is explicitly selected; otherwise keep 100% original prompt
    let garmentDrapeDetails = originalGarmentDrapeDetails;
    if (isSaree && sareeDesignType) {
      if (sareeDesignType === 'dual_tier_pleats') {
        garmentDrapeDetails = `${originalGarmentDrapeDetails} CRITICAL LOWER SKIRT PANEL & PLEAT ART INTEGRITY: The wide decorative art panel MUST be rendered across the lower skirt and front pleats (from knee level down to the ankles/feet). The diagonal chest drape across the torso to the left shoulder must strictly use the upper base fabric (the dots/buttas) with a subtle clean border edge—NEVER wrap the wide lower skirt pictorial art panel across the chest, collarbone, or neckline.`;
      } else if (sareeDesignType === 'contrast_pallu') {
        garmentDrapeDetails = `${originalGarmentDrapeDetails} SAREE DRAPE LAYOUT (CONTRAST PALLU — STRICT PLACEMENT): The saree body and pallu have COMPLETELY DIFFERENT designs/patterns. CRITICAL RULES: (1) BODY & PLEAT PLACEMENT: The main Body fabric covers the skirt and front waist pleats. (2) SINGLE-EDGE CHEST BORDER: The chest wrap has only a subtle, clean single-edge border along the outer diagonal edge (across the bust). The bottom skirt hem at the feet has the horizontal border. (3) PALLU PLACEMENT & WAIST TRANSITION: The separate Pallu swatch artwork hangs exclusively from the left shoulder down the back to calf/ankle level, never on the front chest. (4) NO INVENTED BEADS OR TASSELS: Keep the bottom hem of the saree and the end of the pallu clean, flat, and straight. (5) BLOUSE PLACEMENT: The blouse swatch must be used solely for the fitted stitched blouse top. Maintain crisp, clean separation without blending.`;
      } else if (sareeDesignType === 'half_half') {
        garmentDrapeDetails = `${originalGarmentDrapeDetails} SAREE DRAPE LAYOUT (HALF-AND-HALF): This saree has two distinctly different halves. The LOWER half (from waist down to feet, including pleats) uses one design/color, and the UPPER half (chest drape and pallu from shoulder) uses a different design/color. The transition between the two halves should be a clean horizontal boundary approximately at the hip/waist level. Both halves must retain their individual patterns without blending.`;
      }
    }

    const isMirrorPose = pose.name.toLowerCase().includes('mirror') || (pose.promptSnippet && pose.promptSnippet.toLowerCase().includes('mirror'));

    const mirrorPhysicsGuidance = isMirrorPose
      ? ' CRITICAL OPTICAL PHYSICS & CONTINUOUS SAREE DRAPE: Camera is positioned over-the-shoulder 45 degrees behind the model looking into the dressing mirror. The mirror reflection must obey real-world optical physics: the reflection cleanly shows the model looking directly into her own eyes in the glass with a calm, composed expression, matching the model face identity 1:1. Saree is an unbroken continuous 6-yard drape: the front chest drape in the mirror gathers into shoulder pleats and curves seamlessly over the crest of the left shoulder into the foreground pallu cascade (strictly NOT starting abruptly at the shoulder seam, NOT a detached cape). Her raised hand adjusting her shoulder pleats geometrically and symmetrically mirrors her physical position with matching directional lighting and jewelry. Coherent single human identity, realistic reflection depth, zero optical distortion.'
      : '';

    const mirrorNegative = isMirrorPose
      ? ', broken mirror physics, distorted reflection, impossible reflection angle, reflection looking at camera while body faces away, double faces, duplicate limbs, floating hands, misaligned reflections, uncanny valley reflection, two different people in mirror, warped glass, pallu starting from shoulder seam, detached cape pallu, disconnected shoulder drape, cloth starting abruptly at shoulder seam'
      : '';

    const userSuggestionsText = promptSuggestions && promptSuggestions.trim()
      ? ` USER CORRECTIONS & SWATCH DIRECTION (APPLIES TO ALL POSES): ${promptSuggestions.trim()}.`
      : '';

    // Construct full photorealistic photoshoot prompt: Subject -> Wearing Garment -> Pose -> Styling -> Lighting & Camera
    const prompt = `Authentic raw commercial catalogue fashion photography of ${modelSubject} elegantly dressed in an authentic luxury ${productName || template.name}. ${backgroundSetting} Pose & Angle: ${pose.name} — ${pose.promptSnippet}.${mirrorPhysicsGuidance} Garment & Draping: ${garmentDrapeDetails}${userSuggestionsText} ${textileDetails ? `${textileDetails}. ` : ''}${dynamicStyling} Photography & Aesthetics: Shot on Hasselblad H6D-100c with HC 100mm f/2.2 lens, softbox key lighting, soft natural ambient shadows, photorealistic skin with natural pores and subtle skin texture, realistic hands and fingers, 8k UHD editorial Vogue India fashion catalogue, zero CGI, zero plastic skin, authentic human realism.`;

    // Use the optimized model face URL (either permanent URL or cloud uploaded URL)
    const compressedModelFace = finalModelFace;

    try {
      // Fetch the configured generation API route (generate vs generate-flux)
      let activeApiRoute = 'generate';
      try {
        const cfgRes = await fetch('/api/admin/studio-config');
        if (cfgRes.ok) {
          const cfgData = await cfgRes.json();
          if (cfgData?.config?.apiRoute) activeApiRoute = cfgData.config.apiRoute;
        }
      } catch (e) {
        console.warn('Failed to fetch studio config for apiRoute', e);
      }

      const res = await fetch(`/api/${activeApiRoute}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt,
          negativePrompt: `doll, plastic skin, barbie doll, mannequin, porcelain face, 3d render, CGI, digital illustration, cartoon, anime, airbrushed, wax figure, fake eyes, artificial skin, smooth skin filter, oversaturated, blurry, flat fabric swatch, cloth only, fabric texture without person, textile pattern sample, no human, no person, bad anatomy, deformed limbs, deformed fingers, extra limbs, mutated hands, asymmetric eyes, distorted fabric patterns, watermark, signature, blurry text, cropped head, unnatural poses, hanging beads, beads at hem, dangling beads, unwanted tassels, fringe, latkans, pom-poms at hem, dangling tassels at saree border, plain unprinted lap, solid unprinted pleats, blank fabric patches on lap, unprinted thighs, missing body motifs on skirt, blank fabric on lap, broken border, fragmented border band, interrupted border ribbon, sliced border, disjointed border, blurry border edge, disappearing border, half border, fake chest border, invented neck border, gold foliage on chest, golden leaf spray, chest branch embroidery, mismatched chest border, contrasting bust border, invented gold sleeve cuff, fake gold blouse border${mirrorNegative}`,
          referenceImageUrl: rawGarmentRef,
          modelFaceUrl: compressedModelFace,
          posePreviewUrl: pose.previewImage || null,
          garment_des: textileDetails || (productName ? `${productName} ${description || ''}` : description || prompt),
          category: template.slug?.includes('pant') || template.slug?.includes('skirt') ? 'lower_body' : (template.slug?.includes('saree') || template.slug?.includes('dress') || template.slug?.includes('lehenga') ? 'dresses' : 'upper_body'),
          crop: false,
          asyncMode,
          seed: 42,
          steps: 30,
          userId: (session?.user as any)?.id || 'customer',
          templateId: template.id,
          orderId: orderId || `order_${Date.now()}`,
          productId: productId || null,
          poseId: pose.id,
          productName: productName || template.name,
          stockCode: stockCode || null,
          description: description || null,
          uploadedImages: compressedUploadedImages,
          icp,
          occasion,
          fabricType,
          sareeDesignType,
          borderStyle: borderStyle || undefined,
          tasselStyle: tasselStyle || undefined,
          blouseStyle: blouseStyle || undefined,
          swatchAnalysis: (swatchAnalysis as any)?.vision ? (swatchAnalysis as any).vision : (swatchAnalysis || undefined),
          promptSuggestions: (customPromptOverride && customPromptOverride.trim()) 
            ? (promptSuggestions.trim() ? `${promptSuggestions.trim()}. ${customPromptOverride.trim()}` : customPromptOverride.trim())
            : (promptSuggestions && promptSuggestions.trim() ? promptSuggestions.trim() : undefined),
          selectedModelId,
          selectedOptions,
          aspectRatio: selectedAspectRatio,
          resolution: '2K',
          referenceImages: [
            ...(validImages.length > 0 ? validImages : []),
            ...(compressedModelFace ? [compressedModelFace] : []),
            ...(Object.values(generatedImages).map(g => g.imageUrl).filter(Boolean).slice(-2)),
          ],
        }),
      });

      if (!res.ok) {
        let errMessage = `Generation failed (${res.status})`;
        try {
          const contentType = res.headers.get('content-type') || '';
          if (contentType.includes('application/json')) {
            const errData = await res.json();
            errMessage = errData?.error || errData?.message || errMessage;
          } else {
            const rawText = await res.text();
            if (res.status === 413 || rawText.includes('Request Entity Too Large')) {
              errMessage = 'The uploaded swatches exceeded payload limit. Please try re-selecting your images.';
            } else if (rawText) {
              errMessage = rawText.slice(0, 200);
            }
          }
        } catch (parseErr) {
          console.warn('Failed to parse error response:', parseErr);
        }
        throw new Error(errMessage);
      }

      const data = await res.json();
      let finalUrl = (data?.imageUrl || '').trim().replace(/[\\'";,\s]+$/, '').replace(/%5C$/i, '');

      // Poll if processing
      if (!finalUrl && data?.taskId && (data?.isProcessing || res.status === 202)) {
        setGenStatus(`Generating ${pose.name}...`);
        const providerParam = data?.provider ? `&provider=${data.provider}` : '';
        // Poll up to 150 times (every 2.5s) = ~6 additional minutes of waiting
        for (let i = 0; i < 150; i++) {
          const uId = (session?.user as any)?.id || 'customer';
          const oId = orderIdRef.current || 'order';
          const pIdParam = productId ? `&productId=${productId}` : '';
          const check = await fetch(`/api/task-status?taskId=${data.taskId}&userId=${uId}&orderId=${oId}&poseId=${pose.id}${providerParam}${pIdParam}`);
          if (check.ok) {
            const cd = await check.json();
            if (cd.status === 'completed' && cd.imageUrl) {
              finalUrl = cleanImageUrl(cd.imageUrl);
              break;
            }
            if (cd.status === 'failed') { const errMsg = cd.error || 'Generation failed'; setGenError(errMsg); setPoseErrors(prev => ({ ...prev, [poseId]: errMsg })); break; }
          }
          await new Promise((r) => setTimeout(r, 2500));
        }
      }

      if (finalUrl) {
        finalUrl = cleanImageUrl(finalUrl);

        // Append as a new image entry so previous / regenerated images are preserved
        const { generatedImages: nextImages } = appendGeneratedImageEntry(
          generatedImagesRef.current,
          poseId,
          finalUrl,
          { prompt, poseName: pose.name }
        );
        generatedImagesRef.current = nextImages;
        setGeneratedImages(nextImages);
        setPoseSlideIndex(prev => {
          if (!(poseId in prev)) return prev;
          const next = { ...prev };
          delete next[poseId];
          return next;
        });
        handleSaveOrder(nextImages).catch(console.error);

        setGenStatus(`${pose.name} generated!`);
        setTimeout(() => setGenStatus(null), 3000);
      } else if (!genError) {
        const errMsg = data?.error || 'Generation is still processing.';
        setGenError(errMsg);
        setPoseErrors(prev => ({ ...prev, [poseId]: errMsg }));
      }
    } catch (err: any) {
      const errMsg = err?.message || 'Network error occurred';
      setGenError(errMsg);
      setPoseErrors(prev => ({ ...prev, [poseId]: errMsg }));
    } finally {
      setGeneratingPose(null);
      setGeneratingPoseIds(prev => {
        const n = new Set(prev);
        n.delete(poseId);
        return n;
      });
    }
  };

  // Generate all poses (Full Concurrent Parallel Execution)
  const handleGenerateAll = async () => {
    if (!template?.poses?.length) return;
    setIsGeneratingAll(true);
    setGenError(null);
    try {
      setGenStatus('Verifying Cloudflare R2 permanent storage before generating...');
      const health = await checkStorageHealth(true);
      if (!health.ok) {
        const missingMsg = health.missingEnvVars?.length
          ? ` Missing server env: ${health.missingEnvVars.join(', ')}.`
          : '';
        throw new Error(
          `${health.error || 'Cloudflare R2 storage upload check failed.'}${missingMsg} Generation blocked so images are not saved with expiring temporary links.`
        );
      }

      setGenStatus('⚡ Preparing and optimizing fabric images...');
      const { compressedUploaded: cachedCompressedUploaded, compressedFabric: cachedCompressedFabric } = await prepareGenerationImages();

      const totalPoses = template.poses.length;
      setGenStatus(`⚡ Launching all ${totalPoses} poses concurrently...`);

      // Mark all poses as generating immediately so UI shows active loading overlays on all cards concurrently
      setGeneratingPoseIds(new Set(template.poses.map(p => p.id)));

      // Dispatch all poses concurrently to Kie.ai at once
      const promises = template.poses.map((pose) =>
        handleGeneratePose(pose.id, cachedCompressedUploaded, cachedCompressedFabric, undefined, true).catch(poseErr => {
          console.warn(`[Concurrent Batch] Pose ${pose.name} error:`, poseErr);
        })
      );

      await Promise.allSettled(promises);

      setGenStatus(`All ${totalPoses} photoshoot poses finished!`);
      setTimeout(() => setGenStatus(null), 4000);
    } catch (e: any) {
      setGenError(e.message || 'Concurrent generation failed');
    } finally {
      setIsGeneratingAll(false);
      setGeneratingPose(null);
      setGeneratingPoseIds(new Set());
    }
  };

  // Generate selected poses (Full Concurrent Parallel Execution)
  const handleGenerateSelected = async () => {
    if (selectedPoses.size === 0 || !template?.poses?.length) return;
    setIsGeneratingSelected(true);
    setGenError(null);
    try {
      setGenStatus('Verifying Cloudflare R2 permanent storage before generating...');
      const health = await checkStorageHealth(true);
      if (!health.ok) {
        const missingMsg = health.missingEnvVars?.length
          ? ` Missing server env: ${health.missingEnvVars.join(', ')}.`
          : '';
        throw new Error(
          `${health.error || 'Cloudflare R2 storage upload check failed.'}${missingMsg} Generation blocked so images are not saved with expiring temporary links.`
        );
      }

      setGenStatus('⚡ Preparing and optimizing fabric images...');
      const { compressedUploaded: cachedCompressedUploaded, compressedFabric: cachedCompressedFabric } = await prepareGenerationImages();

      const posesToGenerate = template.poses.filter(p => selectedPoses.has(p.id));
      const totalSelected = posesToGenerate.length;
      setGenStatus(`⚡ Launching ${totalSelected} selected poses concurrently...`);

      // Mark all selected poses as generating immediately
      setGeneratingPoseIds(new Set(posesToGenerate.map(p => p.id)));

      // Dispatch all selected poses concurrently in parallel with 350ms staggering
      const promises = posesToGenerate.map((pose) =>
        handleGeneratePose(pose.id, cachedCompressedUploaded, cachedCompressedFabric, undefined, true).catch(poseErr => {
          console.warn(`[Concurrent Selected Batch] Pose ${pose.name} error:`, poseErr);
        })
      );

      await Promise.allSettled(promises);

      setGenStatus(`Selected poses finished!`);
      setTimeout(() => setGenStatus(null), 4000);
    } catch (e: any) {
      setGenError(e.message || 'Selected generation failed');
    } finally {
      setIsGeneratingSelected(false);
      setGeneratingPose(null);
      setGeneratingPoseIds(new Set());
    }
  };

  // Save order (serialized to prevent duplicate order creation during concurrent pose batches)
  const handleSaveOrder = async (
    overrideImages?: Record<string, GeneratedImageEntry>,
    replaceGeneratedImages: boolean = false
  ) => {
    if (!session?.user || !template) return;
    const userId = (session.user as any).id;

    const runSave = async () => {
      const res = await fetch('/api/customer/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: orderIdRef.current,
          productId: productId || undefined,
          userId,
          templateId: template.id,
          productName,
          stockCode,
          description,
          uploadedImages,
          icp,
          occasion,
          fabricType,
          sareeDesignType,
          borderStyle: borderStyle || undefined,
          tasselStyle: tasselStyle || undefined,
          blouseStyle: blouseStyle || undefined,
          selectedModelId,
          selectedBackground,
          selectedOptions,
          aspectRatio: selectedAspectRatio,
          generatedImages: overrideImages || generatedImagesRef.current,
          replaceGeneratedImages,
          status: 'completed',
        }),
      });

      const data = await res.json();
      if (data.order?.id) {
        orderIdRef.current = data.order.id;
        setOrderId(data.order.id);
      }

      if (productId && promptSuggestions) {
        fetch(`/api/admin/products/${productId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            customFields: {
              ...(product?.customFields || {}),
              promptSuggestions,
            },
          }),
        }).catch(err => console.warn('Sync customFields failed:', err));
      }
    };

    const nextQueued = saveOrderQueueRef.current.then(runSave, runSave);
    saveOrderQueueRef.current = nextQueued;
    return nextQueued;
  };

  const handleDeleteGeneratedImage = async (entryKey: string) => {
    const remainingEntries = Object.entries(generatedImagesRef.current)
      .filter(([k]) => k !== entryKey)
      .sort(([, a], [, b]) => (a?.order ?? 0) - (b?.order ?? 0))
      .map(([k, v], idx) => [k, { ...v, order: idx }]);
    const reindexed = Object.fromEntries(remainingEntries) as Record<string, GeneratedImageEntry>;

    generatedImagesRef.current = reindexed;
    setGeneratedImages(reindexed);

    if (productId) {
      fetch(`/api/admin/products/${productId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          generatedImages: Object.keys(reindexed).length > 0 ? reindexed : null,
        }),
      }).catch(err => console.warn('Failed to delete generated image from product:', err));
    }

    if (orderIdRef.current) {
      handleSaveOrder(reindexed, true).catch(console.warn);
    }
  };

  // Download image
  const handleDownload = async (url: string, filename: string) => {
    try {
      const res = await fetch(url);
      const blob = await res.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = filename;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  };

  // Export all generated images to both Cloudflare R2 and Google Photos in an album titled as Code1
  const handleExportToGooglePhotos = async () => {
    const validImages = allGeneratedList.map((item, idx) => {
      const safePose = item.poseName.toLowerCase().replace(/[^a-z0-9]+/g, '_') || `pose_${idx + 1}`;
      const vSuffix = item.totalInGroup > 1 ? `_v${item.versionNumber}` : '';
      return {
        imageUrl: item.url,
        filename: `${stockCode || productName || 'product'}_${safePose}${vSuffix}.jpg`,
        description: `${productName} (${stockCode}) - ${item.poseName}${item.totalInGroup > 1 ? ` (v${item.versionNumber})` : ''}`,
      };
    });

    if (validImages.length === 0) {
      alert('No generated images available to export.');
      return;
    }

    // Product album name: strictly code1 (or stockCode / productName as fallback)
    const albumTitle = product?.code1 || stockCode || productName || 'Product';

    setExportingGooglePhotos(true);
    setGooglePhotosError(null);
    setGooglePhotosSuccess(null);

    try {
      // Check for cached GIS token in sessionStorage if session token isn't present
      let clientToken: string | undefined = undefined;
      if (typeof window !== 'undefined') {
        const cached = sessionStorage.getItem('gphotos_token');
        const exp = sessionStorage.getItem('gphotos_token_exp');
        if (cached && exp && Date.now() < Number(exp)) {
          clientToken = cached;
        }
      }

      const res = await fetch('/api/google/photos/export-album', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: clientToken,
          albumTitle,
          productId: productId || undefined,
          images: validImages,
        }),
      });

      const data = await res.json();

      if (!res.ok) {
        if (data.needsAuth) {
          throw new Error('Google Photos access is required. Please re-authenticate with Google or check your permissions.');
        }
        throw new Error(data.error || 'Failed to export to Google Photos');
      }

      setGooglePhotosSuccess({
        albumTitle: data.albumTitle || albumTitle,
        albumUrl: data.albumUrl,
        photosUploaded: data.photosUploaded || validImages.length,
      });
    } catch (err: any) {
      console.error('Google Photos export failed:', err);
      setGooglePhotosError(err?.message || 'Failed to export to Google Photos');
    } finally {
      setExportingGooglePhotos(false);
    }
  };

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center py-40">
        <div className="w-10 h-10 border-3 border-accent border-t-transparent rounded-full animate-spin mb-4" />
        <p className="text-sm font-medium text-charcoal-muted">Loading photoshoot wizard...</p>
      </div>
    );
  }

  if (!template) {
    return (
      <div className="flex flex-col items-center justify-center py-40 gap-4">
        <AlertCircle className="w-10 h-10 text-red-500" />
        <p className="text-sm font-medium text-charcoal">Failed to load template data</p>
        <p className="text-xs text-charcoal-muted">Please check your connection and try again.</p>
        <Button onClick={() => fetchData()} variant="primary">Retry</Button>
      </div>
    );
  }

  return (
    <div className="max-w-4xl mx-auto px-6 py-12 animate-fade-in">
      {/* Template Header */}
      <div className="text-center mb-8">
        <span className="inline-block px-3 py-1 rounded-full bg-accent-bg text-accent text-xs font-semibold uppercase tracking-wider mb-2">
          {template.name}
        </span>
        <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-charcoal">
          {template.tagline || `Create your ${template.name} photoshoot`}
        </h1>
      </div>

      {/* Step Indicator */}
      <div className="mb-10 max-w-xl mx-auto">
        <StepIndicator steps={steps} currentStep={currentStep} />
      </div>

      {/* ──── STEP: DETAILS & PHOTOS ──── */}
      {currentContent === 'details' && (
        <div className="space-y-8 animate-slide-in">
          {validationError && (
            <div className="p-4 rounded-xl bg-red-50 border border-red-200 flex items-start gap-3 shadow-sm animate-fade-in">
              <AlertCircle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
              <div>
                <p className="text-sm font-bold text-red-800">Action Required</p>
                <p className="text-xs text-red-700 mt-1">{validationError}</p>
              </div>
            </div>
          )}
          <Card className="p-8 space-y-6">
            <h2 className="font-display text-lg font-bold text-charcoal border-b border-cream-border/60 pb-3">
              1. Garment Details
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
              <Input label="Product Name" value={productName} onChange={e => { setProductName(e.target.value); setValidationError(null); }} placeholder="e.g. Royal Emerald Kanchipuram" required />
              <Input label="Code1 (optional)" value={stockCode} onChange={e => setStockCode(e.target.value)} placeholder="e.g. saree-03-red" />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
              <div>
                <label className="block text-xs font-semibold text-charcoal tracking-wide uppercase mb-1.5">Occasion (Background rules apply)</label>
                <select value={occasion} onChange={e => setOccasion(e.target.value)} className="w-full px-4 py-3 rounded-xl border border-cream-border bg-white text-sm text-charcoal focus:outline-none focus:border-accent">
                  <option value="">Blank (Use Fabric rules)</option>
                  <option value="Onam / festival">Onam / festival</option>
                  <option value="Kitty party">Kitty party</option>
                  <option value="Parent-teacher meet">Parent-teacher meet</option>
                  <option value="Small get-together">Small get-together</option>
                  <option value="Workday">Workday</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-charcoal tracking-wide uppercase mb-1.5">Fabric (If occasion is blank)</label>
                <select value={fabricType} onChange={e => setFabricType(e.target.value)} className="w-full px-4 py-3 rounded-xl border border-cream-border bg-white text-sm text-charcoal focus:outline-none focus:border-accent">
                  <option value="">Select Fabric...</option>
                  <option value="Linen / light cotton">Linen / light cotton</option>
                  <option value="Everyday cotton / ajrakh / print">Everyday cotton / ajrakh / print</option>
                  <option value="Tussar / silk / premium">Tussar / silk / premium</option>
                  <option value="Kurti set (any)">Kurti set (any)</option>
                </select>
              </div>
              {/* Saree Layout Mode & Border Selection */}
              {template.slug?.toLowerCase().includes('saree') && (
                <div className="sm:col-span-2 grid grid-cols-1 sm:grid-cols-3 gap-5 p-4 rounded-2xl bg-amber-500/5 border border-amber-500/20">
                  <div>
                    <label className="block text-xs font-semibold text-charcoal tracking-wide uppercase mb-1.5 flex items-center gap-1.5">
                      <span>Saree Layout Mode</span>
                      <span className="text-[10px] text-accent font-normal">(Body Style)</span>
                    </label>
                    <select
                      value={sareeDesignType}
                      onChange={e => {
                        const val = e.target.value;
                        setSareeDesignType(val);
                        if (val === 'dual_tier_pleats') {
                          setBorderStyle('different_borders');
                        } else if (borderStyle === 'different_borders' && val !== 'dual_tier_pleats') {
                          setBorderStyle('symmetric');
                        }
                        if (val !== 'delicate_buttis') {
                          setSwatchAnalysis(null);
                        }
                      }}
                      className="w-full px-4 py-3 rounded-xl border border-cream-border bg-white text-sm text-charcoal focus:outline-none focus:border-accent"
                    >
                      <option value="">Default (Symmetric)</option>
                      <option value="delicate_buttis">🌸 Delicate Buttis & Embroidered Flowers</option>
                      <option value="dual_tier_pleats">🏛️ Complex Saree</option>
                    </select>
                    <p className="text-[10px] text-charcoal-muted mt-1">
                      {sareeDesignType === 'delicate_buttis'
                        ? '🌸 Delicate Buttis: Unlocks a dedicated "Micro-Motif Close-Up" slot below for exact petals and stitches.'
                        : sareeDesignType === 'dual_tier_pleats'
                        ? '🏛️ Complex Saree: Unlocks dedicated "Lower Skirt Art" and "Border Ribbon" slots below (defaults to different borders).' 
                        : 'Default repeating motifs across the saree body and pleats.'}
                    </p>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-charcoal tracking-wide uppercase mb-1.5 flex items-center gap-1.5">
                      <span>Border Selection</span>
                      <span className="text-[10px] text-accent font-normal">(Edge Draping)</span>
                    </label>
                    <select
                      value={borderStyle || (sareeDesignType === 'dual_tier_pleats' ? 'different_borders' : 'symmetric')}
                      onChange={e => setBorderStyle(e.target.value)}
                      className="w-full px-4 py-3 rounded-xl border border-cream-border bg-white text-sm text-charcoal focus:outline-none focus:border-accent"
                    >
                      <option value="symmetric">📍 Symmetric Borders (Default — Both Borders Identical)</option>
                      <option value="different_borders">🎭 Different Borders (Top & Bottom Border Different)</option>
                      <option value="lower_border_only">📍 Single Border (Bottom Only — Zero Top Border / Clean Chest)</option>
                      <option value="lower_border_borderless">📍 Single Border (Bottom Only — 100% Borderless Self-Fabric)</option>
                    </select>
                    <p className="text-[10px] text-charcoal-muted mt-1">
                      {(borderStyle === 'different_borders' || (!borderStyle && sareeDesignType === 'dual_tier_pleats'))
                        ? '🎭 Different Borders: Upper chest border and lower hem have distinct designs (unlocks dedicated border slot).' 
                        : (borderStyle === 'lower_border_only' || borderStyle === 'lower_border_borderless')
                        ? '📍 Single Border Bottom: Saree has border along bottom hem & outer pallu drape. Chest wrap is 100% borderless self-fabric with zero chest border.'
                        : '📍 Symmetric: Upper chest border and lower hem will be identical clones.'}
                    </p>
                  </div>


                </div>
              )}

              </div>
            <Textarea label="Garment Description & Fabric Details" value={description} onChange={e => setDescription(e.target.value)} placeholder="Describe the weave, borders, zari work, and drape..." rows={3} />
          </Card>

          {/* Image Upload Slots & Positioning Guide */}
          <Card className="p-6 sm:p-8 space-y-6">
            <div>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h2 className="font-display text-lg font-bold text-charcoal flex items-center gap-2">
                    <span>2. Upload Garment Photos & Fabric Swatches</span>
                    <Badge variant="accent">Accuracy First</Badge>
                  </h2>
                  <p className="text-xs text-charcoal-muted mt-1">
                    Upload crisp photos for each section. Rotate sideways photos with 🔄 so borders and motifs are upright for the AI photoshoot.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowGuidelinesModal(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-900 font-bold text-xs transition-colors cursor-pointer self-start sm:self-auto shadow-xs"
                >
                  <Info className="w-3.5 h-3.5 text-amber-700" />
                  <span>📸 Swatch Upload Guidelines (Good vs Bad)</span>
                </button>
              </div>

              {/* Dynamic Visual Example Reference Photos Banner */}
              {activeImageSlots.some(s => s.sampleImageUrl) && (
                <div className="mt-4 p-4 sm:p-5 rounded-2xl bg-amber-500/10 border border-amber-500/25 text-charcoal space-y-3 shadow-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-bold text-amber-900 uppercase tracking-wider">
                      <Sparkles className="w-4 h-4 text-amber-600 shrink-0" />
                      <span>💡 {template.name} Reference Swatch Examples:</span>
                    </div>
                    <span className="text-[11px] font-semibold text-amber-800 bg-amber-100/90 px-2.5 py-0.5 rounded-full border border-amber-300/40">
                      Real Photo Guide
                    </span>
                  </div>

                  <p className="text-xs text-charcoal-muted leading-relaxed">
                    Upload crisp photos for each section below. Click any sample below to inspect the ideal framing:
                  </p>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                    {activeImageSlots.filter(s => s.sampleImageUrl).map((slot, idx) => (
                      <div
                        key={slot.id}
                        onClick={() => setZoomModal({ slotId: `sample_${slot.id}`, title: `Example: ${slot.name}`, url: slot.sampleImageUrl!, zoom: 1 })}
                        className="group relative rounded-xl overflow-hidden border border-amber-500/30 bg-white shadow-xs cursor-zoom-in hover:border-amber-600 transition-all hover:shadow-md"
                      >
                        <div className="aspect-[3/4] w-full overflow-hidden bg-cream">
                          <img src={slot.sampleImageUrl!} alt={`Sample for ${slot.name}`} className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300" />
                        </div>
                        <div className="p-2.5 bg-white/95 border-t border-amber-500/20">
                          <div className="flex items-center gap-1.5">
                            <span className="w-4 h-4 rounded-full bg-amber-600 text-white text-[10px] font-bold flex items-center justify-center">{idx + 1}</span>
                            <p className="text-[11px] font-bold text-charcoal truncate">{slot.name}</p>
                          </div>
                          <p className="text-[10px] text-charcoal-muted mt-0.5 leading-tight line-clamp-1">{slot.description}</p>
                        </div>
                        <div className="absolute top-2 right-2 px-2 py-0.5 rounded-md bg-black/60 backdrop-blur-sm text-white text-[10px] font-medium flex items-center gap-1">
                          <Eye className="w-3 h-3 text-amber-300" /> View
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="mt-4 p-4 sm:p-5 rounded-2xl bg-amber-500/10 border border-amber-500/25 text-charcoal space-y-3 shadow-xs">
                <div className="pt-1 flex flex-wrap items-center justify-between gap-2 text-[11px] text-amber-950">
                  <div className="flex items-center gap-1.5">
                    <Info className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                    <span>Upload each section below. Keep borders upright or click <strong>Rotate 90° ↷</strong>.</span>
                  </div>
                  {activeImageSlots.some(s => s.sampleImageUrl) && (
                    <button
                      type="button"
                      onClick={() => {
                        if (template?.imageSlots) {
                          const newUploaded: Record<string, string> = { ...uploadedImages };
                          activeImageSlots.forEach(s => {
                            if (s.sampleImageUrl) {
                              newUploaded[s.id] = s.sampleImageUrl;
                            }
                          });
                          setUploadedImages(newUploaded);
                          setRotationToast('✨ Loaded sample reference images into all upload slots!');
                          setTimeout(() => setRotationToast(null), 3500);
                        }
                      }}
                      className="text-amber-800 hover:text-amber-950 font-bold underline cursor-pointer text-[11px]"
                    >
                      ⚡ Use these samples for test generation
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Manual AI Swatch Scan Banner for Delicate Buttis */}
            {sareeDesignType === 'delicate_buttis' && (
              <div className={`p-4 rounded-2xl border flex flex-wrap items-center justify-between gap-3 shadow-2xs transition-all ${
                scanError
                  ? 'bg-rose-50/80 border-rose-300'
                  : swatchAnalysis
                  ? 'bg-emerald-50/50 border-emerald-300'
                  : 'bg-gradient-to-r from-amber-50 via-white to-amber-50 border-amber-300'
              }`}>
                <div className="flex items-center gap-3">
                  <div className={`w-9 h-9 rounded-xl flex items-center justify-center font-bold text-base shadow-2xs ${
                    scanError
                      ? 'bg-rose-500/10 text-rose-700'
                      : swatchAnalysis
                      ? 'bg-emerald-500/10 text-emerald-700'
                      : 'bg-amber-500/10 text-amber-700'
                  }`}>
                    {scanError ? '⚠️' : '🌸'}
                  </div>
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <h4 className="text-xs font-bold text-charcoal uppercase tracking-wider">
                        Delicate Buttis Mode
                      </h4>
                      {analyzingSwatch ? (
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-blue-100 text-blue-800 border border-blue-300 flex items-center gap-1">
                          <Loader2 className="w-3 h-3 animate-spin text-blue-600" />
                          Scanning with {visionProvider === 'kie' ? 'Kie.ai' : 'Google Gemini'}...
                        </span>
                      ) : swatchAnalysis ? (
                        <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border flex items-center gap-1 ${
                          swatchAnalysis?.vision?.modelUsed?.includes('Fallback')
                            ? 'bg-amber-100 text-amber-800 border-amber-300'
                            : 'bg-emerald-100 text-emerald-800 border-emerald-300'
                        }`}>
                          <Check className="w-3 h-3 text-emerald-600" />
                          {swatchAnalysis?.vision?.modelUsed || 'Motifs Analyzed'}
                        </span>
                      ) : scanError ? (
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 border border-rose-300 flex items-center gap-1">
                          <AlertCircle className="w-3 h-3 text-rose-600" />
                          Scan Failed ({scanError.message})
                        </span>
                      ) : (
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-300">
                          Ready to Scan
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-charcoal-muted mt-0.5">
                      {analyzingSwatch
                        ? `Sending image to ${visionProvider === 'kie' ? 'Kie.ai (gemini-3-6-flash)' : 'Google Gemini (gemini-3.6-flash)'}...`
                        : scanError
                        ? `Scan failed with ${scanError.provider === 'google' ? 'Google Gemini' : 'Kie.ai'}. Click "View Error" to inspect or "Retry Scan".`
                        : swatchAnalysis
                        ? `Analyzed via ${swatchAnalysis.vision?.modelUsed || 'AI Vision'}. Pattern: ${swatchAnalysis.vision?.pattern_type || 'Motifs'}, ${swatchAnalysis.vision?.distinctMotifs?.length || 1} distinct motif(s) locked.`
                        : 'Upload your saree swatch below, select your AI engine, then click "Scan Motifs" to extract butti anatomy and spacing.'}
                    </p>
                  </div>
                </div>

                {/* Right controls: Engine selector + Action buttons */}
                <div className="flex items-center gap-2 flex-wrap">
                  {/* Engine Selector */}
                  <div className="flex items-center gap-1 bg-white p-1 rounded-xl border border-cream-border shadow-2xs">
                    <span className="text-[10px] font-bold text-charcoal-muted px-1.5 uppercase">Engine:</span>
                    <button
                      type="button"
                      disabled={analyzingSwatch}
                      onClick={() => setVisionProvider('kie')}
                      className={`px-2 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                        visionProvider === 'kie'
                          ? 'bg-accent text-white shadow-2xs'
                          : 'text-charcoal hover:bg-cream'
                      }`}
                      title="Kie.ai gemini-3-6-flash"
                    >
                      Kie.ai
                    </button>
                    <button
                      type="button"
                      disabled={analyzingSwatch}
                      onClick={() => setVisionProvider('google')}
                      className={`px-2 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                        visionProvider === 'google'
                          ? 'bg-accent text-white shadow-2xs'
                          : 'text-charcoal hover:bg-cream'
                      }`}
                      title="Google gemini-3.6-flash Vision"
                    >
                      Google Gemini
                    </button>
                  </div>

                  {/* View Output Button */}
                  {swatchAnalysis && (
                    <button
                      type="button"
                      onClick={() => setShowAnalysisModal(true)}
                      className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white border border-emerald-300 text-emerald-800 hover:bg-emerald-50 font-bold transition-all shadow-xs cursor-pointer text-xs"
                      title="View Extracted Motifs & Vision Output"
                    >
                      <Eye className="w-3.5 h-3.5 text-emerald-600" />
                      <span>View Output</span>
                    </button>
                  )}

                  {/* View Error Button */}
                  {scanError && (
                    <button
                      type="button"
                      onClick={() => setShowAnalysisModal(true)}
                      className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white border border-rose-300 text-rose-800 hover:bg-rose-50 font-bold transition-all shadow-xs cursor-pointer text-xs"
                      title="Inspect server error details"
                    >
                      <AlertCircle className="w-3.5 h-3.5 text-rose-600" />
                      <span>View Error</span>
                    </button>
                  )}

                  {/* Main Scan / Re-scan Button */}
                  <button
                    type="button"
                    disabled={analyzingSwatch || (!uploadedImages['macro_motif'] && !uploadedImages['motif'] && !uploadedImages['body'] && !uploadedImages['garment'])}
                    onClick={() => handleRescanMacroMotif()}
                    className={`flex items-center gap-1.5 px-4 py-2 rounded-xl text-white font-bold transition-all shadow-xs cursor-pointer disabled:opacity-50 text-xs ${
                      scanError
                        ? 'bg-rose-600 hover:bg-rose-700'
                        : swatchAnalysis
                        ? 'bg-emerald-600 hover:bg-emerald-700'
                        : 'bg-amber-500 hover:bg-amber-600'
                    }`}
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${analyzingSwatch ? 'animate-spin' : ''}`} />
                    <span>
                      {analyzingSwatch
                        ? `Scanning with ${visionProvider === 'kie' ? 'Kie.ai' : 'Gemini'}...`
                        : scanError
                        ? 'Retry Scan'
                        : swatchAnalysis
                        ? 'Re-scan Motifs'
                        : `🔍 Scan Motifs (${visionProvider === 'kie' ? 'Kie.ai' : 'Gemini'})`}
                    </span>
                  </button>
                </div>
              </div>
            )}

            {/* Individual Detailed Image Drop Slots */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
              {activeImageSlots.map(slot => {
                const isUploaded = !!uploadedImages[slot.id];
                const otherSlots = activeImageSlots.filter(s => s.id !== slot.id);

                return (
                  <div key={slot.id} className="space-y-2 flex flex-col">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-charcoal uppercase tracking-wider">{slot.name}</span>
                      {slot.isRequired ? (
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-accent-bg text-accent">Required</span>
                      ) : (
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-cream text-charcoal-muted">Optional</span>
                      )}
                    </div>
                    {slot.description && (
                      <p className="text-[11px] text-charcoal-muted leading-tight">{slot.description}</p>
                    )}


                        <div
                          onClick={(e) => {
                            if (!isUploaded) {
                              e.preventDefault();
                              fileInputRefs.current[slot.id]?.click();
                            }
                          }}
                          onDragOver={(e) => handleDragOver(slot.id, e)}
                          onDragEnter={(e) => handleDragOver(slot.id, e)}
                          onDragLeave={(e) => handleDragLeave(slot.id, e)}
                          onDrop={(e) => handleDrop(slot.id, e)}
                          className={`
                            relative aspect-square rounded-2xl border-2 border-dashed flex flex-col items-center justify-center overflow-hidden transition-all group shadow-xs
                            ${isUploaded ? 'border-cream-border bg-white' : 'cursor-pointer hover:border-accent hover:bg-cream'}
                            ${dragActiveSlot === slot.id ? 'border-accent bg-accent-bg scale-[1.02] ring-4 ring-accent/20' : 'bg-cream-light'}
                          `}
                        >
                      {isUploaded ? (
                        <>
                          {/* Image preview with click to zoom */}
                          <img
                            src={uploadedImages[slot.id]}
                            alt={slot.name}
                            onClick={() => setZoomModal({ slotId: slot.id, title: slot.name, url: uploadedImages[slot.id], zoom: 1 })}
                            className="w-full h-full object-cover cursor-zoom-in group-hover:scale-105 transition-transform duration-300"
                          />

                          {/* Hover action overlay bar */}
                          <div className="absolute inset-0 bg-charcoal/60 opacity-0 group-hover:opacity-100 transition-opacity flex flex-col justify-between p-3 pointer-events-none">
                            {/* Top row: View Full + Re-scan + Remove */}
                            <div className="flex items-center justify-between pointer-events-auto">
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setZoomModal({ slotId: slot.id, title: slot.name, url: uploadedImages[slot.id], zoom: 1 });
                                  }}
                                  className="flex items-center gap-1 px-2.5 py-1 rounded-xl bg-white/90 text-charcoal text-xs font-bold shadow-md hover:bg-white transition-colors cursor-pointer"
                                  title="View in Full Screen"
                                >
                                  <Eye className="w-3.5 h-3.5 text-accent" />
                                  <span>Full View</span>
                                </button>
                                {slot.id === 'pallu' && (
                                  <div className="flex items-center gap-1 px-2.5 py-1 rounded-xl bg-black/70 backdrop-blur-sm text-white text-xs font-bold shadow-md">
                                    {analyzingPallu ? (
                                      <span className="flex items-center gap-1 text-amber-300">
                                        <RefreshCw className="w-3.5 h-3.5 animate-spin" /> Hem scan...
                                      </span>
                                    ) : (
                                      <span>
                                        {((swatchAnalysis as any)?.has_tassels ?? (swatchAnalysis?.vision as any)?.has_tassels ?? palluAnalysis?.has_tassels)
                                          ? '🪡 Tassels detected'
                                          : '✨ Clean flat hem'}
                                      </span>
                                    )}
                                  </div>
                                )}
                                {(slot.id === 'macro_motif' || slot.id === 'motif' || (!uploadedImages['macro_motif'] && (slot.id === 'body' || slot.id === 'garment'))) && sareeDesignType === 'delicate_buttis' && (
                                  <>
                                    {swatchAnalysis && (
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          setShowAnalysisModal(true);
                                        }}
                                        className="flex items-center gap-1 px-2.5 py-1 rounded-xl bg-white text-emerald-800 text-xs font-bold shadow-md hover:bg-emerald-50 transition-colors cursor-pointer border border-emerald-200"
                                        title="View Swatch Analysis Output"
                                      >
                                        <Eye className="w-3.5 h-3.5 text-emerald-600" />
                                        <span>Output</span>
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      disabled={analyzingSwatch}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        handleRescanMacroMotif();
                                      }}
                                      className={`flex items-center gap-1 px-2.5 py-1 rounded-xl text-white text-xs font-bold shadow-md transition-colors cursor-pointer disabled:opacity-50 ${
                                        swatchAnalysis
                                          ? 'bg-emerald-600 hover:bg-emerald-700'
                                          : scanError
                                          ? 'bg-rose-600 hover:bg-rose-700'
                                          : 'bg-amber-500 hover:bg-amber-600'
                                      }`}
                                      title={swatchAnalysis ? `Re-scan with ${visionProvider === 'kie' ? 'Kie.ai' : 'Gemini'}` : scanError ? 'Retry Scan' : `Scan with ${visionProvider === 'kie' ? 'Kie.ai' : 'Gemini'}`}
                                    >
                                      <RefreshCw className={`w-3.5 h-3.5 ${analyzingSwatch ? 'animate-spin' : ''}`} />
                                      <span>
                                        {analyzingSwatch
                                          ? 'Scanning...'
                                          : swatchAnalysis
                                          ? '✓ Analyzed'
                                          : scanError
                                          ? '⚠️ Retry'
                                          : '🔍 Scan'}
                                      </span>
                                    </button>
                                  </>
                                )}
                              </div>

                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setUploadedImages(prev => {
                                  const n = { ...prev };
                                  delete n[slot.id];
                                  if (slot.id === 'macro_motif' || slot.id === 'motif') {
                                    setSwatchAnalysis(null);
                                  }
                                  return n;
                                });
                                }}
                                className="w-7 h-7 rounded-xl bg-white/90 text-charcoal hover:bg-error hover:text-white flex items-center justify-center shadow-md transition-colors cursor-pointer"
                                title="Remove photo"
                              >
                                <X className="w-4 h-4" />
                              </button>
                            </div>

                            {/* Center prompt: Click to expand */}
                            <div
                              onClick={() => setZoomModal({ slotId: slot.id, title: slot.name, url: uploadedImages[slot.id], zoom: 1 })}
                              className="text-center pointer-events-auto cursor-zoom-in"
                            >
                              <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-black/60 backdrop-blur-sm text-white text-[11px] font-semibold">
                                <Maximize2 className="w-3 h-3 text-amber-400" /> Click to inspect & rotate
                              </span>
                            </div>

                            {/* Bottom row: Rotate & Change photo */}
                            <div className="flex items-center justify-between gap-1.5 pointer-events-auto">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  rotateImageSlot(slot.id, -90);
                                }}
                                className="p-1.5 rounded-xl bg-white/90 text-charcoal hover:bg-accent hover:text-white text-xs font-bold shadow-md transition-colors cursor-pointer"
                                title="Rotate 90° Counter-Clockwise"
                              >
                                <RotateCcw className="w-3.5 h-3.5" />
                              </button>

                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setPointCropperModal({ slotId: slot.id, title: slot.name, url: uploadedImages[slot.id] });
                                }}
                                className="flex items-center justify-center gap-1 py-1.5 px-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold shadow-md transition-colors cursor-pointer"
                                title="Precision 4-Point Crop (SareeDrape Style)"
                              >
                                <Crop className="w-3.5 h-3.5" />
                                <span>Crop</span>
                              </button>

                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  rotateImageSlot(slot.id, 90);
                                }}
                                className="flex-1 flex items-center justify-center gap-1 py-1.5 px-2 rounded-xl bg-white/90 text-charcoal hover:bg-accent hover:text-white text-xs font-bold shadow-md transition-colors cursor-pointer"
                                title="Rotate 90° Clockwise"
                              >
                                <RotateCw className="w-3.5 h-3.5" />
                                <span>Rotate 90°</span>
                              </button>

                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  e.preventDefault();
                                  fileInputRefs.current[slot.id]?.click();
                                }}
                                className="p-1.5 rounded-xl bg-white/90 text-charcoal hover:bg-white text-xs font-bold shadow-md transition-colors cursor-pointer"
                                title="Replace Photo"
                              >
                                <Upload className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        </>
                      ) : (
                        <div className="text-center p-6 flex flex-col items-center pointer-events-none">
                          <div className={`
                            w-12 h-12 rounded-xl flex items-center justify-center mb-3 transition-transform shadow-xs
                            ${dragActiveSlot === slot.id ? 'bg-accent text-white scale-110' : 'bg-white border border-cream-border text-charcoal-light group-hover:border-accent group-hover:text-accent'}
                          `}>
                            <ImageIcon className="w-6 h-6" />
                          </div>
                          <p className="text-xs font-semibold text-charcoal">
                            {dragActiveSlot === slot.id ? 'Drop photo here!' : 'Click or drop photo'}
                          </p>
                          <p className="text-[10px] text-charcoal-muted mt-1">JPEG, PNG, WEBP up to 10MB</p>
                        </div>
                      )}

                      <input
                        ref={el => { fileInputRefs.current[slot.id] = el; }}
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(e) => handleImageUpload(slot.id, e)}
                      />
                    </div>

                    {!isUploaded && (
                      <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.preventDefault();
                            handleOpenGooglePicker(slot.id);
                          }}
                          className="flex items-center justify-center gap-1.5 py-2 px-2 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-600 text-xs font-bold transition-colors border border-blue-200 cursor-pointer shadow-xs whitespace-nowrap"
                          title="Select from Google Drive"
                        >
                          <svg viewBox="0 0 48 48" className="w-3.5 h-3.5 shrink-0">
                            <path fill="#FFC107" d="M17 7.5L31 7.5 45 31.5 31 31.5z"></path>
                            <path fill="#1976D2" d="M3.1 31.5L10.1 43.5 38.1 43.5 31.1 31.5z"></path>
                            <path fill="#4CAF50" d="M17 7.5L3.1 31.5 10.1 43.5 24 19.5z"></path>
                          </svg>
                          <span>Drive</span>
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.preventDefault();
                            handleOpenGooglePhotosPicker(slot.id);
                          }}
                          disabled={isPickingPhotos && activePhotosSlotId === slot.id}
                          className="flex items-center justify-center gap-1.5 py-2 px-2 rounded-xl bg-amber-50/70 hover:bg-amber-100/80 text-amber-900 text-xs font-bold transition-colors border border-amber-200 cursor-pointer shadow-xs whitespace-nowrap disabled:opacity-50"
                          title="Select from Google Photos"
                        >
                          {isPickingPhotos && activePhotosSlotId === slot.id ? (
                            <span className="flex items-center gap-1">
                              {photosNeedsClickToOpen ? (
                                <span
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openAuthorizedPhotosWindow();
                                  }}
                                  className="bg-accent text-white px-1.5 py-0.5 rounded text-[10px] font-bold shadow-xs cursor-pointer hover:bg-accent/90"
                                >
                                  👉 Open
                                </span>
                              ) : (
                                <>
                                  <Loader2 className="w-3 h-3 animate-spin shrink-0 text-amber-600" />
                                  <span className="text-[10px] truncate max-w-[65px]">{photosPickingStatus || 'Loading...'}</span>
                                </>
                              )}
                              <span
                                onClick={(e) => {
                                  e.stopPropagation();
                                  cancelPhotosPicking();
                                }}
                                className="text-slate-400 hover:text-rose-600 font-bold px-0.5 cursor-pointer"
                                title="Cancel"
                              >
                                ✕
                              </span>
                            </span>
                          ) : (
                            <>
                              <svg viewBox="0 0 24 24" className="w-3.5 h-3.5 shrink-0">
                                <path fill="#EA4335" d="M12 2a5 5 0 0 0-5 5v5h5a5 5 0 0 0 0-10z" />
                                <path fill="#4285F4" d="M2 12a5 5 0 0 0 5 5h5v-5a5 5 0 0 0-10 0z" />
                                <path fill="#FBBC04" d="M22 12a5 5 0 0 0-5-5h-5v5a5 5 0 0 0 10 0z" />
                                <path fill="#34A853" d="M12 22a5 5 0 0 0 5-5v-5h-5a5 5 0 0 0 0 10z" />
                              </svg>
                              <span>Photos</span>
                            </>
                          )}
                        </button>
                      </div>
                    )}
                    {/* Quick Slot Management Controls (When Uploaded) */}
                    {isUploaded && (
                      <div className="flex items-center justify-between gap-1.5 pt-1 text-xs">
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => rotateImageSlot(slot.id, -90)}
                            className="p-1.5 rounded-lg bg-cream hover:bg-cream-dark/60 text-charcoal font-medium transition-colors cursor-pointer border border-cream-border/60"
                            title="Rotate -90° (Counter-Clockwise)"
                          >
                            <RotateCcw className="w-3 h-3 text-accent" />
                          </button>
                          <button
                            type="button"
                            onClick={() => rotateImageSlot(slot.id, 90)}
                            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-cream hover:bg-cream-dark/60 text-charcoal font-medium transition-colors cursor-pointer border border-cream-border/60"
                            title="Rotate +90° (Clockwise)"
                          >
                            <RotateCw className="w-3 h-3 text-accent" />
                            <span>Rotate 90°</span>
                          </button>

                          {/* Precision Crop button directly under the photo */}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setPointCropperModal({ slotId: slot.id, title: slot.name, url: uploadedImages[slot.id] });
                            }}
                            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-900 font-semibold transition-colors cursor-pointer border border-amber-300 text-xs"
                            title="Precision 4-Point Crop / Zoom In on Buttis"
                          >
                            <Crop className="w-3.5 h-3.5 text-amber-700" />
                            <span>Crop</span>
                          </button>
                        </div>

                        {/* Pallu Hem Finish & Tassels Indicator */}
                        {slot.id === 'pallu' && (
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <div className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-50 text-emerald-800 font-bold border border-emerald-300 text-xs shadow-2xs">
                              {analyzingPallu ? (
                                <span className="flex items-center gap-1 text-amber-700">
                                  <RefreshCw className="w-3.5 h-3.5 animate-spin text-amber-600" />
                                  <span>Scanning hem...</span>
                                </span>
                              ) : (
                                <span className="flex items-center gap-1">
                                  <span>{((swatchAnalysis as any)?.has_tassels ?? (swatchAnalysis?.vision as any)?.has_tassels ?? palluAnalysis?.has_tassels) ? '🪡 Tassels detected' : '✨ Clean flat hem (zero tassels)'}</span>
                                </span>
                              )}
                            </div>
                            <button
                              type="button"
                              disabled={analyzingPallu}
                              onClick={(e) => {
                                e.stopPropagation();
                                if (uploadedImages['pallu']) {
                                  scanPalluHem(uploadedImages['pallu']);
                                }
                              }}
                              className="flex items-center gap-1 px-2 py-1.5 rounded-lg bg-white hover:bg-cream-warm text-charcoal font-semibold border border-cream-border text-xs cursor-pointer shadow-2xs"
                              title="Re-check Pallu hem for tassels"
                            >
                              <RefreshCw className={`w-3 h-3 text-accent ${analyzingPallu ? 'animate-spin' : ''}`} />
                              <span>Re-check</span>
                            </button>
                          </div>
                        )}

                        {/* Dedicated Manual Scan / Re-scan & View Output Buttons directly beneath the photo */}
                        {(slot.id === 'macro_motif' || slot.id === 'motif' || (!uploadedImages['macro_motif'] && (slot.id === 'body' || slot.id === 'garment'))) && sareeDesignType === 'delicate_buttis' && (
                          <div className="flex items-center gap-1.5 flex-wrap">
                            {swatchAnalysis && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setShowAnalysisModal(true);
                                }}
                                className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-800 font-bold transition-all border border-emerald-300 text-xs cursor-pointer shadow-2xs"
                                title="View Extracted Motifs & Analysis Output"
                              >
                                <Eye className="w-3.5 h-3.5 text-emerald-600" />
                                <span>Output</span>
                              </button>
                            )}

                            {scanError && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setShowAnalysisModal(true);
                                }}
                                className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-800 font-bold transition-all border border-rose-300 text-xs cursor-pointer shadow-2xs"
                                title="View Error Details"
                              >
                                <AlertCircle className="w-3.5 h-3.5 text-rose-600" />
                                <span>Error</span>
                              </button>
                            )}

                            <button
                              type="button"
                              disabled={analyzingSwatch}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleRescanMacroMotif();
                              }}
                              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-white font-bold transition-all shadow-xs cursor-pointer disabled:opacity-50 text-xs ${
                                swatchAnalysis
                                  ? 'bg-emerald-600 hover:bg-emerald-700'
                                  : scanError
                                  ? 'bg-rose-600 hover:bg-rose-700'
                                  : 'bg-amber-500 hover:bg-amber-600'
                              }`}
                              title={swatchAnalysis ? `Re-scan with ${visionProvider === 'kie' ? 'Kie.ai' : 'Gemini'}` : scanError ? 'Retry Scan' : `Scan with ${visionProvider === 'kie' ? 'Kie.ai' : 'Gemini'}`}
                            >
                              <RefreshCw className={`w-3.5 h-3.5 ${analyzingSwatch ? 'animate-spin' : ''}`} />
                              <span>
                                {analyzingSwatch
                                  ? 'Scanning...'
                                  : swatchAnalysis
                                  ? '✓ Analyzed (Re-scan)'
                                  : scanError
                                  ? '⚠️ Retry Scan'
                                  : '🔍 Scan Motifs'}
                              </span>
                            </button>
                          </div>
                        )}

                        {otherSlots.length > 0 && (
                          <div className="relative">
                            <button
                              type="button"
                              onClick={() => setSwapDropdownSlot(swapDropdownSlot === slot.id ? null : slot.id)}
                              className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-cream hover:bg-cream-dark/60 text-charcoal font-medium transition-colors cursor-pointer border border-cream-border/60"
                            >
                              <ArrowLeftRight className="w-3 h-3 text-charcoal-muted" />
                              <span>Swap slot</span>
                            </button>

                            {swapDropdownSlot === slot.id && (
                              <div className="absolute right-0 bottom-full mb-1 w-48 bg-white rounded-xl shadow-xl border border-cream-border p-1.5 z-20 animate-fade-in">
                                <p className="text-[10px] font-bold text-charcoal-muted uppercase px-2 py-1">Swap position with:</p>
                                {otherSlots.map(target => (
                                  <button
                                    key={target.id}
                                    type="button"
                                    onClick={() => {
                                      swapSlots(slot.id, target.id);
                                      setSwapDropdownSlot(null);
                                    }}
                                    className="w-full text-left px-2 py-1.5 rounded-lg hover:bg-accent-bg hover:text-accent text-xs font-semibold text-charcoal transition-colors cursor-pointer flex items-center justify-between"
                                  >
                                    <span className="truncate">{target.name}</span>
                                    {uploadedImages[target.id] && (
                                      <span className="w-2 h-2 rounded-full bg-accent ml-1 shrink-0" />
                                    )}
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Swatch Scanning Indicator */}
            {sareeDesignType === 'delicate_buttis' && analyzingSwatch && (
              <div className="mt-6 p-4.5 rounded-2xl bg-gradient-to-r from-amber-100 via-amber-50 to-amber-100 border-2 border-amber-300 flex items-start sm:items-center gap-3.5 shadow-sm animate-pulse">
                <div className="w-10 h-10 rounded-xl bg-amber-500/20 border border-amber-500/30 flex items-center justify-center shrink-0">
                  <Loader2 className="w-5 h-5 text-amber-700 animate-spin" />
                </div>
                <div className="flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h4 className="text-xs font-bold text-amber-950 uppercase tracking-wider">
                      Neural Vision Scanning in Progress...
                    </h4>
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-200 text-amber-900 border border-amber-300">
                      Step Navigation Paused
                    </span>
                  </div>
                  <p className="text-xs font-semibold text-amber-900 mt-1">
                    {visionProgress || 'Analyzing Micro-Motif with Gemini Vision...'}
                  </p>
                  <p className="text-[11px] text-amber-700 mt-0.5 leading-relaxed">
                    Gemini Vision is analyzing morphological butti structure, calculating physical scale, and locking in spatial negative spacing. Please wait before advancing to the next step.
                  </p>
                </div>
              </div>
            )}


          </Card>
        </div>
      )}

      {/* ──── STEP: BACKGROUND SELECTION ──── */}
      {currentContent === 'background' && (
        <div className="space-y-6 animate-slide-in">
          <Card className="p-8">
            <h2 className="font-display text-lg font-bold text-charcoal mb-2">Choose Photoshoot Background</h2>
            <p className="text-xs text-charcoal-muted mb-2">Based on your occasion and fabric, we recommend these two tailored settings. Pick the one that fits your vibe best.</p>
            <div className="mb-6 p-3 bg-amber-50 rounded-xl border border-amber-200 text-amber-800 text-xs flex items-start gap-2">
              <Info className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
              <p><strong>Note:</strong> The images below represent the <em>vibe</em> and setting. The AI will generate a unique background tailored to the model and pose, so the final background may vary slightly from what you see here.</p>
            </div>
            
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 max-w-3xl mx-auto">
              {[
                { id: 'Mirror or courtyard, warm light', vibe: 'Rooted, festive', imageUrl: '/backgrounds/bg_courtyard_festival.jpg' },
                { id: "Café / friend's living room", vibe: 'Noticed', imageUrl: '/backgrounds/bg_cafe_new.jpg' },
                { id: 'Home entrance w/ bag or car-side', vibe: 'Capable (ICP2 scene)', imageUrl: '/backgrounds/bg_car_side_new.jpg' },
                { id: 'Living room / dining', vibe: 'Unhurried', imageUrl: '/backgrounds/bg_dining_new.jpg' },
                { id: 'Balcony / terrace (open shade)', vibe: 'Airy, breathable -> light-filled', imageUrl: '/backgrounds/bg_balcony_new.jpg' },
                { id: 'Home doorway / living room', vibe: 'Everyday -> her home, daylight', imageUrl: '/backgrounds/bg_indian_home_festive.jpg' },
                { id: 'Mirror / dressing corner (warm light)', vibe: 'Rich -> getting-ready ritual, premium', imageUrl: '/backgrounds/bg_dressing_new.jpg' },
                { id: 'Office / car-side / home entrance', vibe: 'ICP2, on-the-go', imageUrl: '/backgrounds/bg_office_new.png' },
              ].filter(bg => getSuggestedBackgrounds(occasion, fabricType).includes(bg.id)).map(bg => (
                  <div
                    key={bg.id}
                    onClick={() => setSelectedBackground(bg.id)}
                    className={`
                      rounded-2xl border overflow-hidden cursor-pointer transition-all duration-200 group relative flex flex-col
                      ${selectedBackground === bg.id
                        ? 'border-accent bg-accent-bg ring-2 ring-accent/30 shadow-md scale-[1.02]'
                        : 'border-cream-border bg-white hover:border-accent/40 hover:shadow-sm'}
                    `}
                  >
                    <div className="h-48 w-full relative overflow-hidden bg-cream-dark">
                      <img src={bg.imageUrl} alt={bg.vibe} className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500" />
                      <div className="absolute inset-0 bg-gradient-to-t from-charcoal/80 to-transparent pointer-events-none" />
                      {selectedBackground === bg.id && (
                        <div className="absolute top-3 left-3 w-8 h-8 rounded-full bg-accent flex items-center justify-center shadow-md">
                          <Check className="w-5 h-5 text-white" strokeWidth={3} />
                        </div>
                      )}
                    </div>
                    <div className="p-4 bg-white flex-1 flex flex-col justify-between">
                      <span className="text-charcoal text-sm font-bold line-clamp-2 leading-tight mb-1">{bg.id}</span>
                      <p className="text-xs font-medium text-charcoal-muted line-clamp-2">Vibe: <span className="font-semibold text-accent">{bg.vibe}</span></p>
                    </div>
                  </div>
              ))}
            </div>
          </Card>
        </div>
      )}

      {/* ──── STEP: MODEL SELECTION ──── */}
      {currentContent === 'model' && (
        <div className="animate-slide-in space-y-6">
          {/* Persona Selection */}
          <Card className="p-8">
            <h2 className="font-display text-lg font-bold text-charcoal mb-2">Choose Customer Persona (ICP)</h2>
            <p className="text-xs text-charcoal-muted mb-6">Select the ideal customer profile to determine styling, background, and expressions.</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
              {[
                { id: 'home_ceo', label: 'Home CEO (ICP1)', desc: 'Runs her home & social world. Ages 37-42. Composed, gracious.' },
                { id: 'professional', label: 'Professional Connoisseur (ICP2)', desc: 'Dresses for herself, time-poor. Ages 33-35. Direct, capable.' }
              ].map(persona => (
                <div
                  key={persona.id}
                  onClick={() => {
                    setIcp(persona.id);
                    // Reset selected model if it doesn't match new ICP
                    const allowedForIcp = persona.id === 'home_ceo' ? ['priyanka', 'anjali'] : ['sana', 'navya'];
                    const currentModel = models.find(m => m.id === selectedModelId);
                    if (currentModel && !allowedForIcp.includes(currentModel.name.toLowerCase())) {
                      setSelectedModelId('');
                    }
                  }}
                  className={`
                    p-5 rounded-2xl border-2 cursor-pointer transition-all duration-200
                    ${icp === persona.id ? 'border-accent bg-accent-bg ring-2 ring-accent/20' : 'border-cream-border bg-white hover:border-accent/40'}
                  `}
                >
                  <div className="flex items-center gap-3 mb-2">
                    <div className={`w-5 h-5 rounded-full border-2 flex items-center justify-center ${icp === persona.id ? 'border-accent bg-accent' : 'border-cream-dark'}`}>
                      {icp === persona.id && <Check className="w-3 h-3 text-white" strokeWidth={3} />}
                    </div>
                    <span className="font-bold text-charcoal">{persona.label}</span>
                  </div>
                  <p className="text-xs text-charcoal-muted pl-8">{persona.desc}</p>
                </div>
              ))}
            </div>
          </Card>

          {/* Filter models by ICP */}
          <Card className="p-8">
            <h2 className="font-display text-lg font-bold text-charcoal mb-2">Choose Model</h2>
            <p className="text-xs text-charcoal-muted mb-6">Select the specific model for the chosen persona.</p>

            {models.filter(m => icp === 'home_ceo' ? ['priyanka', 'anjali'].includes(m.name.toLowerCase()) : ['sana', 'navya'].includes(m.name.toLowerCase())).length === 0 ? (
              <p className="text-sm text-charcoal-muted py-12 text-center">No models match the selected persona. Make sure models named Priyanka, Anjali, Sana, and Navya are added in Admin.</p>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-6">
                {models
                  .filter(m => icp === 'home_ceo' ? ['priyanka', 'anjali'].includes(m.name.toLowerCase()) : ['sana', 'navya'].includes(m.name.toLowerCase()))
                  .map(model => (
                  <div
                    key={model.id}
                    onClick={() => setSelectedModelId(model.id)}
                    className={`
                      rounded-2xl border overflow-hidden cursor-pointer transition-all duration-200 group
                      ${selectedModelId === model.id
                        ? 'border-accent ring-2 ring-accent/30 shadow-md scale-[1.02]'
                        : 'border-cream-border hover:border-accent/40 bg-white hover:shadow-sm'
                      }
                    `}
                  >
                    <div className="aspect-[3/4] bg-cream-dark relative overflow-hidden">
                      {model.imageUrl ? (
                        <img src={model.imageUrl} alt={model.name} className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300" />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center">
                          <span className="font-display text-4xl font-bold text-charcoal/10">{model.name?.charAt(0)}</span>
                        </div>
                      )}
                      {selectedModelId === model.id && (
                        <div className="absolute top-3 right-3 w-7 h-7 rounded-full bg-accent flex items-center justify-center shadow-md">
                          <Check className="w-4 h-4 text-white" strokeWidth={3} />
                        </div>
                      )}
                    </div>
                    <div className="p-4 bg-white">
                      <p className="text-sm font-bold text-charcoal">{model.name}</p>
                      {model.tagline && <p className="text-xs text-charcoal-muted mt-0.5">{model.tagline}</p>}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      )}

      {/* ──── STEP: OPTIONS ──── */}
      {currentContent === 'options' && (
        <div className="space-y-6 animate-slide-in">
          {template.customOptions.map(opt => (
            <Card key={opt.id} className="p-8">
              <h3 className="text-sm font-bold uppercase tracking-wider text-charcoal mb-4">{opt.label}</h3>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                {(Array.isArray(opt.choices) ? opt.choices : (typeof opt.choices === 'string' ? JSON.parse(opt.choices) : [])).map((choice: string, cIdx: number) => (
                  <div
                    key={cIdx}
                    onClick={() => setSelectedOptions(prev => ({ ...prev, [opt.id]: choice }))}
                    className={`
                      p-4 rounded-xl border cursor-pointer transition-all duration-200
                      flex items-center gap-3.5
                      ${selectedOptions[opt.id] === choice
                        ? 'border-accent bg-accent-bg ring-1 ring-accent/30 shadow-xs'
                        : 'border-cream-border hover:border-accent/40 bg-white hover:bg-cream-light'
                      }
                    `}
                  >
                    <div className={`
                      w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0 transition-colors
                      ${selectedOptions[opt.id] === choice
                        ? 'border-accent bg-accent'
                        : 'border-cream-dark'
                      }
                    `}>
                      {selectedOptions[opt.id] === choice && (
                        <Check className="w-3 h-3 text-white" strokeWidth={3} />
                      )}
                    </div>
                    <span className="text-sm font-semibold text-charcoal">{choice}</span>
                  </div>
                ))}
              </div>
            </Card>
          ))}
        </div>
      )}

      {/* ──── STEP: IMAGE FORMAT ──── */}
      {currentContent === 'format' && (
        <div className="space-y-6 animate-slide-in">
          <Card className="p-8">
            <h2 className="font-display text-lg font-bold text-charcoal mb-1">Choose Image Format</h2>
            <p className="text-xs text-charcoal-muted mb-6">
              Select the aspect ratio for all generated images. This affects how they look when shared on different platforms.
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {([
                {
                  ratio: '3:4',
                  label: 'Portrait',
                  recommended: true,
                  platforms: 'Best for: Sarees, Lehengas, Full-length',
                  preview: 'h-40',
                  shape: 'w-24 h-32',
                  icon: '👗',
                  description: 'Classic fashion portrait — ideal for catalog shots',
                },
                {
                  ratio: '1:1',
                  label: 'Square',
                  recommended: false,
                  platforms: 'Best for: Instagram posts, Facebook',
                  preview: 'h-32',
                  shape: 'w-32 h-32',
                  icon: '📸',
                  description: 'Perfect for Instagram feed and Facebook catalog',
                },
                {
                  ratio: '9:16',
                  label: 'Vertical Story',
                  recommended: false,
                  platforms: 'Best for: Instagram Reels, WhatsApp Status',
                  preview: 'h-48',
                  shape: 'w-20 h-36',
                  icon: '📱',
                  description: 'Tall format for stories and short-form content',
                },
                {
                  ratio: '4:3',
                  label: 'Landscape',
                  recommended: false,
                  platforms: 'Best for: Wide shots, Group photos',
                  preview: 'h-32',
                  shape: 'w-40 h-30',
                  icon: '🖼️',
                  description: 'Wide format for website banners and group shots',
                },
                {
                  ratio: '16:9',
                  label: 'Widescreen',
                  recommended: false,
                  platforms: 'Best for: YouTube, Website banners',
                  preview: 'h-28',
                  shape: 'w-44 h-24',
                  icon: '🎬',
                  description: 'Cinema-wide format for website and YouTube thumbnails',
                },
              ] as const).map((item) => (
                <div
                  key={item.ratio}
                  onClick={() => setSelectedAspectRatio(item.ratio)}
                  className={`
                    relative p-5 rounded-2xl border-2 cursor-pointer transition-all duration-200 flex flex-col items-center gap-3 text-center group
                    ${selectedAspectRatio === item.ratio
                      ? 'border-accent bg-accent-bg ring-2 ring-accent/20 shadow-md'
                      : 'border-cream-border bg-white hover:border-accent/40 hover:shadow-sm'
                    }
                  `}
                >
                  {item.recommended && (
                    <span className="absolute top-2.5 right-2.5 text-[9px] font-bold px-2 py-0.5 rounded-full bg-accent text-white uppercase tracking-wider">
                      Recommended
                    </span>
                  )}

                  {/* Visual ratio preview */}
                  <div className="flex items-center justify-center h-24 w-full">
                    <div
                      className={`
                        ${selectedAspectRatio === item.ratio ? 'bg-accent/20 border-accent' : 'bg-cream-dark/50 border-cream-border'}
                        border-2 rounded-lg transition-all
                      `}
                      style={{
                        aspectRatio: item.ratio.replace(':', '/'),
                        maxHeight: '88px',
                        maxWidth: '80px',
                        minHeight: '40px',
                        minWidth: '40px',
                      }}
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-center gap-1.5 mb-1">
                      <span className="text-base">{item.icon}</span>
                      <p className="text-sm font-bold text-charcoal">{item.label}</p>
                    </div>
                    <p className="text-xs font-mono font-semibold text-accent mb-1">{item.ratio}</p>
                    <p className="text-[11px] text-charcoal-muted leading-tight">{item.platforms}</p>
                  </div>

                  {selectedAspectRatio === item.ratio && (
                    <div className="absolute top-2.5 left-2.5 w-5 h-5 rounded-full bg-accent flex items-center justify-center">
                      <Check className="w-3 h-3 text-white" strokeWidth={3} />
                    </div>
                  )}
                </div>
              ))}
            </div>

            <div className="mt-6 p-4 rounded-xl bg-blue-50 border border-blue-100 text-xs text-blue-700">
              <strong>💡 Tip:</strong> For saree catalog shoots, <strong>3:4 Portrait</strong> is recommended as it captures the full garment from head to toe in the most flattering way. Choose 9:16 for Instagram Stories and Reels.
            </div>
          </Card>
        </div>
      )}

      {/* ──── STEP: GENERATE ──── */}
      {currentContent === 'generate' && (
        <div className="space-y-8 animate-slide-in">
          {/* Status Alert */}
          {genStatus && (
            <div className="p-4 rounded-xl bg-accent-bg border border-accent-border text-accent text-sm font-semibold flex items-center gap-2.5 shadow-xs">
              <Sparkles className="w-5 h-5 text-accent animate-spin" />
              <span>{genStatus}</span>
            </div>
          )}
          {genError && (
            <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm font-medium">
              {genError}
            </div>
          )}

          {/* ─── AI SWATCH CORRECTIONS & CROSS-POSE GUIDANCE ─── */}
          <Card className="p-6 bg-gradient-to-br from-white via-cream-light/30 to-amber-50/20 border-2 border-cream-border/90 shadow-sm space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-xl bg-accent/10 border border-accent/20 flex items-center justify-center text-accent">
                    <Sparkles className="w-4 h-4" />
                  </div>
                  <h3 className="font-display text-base font-bold text-charcoal">
                    Cross-Pose Guidance & Swatch Corrections
                  </h3>
                  {promptSuggestions.trim() ? (
                    <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-accent text-white shadow-xs">
                      ✨ Active on All Poses
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-cream-dark text-charcoal-muted">
                      Optional
                    </span>
                  )}
                </div>
                <p className="text-xs text-charcoal-muted mt-1">
                  Reference specific uploaded swatch images (<span className="font-semibold text-charcoal">Image 1, Image 2, Image 3...</span>) to steer AI garment draping, body alignment, and border consistency across all poses.
                </p>
              </div>
              {promptSuggestions.trim() && (
                <button
                  type="button"
                  onClick={() => handlePromptSuggestionsChange('')}
                  className="text-xs text-charcoal-muted hover:text-red-600 flex items-center gap-1 self-start sm:self-center transition-colors cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" /> Clear
                </button>
              )}
            </div>

            {/* Swatch Quick-Reference Chips with Thumbnails */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wider text-charcoal-muted flex items-center gap-1">
                  <Layers className="w-3.5 h-3.5 text-accent" /> Click to Insert Swatch Reference:
                </span>
                <span className="text-[10px] text-charcoal-muted italic">
                  Clicking inserts tag into suggestion box
                </span>
              </div>
              <div className="flex flex-wrap gap-2 items-center">
                {activeImageSlots.map((slot, idx) => {
                  const slotImg = uploadedImages[slot.id];
                  const imageTag = `Image ${idx + 1}`;
                  const slotTitle = `${imageTag} (${slot.name})`;

                  return (
                    <button
                      key={slot.id}
                      type="button"
                      onClick={() => {
                        const addition = promptSuggestions.trim() ? ` ${slotTitle}` : slotTitle;
                        handlePromptSuggestionsChange(promptSuggestions + addition);
                      }}
                      className="flex items-center gap-2 px-3 py-1.5 rounded-xl border border-cream-border bg-white hover:border-accent hover:bg-accent-bg/40 text-xs font-semibold text-charcoal shadow-2xs transition-all cursor-pointer group"
                      title={`Insert ${slotTitle} into prompt`}
                    >
                      {slotImg ? (
                        <img src={slotImg} alt={slot.name} className="w-5 h-5 rounded-md object-cover border border-cream-border" />
                      ) : (
                        <span className="w-5 h-5 rounded-md bg-cream-dark text-[10px] flex items-center justify-center font-bold text-charcoal-muted">
                          #{idx + 1}
                        </span>
                      )}
                      <span className="group-hover:text-accent transition-colors">
                        <strong className="text-accent">{imageTag}</strong>: {slot.name}
                      </span>
                    </button>
                  );
                })}

                {/* If any poses have already been generated, also show them as reference pills */}
                {Object.entries(generatedImages).filter(([, v]) => Boolean(v?.imageUrl)).map(([poseKey, v], pIdx) => {
                  const matchedPose = template.poses.find(p => p.id === poseKey || poseKey.startsWith(`${p.id}_`));
                  const poseLabel = matchedPose ? matchedPose.name : `Pose ${pIdx + 1}`;
                  const poseTag = `the border & drape from ${poseLabel}`;

                  return (
                    <button
                      key={poseKey}
                      type="button"
                      onClick={() => {
                        const addition = promptSuggestions.trim() ? ` ${poseTag}` : poseTag;
                        handlePromptSuggestionsChange(promptSuggestions + addition);
                      }}
                      className="flex items-center gap-2 px-3 py-1.5 rounded-xl border border-amber-300 bg-amber-50/80 hover:bg-amber-100/80 text-xs font-semibold text-amber-950 shadow-2xs transition-all cursor-pointer"
                      title={`Insert reference to ${poseLabel}`}
                    >
                      <img src={v.imageUrl} alt={poseLabel} className="w-5 h-5 rounded-md object-cover border border-amber-300" />
                      <span>
                        <strong className="text-amber-700">Pose Output</strong>: {poseLabel}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Quick Suggestion Pills */}
            <div className="space-y-1.5 pt-1 border-t border-cream-border/60">
              <span className="text-[11px] font-bold uppercase tracking-wider text-charcoal-muted">
                💡 Quick Suggestion Templates:
              </span>
              <div className="flex flex-wrap gap-1.5">
                {[
                  'Check the body part from Image 1 and correct Image 3',
                  'The border of Image 2 has come correctly, so put the same border onto all other poses',
                  'Strictly refer to the blouse piece image (Image 1) correctly without blending',
                  'Keep the pallu artwork from Image 2 consistent and sharp across all angles',
                  'Keep the saree hem cleanly stitched and flat with zero beads or hanging tassels',
                  'Maintain uniform motif scale and border width from Image 3 across all poses',
                ].map((preset, pIdx) => (
                  <button
                    key={pIdx}
                    type="button"
                    onClick={() => {
                      const separator = promptSuggestions.trim() ? '. ' : '';
                      handlePromptSuggestionsChange(promptSuggestions.trim() + separator + preset);
                    }}
                    className="text-[11px] px-2.5 py-1 rounded-lg bg-cream-light/80 hover:bg-accent-bg hover:text-accent text-charcoal-light border border-cream-border/80 font-medium transition-colors cursor-pointer text-left"
                  >
                    + {preset}
                  </button>
                ))}
              </div>
            </div>

            {/* The Textarea */}
            <div className="space-y-1.5">
              <Textarea
                value={promptSuggestions}
                onChange={e => handlePromptSuggestionsChange(e.target.value)}
                placeholder="e.g. Check the body part from Image 1 and correct Image 3. The border of Image 2 has come correctly, so put the same border onto all other images. Refer to the blouse piece image correctly..."
                rows={3}
                className="text-sm border-cream-border focus:border-accent bg-white shadow-2xs"
              />
              <div className="flex items-center justify-between text-[11px] text-charcoal-muted px-1">
                <span>
                  {promptSuggestions.trim() ? (
                    <span className="text-emerald-700 font-semibold flex items-center gap-1">
                      <Check className="w-3.5 h-3.5" /> Automatically applied to every pose generated (Single, Selected, and All Poses)
                    </span>
                  ) : (
                    'Tip: Leave empty for standard prompt generation, or type specific corrections above.'
                  )}
                </span>
                <span>{promptSuggestions.length} characters</span>
              </div>
              {swatchAnalysis && promptSuggestions.includes('AUTHENTIC BUTTI STRUCTURE') && (
                <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">
                  ℹ️ Scanned swatch directive is already included automatically when Delicate Buttis is analyzed—any duplicate block here will be auto-deduplicated to preserve Nano Banana 2.1&apos;s 20,000-character limit.
                </p>
              )}
            </div>
          </Card>



          {/* Pre-Flight Permanent Storage Status Banner (Cloudflare R2 / Cloudinary) */}
          <div
            className={`p-4 rounded-2xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs ${
              storageHealth.checking
                ? 'bg-slate-50 border-slate-200 text-slate-700'
                : storageHealth.ok
                ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
                : 'bg-red-50 border-red-300 text-red-900'
            }`}
          >
            <div className="flex items-start gap-2.5">
              {storageHealth.checking ? (
                <Loader2 className="w-4 h-4 animate-spin text-slate-600 shrink-0 mt-0.5" />
              ) : storageHealth.ok ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
              ) : (
                <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              )}
              <div>
                <p className="font-bold">
                  {storageHealth.checking
                    ? 'Testing Cloudflare R2 permanent storage...'
                    : storageHealth.ok
                    ? `Permanent Storage Ready (${storageHealth.provider === 'r2' ? `Cloudflare R2 · bucket "${storageHealth.bucket}"` : 'Cloudinary'})`
                    : 'Permanent Storage Unavailable — Generation Blocked'}
                </p>
                {!storageHealth.checking && storageHealth.ok && !storageHealth.publicUrlConfigured && (
                  <p className="text-[11px] text-amber-800 mt-0.5">
                    Note: <code className="font-mono">R2_GENERATED_PUBLIC_URL</code> is not set; images will be served via <code className="font-mono">/api/images/...</code>.
                  </p>
                )}
                {!storageHealth.checking && !storageHealth.ok && (
                  <div className="mt-1 space-y-1">
                    <p className="text-[11px] text-red-800">{storageHealth.error}</p>
                    {storageHealth.missingEnvVars && storageHealth.missingEnvVars.length > 0 && (
                      <p className="text-[11px] font-mono bg-white/80 px-2 py-1 rounded border border-red-200 inline-block">
                        Missing env on server: {storageHealth.missingEnvVars.join(', ')}
                      </p>
                    )}
                  </div>
                )}
              </div>
            </div>
            <button
              type="button"
              disabled={storageHealth.checking}
              onClick={() => checkStorageHealth(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-cream-border text-charcoal font-semibold hover:border-accent hover:text-accent transition-colors cursor-pointer shrink-0 disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${storageHealth.checking ? 'animate-spin' : ''}`} />
              <span>Test R2 Upload</span>
            </button>
          </div>

          {/* Action Header */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white p-6 rounded-2xl border border-cream-border shadow-xs">
            <div>
              <div className="flex items-center gap-3">
                <h2 className="font-display text-lg font-bold text-charcoal">
                  Studio Poses ({template.poses.length})
                </h2>
                <button
                  type="button"
                  onClick={() => {
                    if (selectedPoses.size === template.poses.length) {
                      setSelectedPoses(new Set());
                    } else {
                      setSelectedPoses(new Set(template.poses.map(p => p.id)));
                    }
                  }}
                  className="text-[11px] font-bold px-2.5 py-1 rounded-lg bg-cream-light hover:bg-cream border border-cream-border text-charcoal cursor-pointer transition-colors"
                >
                  {selectedPoses.size === template.poses.length ? 'Deselect All' : 'Select All'}
                </button>
              </div>
              <p className="text-xs text-charcoal-muted mt-1">Generate poses in parallel for lightning-fast photoshoot completion</p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              {allGeneratedList.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    document.getElementById('all-generated-images-section')?.scrollIntoView({ behavior: 'smooth' });
                  }}
                  className="px-3.5 py-2.5 rounded-xl bg-cream-light hover:bg-cream border border-cream-border text-xs font-bold text-charcoal flex items-center gap-1.5 cursor-pointer transition-colors"
                >
                  <ImageIcon className="w-4 h-4 text-accent" />
                  <span>All Generated ({allGeneratedList.length})</span>
                  <ArrowDown className="w-3.5 h-3.5 text-charcoal-muted" />
                </button>
              )}
              {collageImagesList.length >= 2 && (
                <Button 
                  onClick={() => setShowCollageModal(true)} 
                  variant="ghost"
                  size="lg"
                  className="bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-300 font-bold"
                >
                  <Sparkles className="w-4 h-4 text-amber-600" />
                  <span>Create Collage ({collageImagesList.length})</span>
                </Button>
              )}
              <Button 
                onClick={handleGenerateSelected} 
                loading={isGeneratingSelected} 
                disabled={isGeneratingSelected || isGeneratingAll || selectedPoses.size === 0} 
                variant="ghost"
                size="lg"
              >
                <Layers className="w-4 h-4" />
                ⚡ Generate Selected ({selectedPoses.size})
              </Button>
              <Button onClick={handleGenerateAll} loading={isGeneratingAll} disabled={isGeneratingAll || isGeneratingSelected} size="lg">
                <Sparkles className="w-4 h-4" />
                ⚡ Generate All (Fast Multi-Batch)
              </Button>
            </div>
          </div>

          {/* Quick Preview Strip of Previous & Generated Images */}
          {allGeneratedList.length > 0 && (
            <div className="bg-white/90 p-4 rounded-2xl border border-cream-border shadow-xs space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ImageIcon className="w-4 h-4 text-accent" />
                  <h3 className="text-xs font-bold uppercase tracking-wider text-charcoal">
                    Previously & Newly Generated Photos ({allGeneratedList.length})
                  </h3>
                  <span className="text-[11px] text-charcoal-muted hidden sm:inline">
                    Regenerating saves as a new image without replacing existing ones
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    document.getElementById('all-generated-images-section')?.scrollIntoView({ behavior: 'smooth' });
                  }}
                  className="text-xs font-bold text-accent hover:underline cursor-pointer flex items-center gap-1"
                >
                  <span>View Full Gallery</span>
                  <ArrowDown className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="flex items-center gap-2.5 overflow-x-auto pb-1 scrollbar-thin">
                {allGeneratedList.map((item, idx) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => openGalleryLightbox(allLightboxItems, idx)}
                    className="relative w-16 h-20 rounded-xl overflow-hidden border border-cream-border hover:border-accent shrink-0 group cursor-pointer bg-cream-light shadow-2xs"
                    title={`${item.poseName}${item.totalInGroup > 1 ? ` (v${item.versionNumber})` : ''}`}
                  >
                    <img src={item.url} alt={item.poseName} className="w-full h-full object-cover group-hover:scale-105 transition-transform" />
                    <span className="absolute top-1 left-1 px-1 py-0.2 rounded bg-charcoal/80 text-white text-[9px] font-bold">
                      #{idx + 1}
                    </span>
                    {item.totalInGroup > 1 && (
                      <span className="absolute bottom-1 right-1 px-1 py-0.2 rounded bg-amber-500 text-white text-[8px] font-bold">
                        v{item.versionNumber}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Pose Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
            {template.poses.map(pose => {
              const poseItems = allGeneratedList.filter(item => item.matchedPoseId === pose.id);
              const activeSlideIdx = Math.min(
                Math.max(0, poseSlideIndex[pose.id] ?? (poseItems.length - 1)),
                Math.max(0, poseItems.length - 1)
              );
              const activeItem = poseItems.length > 0 ? poseItems[activeSlideIdx] : null;
              const cleanImageUrl = activeItem?.url || '';
              const isGenerating = generatingPose === pose.id || generatingPoseIds.has(pose.id);
              const isSelected = selectedPoses.has(pose.id);
              const poseLightboxItems = poseItems.map((item) => ({
                key: item.id,
                url: item.url,
                label: pose.name,
                versionLabel: poseItems.length > 1
                  ? `v${item.versionNumber} of ${poseItems.length}${item.isLatestForPose ? ' • Latest' : ''}`
                  : undefined,
                poseId: pose.id,
              }));

              // Fallback map if pose.previewImage is not yet set in DB
              const defaultPoseMap: Record<string, string> = {
                '1. The Mirror Moment': '/poses/saree_pose_mirror.jpg',
                '2. The Classic Front Stand': '/poses/saree_pose_front.jpg',
                '3. The Confident Walk-In': '/poses/saree_pose_2.jpg',
                '4. The Verandah Hostess': '/poses/saree_pose_3.jpg',
                '5. The Glance': '/poses/saree_pose_4.jpg',
                '6. The Pallu Cascade': '/poses/saree_pose_5.jpg',
                '1. Professional Stride': '/poses/kurti_pose_1.jpg',
                '2. Courtyard Festive Walk': '/poses/kurti_pose_2.jpg',
                '3. Boardroom & Lounge Seated': '/poses/kurti_pose_3.jpg',
                '4. Neckline & Embroidery Detail': '/poses/kurti_pose_4.jpg',
              };
              const previewImgSrc = pose.previewImage || defaultPoseMap[pose.name] || '/poses/saree_pose_front.jpg';
              const isMirrorPose = pose.name.toLowerCase().includes('mirror') || (pose.promptSnippet && pose.promptSnippet.toLowerCase().includes('mirror'));

              return (
                <Card
                  key={pose.id}
                  className={`relative overflow-hidden flex flex-col transition-all duration-300 shadow-xs hover:shadow-md
                    ${isSelected
                      ? 'border-2 border-accent ring-2 ring-accent/20'
                      : 'border border-cream-border hover:border-accent/40'
                    }`}
                >
                  {/* Selection Checkbox Button (decoupled from media & action buttons) */}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      togglePoseSelection(pose.id);
                    }}
                    aria-label={isSelected ? `Deselect ${pose.name}` : `Select ${pose.name}`}
                    title={isSelected ? 'Selected for batch generation (click to deselect)' : 'Select pose for batch generation'}
                    className={`absolute top-3 right-3 z-20 w-7 h-7 rounded-full border-2 flex items-center justify-center transition-all shadow-md cursor-pointer hover:scale-110
                      ${isSelected
                        ? 'bg-accent border-accent text-white'
                        : 'bg-white/90 border-charcoal-light/80 backdrop-blur-sm hover:border-accent text-transparent'
                      }`}
                  >
                    <Check className="w-3.5 h-3.5" strokeWidth={3} />
                  </button>

                  {/* Media Viewport (isolated click & hover hierarchy) */}
                  <div className="aspect-square bg-cream-light relative flex items-center justify-center overflow-hidden group/media">
                    {activeItem ? (
                      <>
                        {/* Click directly on generated image to open full inspection lightbox */}
                        <div
                          role="button"
                          tabIndex={0}
                          onClick={() => openGalleryLightbox(poseLightboxItems, activeSlideIdx)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              openGalleryLightbox(poseLightboxItems, activeSlideIdx);
                            }
                          }}
                          className="relative w-full h-full cursor-zoom-in focus:outline-none"
                          title="Click image to inspect full size"
                        >
                          <img
                            src={cleanImageUrl}
                            alt={`${pose.name}${poseItems.length > 1 ? ` (v${activeItem.versionNumber})` : ''}`}
                            className="w-full h-full object-cover group-hover/media:scale-[1.03] transition-transform duration-500"
                          />
                          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-black/55 via-black/15 to-transparent" />
                        </div>

                        {/* Top-left Status & Version Badges */}
                        <div className="pointer-events-none absolute top-3 left-3 right-12 flex flex-wrap items-center gap-1.5 z-10">
                          <div className="px-2.5 py-1 rounded-full bg-charcoal/85 backdrop-blur-sm text-[10px] font-bold text-white flex items-center gap-1.5 shadow-md border border-white/10">
                            <Sparkles className="w-3 h-3 text-accent" />
                            <span>✨ AI Generated</span>
                          </div>
                          {poseItems.length > 1 && (
                            <div className="px-2.5 py-1 rounded-full bg-amber-500/95 backdrop-blur-sm text-[10px] font-bold text-white shadow-md border border-amber-300/40">
                              v{activeItem.versionNumber} of {poseItems.length}{activeItem.isLatestForPose ? ' • Latest' : ''}
                            </div>
                          )}
                        </div>

                        {/* Slide Controls to review already generated versions before clicking Regenerate */}
                        {poseItems.length > 1 && (
                          <>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setPoseSlideIndex(prev => ({
                                  ...prev,
                                  [pose.id]: (activeSlideIdx - 1 + poseItems.length) % poseItems.length,
                                }));
                              }}
                              className="absolute left-2.5 top-1/2 -translate-y-1/2 z-20 w-8 h-8 rounded-full bg-black/65 hover:bg-black/90 text-white flex items-center justify-center shadow-lg border border-white/25 backdrop-blur-sm transition-all cursor-pointer"
                              title="Previous generated version"
                              aria-label="Previous generated version"
                            >
                              <ChevronLeft className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setPoseSlideIndex(prev => ({
                                  ...prev,
                                  [pose.id]: (activeSlideIdx + 1) % poseItems.length,
                                }));
                              }}
                              className="absolute right-2.5 top-1/2 -translate-y-1/2 z-20 w-8 h-8 rounded-full bg-black/65 hover:bg-black/90 text-white flex items-center justify-center shadow-lg border border-white/25 backdrop-blur-sm transition-all cursor-pointer"
                              title="Next generated version"
                              aria-label="Next generated version"
                            >
                              <ChevronRight className="w-4 h-4" />
                            </button>

                            <div
                              className="absolute bottom-3 left-3 z-20 flex items-center gap-1 px-2 py-1 rounded-full bg-black/65 backdrop-blur-md border border-white/20 shadow-sm max-w-[calc(100%-6.5rem)] overflow-x-auto scrollbar-none"
                              onClick={(e) => e.stopPropagation()}
                            >
                              {poseItems.map((vItem, vIdx) => (
                                <button
                                  key={vItem.id}
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setPoseSlideIndex(prev => ({ ...prev, [pose.id]: vIdx }));
                                  }}
                                  className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold transition-all cursor-pointer shrink-0 ${
                                    vIdx === activeSlideIdx
                                      ? 'bg-accent text-white shadow-xs'
                                      : 'text-white/80 hover:text-white hover:bg-white/15'
                                  }`}
                                  title={`Review v${vItem.versionNumber}${vItem.isLatestForPose ? ' (Latest)' : ''}`}
                                >
                                  v{vItem.versionNumber}
                                </button>
                              ))}
                            </div>
                          </>
                        )}

                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openGalleryLightbox(poseLightboxItems, activeSlideIdx);
                          }}
                          className="absolute bottom-3 right-3 px-2.5 py-1 rounded-full bg-black/65 hover:bg-black/90 backdrop-blur-sm text-white text-[10px] font-semibold flex items-center gap-1 transition-all border border-white/20 shadow-sm cursor-pointer z-20"
                          title="Inspect generated photo full size"
                        >
                          <Maximize2 className="w-3 h-3 text-accent" />
                          <span>Inspect</span>
                        </button>
                      </>
                    ) : previewImgSrc ? (
                      <div
                        role="button"
                        tabIndex={0}
                        className="relative w-full h-full overflow-hidden cursor-pointer focus:outline-none"
                        onClick={() => setPoseModal({
                          name: pose.name,
                          url: previewImgSrc,
                          description: pose.description || '',
                          purpose: pose.purpose || undefined,
                          fabricFocus: pose.fabricFocus || undefined,
                          promptSnippet: pose.promptSnippet,
                        })}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setPoseModal({
                              name: pose.name,
                              url: previewImgSrc,
                              description: pose.description || '',
                              purpose: pose.purpose || undefined,
                              fabricFocus: pose.fabricFocus || undefined,
                              promptSnippet: pose.promptSnippet,
                            });
                          }
                        }}
                      >
                        <img
                          src={previewImgSrc}
                          alt={pose.name}
                          className="w-full h-full object-cover group-hover/media:scale-[1.03] transition-transform duration-500"
                        />
                        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-charcoal/85 via-black/20 to-black/30" />
                        <div className="pointer-events-none absolute top-3 left-3 right-12 flex flex-wrap items-center gap-1.5">
                          <div className="px-3 py-1 rounded-full bg-charcoal/80 backdrop-blur-md text-[10px] font-semibold text-white/95 border border-white/15 flex items-center gap-1.5 shadow-sm">
                            <Camera className="w-3.5 h-3.5 text-accent" />
                            <span>Sample Angle Reference</span>
                          </div>
                          {isMirrorPose && (
                            <div className="px-2.5 py-1 rounded-full bg-purple-600/90 backdrop-blur-md text-[10px] font-bold text-white shadow-sm flex items-center gap-1 border border-purple-400/30">
                              <span>🪞 Optical Physics</span>
                            </div>
                          )}
                        </div>

                        <div className="pointer-events-none absolute bottom-3 left-3 right-24 text-left">
                          <p className="text-xs text-white/95 font-medium line-clamp-2 drop-shadow-sm leading-relaxed">
                            {pose.description || 'Target catalog angle & drape posture'}
                          </p>
                        </div>

                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setPoseModal({
                              name: pose.name,
                              url: previewImgSrc,
                              description: pose.description || '',
                              purpose: pose.purpose || undefined,
                              fabricFocus: pose.fabricFocus || undefined,
                              promptSnippet: pose.promptSnippet,
                            });
                          }}
                          className="absolute bottom-3 right-3 px-2.5 py-1 rounded-full bg-black/65 hover:bg-black/90 backdrop-blur-sm text-white text-[10px] font-semibold flex items-center gap-1 transition-all border border-white/20 shadow-sm cursor-pointer z-10"
                          title="Click to view full reference angle & optical details"
                        >
                          <Eye className="w-3 h-3 text-accent" />
                          <span>Inspect</span>
                        </button>
                      </div>
                    ) : (
                      <div
                        role="button"
                        tabIndex={0}
                        onClick={() => togglePoseSelection(pose.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            togglePoseSelection(pose.id);
                          }
                        }}
                        className="w-full h-full flex flex-col items-center justify-center text-center p-6 cursor-pointer"
                      >
                        <ImageIcon className="w-12 h-12 text-charcoal-light/30 mx-auto mb-2" />
                        <p className="text-xs text-charcoal-muted font-medium">Ready to generate</p>
                      </div>
                    )}

                    {/* Prominent Overlay during Generation (New or Regeneration) */}
                    {isGenerating && (
                      <div className="absolute inset-0 z-30 flex items-center justify-center bg-charcoal/80 backdrop-blur-md p-4 animate-fade-in">
                        <div className="text-center p-5 bg-charcoal/90 rounded-2xl border border-white/15 shadow-2xl max-w-[90%]">
                          <div className="w-10 h-10 border-3 border-accent border-t-transparent rounded-full animate-spin mx-auto mb-3" />
                          <p className="text-xs font-bold text-white tracking-wide">
                            {cleanImageUrl ? 'Regenerating pose...' : 'Generating photoshoot...'}
                          </p>
                          <p className="text-[11px] text-amber-200 mt-1 font-medium">
                            Connecting to Kie.ai Studio & rendering...
                          </p>
                          <p className="text-[10px] text-cream-dark/70 mt-1">
                            Please wait ~30-60s
                          </p>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Card Details (clickable to select/deselect pose) & Action Controls (non-selecting sibling) */}
                  <div className="p-4 bg-white border-t border-cream-border/60 flex flex-col justify-between gap-3 flex-1">
                    <div
                      role="button"
                      tabIndex={0}
                      onClick={() => togglePoseSelection(pose.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          togglePoseSelection(pose.id);
                        }
                      }}
                      className="space-y-2 cursor-pointer rounded-xl p-1 -m-1 hover:bg-cream-light/60 transition-colors text-left focus:outline-none"
                      title={isSelected ? 'Click to deselect pose' : 'Click to select pose for batch generation'}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-sm font-bold text-charcoal">{pose.name}</p>
                        <span className="inline-block text-[10px] font-bold uppercase tracking-wider text-charcoal-light px-2 py-0.5 rounded-md bg-cream-light border border-cream-border shrink-0">
                          {pose.category}
                        </span>
                      </div>
                      {pose.purpose && (
                        <p className="text-[11px] text-charcoal-muted line-clamp-1 italic">
                          🎯 {pose.purpose}
                        </p>
                      )}
                      {pose.fabricFocus && (
                        <p className="text-[10px] text-accent line-clamp-1 font-medium">
                          ✨ Focus: {pose.fabricFocus}
                        </p>
                      )}

                      {/* In-Card Error Feedback */}
                      {poseErrors[pose.id] && (
                        <div className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-left space-y-1">
                          <div className="flex items-center gap-1.5 text-[11px] font-bold text-red-700">
                            <AlertCircle className="w-3.5 h-3.5 text-red-600 shrink-0" />
                            <span>Generation Issue</span>
                          </div>
                          <p className="text-[10px] text-red-700 leading-snug line-clamp-3">
                            {poseErrors[pose.id]}
                          </p>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleGeneratePose(pose.id);
                            }}
                            className="text-[10px] font-bold text-red-800 hover:text-red-950 underline cursor-pointer mt-0.5 inline-block"
                          >
                            Retry Generation ↺
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="flex items-center justify-between pt-2 border-t border-cream-border/40">
                      {previewImgSrc ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setPoseModal({
                              name: pose.name,
                              url: previewImgSrc,
                              description: pose.description || '',
                              purpose: pose.purpose || undefined,
                              fabricFocus: pose.fabricFocus || undefined,
                              promptSnippet: pose.promptSnippet,
                            });
                          }}
                          className="text-[11px] font-semibold text-accent hover:text-accent-hover flex items-center gap-1 cursor-pointer transition-colors"
                        >
                          <Eye className="w-3 h-3" />
                          <span>View Reference</span>
                        </button>
                      ) : <div />}

                      {isGenerating ? (
                        <Button size="sm" disabled className="gap-1.5 opacity-90 cursor-not-allowed">
                          <Sparkles className="w-3.5 h-3.5 animate-spin text-accent" />
                          <span>Generating...</span>
                        </Button>
                      ) : !cleanImageUrl ? (
                        <Button size="sm" onClick={(e) => { e.stopPropagation(); handleGeneratePose(pose.id); }} disabled={isGeneratingAll || isGeneratingSelected}>
                          <Sparkles className="w-3.5 h-3.5" /> Generate
                        </Button>
                      ) : (
                        <div className="flex items-center gap-2">
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={(e) => {
                              e.stopPropagation();
                              setRegenerateSuggestion('');
                              setRegenerateModal({
                                poseId: pose.id,
                                poseName: pose.name,
                                currentImageUrl: cleanImageUrl,
                                versions: poseItems.map(v => ({
                                  key: v.id,
                                  url: v.url,
                                  versionLabel: poseItems.length > 1
                                    ? `v${v.versionNumber}${v.isLatestForPose ? ' (Latest)' : ''}`
                                    : 'v1',
                                })),
                              });
                            }}
                            disabled={isGeneratingAll || isGeneratingSelected}
                            className="bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-300 text-xs font-bold gap-1.5"
                            title="Regenerate this pose with specific custom instructions or corrections"
                          >
                            <RefreshCw className="w-3.5 h-3.5 text-amber-700" />
                            <span>Regenerate</span>
                          </Button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDownload(cleanImageUrl, `${template.name}_${pose.name}_v${activeItem?.versionNumber || 1}.jpg`);
                            }}
                            className="p-2 rounded-xl text-charcoal-muted hover:text-accent hover:bg-accent-bg transition-colors cursor-pointer border border-cream-border shadow-xs"
                            title="Download image"
                          >
                            <Download className="w-4 h-4" />
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                </Card>
              );
            })}
          </div>

          {/* ─── ALL GENERATED & PREVIOUS IMAGES GALLERY ─── */}
          <div id="all-generated-images-section">
          <Card className="p-6 space-y-5 bg-white border border-cream-border shadow-xs">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-cream-border/60 pb-4">
              <div>
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-xl bg-accent/10 border border-accent/20 flex items-center justify-center text-accent">
                    <ImageIcon className="w-4 h-4" />
                  </div>
                  <h3 className="font-display text-base font-bold text-charcoal">
                    All Generated Images ({allGeneratedList.length})
                  </h3>
                  {allGeneratedList.length > 0 && (
                    <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                      Previous + Regenerated Saved
                    </span>
                  )}
                </div>
                <p className="text-xs text-charcoal-muted mt-1">
                  Every generated, previously saved, and regenerated image for this product is preserved here and included when creating a collage.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {collageImagesList.length >= 2 && (
                  <Button
                    type="button"
                    onClick={() => setShowCollageModal(true)}
                    size="sm"
                    className="bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-300 font-bold"
                    variant="ghost"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-amber-600" />
                    <span>Create Collage ({collageImagesList.length})</span>
                  </Button>
                )}
                {allGeneratedList.length > 0 && currentStep < steps.length - 1 && (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => {
                      setCurrentStep(currentStep + 1);
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                    }}
                  >
                    <span>Next: Gallery & Collage</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </Button>
                )}
              </div>
            </div>

            {allGeneratedList.length === 0 ? (
              <div className="py-10 text-center rounded-2xl bg-cream-light/50 border border-dashed border-cream-border">
                <ImageIcon className="w-10 h-10 text-charcoal-light/40 mx-auto mb-2" />
                <p className="text-sm font-semibold text-charcoal">No generated images yet</p>
                <p className="text-xs text-charcoal-muted mt-1">
                  Generate any pose above. Every generation and regeneration will appear here without replacing earlier versions.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4">
                {allGeneratedList.map((item, idx) => (
                  <div
                    key={item.id}
                    className="group relative rounded-2xl overflow-hidden border border-cream-border bg-cream-light shadow-2xs hover:border-accent/60 hover:shadow-md transition-all flex flex-col"
                  >
                    <div
                      onClick={() => openGalleryLightbox(allLightboxItems, idx)}
                      className="aspect-[3/4] relative overflow-hidden cursor-zoom-in bg-cream-light"
                    >
                      <img
                        src={item.url}
                        alt={item.poseName}
                        className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                      />
                      <div className="absolute top-2 left-2 flex items-center gap-1 z-10 pointer-events-none">
                        <span className="px-2 py-0.5 rounded-md bg-charcoal/85 text-white text-[10px] font-bold shadow-xs">
                          #{idx + 1}
                        </span>
                        {item.totalInGroup > 1 && (
                          <span className={`px-1.5 py-0.5 rounded-md text-[10px] font-bold shadow-xs ${item.isLatestForPose ? 'bg-accent text-white' : 'bg-amber-500 text-white'}`}>
                            v{item.versionNumber}{item.isLatestForPose ? ' • Latest' : ''}
                          </span>
                        )}
                      </div>
                      <div className="absolute top-2 right-2 flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity z-10">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openGalleryLightbox(allLightboxItems, idx);
                          }}
                          className="p-1.5 rounded-lg bg-black/70 hover:bg-white text-white hover:text-charcoal transition-colors cursor-pointer"
                          title="View full size"
                        >
                          <Eye className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            const safeName = item.poseName.replace(/[^a-z0-9]+/gi, '_');
                            handleDownload(item.url, `${template.name}_${safeName}_v${item.versionNumber}.jpg`);
                          }}
                          className="p-1.5 rounded-lg bg-black/70 hover:bg-white text-white hover:text-charcoal transition-colors cursor-pointer"
                          title="Download photo"
                        >
                          <Download className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (confirm(`Remove Photo #${idx + 1} (${item.poseName}) from generated gallery?`)) {
                              handleDeleteGeneratedImage(item.id);
                            }
                          }}
                          className="p-1.5 rounded-lg bg-black/70 hover:bg-red-600 text-white transition-colors cursor-pointer"
                          title="Remove photo"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                    <div className="p-2.5 bg-white border-t border-cream-border/60">
                      <p className="text-[11px] font-bold text-charcoal truncate" title={item.poseName}>
                        {item.poseName}
                      </p>
                      <p className="text-[10px] text-charcoal-muted truncate">
                        {item.totalInGroup > 1
                          ? `Version ${item.versionNumber} of ${item.totalInGroup}`
                          : (item.matchedPoseId ? 'Generated Pose' : 'Saved / Previous Photo')}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
          </div>
        </div>
      )}

      {/* ──── STEP: SAVE & DOWNLOAD ──── */}
      {currentContent === 'save' && (
        <div className="space-y-8 animate-slide-in">
          <Card className="p-10 text-center">
            <div className="w-16 h-16 rounded-2xl bg-accent-bg border border-accent-border flex items-center justify-center mx-auto mb-5 shadow-sm">
              <Check className="w-8 h-8 text-accent" strokeWidth={2.5} />
            </div>
            <h2 className="font-display text-2xl font-extrabold text-charcoal">Your Photoshoot is Complete!</h2>
            <p className="mt-2 text-sm text-charcoal-muted max-w-md mx-auto">
              {allGeneratedList.length} generated {allGeneratedList.length === 1 ? 'image' : 'images'} ready across {template.poses.length} template poses.
            </p>

            <div className="mt-8 flex flex-col sm:flex-row justify-center items-center gap-4 flex-wrap">
              <Button
                onClick={() => {
                  allGeneratedList.forEach((item, idx) => {
                    const safeName = item.poseName.replace(/[^a-z0-9]+/gi, '_');
                    handleDownload(item.url, `${template.name}_${safeName}_#${idx + 1}.jpg`);
                  });
                }}
                disabled={allGeneratedList.length === 0}
                size="lg"
              >
                <Download className="w-4 h-4" /> Download All HD Images ({allGeneratedList.length})
              </Button>

              <Button
                onClick={handleExportToGooglePhotos}
                loading={exportingGooglePhotos}
                disabled={exportingGooglePhotos || allGeneratedList.length === 0}
                size="lg"
                className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold shadow-md flex items-center gap-2"
                title={`Save all generated images to Cloudflare R2 and Google Photos in album "${product?.code1 || stockCode || 'Code1'}"`}
              >
                <svg viewBox="0 0 24 24" className="w-4 h-4 shrink-0 fill-current">
                  <path fill="#EA4335" d="M12 2a5 5 0 0 0-5 5v5h5a5 5 0 0 0 0-10z" />
                  <path fill="#4285F4" d="M2 12a5 5 0 0 0 5 5h5v-5a5 5 0 0 0-10 0z" />
                  <path fill="#FBBC04" d="M22 12a5 5 0 0 0-5-5h-5v5a5 5 0 0 0 10 0z" />
                  <path fill="#34A853" d="M12 22a5 5 0 0 0 5-5v-5h-5a5 5 0 0 0 0 10z" />
                </svg>
                <span>Save to Google Photos & R2 (Album: {product?.code1 || stockCode || 'Code1'})</span>
              </Button>

              {collageImagesList.length >= 2 && (
                <Button
                  onClick={() => setShowCollageModal(true)}
                  size="lg"
                  className="bg-gradient-to-r from-amber-500 via-rose-500 to-violet-600 hover:opacity-95 text-white font-bold shadow-md"
                >
                  <Sparkles className="w-4 h-4" /> Create Wholesale Collage Sheet ({collageImagesList.length})
                </Button>
              )}
            </div>

            {/* Google Photos Export Feedback */}
            {googlePhotosSuccess && (
              <div className="mt-6 p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm max-w-lg mx-auto flex items-center justify-between gap-3 animate-fade-in">
                <div className="flex items-center gap-2 text-left">
                  <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                  <div>
                    <p className="font-bold">Saved to Google Photos & Cloudflare R2!</p>
                    <p className="text-xs text-emerald-700">
                      Album: <span className="font-semibold underline">{googlePhotosSuccess.albumTitle}</span> ({googlePhotosSuccess.photosUploaded} photos)
                    </p>
                  </div>
                </div>
                {googlePhotosSuccess.albumUrl && (
                  <a
                    href={googlePhotosSuccess.albumUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white font-bold text-xs hover:bg-emerald-700 transition-colors whitespace-nowrap"
                  >
                    View Album ↗
                  </a>
                )}
              </div>
            )}

            {googlePhotosError && (
              <div className="mt-6 p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-sm max-w-lg mx-auto flex items-center gap-2 animate-fade-in text-left">
                <AlertCircle className="w-5 h-5 text-rose-600 shrink-0" />
                <div>
                  <p className="font-bold">Sync Failed</p>
                  <p className="text-xs text-rose-700">{googlePhotosError}</p>
                </div>
              </div>
            )}
          </Card>

          {/* Gallery Grid — Shows ALL generated, previous, and regenerated images */}
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-6">
            {allGeneratedList.map((item, idx) => (
              <div key={item.id} className="group relative rounded-2xl overflow-hidden shadow-sm border border-cream-border bg-cream-light">
                <img
                  src={item.url}
                  alt={item.poseName}
                  onClick={() => openGalleryLightbox(allLightboxItems, idx)}
                  className="w-full aspect-square object-cover group-hover:scale-105 transition-transform duration-300 cursor-zoom-in"
                />
                <div className="absolute top-2.5 left-2.5 flex items-center gap-1 z-10 pointer-events-none">
                  <span className="px-2 py-0.5 rounded-md bg-charcoal/85 text-white text-[10px] font-bold">
                    #{idx + 1}
                  </span>
                  {item.totalInGroup > 1 && (
                    <span className="px-1.5 py-0.5 rounded-md bg-amber-500 text-white text-[10px] font-bold">
                      v{item.versionNumber}
                    </span>
                  )}
                </div>
                <div className="absolute inset-0 bg-charcoal/50 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-2 pointer-events-none">
                  <button
                    type="button"
                    onClick={() => openGalleryLightbox(allLightboxItems, idx)}
                    className="p-3 bg-white rounded-xl shadow-lg hover:bg-cream transition-colors cursor-pointer pointer-events-auto"
                    title="View full size"
                  >
                    <Eye className="w-5 h-5 text-charcoal" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const safeName = item.poseName.replace(/[^a-z0-9]+/gi, '_');
                      handleDownload(item.url, `${template.name}_${safeName}_#${idx + 1}.jpg`);
                    }}
                    className="p-3 bg-white rounded-xl shadow-lg hover:bg-cream transition-colors cursor-pointer pointer-events-auto"
                    title="Download image"
                  >
                    <Download className="w-5 h-5 text-charcoal" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (confirm(`Remove Photo #${idx + 1} (${item.poseName})?`)) {
                        handleDeleteGeneratedImage(item.id);
                      }
                    }}
                    className="p-3 bg-white rounded-xl shadow-lg hover:bg-red-50 transition-colors cursor-pointer pointer-events-auto"
                    title="Remove photo"
                  >
                    <Trash2 className="w-5 h-5 text-red-600" />
                  </button>
                </div>
                <div className="absolute bottom-0 inset-x-0 bg-gradient-to-t from-charcoal/85 to-transparent p-3 pointer-events-none">
                  <p className="text-xs text-white font-semibold truncate">
                    {item.poseName}{item.totalInGroup > 1 ? ` (v${item.versionNumber})` : ''}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Navigation Buttons */}
      <div className="mt-12 flex items-center justify-between border-t border-cream-border/60 pt-6">
        <Button
          variant="ghost"
          onClick={() => {
            if (currentStep > 0) setCurrentStep(currentStep - 1);
            else router.push('/customer');
          }}
        >
          <ArrowLeft className="w-4 h-4" />
          {currentStep === 0 ? 'Back to Categories' : 'Previous Step'}
        </Button>

        {currentStep < steps.length - 1 && (
          <div className="flex items-center gap-3">
            {currentContent === 'details' && sareeDesignType === 'delicate_buttis' && analyzingSwatch && (
              <span className="text-xs font-bold text-amber-800 bg-amber-100 border border-amber-300 px-3.5 py-2 rounded-xl flex items-center gap-2 animate-pulse shadow-2xs">
                <Loader2 className="w-4 h-4 animate-spin text-amber-700 shrink-0" />
                <span>Scanning Micro-Motif buttis... Please wait</span>
              </span>
            )}
            <Button
              disabled={currentContent === 'details' && sareeDesignType === 'delicate_buttis' && analyzingSwatch}
              onClick={() => {
                if (currentContent === 'details') {
                  if (sareeDesignType === 'delicate_buttis' && analyzingSwatch) {
                    setValidationError('Scanning in progress. Please wait for Gemini Vision to finish analyzing the micro-motif buttis before moving to the next step.');
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                    return;
                  }
                  if (!productName.trim()) {
                    setValidationError('Please provide a Product Name.');
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                    return;
                  }
                  const missingRequiredSlots = activeImageSlots.filter(
                    slot => slot.isRequired && !uploadedImages[slot.id]
                  );
                  if (missingRequiredSlots && missingRequiredSlots.length > 0) {
                    setValidationError(`Please upload photos for the required slots: ${missingRequiredSlots.map(s => s.name).join(', ')}`);
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                    return;
                  }
                }
                setValidationError(null);
                setCurrentStep(currentStep + 1);
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
            >
              <span>Next Step</span>
              <ArrowRight className="w-4 h-4" />
            </Button>
          </div>
        )}
      </div>

      {/* Guidelines Modal */}
      {mounted && showGuidelinesModal && typeof document !== 'undefined' && createPortal(
        <div className="fixed inset-0 z-[160] bg-charcoal/80 backdrop-blur-sm flex items-center justify-center p-4 sm:p-6 overflow-y-auto animate-fade-in" onClick={() => setShowGuidelinesModal(false)}>
          <div className="bg-white rounded-3xl max-w-2xl w-full max-h-[90vh] overflow-hidden flex flex-col shadow-2xl border border-cream-border animate-scale-up my-auto" onClick={e => e.stopPropagation()}>
            <div className="p-6 border-b border-cream-border flex items-center justify-between bg-cream-light/60">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-2xl bg-amber-500/20 flex items-center justify-center text-amber-700">
                  <Info className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-display font-bold text-base text-charcoal">Swatch Upload Guidelines</h3>
                  <p className="text-xs text-charcoal-muted">Ensure accurate saree borders, pallu drape & zero hallucination</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowGuidelinesModal(false)}
                className="w-8 h-8 rounded-full bg-cream hover:bg-cream-dark flex items-center justify-center text-charcoal transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-5 text-sm">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {/* Good Examples Card */}
                <div className="p-4 rounded-2xl bg-emerald-50/80 border border-emerald-200 space-y-2.5">
                  <div className="flex items-center gap-2 text-emerald-800 font-bold text-xs uppercase tracking-wider">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                    <span>✅ DO (Best Results)</span>
                  </div>
                  <ul className="text-xs text-emerald-950 space-y-2 list-disc list-inside">
                    <li><strong>Crop tight inside the cloth:</strong> Only saree fabric in frame (zero bedsheets, tiles, or floor).</li>
                    <li><strong>Upright Borders:</strong> Ensure the border runs along the bottom length or right side. Click <em>Rotate 90° ↷</em> if needed.</li>
                    <li><strong>Even, Flat Lighting:</strong> Take well-lit photos without deep harsh shadows.</li>
                    <li><strong>Pure Texture:</strong> Show clear motifs (buttas, zari, prints).</li>
                  </ul>
                </div>

                {/* Bad Examples Card */}
                <div className="p-4 rounded-2xl bg-rose-50/80 border border-rose-200 space-y-2.5">
                  <div className="flex items-center gap-2 text-rose-800 font-bold text-xs uppercase tracking-wider">
                    <AlertCircle className="w-4 h-4 text-rose-600" />
                    <span>❌ DON'T (Causes Hallucinations)</span>
                  </div>
                  <ul className="text-xs text-rose-950 space-y-2 list-disc list-inside">
                    <li><strong>No Feet or Hands:</strong> Feet or carpet in frame cause AI to invent extra box borders.</li>
                    <li><strong>No Wrinkled Bundles:</strong> Do not upload messy folded piles; spread fabric flat.</li>
                    <li><strong>No Tilted Angles:</strong> Avoid diagonal 45° photos; shoot flat from directly above.</li>
                    <li><strong>No Blurry Shots:</strong> Soft focus causes micro-motifs to become plain or distorted.</li>
                  </ul>
                </div>
              </div>

              <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 flex items-start gap-3 text-xs text-amber-950">
                <Info className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold text-amber-900 mb-0.5">Need to remove edges or rotate?</p>
                  <p>Click on any uploaded swatch to open the Full Screen Inspector. You can use <strong>✂️ Trim 12%</strong> or <strong>Rotate 90° ↷</strong> to clean up your swatches before generating.</p>
                </div>
              </div>
            </div>

            <div className="p-4 px-6 border-t border-cream-border bg-cream-light/60 flex items-center justify-end">
              <Button onClick={() => setShowGuidelinesModal(false)} size="sm">
                <span>Understood, Proceed to Upload</span>
                <Check className="w-4 h-4" />
              </Button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* Full-Screen Swatch Lightbox Zoom & Inspection Modal */}
      {mounted && zoomModal && createPortal(
        <div className="fixed inset-0 z-[150] bg-charcoal/90 backdrop-blur-md flex items-center justify-center p-4 sm:p-8 overflow-y-auto animate-fade-in" onClick={() => setZoomModal(null)}>
          <div className="relative w-full max-w-4xl max-h-[92vh] flex flex-col bg-white rounded-3xl shadow-2xl overflow-hidden border border-cream-border my-auto" onClick={e => e.stopPropagation()}>
            {/* Modal Header */}
            <div className="p-4 px-6 border-b border-cream-border flex items-center justify-between bg-white shrink-0">
              <div className="flex items-center gap-3">
                <div className="w-8 h-8 rounded-xl bg-accent-bg text-accent flex items-center justify-center font-bold text-xs">
                  HD
                </div>
                <div>
                  <h3 className="font-display text-base sm:text-lg font-bold text-charcoal">{zoomModal.title}</h3>
                  <p className="text-xs text-charcoal-muted">High-definition fabric swatch inspection</p>
                </div>
              </div>

              {/* Header Action Tools */}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => rotateImageSlot(zoomModal.slotId, -90)}
                  className="p-2 rounded-xl bg-cream hover:bg-cream-dark/80 text-charcoal transition-colors cursor-pointer border border-cream-border/60"
                  title="Rotate 90° Counter-Clockwise"
                >
                  <RotateCcw className="w-4 h-4 text-accent" />
                </button>

                <button
                  type="button"
                  onClick={() => {
                    const cur = zoomModal;
                    setZoomModal(null);
                    setPointCropperModal({ slotId: cur.slotId, title: cur.title, url: cur.url });
                  }}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold shadow-md transition-colors cursor-pointer"
                  title="Precision 4-Point Perspective Crop (SareeDrape Style)"
                >
                  <Crop className="w-4 h-4" />
                  <span>🎯 4-Point Crop</span>
                </button>

                <button
                  type="button"
                  onClick={() => rotateImageSlot(zoomModal.slotId, 90)}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-cream hover:bg-cream-dark/80 text-charcoal text-xs font-bold transition-colors cursor-pointer border border-cream-border/60"
                  title="Rotate 90° Clockwise"
                >
                  <RotateCw className="w-4 h-4 text-accent" />
                  <span>Rotate 90° ↷</span>
                </button>

                {/* Crop & Trim Edge Tools (Removes floor tiles, feet, sheets) */}
                <button
                  type="button"
                  onClick={() => cropImageSlot(zoomModal.slotId, 12)}
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-900 text-xs font-bold transition-colors cursor-pointer border border-amber-300"
                  title="Trim 12% outer border (removes background/floor/feet)"
                >
                  <span>✂️ Trim 12%</span>
                </button>

                <button
                  type="button"
                  onClick={() => cropImageSlot(zoomModal.slotId, 20)}
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-900 text-xs font-bold transition-colors cursor-pointer border border-amber-300"
                  title="Trim 20% outer border"
                >
                  <span>✂️ Trim 20%</span>
                </button>

                <button
                  type="button"
                  onClick={() => cropImageSlot(zoomModal.slotId, 5, 1)}
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-cream hover:bg-cream-dark/80 text-charcoal text-xs font-bold transition-colors cursor-pointer border border-cream-border/60"
                  title="Crop to Square 1:1"
                >
                  <span>Crop 1:1</span>
                </button>

                <button
                  type="button"
                  onClick={() => setZoomModal(prev => prev ? { ...prev, zoom: Math.min(2.5, prev.zoom + 0.25) } : null)}
                  className="p-2 rounded-xl bg-cream hover:bg-cream-dark/80 text-charcoal transition-colors cursor-pointer border border-cream-border/60"
                  title="Zoom In"
                >
                  <ZoomIn className="w-4 h-4" />
                </button>

                <button
                  type="button"
                  onClick={() => setZoomModal(prev => prev ? { ...prev, zoom: Math.max(0.75, prev.zoom - 0.25) } : null)}
                  className="p-2 rounded-xl bg-cream hover:bg-cream-dark/80 text-charcoal transition-colors cursor-pointer border border-cream-border/60"
                  title="Zoom Out"
                >
                  <ZoomOut className="w-4 h-4" />
                </button>

                <button
                  type="button"
                  onClick={() => setZoomModal(null)}
                  className="p-2 rounded-xl hover:bg-cream text-charcoal-muted hover:text-charcoal transition-colors cursor-pointer ml-1"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Modal Image Viewport with Orientation Anchors */}
            <div className="flex-1 bg-cream-light/60 p-6 flex flex-col items-center justify-center overflow-auto min-h-[420px] relative">
              {/* Top Orientation Anchor Pill */}
              <div className="mb-2.5 px-3 py-1 rounded-full bg-white/90 border border-cream-border text-[11px] font-bold text-charcoal shadow-xs flex items-center gap-1.5 shrink-0">
                <span className="text-accent font-extrabold">⬆️ TOP:</span>
                <span>{zoomModal.slotId.includes('body') || zoomModal.title.toLowerCase().includes('body') ? 'Saree Body / Waist & Pleats (Upper Drape)' : 'Shoulder Drape / Inner Fabric'}</span>
              </div>

              {/* Image with zoom scale */}
              <div className="relative transition-transform duration-200 my-auto" style={{ transform: `scale(${zoomModal.zoom})` }}>
                <img
                  src={zoomModal.url}
                  alt={zoomModal.title}
                  className="max-h-[58vh] max-w-full object-contain rounded-2xl shadow-xl border border-cream-border"
                />
              </div>

              {/* Bottom Orientation Anchor Pill */}
              <div className="mt-2.5 px-3 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-[11px] font-bold text-emerald-800 shadow-xs flex items-center gap-1.5 shrink-0">
                <span className="text-emerald-600 font-extrabold">⬇️ BOTTOM:</span>
                <span>{zoomModal.slotId.includes('body') || zoomModal.title.toLowerCase().includes('body') ? 'Saree Border / Ankle Hemline (Lower Edge)' : 'Grand Pallu End Zari / Border'}</span>
              </div>
            </div>

            {/* Modal Footer Guidance */}
            <div className="p-3.5 px-6 border-t border-cream-border bg-white flex items-center justify-between text-xs text-charcoal-muted shrink-0">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>
                  {zoomModal.title.toLowerCase().includes('body')
                    ? '✅ Correct orientation: Saree border is at the BOTTOM, and body pattern is on TOP.'
                    : '✅ Ensure the main zari motifs and borders align with the top and bottom indicators above.'}
                </span>
              </div>
              <Button size="sm" variant="ghost" onClick={() => setZoomModal(null)}>
                Done Inspecting
              </Button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* Reference Pose Inspector Lightbox Modal */}
      {mounted && poseModal && createPortal(
        <div className="fixed inset-0 z-[120] bg-charcoal/80 backdrop-blur-sm flex items-center justify-center p-4 sm:p-6 overflow-y-auto animate-fade-in" onClick={() => setPoseModal(null)}>
          <div className="bg-white rounded-3xl max-w-2xl w-full overflow-hidden shadow-2xl border border-cream-border flex flex-col max-h-[92vh] my-auto" onClick={e => e.stopPropagation()}>
            {/* Modal Header */}
            <div className="p-4 px-6 border-b border-cream-border flex items-center justify-between bg-cream-light/40 shrink-0">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-xl bg-accent-bg border border-accent-border flex items-center justify-center text-accent">
                  <Camera className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="font-display font-bold text-base text-charcoal flex items-center gap-2">
                    {poseModal.name}
                    {poseModal.name.toLowerCase().includes('mirror') && (
                      <span className="px-2 py-0.5 rounded-full bg-purple-100 text-purple-700 text-[10px] font-extrabold border border-purple-200">
                        🪞 Ray-Traced Mirror Physics
                      </span>
                    )}
                  </h3>
                  <p className="text-xs text-charcoal-muted">Pose Reference & Photographic Angle Guide</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPoseModal(null)}
                className="p-2 rounded-xl hover:bg-cream text-charcoal-muted hover:text-charcoal transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Image & Info */}
            <div className="flex-1 overflow-auto p-6 space-y-4 bg-cream-light/30">
              <div className="aspect-[3/4] max-h-[52vh] mx-auto rounded-2xl overflow-hidden border border-cream-border bg-black shadow-lg relative">
                <img
                  src={poseModal.url}
                  alt={poseModal.name}
                  className="w-full h-full object-cover"
                />
              </div>

              <div className="space-y-3 p-4 rounded-2xl bg-white border border-cream-border text-xs">
                {poseModal.description && (
                  <div>
                    <span className="font-bold text-charcoal uppercase tracking-wider text-[10px] block mb-0.5">Posture & Angle:</span>
                    <p className="text-slate-700 leading-relaxed">{poseModal.description}</p>
                  </div>
                )}
                {poseModal.purpose && (
                  <div className="pt-2 border-t border-cream-border/60">
                    <span className="font-bold text-accent uppercase tracking-wider text-[10px] block mb-0.5">🎯 Target Audience Connection:</span>
                    <p className="text-slate-700 leading-relaxed">{poseModal.purpose}</p>
                  </div>
                )}
                {poseModal.fabricFocus && (
                  <div className="pt-2 border-t border-cream-border/60">
                    <span className="font-bold text-emerald-700 uppercase tracking-wider text-[10px] block mb-0.5">✨ Garment & Textile Emphasis:</span>
                    <p className="text-slate-700 leading-relaxed">{poseModal.fabricFocus}</p>
                  </div>
                )}
              </div>
            </div>

            {/* Modal Footer */}
            <div className="p-4 px-6 border-t border-cream-border bg-white flex items-center justify-between text-xs shrink-0">
              <span className="text-charcoal-muted">
                This reference image and optical geometry will guide the AI photoshoot.
              </span>
              <Button size="sm" onClick={() => setPoseModal(null)}>
                Got It
              </Button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* Floating Rotation Live Feedback Toast */}
      {rotationToast && (
        <div className="fixed bottom-6 right-6 z-[200] bg-charcoal text-white text-xs font-semibold px-4 py-3 rounded-2xl shadow-2xl border border-white/10 flex items-center gap-2.5 animate-bounce-short">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{rotationToast}</span>
        </div>
      )}

      {/* Point-Based Precision Quad Cropper (SareeDrape Style) */}
      {pointCropperModal && (
        <PointCropperModal
          isOpen={!!pointCropperModal}
          imageUrl={pointCropperModal.url}
          slotTitle={pointCropperModal.title}
          onClose={() => setPointCropperModal(null)}
          onApplyCrop={(croppedDataUrl) => {
            const sId = pointCropperModal.slotId;
            setUploadedImages(prev => ({ ...prev, [sId]: croppedDataUrl }));
            setPointCropperModal(null);
            setRotationToast('🎯 Precision 4-point crop applied! Perspective straightened and background removed.');
            setTimeout(() => setRotationToast(null), 4000);
          }}
        />
      )}

      {/* ──── REGENERATE WITH SUGGESTIONS MODAL ──── */}
      {regenerateModal && typeof document !== 'undefined' && createPortal(
        <div 
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-charcoal/80 backdrop-blur-sm animate-fade-in"
          onClick={() => setRegenerateModal(null)}
        >
          <div 
            className="relative w-full max-w-lg bg-white rounded-3xl p-6 sm:p-7 shadow-2xl border border-cream-border flex flex-col gap-5 animate-scale-up"
            onClick={e => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex items-start justify-between gap-3 border-b border-cream-border/60 pb-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-amber-100 border border-amber-300 flex items-center justify-center text-amber-800 shadow-2xs">
                  <RefreshCw className="w-5 h-5 animate-spin-slow" />
                </div>
                <div>
                  <h3 className="font-display font-bold text-base text-charcoal flex items-center gap-2">
                    <span>Regenerate Pose</span>
                    <Badge variant="accent">AI Studio</Badge>
                  </h3>
                  <p className="text-xs text-charcoal-muted font-medium mt-0.5">
                    Target: <strong className="text-charcoal">{regenerateModal.poseName}</strong>
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setRegenerateModal(null)}
                className="p-2 rounded-xl text-charcoal-muted hover:text-charcoal hover:bg-cream transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Thumbnail Preview & Version Slider of already-generated outputs */}
            {(regenerateModal.currentImageUrl || (regenerateModal.versions && regenerateModal.versions.length > 0)) && (() => {
              const versions = regenerateModal.versions && regenerateModal.versions.length > 0
                ? regenerateModal.versions
                : regenerateModal.currentImageUrl
                  ? [{ key: 'current', url: regenerateModal.currentImageUrl, versionLabel: 'Current' }]
                  : [];
              const currentIdx = Math.max(
                0,
                versions.findIndex(v => v.url === regenerateModal.currentImageUrl)
              );
              const activeVer = versions[currentIdx];
              const lightboxItems = versions.map(v => ({
                key: v.key,
                url: v.url,
                label: regenerateModal.poseName,
                versionLabel: v.versionLabel,
                poseId: regenerateModal.poseId,
              }));

              return (
                <div className="p-3 rounded-2xl bg-cream-light/60 border border-cream-border space-y-2.5">
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => openGalleryLightbox(lightboxItems, currentIdx)}
                      className="relative w-16 h-16 rounded-xl overflow-hidden border border-cream-border shadow-2xs shrink-0 group cursor-zoom-in"
                      title="Click to inspect full image"
                    >
                      <img
                        src={activeVer?.url || regenerateModal.currentImageUrl}
                        alt="Generated version preview"
                        className="w-full h-full object-cover group-hover:scale-105 transition-transform"
                      />
                      <span className="absolute inset-0 bg-black/35 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                        <Maximize2 className="w-4 h-4 text-white" />
                      </span>
                    </button>
                    <div className="text-xs text-charcoal-muted space-y-0.5 flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <p className="font-semibold text-charcoal text-[13px] truncate">
                          {versions.length > 1 ? `Reviewing ${activeVer?.versionLabel || 'Generated'} (${currentIdx + 1}/${versions.length})` : 'Current Generated Result'}
                        </p>
                        {versions.length > 1 && (
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                const prevIdx = (currentIdx - 1 + versions.length) % versions.length;
                                setRegenerateModal(prev => prev ? { ...prev, currentImageUrl: versions[prevIdx].url } : prev);
                              }}
                              className="p-1 rounded-lg bg-white hover:bg-cream border border-cream-border text-charcoal cursor-pointer"
                              title="Previous version"
                            >
                              <ChevronLeft className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                const nextIdx = (currentIdx + 1) % versions.length;
                                setRegenerateModal(prev => prev ? { ...prev, currentImageUrl: versions[nextIdx].url } : prev);
                              }}
                              className="p-1 rounded-lg bg-white hover:bg-cream border border-cream-border text-charcoal cursor-pointer"
                              title="Next version"
                            >
                              <ChevronRight className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        )}
                      </div>
                      <p className="text-[11px] leading-tight">
                        Add suggestions below to refine draping, borders, or fabric placement. The new result is saved separately without replacing earlier versions.
                      </p>
                    </div>
                  </div>

                  {versions.length > 1 && (
                    <div className="flex items-center gap-2 overflow-x-auto pt-1 scrollbar-thin">
                      {versions.map((ver, vIdx) => (
                        <button
                          key={ver.key}
                          type="button"
                          onClick={() => setRegenerateModal(prev => prev ? { ...prev, currentImageUrl: ver.url } : prev)}
                          className={`relative w-11 h-11 rounded-lg overflow-hidden border-2 shrink-0 cursor-pointer transition-all ${
                            vIdx === currentIdx
                              ? 'border-accent ring-2 ring-accent/25'
                              : 'border-cream-border opacity-75 hover:opacity-100'
                          }`}
                          title={ver.versionLabel}
                        >
                          <img src={ver.url} alt={ver.versionLabel} className="w-full h-full object-cover" />
                          <span className="absolute bottom-0 inset-x-0 bg-black/70 text-white text-[8px] font-bold text-center py-0.2 truncate">
                            {ver.versionLabel.replace(' (Latest)', '*')}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })()}

            {/* Quick Suggestion Chips */}
            <div className="space-y-2">
              <label className="text-[11px] font-bold text-charcoal uppercase tracking-wider block">
                💡 Quick Correction Ideas:
              </label>
              <div className="flex flex-wrap gap-1.5">
                {[
                  'Correct the border width to match reference swatch',
                  'Place peacock artwork on lower pleats only, keep chest dots clean',
                  'Adjust pallu fall over shoulder smoothly down the back',
                  'Ensure exact blouse neckline and sleeve border',
                  'More natural warm studio lighting on fabric drape',
                ].map((chip, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => {
                      const separator = regenerateSuggestion.trim() ? '. ' : '';
                      setRegenerateSuggestion(prev => (prev.trim() + separator + chip).trim());
                    }}
                    className="text-[11px] px-2.5 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200/80 font-medium transition-colors cursor-pointer text-left"
                  >
                    + {chip}
                  </button>
                ))}
              </div>
            </div>

            {/* Suggestion Textarea */}
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-charcoal flex items-center justify-between">
                <span>Correction Instructions for this Pose (Optional)</span>
                <span className="text-[10px] text-charcoal-muted font-normal">Sent directly to AI model</span>
              </label>
              <Textarea
                value={regenerateSuggestion}
                onChange={e => setRegenerateSuggestion(e.target.value)}
                placeholder="e.g. Ensure the chest drape stays plain pink polka dots with no cyan artwork, and let the cyan peacock art fall only across the lower skirt pleats..."
                rows={3}
                className="text-sm bg-white border-cream-border focus:border-accent"
                autoFocus
              />
              <p className="text-[11px] text-charcoal-muted">
                Tip: Leave blank to re-roll with current settings, or describe specific adjustments to fix hallucinations.
              </p>
            </div>

            {/* Action Buttons */}
            <div className="flex items-center justify-end gap-3 pt-3 border-t border-cream-border/60">
              <Button
                type="button"
                variant="ghost"
                onClick={() => setRegenerateModal(null)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                onClick={async () => {
                  const targetPoseId = regenerateModal.poseId;
                  const suggestionText = regenerateSuggestion.trim();
                  
                  // Also append to global suggestions so it persists across other poses
                  if (suggestionText) {
                    const addition = promptSuggestions.trim() ? `. ${suggestionText}` : suggestionText;
                    handlePromptSuggestionsChange(promptSuggestions + addition);
                  }
                  
                  setRegenerateModal(null);
                  await handleGeneratePose(targetPoseId, undefined, undefined, suggestionText);
                }}
                className="bg-accent hover:bg-accent-hover text-white font-bold gap-2"
              >
                <Sparkles className="w-4 h-4" />
                <span>Regenerate Now</span>
              </Button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* Fabric Swatch Vision Analysis Output & Error Modal */}
      {showAnalysisModal && (
        <SwatchAnalysisModal
          isOpen={showAnalysisModal}
          onClose={() => setShowAnalysisModal(false)}
          swatchAnalysis={swatchAnalysis}
          scanError={scanError}
          swatchImageUrl={
            uploadedImages['macro_motif'] ||
            uploadedImages['motif'] ||
            uploadedImages['body'] ||
            uploadedImages['garment']
          }
          currentProvider={visionProvider}
          onRescan={(prov) => handleRescanMacroMotif(prov)}
          isScanning={analyzingSwatch}
        />
      )}

      {/* Generated Photo Fullscreen Inspect & Slide Lightbox */}
      {mounted && galleryLightbox && galleryLightbox.items.length > 0 && typeof document !== 'undefined' && (() => {
        const total = galleryLightbox.items.length;
        const safeIdx = Math.min(Math.max(0, galleryLightbox.activeIndex), total - 1);
        const activeItem = galleryLightbox.items[safeIdx];
        if (!activeItem) return null;
        const safeVerSlug = activeItem.versionLabel ? `_${activeItem.versionLabel.replace(/[^a-z0-9]+/gi, '_')}` : '';

        return createPortal(
          <div
            className="fixed inset-0 z-[170] bg-charcoal/90 backdrop-blur-md flex items-center justify-center p-3 sm:p-6 animate-fade-in"
            onClick={() => setGalleryLightbox(null)}
          >
            <div
              className="relative w-full max-w-4xl max-h-[94vh] bg-white rounded-3xl overflow-hidden shadow-2xl border border-cream-border flex flex-col"
              onClick={e => e.stopPropagation()}
            >
              {/* Lightbox Header */}
              <div className="p-3.5 sm:px-6 border-b border-cream-border flex flex-wrap items-center justify-between gap-3 bg-white">
                <div className="min-w-0">
                  <h3 className="font-display font-bold text-base text-charcoal flex flex-wrap items-center gap-2">
                    <span className="truncate">{activeItem.label}</span>
                    {activeItem.versionLabel && (
                      <Badge variant="accent">{activeItem.versionLabel}</Badge>
                    )}
                    {total > 1 && (
                      <span className="px-2 py-0.5 rounded-full bg-cream text-charcoal-light text-[11px] font-bold border border-cream-border">
                        {safeIdx + 1} / {total}
                      </span>
                    )}
                  </h3>
                  <p className="text-xs text-charcoal-muted">
                    Click photo to zoom{total > 1 ? ' • Use ← / → keys or arrows to slide' : ''}
                  </p>
                </div>

                <div className="flex items-center gap-1.5 sm:gap-2">
                  {/* Zoom Controls */}
                  <div className="flex items-center bg-cream-light border border-cream-border rounded-xl p-0.5">
                    <button
                      type="button"
                      onClick={() =>
                        setGalleryLightbox(prev =>
                          prev ? { ...prev, zoom: Math.max(1, Number((prev.zoom - 0.25).toFixed(2))) } : prev
                        )
                      }
                      disabled={galleryLightbox.zoom <= 1}
                      className="p-1.5 rounded-lg text-charcoal hover:bg-white disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
                      title="Zoom out"
                    >
                      <ZoomOut className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setGalleryLightbox(prev => (prev ? { ...prev, zoom: 1 } : prev))
                      }
                      className="px-2 text-[11px] font-bold text-charcoal hover:text-accent cursor-pointer min-w-[3.2rem] text-center"
                      title="Reset zoom (100%)"
                    >
                      {Math.round(galleryLightbox.zoom * 100)}%
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setGalleryLightbox(prev =>
                          prev ? { ...prev, zoom: Math.min(2.5, Number((prev.zoom + 0.25).toFixed(2))) } : prev
                        )
                      }
                      disabled={galleryLightbox.zoom >= 2.5}
                      className="p-1.5 rounded-lg text-charcoal hover:bg-white disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
                      title="Zoom in"
                    >
                      <ZoomIn className="w-4 h-4" />
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleDownload(activeItem.url, `${template.name}_${activeItem.label}${safeVerSlug}.jpg`)}
                    className="px-3 py-1.5 rounded-xl bg-accent hover:bg-accent-hover text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Download</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setGalleryLightbox(null)}
                    className="p-2 rounded-xl hover:bg-cream text-charcoal-muted hover:text-charcoal cursor-pointer"
                    title="Close preview (Esc)"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>
              </div>

              {/* Lightbox Main Image Stage */}
              <div className="relative flex-1 min-h-0 bg-charcoal/95 flex overflow-auto p-4">
                {total > 1 && (
                  <>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setGalleryLightbox(prev =>
                          prev ? { ...prev, activeIndex: (safeIdx - 1 + total) % total, zoom: 1 } : prev
                        );
                      }}
                      className="fixed sm:absolute left-4 top-1/2 -translate-y-1/2 z-20 w-10 h-10 rounded-full bg-black/70 hover:bg-black text-white border border-white/25 flex items-center justify-center shadow-xl backdrop-blur-sm cursor-pointer transition-all"
                      title="Previous image (Left Arrow)"
                    >
                      <ChevronLeft className="w-5 h-5" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setGalleryLightbox(prev =>
                          prev ? { ...prev, activeIndex: (safeIdx + 1) % total, zoom: 1 } : prev
                        );
                      }}
                      className="fixed sm:absolute right-4 top-1/2 -translate-y-1/2 z-20 w-10 h-10 rounded-full bg-black/70 hover:bg-black text-white border border-white/25 flex items-center justify-center shadow-xl backdrop-blur-sm cursor-pointer transition-all"
                      title="Next image (Right Arrow)"
                    >
                      <ChevronRight className="w-5 h-5" />
                    </button>
                  </>
                )}

                <img
                  src={activeItem.url}
                  alt={activeItem.label}
                  onClick={() =>
                    setGalleryLightbox(prev =>
                      prev ? { ...prev, zoom: prev.zoom > 1 ? 1 : 1.75 } : prev
                    )
                  }
                  style={
                    galleryLightbox.zoom > 1
                      ? { height: `${Math.round(68 * galleryLightbox.zoom)}vh`, width: 'auto', maxWidth: 'none' }
                      : undefined
                  }
                  className={`m-auto rounded-xl shadow-2xl transition-all select-none ${
                    galleryLightbox.zoom > 1
                      ? 'cursor-zoom-out'
                      : 'max-h-[68vh] max-w-full object-contain cursor-zoom-in'
                  }`}
                />
              </div>

              {/* Bottom Version / Photo Thumbnail Strip */}
              {total > 1 && (
                <div className="px-4 py-2.5 bg-white border-t border-cream-border flex items-center gap-2 overflow-x-auto scrollbar-thin">
                  {galleryLightbox.items.map((item, idx) => (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() =>
                        setGalleryLightbox(prev => (prev ? { ...prev, activeIndex: idx, zoom: 1 } : prev))
                      }
                      className={`relative w-12 h-14 rounded-lg overflow-hidden border-2 shrink-0 cursor-pointer transition-all ${
                        idx === safeIdx
                          ? 'border-accent ring-2 ring-accent/25 scale-105'
                          : 'border-cream-border opacity-70 hover:opacity-100'
                      }`}
                      title={`${item.label}${item.versionLabel ? ` (${item.versionLabel})` : ''}`}
                    >
                      <img src={item.url} alt={item.label} className="w-full h-full object-cover" />
                      <span className="absolute bottom-0 inset-x-0 bg-black/75 text-white text-[9px] font-bold text-center py-0.2 truncate px-0.5">
                        {item.versionLabel ? item.versionLabel.split(' ')[0] : `#${idx + 1}`}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>,
          document.body
        );
      })()}

      {/* Collage Studio Modal */}
      {showCollageModal && (
        <CollageCreator
          images={collageImagesList}
          productName={productName}
          stockCode={stockCode}
          designNumber={product?.productCode || product?.designNumber || ''}
          isOpen={showCollageModal}
          onClose={() => setShowCollageModal(false)}
        />
      )}
    </div>
  );
}

export default function AdminGeneratePage() {
  const routeParams = useParams();
  const templateId = routeParams?.templateId as string || '';
  return (
    <Suspense fallback={<div className="flex items-center justify-center py-32"><div className="w-8 h-8 border-2 border-accent border-t-transparent rounded-full animate-spin" /></div>}>
      <AdminGenerateContent templateId={templateId} />
    </Suspense>
  );
}
