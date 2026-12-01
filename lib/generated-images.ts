export interface GeneratedImageEntry {
  imageUrl: string;
  prompt?: string;
  finalPrompt?: string;
  poseName?: string;
  orderedImageList?: any[];
  generatorVersion?: string;
  generatedAt?: string;
  order?: number;
  [key: string]: any;
}

export function cleanImageUrl(rawUrl: unknown): string {
  if (typeof rawUrl !== 'string') return '';
  return rawUrl
    .trim()
    .replace(/[\\'";,\s]+$/, '')
    .replace(/%5C$/i, '');
}

export function getGeneratedImageUrl(entry: unknown): string {
  if (typeof entry === 'string') return cleanImageUrl(entry);
  if (entry && typeof entry === 'object' && 'imageUrl' in entry) {
    return cleanImageUrl((entry as any).imageUrl);
  }
  return '';
}

function normalizeRecord(raw: unknown): Record<string, GeneratedImageEntry> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const normalized: Record<string, GeneratedImageEntry> = {};
  let fallbackOrder = 0;
  for (const [key, val] of Object.entries(raw as Record<string, any>)) {
    const url = getGeneratedImageUrl(val);
    if (!url) continue;
    if (typeof val === 'string') {
      normalized[key] = { imageUrl: url, order: fallbackOrder };
    } else {
      normalized[key] = {
        ...val,
        imageUrl: url,
        order: typeof val.order === 'number' ? val.order : fallbackOrder,
      };
    }
    fallbackOrder++;
  }
  return normalized;
}

function getNextOrder(map: Record<string, GeneratedImageEntry>): number {
  let maxOrder = -1;
  let idx = 0;
  for (const entry of Object.values(map)) {
    const ord = typeof entry?.order === 'number' ? entry.order : idx;
    if (ord > maxOrder) maxOrder = ord;
    idx++;
  }
  return maxOrder + 1;
}

function findUniqueKey(
  map: Record<string, GeneratedImageEntry>,
  preferredKey: string
): string {
  const baseKey = (preferredKey || 'pose').trim() || 'pose';
  if (!map[baseKey]) {
    return baseKey;
  }
  const ts = Date.now();
  let candidate = `${baseKey}_${ts}`;
  while (map[candidate]) {
    candidate = `${baseKey}_${ts}_${Math.random().toString(36).slice(2, 6)}`;
  }
  return candidate;
}

/**
 * Appends a generated image without overwriting any previous image for the same pose.
 * If the pose key already exists with a different URL, stores the new image under a new key.
 * If the exact same URL is already present, returns without duplicating.
 */
export function appendGeneratedImageEntry(
  existingRaw: unknown,
  poseId: string,
  imageUrl: string,
  metadata?: Omit<GeneratedImageEntry, 'imageUrl'>
): {
  generatedImages: Record<string, GeneratedImageEntry>;
  storageKey: string;
  added: boolean;
} {
  const map = normalizeRecord(existingRaw);
  const cleanUrl = cleanImageUrl(imageUrl);
  if (!cleanUrl) {
    return { generatedImages: map, storageKey: poseId, added: false };
  }

  for (const [existingKey, entry] of Object.entries(map)) {
    if (entry.imageUrl === cleanUrl) {
      if (metadata) {
        map[existingKey] = {
          ...entry,
          ...metadata,
          imageUrl: cleanUrl,
          order: entry.order,
        };
      }
      return { generatedImages: map, storageKey: existingKey, added: false };
    }
  }

  const storageKey = findUniqueKey(map, poseId);
  const nextOrder = typeof metadata?.order === 'number' ? metadata.order : getNextOrder(map);

  map[storageKey] = {
    ...(metadata || {}),
    imageUrl: cleanUrl,
    generatedAt: metadata?.generatedAt || new Date().toISOString(),
    order: nextOrder,
  };

  return { generatedImages: map, storageKey, added: true };
}

/**
 * Merges two generatedImages dictionaries while preserving all distinct URLs
 * and preventing key collisions from overwriting older images.
 */
export function mergeGeneratedImagesSafely(
  existingRaw: unknown,
  incomingRaw: unknown
): Record<string, GeneratedImageEntry> {
  const existingMap = normalizeRecord(existingRaw);
  const incomingMap = normalizeRecord(incomingRaw);

  const merged: Record<string, GeneratedImageEntry> = { ...existingMap };
  const seenUrls = new Set<string>(
    Object.values(merged).map((e) => e.imageUrl)
  );

  let nextOrder = getNextOrder(merged);

  const sortedIncoming = Object.entries(incomingMap).sort(
    ([, a], [, b]) => (a.order ?? 0) - (b.order ?? 0)
  );

  for (const [key, entry] of sortedIncoming) {
    if (seenUrls.has(entry.imageUrl)) {
      // Update missing metadata on existing entry with same URL
      const existingMatch = Object.entries(merged).find(
        ([, v]) => v.imageUrl === entry.imageUrl
      );
      if (existingMatch) {
        const [matchKey, matchVal] = existingMatch;
        merged[matchKey] = {
          ...matchVal,
          ...entry,
          order: matchVal.order ?? entry.order,
        };
      }
      continue;
    }

    const targetKey = findUniqueKey(merged, key);
    merged[targetKey] = {
      ...entry,
      order: nextOrder++,
    };
    seenUrls.add(entry.imageUrl);
  }

  return merged;
}
