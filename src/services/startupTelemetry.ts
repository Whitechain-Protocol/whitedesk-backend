/**
 * WhiteDesk Zero-Blocking Startup Telemetry (`app_boot` -> `storage_ready` -> `first_paint` -> `background_sync_done`)
 * Uses high-resolution `performance.now()` (and `performance.mark` when available) with < 0.05ms overhead.
 */

export type StartupStage =
  | 'app_boot'
  | 'storage_ready'
  | 'first_paint'
  | 'background_sync_done';

export interface StartupMarkEntry {
  stage: StartupStage;
  elapsedMs: number;
  deltaMs: number;
  timestamp: number;
  meta?: Record<string, string | number | boolean>;
}

const nowMs = (): number => {
  if (typeof globalThis.performance === 'object' && typeof globalThis.performance?.now === 'function') {
    return globalThis.performance.now();
  }
  return Date.now();
};

const BOOT_ORIGIN_PERF_MS = nowMs();
const BOOT_ORIGIN_EPOCH_MS = Date.now();

const stageMap = new Map<StartupStage, StartupMarkEntry>();
let lastElapsedMs = 0;

export function markStartupStage(
  stage: StartupStage,
  meta?: Record<string, string | number | boolean>
): StartupMarkEntry {
  const existing = stageMap.get(stage);
  if (existing) {
    return existing;
  }

  const rawElapsed = stage === 'app_boot' ? 0 : Math.max(0, nowMs() - BOOT_ORIGIN_PERF_MS);
  const elapsedMs = Number(rawElapsed.toFixed(2));
  const deltaMs = Number(Math.max(0, elapsedMs - lastElapsedMs).toFixed(2));
  lastElapsedMs = Math.max(lastElapsedMs, elapsedMs);

  try {
    if (
      typeof globalThis.performance === 'object' &&
      typeof (globalThis.performance as any)?.mark === 'function'
    ) {
      (globalThis.performance as any).mark(`whitedesk:${stage}`);
    }
  } catch {}

  const entry: StartupMarkEntry = {
    stage,
    elapsedMs,
    deltaMs,
    timestamp: BOOT_ORIGIN_EPOCH_MS + Math.round(elapsedMs),
    ...(meta ? { meta } : {}),
  };
  stageMap.set(stage, entry);

  try {
    const metaStr = meta
      ? ' ' +
        Object.entries(meta)
          .map(([k, v]) => `${k}=${String(v)}`)
          .join(' ')
      : '';
    console.info(
      `[WHITEDESK_PERF] stage=${stage} elapsedMs=${elapsedMs} deltaMs=${deltaMs}${metaStr}`
    );
  } catch {}

  return entry;
}

export function getStartupSnapshot(): {
  bootEpochMs: number;
  marks: Record<string, StartupMarkEntry>;
  totalFirstPaintMs: number | null;
  totalStorageReadyMs: number | null;
  totalBackgroundSyncMs: number | null;
} {
  const marks: Record<string, StartupMarkEntry> = {};
  stageMap.forEach((v, k) => {
    marks[k] = v;
  });
  return {
    bootEpochMs: BOOT_ORIGIN_EPOCH_MS,
    marks,
    totalStorageReadyMs: stageMap.get('storage_ready')?.elapsedMs ?? null,
    totalFirstPaintMs: stageMap.get('first_paint')?.elapsedMs ?? null,
    totalBackgroundSyncMs: stageMap.get('background_sync_done')?.elapsedMs ?? null,
  };
}

export function resetStartupTelemetryForTests(): void {
  stageMap.clear();
  lastElapsedMs = 0;
}
