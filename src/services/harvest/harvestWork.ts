import { SafeSecureStore } from '../storageService';
import { federalHarvestService } from './federalHarvestService';
import { answerHarvestOrders } from './harvestDevice';

/**
 * Runs what `GET /api/auth/me` announced: hand over the own tickets, or collect packages that are ready.
 * The note is kept on the phone until the work is done, so a lost connection or a closed app does not end it.
 */
const PENDING_KEY = 'whitedesk_harvest_pending';
const RETRY_MS = 2 * 60_000;
const MAX_RETRIES = 5;

let running: Promise<void> | null = null;
let retries = 0;
let timer: ReturnType<typeof setTimeout> | null = null;

async function run(): Promise<void> {
  const pending = await SafeSecureStore.getItemAsync(PENDING_KEY);
  if (!pending) return;
  let done = false;
  try {
    const answered = await answerHarvestOrders();
    done = (await federalHarvestService.collectAll()) && answered;
  } catch (e) {
    console.warn('[harvest] work will be tried again:', e);
  }
  if (done) {
    retries = 0;
    // A new announcement during the work stays
    if ((await SafeSecureStore.getItemAsync(PENDING_KEY)) === pending) await SafeSecureStore.deleteItemAsync(PENDING_KEY);
  } else if (retries < MAX_RETRIES && !timer) {
    retries++;
    timer = setTimeout(() => {
      timer = null;
      void resumeHarvestWork();
    }, RETRY_MS);
  }
}

/** Continues unfinished work; costs one local read when there is none. */
export function resumeHarvestWork(): Promise<void> {
  if (!running) {
    running = run().finally(() => {
      running = null;
    });
  }
  return running;
}

let announced: Promise<void> = Promise.resolve();

export function announceHarvestWork(work?: { tasks?: number; ready?: number } | null): Promise<void> {
  if (!work || !(Number(work.tasks) > 0 || Number(work.ready) > 0)) return Promise.resolve();
  announced = (async () => {
    await SafeSecureStore.setItemAsync(PENDING_KEY, String(Date.now()));
    if (running) await running;
    await resumeHarvestWork();
  })().catch((e) => console.warn('[harvest] announcement failed:', e));
  return announced;
}

/** For the task without a screen: ends only when the announced work has ended. */
export async function finishHarvestWork(): Promise<void> {
  await announced;
  await resumeHarvestWork();
}
