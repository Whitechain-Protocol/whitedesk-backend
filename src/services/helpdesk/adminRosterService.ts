import { AppState, NativeEventSubscription } from 'react-native';
import { SafeSecureStore } from '../storageService';
import { STORAGE_KEYS } from './types';
import { apiClient } from '../apiClient';
import { WhiteDeskCrypto } from '../../whitedesk-sdk';
import { keystoreTicketVault } from '../keystoreTicketVault';

const STORAGE_KEY_ROSTER_STATUS = 'wb_roster_admin_status';
const STORAGE_KEY_ROSTER_SUB_STATUS = 'wb_roster_admin_sub_status';
const STORAGE_KEY_ROSTER_CUSTOM_REASON = 'wb_roster_admin_custom_reason';
const STORAGE_KEY_ROSTER_SNOOZE = 'wb_roster_admin_snooze_until';

export type AdminSubStatus = 'izinde' | 'molada' | 'diger';

/** The server keeps only the kind of break; the typed explanation never leaves the phone. */
const DUTY_STATUS: Record<AdminSubStatus, string> = { molada: 'break', izinde: 'leave', diger: 'other' };

export interface AdminBreakState {
  isActive: boolean;
  subStatus?: AdminSubStatus;
  customReason?: string;
  snoozeUntil: number | null;
}

class AdminRosterService {
  private timer: any = null;
  private autoActiveTimer: any = null;
  private appStateSubscription: NativeEventSubscription | null = null;
  private currentWhiteId: string = '';
  private currentEnterpriseBlindId: string = '';
  private currentAlias: string = '';
  private listeners: Set<(state: AdminBreakState) => void> = new Set();

  /**
   * Subscribes to admin break/active state changes.
   */
  subscribe(listener: (state: AdminBreakState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notifyListeners(state: AdminBreakState): void {
    this.listeners.forEach((cb) => {
      try { cb(state); } catch {}
    });
  }

  /**
   * Initializes admin roster status on entry and listens to app foreground events
   * (AppState active) to evaluate break return on entry (0-Polling: no idle interval).
   */
  startHeartbeat(params: {
    whiteId: string;
    enterpriseBlindId: string;
    alias?: string;
  }): void {
    this.currentWhiteId = WhiteDeskCrypto.generateBlindId(params.whiteId);
    this.currentEnterpriseBlindId = params.enterpriseBlindId;
    this.currentAlias = params.alias || '';

    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }

    // Initial heartbeat on entry
    void this.sendHeartbeat();

    // AppState listener: Admin uygulamaya giriş yaptıkça / ön plana aldıkça mola dönüşü tetiklenir!
    if (!this.appStateSubscription) {
      this.appStateSubscription = AppState.addEventListener('change', (nextState) => {
        if (nextState === 'active') {
          console.log('[AdminRosterService] App entered foreground: evaluating admin break return...');
          void this.getBreakStatus().then(() => this.sendHeartbeat());
        }
      });
    }
  }

  /** Signing out: the next person on this phone starts with his own status. */
  async clearLocalStatus(): Promise<void> {
    this.stopHeartbeat();
    this.currentWhiteId = '';
    this.currentEnterpriseBlindId = '';
    this.currentAlias = '';
    await Promise.all(
      [STORAGE_KEY_ROSTER_STATUS, STORAGE_KEY_ROSTER_SUB_STATUS, STORAGE_KEY_ROSTER_CUSTOM_REASON, STORAGE_KEY_ROSTER_SNOOZE].map(
        (key) => SafeSecureStore.deleteItemAsync(key)
      )
    );
  }

  /** A new phone takes over the status the server knows, so a break survives changing phones. */
  private async adoptServerStatus(answer: { is_active?: number; snooze_until?: number; duty_status?: string }): Promise<void> {
    if (answer.is_active === undefined) return;
    // Chosen on this phone while the answer was on its way
    if (await SafeSecureStore.getItemAsync(STORAGE_KEY_ROSTER_STATUS)) return;
    const isActive = answer.is_active === 1;
    const snoozeUntil = !isActive && answer.snooze_until ? answer.snooze_until : null;
    const subStatus = isActive
      ? undefined
      : (Object.keys(DUTY_STATUS) as AdminSubStatus[]).find((key) => DUTY_STATUS[key] === answer.duty_status) || 'molada';
    if (subStatus) await SafeSecureStore.setItemAsync(STORAGE_KEY_ROSTER_SUB_STATUS, subStatus);
    if (snoozeUntil) await SafeSecureStore.setItemAsync(STORAGE_KEY_ROSTER_SNOOZE, String(snoozeUntil));
    await SafeSecureStore.setItemAsync(STORAGE_KEY_ROSTER_STATUS, isActive ? 'active' : 'passive');
    this.notifyListeners({ isActive, subStatus, snoozeUntil });
  }

  stopHeartbeat(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.autoActiveTimer) {
      clearTimeout(this.autoActiveTimer);
      this.autoActiveTimer = null;
    }
    if (this.appStateSubscription) {
      this.appStateSubscription.remove();
      this.appStateSubscription = null;
    }
  }

