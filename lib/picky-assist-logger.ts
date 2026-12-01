import fs from 'fs';
import path from 'path';
import prisma from '@/lib/prisma';

export interface RecordedRequest {
  id: string;
  timestamp: string;
  expiresAt?: string;
  method: string;
  url: string;
  ip: string;
  headers: Record<string, string>;
  query: Record<string, string>;
  body: any;
  rawBody?: string;
  responseStatus: number;
  detectedType?: string;
  mappingResult?: any;
}

export interface PickyLogCleanupResult {
  deleted: number;
  skipped?: boolean;
  source?: string;
  error?: string;
}

const DEFAULT_RETENTION_DAYS = 30;
const CLEANUP_THROTTLE_MS = 6 * 60 * 60 * 1000; // 6 hours for Option B throttled fallback
const SENSITIVE_HEADER_KEYS = new Set([
  'authorization',
  'x-api-key',
  'cookie',
  'set-cookie',
  'x-picky-assist-signature',
]);

// In serverless environments (Vercel), process.cwd() is read-only.
// File fallback is used only when the PostgreSQL table has not been pushed yet.
const IS_SERVERLESS = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
const LOG_FILE = IS_SERVERLESS
  ? path.join('/tmp', 'picky-assist-requests.json')
  : path.join(process.cwd(), 'app', 'api', 'admin', 'picky-test', 'requests.json');

interface CleanupState {
  lastCleanupAt: number;
  lastCleanupDeletedCount: number;
  inFlight: Promise<PickyLogCleanupResult> | null;
}

declare global {
  var __pickyRequestStore: RecordedRequest[] | undefined;
  var __pickyLogCleanupState: CleanupState | undefined;
  var __pickyLogSchedulerState:
    | {
        started: boolean;
        nextRunAt: string | null;
      }
    | undefined;
}

let inMemoryStore: RecordedRequest[] = global.__pickyRequestStore || [];
global.__pickyRequestStore = inMemoryStore;

const cleanupState: CleanupState = global.__pickyLogCleanupState || {
  lastCleanupAt: 0,
  lastCleanupDeletedCount: 0,
  inFlight: null,
};
global.__pickyLogCleanupState = cleanupState;

try {
  if (fs.existsSync(LOG_FILE)) {
    const data = fs.readFileSync(LOG_FILE, 'utf-8');
    const parsed = JSON.parse(data);
    if (Array.isArray(parsed)) {
      inMemoryStore = parsed;
      global.__pickyRequestStore = inMemoryStore;
    }
  }
} catch {
  // in-memory fallback
}

export function getPickyLogRetentionDays(): number {
  const raw = parseInt(process.env.PICKY_LOG_RETENTION_DAYS || '', 10);
  if (Number.isFinite(raw) && raw >= 1 && raw <= 365) {
    return raw;
  }
  return DEFAULT_RETENTION_DAYS;
}

export function computeExpiresAt(fromDate: Date = new Date()): Date {
  const days = getPickyLogRetentionDays();
  return new Date(fromDate.getTime() + days * 24 * 60 * 60 * 1000);
}

export function sanitizeHeaders(headers: Record<string, string> = {}): Record<string, string> {
  const clean: Record<string, string> = {};
  for (const [key, val] of Object.entries(headers)) {
    clean[key] = SENSITIVE_HEADER_KEYS.has(key.toLowerCase()) ? '[redacted]' : val;
  }
  return clean;
}

function getPickyLogDelegate(): any | null {
  return (prisma as any)?.pickyAssistOrderLog ?? null;
}

function isTableMissingOrClientOutdated(err: any): boolean {
  const code = err?.code;
  const msg = String(err?.message || '');
  return (
    code === 'P2021' ||
    code === 'P2022' ||
    msg.includes('PickyAssistOrderLog') ||
    msg.includes('does not exist')
  );
}

