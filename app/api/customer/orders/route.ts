import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { auth } from '@/lib/auth';
import { mergeGeneratedImagesSafely } from '@/lib/generated-images';

// GET /api/customer/orders — List orders for current user
export async function GET(req: NextRequest) {
  try {
    const session = await auth();
    let userId = req.nextUrl.searchParams.get('userId');
    if (!userId && session?.user) {
      userId = (session.user as any).id;
    }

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

    if (!userId || !templateId) {
      return NextResponse.json(
        { error: 'userId and templateId are required' },
        { status: 400 }
      );
    }

    // Upsert: update if id provided, create otherwise
    if (id) {
      const existingOrder = generatedImages && !replaceGeneratedImages
        ? await prisma.customerOrder.findUnique({ where: { id }, select: { generatedImages: true } })
        : null;

      const mergedOrderImages = generatedImages
        ? (replaceGeneratedImages
            ? mergeGeneratedImagesSafely({}, generatedImages as Record<string, any>)
            : mergeGeneratedImagesSafely(existingOrder?.generatedImages, generatedImages as Record<string, any>))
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

    const order = await prisma.customerOrder.create({
      data: {
        userId,
        templateId,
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
