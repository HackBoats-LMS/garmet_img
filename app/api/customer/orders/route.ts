import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { auth } from '@/lib/auth';
import { mergeGeneratedImagesSafely } from '@/lib/generated-images';
import { resolveOrEnsureTemplateDbId } from '@/lib/hardcoded-templates';

// GET /api/customer/orders — List orders for current user
export async function GET(req: NextRequest) {
  try {
    const session = await auth();
    const requestedUserId = req.nextUrl.searchParams.get('userId');
    const currentUserId = (session?.user as any)?.id;
    const userId = requestedUserId || currentUserId;

    if (!userId) {
      return NextResponse.json({ error: 'User is not authenticated' }, { status: 401 });
    }

    const orders = await prisma.customerOrder.findMany({
      where: { userId },
      include: {
        template: {
          select: {
            id: true,
            name: true,
            slug: true,
            coverImage: true,
            poses: { select: { id: true, name: true, category: true, previewImage: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    return NextResponse.json({ orders });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

async function syncOrderImagesToProduct(params: {
  productId?: string;
  stockCode?: string;
  orderId: string;
  aspectRatio?: string;
  captions?: any;
  generatedImages?: Record<string, any>;
  replaceGeneratedImages?: boolean;
}) {
  const { productId, stockCode, orderId, aspectRatio, captions, generatedImages, replaceGeneratedImages } = params;
  if ((!productId && !stockCode) || !generatedImages) return;
  if (!replaceGeneratedImages && Object.keys(generatedImages).length === 0) return;

  const product = productId
    ? await prisma.product.findUnique({ where: { id: productId } })
    : (stockCode ? await prisma.product.findFirst({ where: { OR: [{ stockCode }, { code1: stockCode }] } }) : null);

  if (!product) return;

  const finalImages = replaceGeneratedImages
    ? mergeGeneratedImagesSafely({}, generatedImages)
    : mergeGeneratedImagesSafely(product.generatedImages, generatedImages);
  const firstImage = Object.values(finalImages)[0];
  const hasValidCover =
    Boolean(product.coverImageUrl) &&
    !product.coverImageUrl?.includes('tempfile') &&
    Object.values(finalImages).some((img) => img?.imageUrl === product.coverImageUrl);

  await prisma.product.update({
    where: { id: product.id },
    data: {
      generatedImages: finalImages as any,
      linkedOrderId: orderId,
      aspectRatio: aspectRatio || product.aspectRatio,
      coverImageUrl: hasValidCover ? product.coverImageUrl : (firstImage?.imageUrl || product.coverImageUrl),
      captions: captions ? (captions as any) : product.captions,
    },
  });
}

// POST /api/customer/orders — Save/update a customer order
export async function POST(req: NextRequest) {
  try {
    const session = await auth().catch(() => null);
    const currentUserId = (session?.user as any)?.id;
    const isAdmin = (session?.user as any)?.role === 'admin';

    const body = await req.json();
    const {
      id,
      productId,
      userId,
      templateId,
      productName,
      stockCode,
      description,
      uploadedImages,
      selectedModelId,
      selectedOptions,
      aspectRatio,
      generatedImages,
      replaceGeneratedImages,
      captions,
      status,
    } = body;

    const effectiveUserId = (isAdmin && userId) ? userId : (userId || currentUserId);

    if (!effectiveUserId || !templateId) {
      return NextResponse.json(
        { error: 'userId and templateId are required' },
        { status: 400 }
      );
    }

    // Upsert: update if id provided, create otherwise
    if (id) {
      const existingOrder = await prisma.customerOrder.findUnique({ where: { id } });
      if (!existingOrder) {
        return NextResponse.json({ error: 'Order not found' }, { status: 404 });
      }
      if (!isAdmin && existingOrder.userId && currentUserId && existingOrder.userId !== currentUserId) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
      }

      const mergedOrderImages = generatedImages
        ? (replaceGeneratedImages
            ? mergeGeneratedImagesSafely({}, generatedImages as Record<string, any>)
            : mergeGeneratedImagesSafely(existingOrder.generatedImages, generatedImages as Record<string, any>))
        : undefined;

      const order = await prisma.customerOrder.update({
        where: { id },
        data: {
          productName: productName ?? undefined,
          stockCode: stockCode ?? undefined,
          description: description ?? undefined,
          uploadedImages: uploadedImages ?? undefined,
          selectedModelId: selectedModelId ?? undefined,
          selectedOptions: selectedOptions ?? undefined,
          aspectRatio: aspectRatio ?? undefined,
          generatedImages: mergedOrderImages ?? undefined,
          captions: captions ?? undefined,
          status: status ?? undefined,
        },
      });

      await syncOrderImagesToProduct({
        productId,
        stockCode,
        orderId: id,
        aspectRatio,
        captions,
        generatedImages,
        replaceGeneratedImages: Boolean(replaceGeneratedImages),
      });

      return NextResponse.json({ order });
    }

    const deduplicatedNewOrderImages = generatedImages
      ? mergeGeneratedImagesSafely({}, generatedImages as Record<string, any>)
      : null;

    const resolvedTemplateId = await resolveOrEnsureTemplateDbId(templateId);

    const order = await prisma.customerOrder.create({
      data: {
        userId: effectiveUserId,
        templateId: resolvedTemplateId,
        productName: productName || null,
        stockCode: stockCode || null,
        description: description || null,
        uploadedImages: uploadedImages || null,
        selectedModelId: selectedModelId || null,
        selectedOptions: selectedOptions || null,
        aspectRatio: aspectRatio || '3:4',
        generatedImages: deduplicatedNewOrderImages as any,
        captions: captions || null,
        status: status || 'draft',
      },
    });

    await syncOrderImagesToProduct({
      productId,
      stockCode,
      orderId: order.id,
      aspectRatio,
      captions,
      generatedImages,
      replaceGeneratedImages: Boolean(replaceGeneratedImages),
    });

    return NextResponse.json({ order }, { status: 201 });
  } catch (error: any) {
    console.error('[Customer Orders POST]', error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