function pruneInMemoryStore(nowMs: number = Date.now()) {
  const retentionMs = getPickyLogRetentionDays() * 24 * 60 * 60 * 1000;
  inMemoryStore = inMemoryStore.filter((item) => {
    const expMs = item.expiresAt
      ? new Date(item.expiresAt).getTime()
      : new Date(item.timestamp).getTime() + retentionMs;
    return Number.isFinite(expMs) ? expMs > nowMs : true;
  });
  global.__pickyRequestStore = inMemoryStore;
}

function saveToFileFallback(store: RecordedRequest[]) {
  try {
    const dir = path.dirname(LOG_FILE);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(LOG_FILE, JSON.stringify(store.slice(0, 50), null, 2), 'utf-8');
  } catch {
    // ignore read-only fs errors
  }
}

function extractOrderReference(req: RecordedRequest): string | null {
  const ref =
    req.mappingResult?.orderMeta?.orderId ||
    req.body?.order_reference ||
    req.body?.order_id ||
    req.body?.order?.order_reference ||
    req.body?.order?.order_id;
  return ref ? String(ref).trim().slice(0, 120) : null;
}

function extractCustomerPhone(req: RecordedRequest): string | null {
  const phone =
    req.mappingResult?.orderMeta?.customerPhone ||
    req.body?.customer?.phone ||
    req.body?.phone;
  return phone ? String(phone).trim().slice(0, 64) : null;
}

function mapDbRowToRecordedRequest(row: any): RecordedRequest {
  return {
    id: row.id,
    timestamp: row.timestamp instanceof Date ? row.timestamp.toISOString() : String(row.timestamp),
    expiresAt: row.expiresAt instanceof Date ? row.expiresAt.toISOString() : String(row.expiresAt),
    method: row.method || 'POST',
    url: row.url || '/api/webhooks/picky-assist',
    ip: row.ip || '127.0.0.1',
    headers: (row.headers as Record<string, string>) || {},
    query: (row.query as Record<string, string>) || {},
    body: row.body ?? {},
    rawBody: row.rawBody || undefined,
    responseStatus: typeof row.responseStatus === 'number' ? row.responseStatus : 200,
    detectedType: row.detectedType || undefined,
    mappingResult: row.mappingResult ?? undefined,
  };
}

export function detectPayloadType(body: any): string {
  if (!body || typeof body !== 'object') return 'Plain/Unknown';
  if (body.items && Array.isArray(body.items)) return 'WhatsApp Catalog Order';
  if (body.product_items && Array.isArray(body.product_items)) return 'WhatsApp Product Items Order';
  if (body.order && (body.order.items || body.order.product_items)) return 'WhatsApp Nested Order';
  if (body.event && body.product) return `Product Event (${body.event})`;
  if (body.product_retailer_id !== undefined && (body.quantity !== undefined || body.qty !== undefined)) return 'Catalog Single Item Purchase';
  if ((body.stock_code !== undefined || body.code1 !== undefined) && (body.quantity !== undefined || body.qty_change !== undefined)) return 'Direct Stock Update / Sale';
  if (body.result === '' && Object.keys(body).length === 1) return 'Picky Assist Empty Webhook Ping';
  if (body.order_id !== undefined || body.order_reference !== undefined) return 'Picky Assist Order Event';
  return 'Custom JSON Object';
}

/**
 * Deletes expired Picky Assist logs from PostgreSQL (`expiresAt < now`) and memory.
 * When `force` is false (Option B), throttles runs to once every 6 hours and avoids blocking requests.
 */