  /**
   * Reads cached admin status. Automatically flips to 'active' if snooze period expired.
   */
  async getBreakStatus(): Promise<AdminBreakState> {
    try {
      const savedStatus = await SafeSecureStore.getItemAsync(STORAGE_KEY_ROSTER_STATUS);
      const savedSubStatus = await SafeSecureStore.getItemAsync(STORAGE_KEY_ROSTER_SUB_STATUS) as AdminSubStatus | null;
      const savedReason = await SafeSecureStore.getItemAsync(STORAGE_KEY_ROSTER_CUSTOM_REASON);
      const savedSnooze = await SafeSecureStore.getItemAsync(STORAGE_KEY_ROSTER_SNOOZE);
      const snoozeUntil = savedSnooze ? Number(savedSnooze) : null;

      if (savedStatus === 'passive' || savedStatus === 'break') {
        if (snoozeUntil && snoozeUntil <= Date.now()) {
          // ⏰ Süre doldu! Otomatik olarak 'Aktif' durumuna dön!
          console.log('[AdminRosterService] Snooze duration expired, automatically restoring to AKTIF.');
          await this.setBreakStatus(true);
          return { isActive: true, snoozeUntil: null };
        }
        return {
          isActive: false,
          subStatus: savedSubStatus || 'molada',
          customReason: savedReason || undefined,
          snoozeUntil,
        };
      }
      // The Founder takes tickets only after turning himself on
      const role = savedStatus ? null : await SafeSecureStore.getItemAsync(STORAGE_KEYS.ADMIN_ROLE);
      return { isActive: role !== 'founder', snoozeUntil: null };
    } catch {
      return { isActive: true, snoozeUntil: null };
    }
  }

  /**
   * Checks if break/passive period has expired upon admin entry/login.
   * If expired, automatically restores admin to 'Aktif' and dispatches online heartbeat.
   */
  async checkBreakReturnOnEntry(whiteId?: string, enterpriseBlindId?: string): Promise<boolean> {
    if (whiteId) this.currentWhiteId = whiteId;
    if (enterpriseBlindId) this.currentEnterpriseBlindId = enterpriseBlindId;
    const status = await this.getBreakStatus();
    return status.isActive;
  }

  /**
   * Updates admin status (Aktif vs Pasif: İzinde, Molada, Diğer) and duration.
   */
  async setBreakStatus(
    isActive: boolean,
    snoozeMinutes?: number,
    subStatus?: AdminSubStatus,
    customReason?: string
  ): Promise<boolean> {
    try {
      const now = Date.now();
      const snoozeUntil = (!isActive && snoozeMinutes && snoozeMinutes > 0)
        ? now + snoozeMinutes * 60 * 1000
        : null;

      if (this.autoActiveTimer) {
        clearTimeout(this.autoActiveTimer);
        this.autoActiveTimer = null;
      }

      await SafeSecureStore.setItemAsync(STORAGE_KEY_ROSTER_STATUS, isActive ? 'active' : 'passive');
      
      if (!isActive && subStatus) {
        await SafeSecureStore.setItemAsync(STORAGE_KEY_ROSTER_SUB_STATUS, subStatus);
      } else if (isActive) {
        await SafeSecureStore.deleteItemAsync(STORAGE_KEY_ROSTER_SUB_STATUS);
      }

      if (!isActive && customReason) {
        await SafeSecureStore.setItemAsync(STORAGE_KEY_ROSTER_CUSTOM_REASON, customReason);
      } else if (isActive) {
        await SafeSecureStore.deleteItemAsync(STORAGE_KEY_ROSTER_CUSTOM_REASON);
      }

      if (snoozeUntil) {
        await SafeSecureStore.setItemAsync(STORAGE_KEY_ROSTER_SNOOZE, String(snoozeUntil));
        
        // ⏰ Belirlenen süre sonunda otomatik Aktif yapacak yerel zamanlayıcı kur
        const remainingMs = snoozeUntil - now;
        if (remainingMs > 0 && remainingMs <= 2147483647) {
          this.autoActiveTimer = setTimeout(() => {
            console.log('[AdminRosterService] Timer triggered: Automatically restoring to Aktif!');
            void this.setBreakStatus(true);
          }, remainingMs);
        }
      } else {
        await SafeSecureStore.deleteItemAsync(STORAGE_KEY_ROSTER_SNOOZE);
      }

      await this.sendHeartbeat(isActive ? 1 : 0, snoozeUntil || undefined);
      this.notifyListeners({ isActive, subStatus: !isActive ? subStatus : undefined, customReason: !isActive ? customReason : undefined, snoozeUntil });
      return true;
    } catch (e) {
      console.warn('[AdminRosterService] setBreakStatus error:', e);
      return false;
    }
  }

