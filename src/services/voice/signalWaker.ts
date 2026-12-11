import { WhiteDeskCrypto } from '../../whitedesk-sdk';

const RELAY_WS_URL = (process.env.EXPO_PUBLIC_DO_RELAY_URL || 'https://api.whitedesk.one')
  .replace(/^http/, 'ws')
  .replace(/\/$/, '');

/** Safety read while the live connection is healthy, in case a signal was lost. */
const HEALTHY_READ_MS = 10_000;
const RECONNECT_MS = 5_000;
/** The watcher's timer stopped ticking: the call is over. */
const IDLE_CLOSE_MS = 4_000;

/**
 * Tells the call and radio watchers when the room really changed, so they do not read the server every tick.
 * Without a live connection every tick reads again, exactly as before.
 */
class SignalWaker {
  private room = '';
  private ws: WebSocket | null = null;
  private open = false;
  private woken = true;
  private lastReadAt = 0;
  private lastTickAt = 0;
  private lastConnectAt = 0;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;

  /** Called on every tick of a watcher. */
  shouldRead(roomName: string, ownBlindId: string): boolean {
    const now = Date.now();
    this.lastTickAt = now;
    if (this.room !== roomName) {
      this.close();
      this.room = roomName;
      this.woken = true;
    }
    if (!this.ws && now - this.lastConnectAt >= RECONNECT_MS) this.connect(ownBlindId);
    if (!this.idleTimer) this.idleTimer = setTimeout(() => this.closeWhenIdle(), IDLE_CLOSE_MS);

    if (this.open && !this.woken && now - this.lastReadAt < HEALTHY_READ_MS) return false;
    this.woken = false;
    this.lastReadAt = now;
    return true;
  }

  /** The last answer was inconclusive: read again on the next tick. */
  readAgain(): void {
    this.woken = true;
  }

  private connect(ownBlindId: string): void {
    this.lastConnectAt = Date.now();
    try {
      const own = ownBlindId ? WhiteDeskCrypto.generateBlindId(ownBlindId).toLowerCase() : 'guest';
      const ws = new WebSocket(`${RELAY_WS_URL}/ws?room=${encodeURIComponent(this.room)}&whiteId=${encodeURIComponent(own)}`);
      this.ws = ws;
      // The server greets a room connection, so a server without room signals never counts as healthy
      ws.onmessage = () => {
        if (this.ws !== ws) return;
        this.open = true;
        this.woken = true;
      };
      ws.onerror = () => {};
      ws.onclose = () => {
        if (this.ws !== ws) return;
        this.ws = null;
        this.open = false;
      };
    } catch {
      this.ws = null;
    }
  }

  private closeWhenIdle(): void {
    this.idleTimer = null;
    if (Date.now() - this.lastTickAt >= IDLE_CLOSE_MS) {
      this.close();
      return;
    }
    this.idleTimer = setTimeout(() => this.closeWhenIdle(), IDLE_CLOSE_MS);
  }

  private close(): void {
    const ws = this.ws;
    this.ws = null;
    this.open = false;
    this.room = '';
    this.lastConnectAt = 0;
    try {
      ws?.close();
    } catch {}
  }
}

export const signalWaker = new SignalWaker();