export async function cleanupExpiredPickyLogs(options: {
  force?: boolean;
  source?: string;
} = {}): Promise<PickyLogCleanupResult> {
  const { force = false, source = 'manual' } = options;
  const nowMs = Date.now();

  if (!force && cleanupState.lastCleanupAt > 0 && nowMs - cleanupState.lastCleanupAt < CLEANUP_THROTTLE_MS) {
    return { deleted: 0, skipped: true, source };
  }

  if (cleanupState.inFlight) {
    return cleanupState.inFlight;
  }

  const run = (async (): Promise<PickyLogCleanupResult> => {
    try {
      const now = new Date();
      pruneInMemoryStore(now.getTime());

      const delegate = getPickyLogDelegate();
      if (!delegate) {
        cleanupState.lastCleanupAt = Date.now();
        return { deleted: 0, skipped: true, source };
      }

      const res = await delegate.deleteMany({
        where: {
          expiresAt: { lt: now },
        },
      });

      const deletedCount = typeof res?.count === 'number' ? res.count : 0;
      cleanupState.lastCleanupAt = Date.now();
      cleanupState.lastCleanupDeletedCount = deletedCount;

      if (deletedCount > 0) {
        console.log(`[PickyLogCleanup:${source}] Deleted ${deletedCount} expired order log(s).`);
      }
      return { deleted: deletedCount, source };
    } catch (err: any) {
      if (!isTableMissingOrClientOutdated(err)) {
        console.warn(`[PickyLogCleanup:${source}] Cleanup warning:`, err?.message || err);
      }
      return { deleted: 0, source, error: err?.message || 'Cleanup failed' };
    } finally {
      cleanupState.inFlight = null;
    }
  })();

  cleanupState.inFlight = run;
  return run;
}

export function getPickyLogRetentionInfo() {
  return {
    retentionDays: getPickyLogRetentionDays(),
    throttleHours: CLEANUP_THROTTLE_MS / (60 * 60 * 1000),
    lastCleanupAt: cleanupState.lastCleanupAt > 0 ? new Date(cleanupState.lastCleanupAt).toISOString() : null,
    lastCleanupDeletedCount: cleanupState.lastCleanupDeletedCount,
    schedulerActive: Boolean(global.__pickyLogSchedulerState?.started),
    nextScheduledCleanupAt: global.__pickyLogSchedulerState?.nextRunAt || null,
  };
}

export async function saveRequest(req: RecordedRequest): Promise<void> {
  const createdDate = req.timestamp ? new Date(req.timestamp) : new Date();
  const safeTimestamp = Number.isFinite(createdDate.getTime()) ? createdDate : new Date();
  const expiresDate = req.expiresAt ? new Date(req.expiresAt) : computeExpiresAt(safeTimestamp);

  const normalizedReq: RecordedRequest = {
    ...req,
    timestamp: safeTimestamp.toISOString(),
    expiresAt: expiresDate.toISOString(),
    detectedType: req.detectedType || detectPayloadType(req.body),
    headers: sanitizeHeaders(req.headers || {}),
  };

  inMemoryStore.unshift(normalizedReq);
  if (inMemoryStore.length > 50) {
    inMemoryStore = inMemoryStore.slice(0, 50);
  }
  global.__pickyRequestStore = inMemoryStore;

  const delegate = getPickyLogDelegate();
  if (delegate) {
    try {
      await delegate.upsert({
        where: { id: normalizedReq.id },
        create: {
          id: normalizedReq.id,
          timestamp: safeTimestamp,
          method: normalizedReq.method || 'POST',
          url: normalizedReq.url || '/api/webhooks/picky-assist',
          ip: normalizedReq.ip || null,
          detectedType: normalizedReq.detectedType || null,
          orderReference: extractOrderReference(normalizedReq),
          customerPhone: extractCustomerPhone(normalizedReq),
          actionTaken: normalizedReq.mappingResult?.actionTaken || null,
          success: Boolean(normalizedReq.mappingResult?.success),
          responseStatus: normalizedReq.responseStatus ?? 200,
          headers: normalizedReq.headers,
          query: normalizedReq.query || {},
          body: normalizedReq.body ?? {},
          rawBody: normalizedReq.rawBody || null,
          mappingResult: normalizedReq.mappingResult ?? null,
          expiresAt: expiresDate,
        },
        update: {
          mappingResult: normalizedReq.mappingResult ?? null,
          actionTaken: normalizedReq.mappingResult?.actionTaken || null,
          success: Boolean(normalizedReq.mappingResult?.success),
          responseStatus: normalizedReq.responseStatus ?? 200,
        },
      });
      // Non-blocking Option B throttled cleanup
      cleanupExpiredPickyLogs({ force: false, source: 'webhook_save' }).catch(() => {});
      return;
    } catch (err: any) {
      if (!isTableMissingOrClientOutdated(err)) {
        console.error('[PickyLogStore] Failed saving request log to DB:', err?.message || err);
      }
    }
  }

  // Fallback for pre-migration / unavailable DB
  saveToFileFallback(inMemoryStore);
}

