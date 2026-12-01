import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { auth } from '@/lib/auth';

export const dynamic = 'force-dynamic';

async function ensureCollageSettingsColumn() {
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "StudioConfig" (
      "id" TEXT PRIMARY KEY,
      "selectedEngine" TEXT NOT NULL DEFAULT 'gpt-image-2',
      "defaultResolution" TEXT NOT NULL DEFAULT '4k',
      "defaultAspectRatio" TEXT NOT NULL DEFAULT '3:4',
      "defaultModelPersonaId" TEXT,
      "globalSystemPrompt" TEXT,
      "globalNegativePrompt" TEXT,
      "apiRoute" TEXT NOT NULL DEFAULT 'generate',
      "collageSettings" TEXT,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);
  await prisma.$executeRawUnsafe(
    'ALTER TABLE "StudioConfig" ADD COLUMN IF NOT EXISTS "collageSettings" TEXT;'
  );
}

// GET /api/admin/collage-settings
export async function GET() {
  try {
    const session = await auth();
    if ((session?.user as any)?.role !== 'admin') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    await ensureCollageSettingsColumn();

    const rows: any[] = await prisma.$queryRawUnsafe(`
      SELECT "collageSettings" FROM "StudioConfig" WHERE "id" = 'global_studio_config' LIMIT 1;
    `);

    const raw = rows?.[0]?.collageSettings;
    if (!raw) {
      return NextResponse.json({ settings: null });
    }

    try {
      return NextResponse.json({ settings: JSON.parse(raw) });
    } catch {
      return NextResponse.json({ settings: null });
    }
  } catch (error: any) {
    console.warn('[GET /api/admin/collage-settings]:', error?.message || error);
    return NextResponse.json({ settings: null }, { status: 200 });
  }
}

// POST /api/admin/collage-settings
export async function POST(req: NextRequest) {
  try {
    const session = await auth();
    if ((session?.user as any)?.role !== 'admin') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    await ensureCollageSettingsColumn();

    const body = await req.json();
    const settingsPayload = body?.settings ?? body;
    if (!settingsPayload || typeof settingsPayload !== 'object') {
      return NextResponse.json({ error: 'Invalid settings payload' }, { status: 400 });
    }

    const serialized = JSON.stringify(settingsPayload);

    await prisma.$executeRawUnsafe(
      `
      INSERT INTO "StudioConfig" ("id", "collageSettings", "updatedAt")
      VALUES ('global_studio_config', $1, NOW())
      ON CONFLICT ("id") DO UPDATE SET
        "collageSettings" = EXCLUDED."collageSettings",
        "updatedAt" = NOW();
      `,
      serialized
    );

    return NextResponse.json({ success: true, settings: settingsPayload });
  } catch (error: any) {
    console.error('[POST /api/admin/collage-settings error]:', error);
    return NextResponse.json(
      { error: error?.message || 'Failed to save collage settings' },
      { status: 500 }
    );
  }
}
