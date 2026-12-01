import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import {
  uploadAdminTemplateAsset,
  uploadAdminModelAsset,
  uploadCustomerSwatchAsset,
  uploadGeneratedAsset,
  uploadToStorage,
  deleteFromStorage,
} from '@/lib/storage';
import { checkRateLimit, getClientIp } from '@/lib/rate-limit';

export async function POST(req: NextRequest) {
  try {
    const ip = getClientIp(req);
    const rateCheck = checkRateLimit('api:upload', ip, { windowMs: 60 * 1000, max: 60 });
    if (!rateCheck.allowed) {
      return NextResponse.json(
        { error: 'Too many upload requests. Please wait a moment.' },
        { status: 429 }
      );
    }

    const session = await auth().catch(() => null);
    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized: Authentication required' }, { status: 401 });
    }
    const body = await req.json();
    const { file, type, templateSlug, assetName, modelName, orderId, slotId, poseId, customFolder } = body;

    if (!file) {
      return NextResponse.json({ error: 'File content (base64 or URL) is required' }, { status: 400 });
    }

    // Security (M-7): File size limit (20MB)
    if (typeof file === 'string' && file.length > 20 * 1024 * 1024) {
      return NextResponse.json({ error: 'File too large (max 20MB)' }, { status: 413 });
    }

    const userId = (session?.user as any)?.id || 'guest_user';
    const userRole = (session?.user as any)?.role || 'customer';

    let secureUrl = file;

    switch (type) {
      case 'admin_template':
        if (userRole !== 'admin') {
          return NextResponse.json({ error: 'Unauthorized: Admin access required' }, { status: 401 });
        }
        secureUrl = await uploadAdminTemplateAsset(file, templateSlug || 'general', assetName || 'cover');
        break;

      case 'admin_model':
        if (userRole !== 'admin') {
          return NextResponse.json({ error: 'Unauthorized: Admin access required' }, { status: 401 });
        }
        secureUrl = await uploadAdminModelAsset(file, modelName || 'model');
        break;

      case 'customer_swatch':
        secureUrl = await uploadCustomerSwatchAsset(file, userId, orderId || 'temp_order', slotId || 'swatch');
        break;

      case 'generated':
        secureUrl = await uploadGeneratedAsset(file, userId, orderId || 'temp_order', poseId || 'pose');
        break;

      case 'brand_logo': {
        if (userRole !== 'admin') {
          return NextResponse.json({ error: 'Unauthorized: Admin access required' }, { status: 401 });
        }
        const logoResult = await uploadToStorage(file, {
          folder: customFolder || 'coutureai/brand/logos',
          preserveQuality: true,
        });
        secureUrl = logoResult.url;
        break;
      }

      default:
        const folder = (userRole === 'admin' && customFolder)
          ? customFolder
          : (userRole === 'admin' ? 'coutureai/admin/uploads' : `coutureai/users/${userId}/general`);
        const result = await uploadToStorage(file, {
          folder,
          preserveQuality: Boolean(customFolder && customFolder.includes('logo')),
        });
        secureUrl = result.url;
        break;
    }

    return NextResponse.json({
      url: secureUrl,
      success: true,
    });
  } catch (error: any) {
    console.error('[API /upload Error]:', error);
    return NextResponse.json({ error: error?.message || 'Failed to upload image' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const ip = getClientIp(req);
    const rateCheck = checkRateLimit('api:upload:delete', ip, { windowMs: 60 * 1000, max: 60 });
    if (!rateCheck.allowed) {
      return NextResponse.json(
        { error: 'Too many delete requests. Please wait a moment.' },
        { status: 429 }
      );
    }

    const session = await auth().catch(() => null);
    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized: Authentication required' }, { status: 401 });
    }
    const body = await req.json();
    const { url, key, bucket } = body || {};

    const target = url || key;
    if (!target) {
      return NextResponse.json({ error: 'URL or key is required for deletion' }, { status: 400 });
    }

    console.log('[API /upload DELETE] Deleting image:', target);
    const res = await deleteFromStorage(target, bucket);

    return NextResponse.json({
      ...res,
    });
  } catch (error: any) {
    console.error('[API /upload DELETE Error]:', error);
    return NextResponse.json(
      { error: error?.message || 'Failed to delete image from storage' },
      { status: 500 }
    );
  }
}