export async function updateRecordedRequest(id: string, updates: Partial<RecordedRequest>): Promise<void> {
  const index = inMemoryStore.findIndex((r) => r.id === id);
  if (index !== -1) {
    inMemoryStore[index] = { ...inMemoryStore[index], ...updates };
    global.__pickyRequestStore = inMemoryStore;
  }

  const delegate = getPickyLogDelegate();
  if (delegate) {
    try {
      const data: Record<string, any> = {};
      if (updates.mappingResult !== undefined) {
        data.mappingResult = updates.mappingResult;
        data.actionTaken = updates.mappingResult?.actionTaken || null;
        data.success = Boolean(updates.mappingResult?.success);
      }
      if (updates.responseStatus !== undefined) {
        data.responseStatus = updates.responseStatus;
      }
      if (Object.keys(data).length > 0) {
        await delegate.updateMany({
          where: { id },
          data,
        });
      }
      return;
    } catch (err: any) {
      if (!isTableMissingOrClientOutdated(err)) {
        console.warn('[PickyLogStore] Failed updating DB log:', err?.message || err);
      }
    }
  }

  saveToFileFallback(inMemoryStore);
}

export async function getRecordedRequests(limit: number = 200): Promise<RecordedRequest[]> {
  // Trigger throttled Option B cleanup in background while loading logs
  cleanupExpiredPickyLogs({ force: false, source: 'logs_read' }).catch(() => {});

  const delegate = getPickyLogDelegate();
  if (delegate) {
    try {
      const rows = await delegate.findMany({
        where: {
          expiresAt: { gt: new Date() },
        },
        orderBy: { createdAt: 'desc' },
        take: Math.min(500, Math.max(1, limit)),
      });
      return rows.map(mapDbRowToRecordedRequest);
    } catch (err: any) {
      if (!isTableMissingOrClientOutdated(err)) {
        console.warn('[PickyLogStore] DB read fallback to memory/file:', err?.message || err);
      }
    }
  }

  try {
    if (fs.existsSync(LOG_FILE)) {
      const data = fs.readFileSync(LOG_FILE, 'utf-8');
      const parsed = JSON.parse(data);
      if (Array.isArray(parsed)) {
        inMemoryStore = parsed;
      }
    }
  } catch {
    // fallback to inMemoryStore
  }

  pruneInMemoryStore();
  return inMemoryStore.slice(0, limit);
}

export async function getRecordedRequestById(id: string): Promise<RecordedRequest | null> {
  const delegate = getPickyLogDelegate();
  if (delegate) {
    try {
      const row = await delegate.findFirst({
        where: {
          id,
          expiresAt: { gt: new Date() },
        },
      });
      if (row) return mapDbRowToRecordedRequest(row);
    } catch (err: any) {
      if (!isTableMissingOrClientOutdated(err)) {
        console.warn('[PickyLogStore] DB lookup fallback:', err?.message || err);
      }
    }
  }

  pruneInMemoryStore();
  return inMemoryStore.find((r) => r.id === id) || null;
}

export async function clearRecordedRequests(): Promise<void> {
  inMemoryStore = [];
  global.__pickyRequestStore = [];

  const delegate = getPickyLogDelegate();
  if (delegate) {
    try {
      await delegate.deleteMany({});
    } catch (err: any) {
      if (!isTableMissingOrClientOutdated(err)) {
        console.warn('[PickyLogStore] DB clear warning:', err?.message || err);
      }
    }
  }

  try {
    if (fs.existsSync(LOG_FILE)) {
      fs.writeFileSync(LOG_FILE, JSON.stringify([], null, 2), 'utf-8');
    }
  } catch {
    // ignore
  }
}