  /**
   * Dispatches heartbeat to Cloudflare D1.
   */
  async sendHeartbeat(forceIsActive?: number, forceSnoozeUntil?: number): Promise<void> {
    if (!this.currentWhiteId) {
      const savedId = await SafeSecureStore.getItemAsync(STORAGE_KEYS.OWN_WHITE_ID).catch(() => null);
      if (savedId) this.currentWhiteId = WhiteDeskCrypto.generateBlindId(savedId);
    }
    if (!this.currentEnterpriseBlindId) {
      const savedEnt =
        (await SafeSecureStore.getItemAsync(STORAGE_KEYS.ADMIN_ENTERPRISE_BLIND_ID).catch(() => null)) ||
        (await SafeSecureStore.getItemAsync(STORAGE_KEYS.ACTIVE_TENANT_BLIND_ID).catch(() => null)) ||
        (await SafeSecureStore.getItemAsync(STORAGE_KEYS.USER_ORG_BLIND_ID).catch(() => null));
      if (savedEnt) this.currentEnterpriseBlindId = savedEnt.trim();
    }
    if (!this.currentAlias) {
      const savedAlias = await SafeSecureStore.getItemAsync(STORAGE_KEYS.CUSTOM_ALIAS).catch(() => null);
      if (savedAlias) this.currentAlias = savedAlias.trim();
    }
    if (!this.currentWhiteId || !this.currentEnterpriseBlindId) return;

    try {
      const blindId = WhiteDeskCrypto.generateBlindId(this.currentWhiteId);
      const statusKnown =
        forceIsActive !== undefined || Boolean(await SafeSecureStore.getItemAsync(STORAGE_KEY_ROSTER_STATUS));
      const { isActive, snoozeUntil, subStatus } = await this.getBreakStatus();

      const effectiveIsActive = forceIsActive !== undefined ? forceIsActive : (isActive ? 1 : 0);
      const effectiveSnoozeUntil = forceSnoozeUntil !== undefined ? forceSnoozeUntil : (snoozeUntil || undefined);

      // Count locally open tickets assigned to this admin
      const allTickets = await keystoreTicketVault.getTickets();
      const openCount = allTickets.filter(
        t => t.assigned_admin_blind_id === blindId && t.status === 'open'
      ).length;

      const cleanName = (this.currentAlias && !this.currentAlias.startsWith('blind_')) ? this.currentAlias : '';
      const res = await apiClient.sendRosterHeartbeat({
        blind_id: blindId,
        enterprise_blind_id: this.currentEnterpriseBlindId,
        name: cleanName || undefined,
        ...(statusKnown
          ? {
              is_active: effectiveIsActive,
              snooze_until: effectiveSnoozeUntil,
              duty_status: effectiveIsActive ? 'online' : DUTY_STATUS[subStatus || 'molada'],
            }
          : {}),
        open_tickets: openCount,
      });
      if (!statusKnown && res.success) await this.adoptServerStatus(res);

      console.log(`[AdminRosterService] Heartbeat sent (${effectiveIsActive === 1 ? 'AKTIF' : 'PASIF'}, open: ${openCount}):`, res);
    } catch (e) {
      console.warn('[AdminRosterService] Heartbeat failed:', e);
    }
  }
}

export const adminRosterService = new AdminRosterService();
