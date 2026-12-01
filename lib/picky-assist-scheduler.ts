import { cleanupExpiredPickyLogs } from '@/lib/picky-assist-logger';

const IST_OFFSET_MS = 330 * 60 * 1000; // UTC+05:30
const DEFAULT_CLEANUP_HOUR_IST = 3; // 03:00 AM IST daily
const STARTUP_SWEEP_DELAY_MS = 30 * 1000; // 30s after server boot

/**
 * Computes milliseconds until the next occurrence of targetHourIST (0-23) in IST (UTC+05:30),
 * safe on UTC Linux/Alpine Docker containers regardless of host OS timezone.
 */
export function getMsUntilNextIstRun(
  now: Date = new Date(),
  targetHourIst: number = getTargetCleanupHourIst()
): number {
  const istNow = new Date(now.getTime() + IST_OFFSET_MS);
  const istTarget = new Date(istNow.getTime());
  istTarget.setUTCHours(targetHourIst, 0, 0, 0);

  if (istTarget.getTime() <= istNow.getTime() + 1000) {
    istTarget.setUTCDate(istTarget.getUTCDate() + 1);
  }

  return Math.max(60_000, istTarget.getTime() - istNow.getTime());
}

export function getTargetCleanupHourIst(): number {
  const raw = parseInt(process.env.PICKY_LOG_CLEANUP_HOUR_IST || '', 10);
  if (Number.isFinite(raw) && raw >= 0 && raw <= 23) {
    return raw;
  }
  return DEFAULT_CLEANUP_HOUR_IST;
}

/**
 * Starts the daily background cleanup scheduler inside long-running VPS/Docker Node servers
 * (`node server.js`). Safe against HMR duplicate timers and build-phase hangs (`.unref()`).
 */
export function startPickyLogAutoCleanupScheduler(): void {
  if (process.env.VERCEL || process.env.DISABLE_INTERNAL_SCHEDULER === 'true') {
    return;
  }

  if (global.__pickyLogSchedulerState?.started) {
    return;
  }

  global.__pickyLogSchedulerState = {
    started: true,
    nextRunAt: null,
  };

  // Initial startup sweep catches rows that expired while container was stopped/restarting
  const startupTimer = setTimeout(() => {
    cleanupExpiredPickyLogs({ force: true, source: 'vps_startup' }).catch(() => {});
  }, STARTUP_SWEEP_DELAY_MS);
  if (typeof startupTimer.unref === 'function') {
    startupTimer.unref();
  }

  const scheduleNextDailyRun = () => {
    const delayMs = getMsUntilNextIstRun(new Date());
    const nextRunDate = new Date(Date.now() + delayMs);
    if (global.__pickyLogSchedulerState) {
      global.__pickyLogSchedulerState.nextRunAt = nextRunDate.toISOString();
    }

    const dailyTimer = setTimeout(async () => {
      try {
        await cleanupExpiredPickyLogs({ force: true, source: 'vps_daily_auto' });
      } finally {
        scheduleNextDailyRun();
      }
    }, delayMs);

    if (typeof dailyTimer.unref === 'function') {
      dailyTimer.unref();
    }
  };

  scheduleNextDailyRun();
  console.log(
    `[PickyLogScheduler] VPS daily auto-cleanup armed for ${String(getTargetCleanupHourIst()).padStart(2, '0')}:00 IST (next run: ${global.__pickyLogSchedulerState.nextRunAt}).`
  );
}
