import { DeviceEventEmitter } from 'react-native';
import { SafeSecureStore } from './storageService';
import { WhiteDeskCrypto } from '../whitedesk-sdk';
import { invalidateHelpDeskRoleCache } from './helpDeskService';
import { onAuthorityChange, AuthorityChangeEvent } from './helpdesk/authorityCheckPolicy';
import { resumeHarvestWork } from './harvest/harvestWork';
import { helpDeskAuthService } from './helpdesk/helpDeskAuthService';

export interface AuthActionPayload {
  /** REMOVED: the enterprise deleted this user and its data was erased from the phone */
  action: 'PROMOTE' | 'REVOKE' | 'REMOVED';
  targetWhiteId: string;
  targetRole?: 'admin' | 'global_admin' | 'none';
  tenantBlindId: string;
  enterpriseName?: string;
  timestamp: number;
}

type AuthActionListener = (action: AuthActionPayload) => void;

const STORAGE_KEYS = {
  ADMIN_ROLE: 'inwhite_helpdesk_admin_role',
  ADMIN_ENTERPRISE_BLIND_ID: 'inwhite_helpdesk_admin_enterprise_blind_id',
  ADMIN_ORG_PUB: 'inwhite_helpdesk_admin_org_pub',
  ADMIN_ENTERPRISE_NAME: 'inwhite_helpdesk_admin_enterprise_name',
  ADMIN_WHITE_ID: 'inwhite_helpdesk_admin_white_id',
  CUSTOM_ALIAS: 'inwhite_helpdesk_custom_alias',
};

// Configurable endpoint for Cloudflare Worker & Durable Object Relay
const RELAY_BASE_URL =
  process.env.EXPO_PUBLIC_DO_RELAY_URL || 'https://api.whitedesk.one';

class EphemeralAuthService {
  private ws: WebSocket | null = null;
  private ownWhiteId: string = '';
  private ownRole: string = 'user';
  private tenantBlindId: string = 'default';
  private listeners: Set<AuthActionListener> = new Set();
  private reconnectTimer: any = null;
  private isDestroyed: boolean = false;
  private isListening: boolean = false;

  /**
   * Initializes real-time Durable Object listener for this client enclave.
   */
  public init(ownWhiteId: string, currentRole: string = 'user', tenantBlindId: string = 'default') {
    this.ownWhiteId = ownWhiteId ? WhiteDeskCrypto.generateBlindId(ownWhiteId).toLowerCase() : '';
    this.ownRole = currentRole;
    this.tenantBlindId = tenantBlindId || 'default';
    this.isDestroyed = false;

    if (!this.ownWhiteId) return;

    if (!this.isListening) {
      this.isListening = true;
      onAuthorityChange((e) => void this.handleAuthorityChange(e));
      // Silent push while the app is running; a closed app finds the stored flag at its next start
      DeviceEventEmitter.addListener('onAuthorityRefresh', () => void this.refreshAuthority());
      void resumeHarvestWork();
    }
    this.connectWebSocket();
  }

  /**
   * Subscribes UI or services to real-time promotion/revocation events.
   */
  public addListener(listener: AuthActionListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Connects to the Cloudflare Durable Object via WebSocket.
   */
  private connectWebSocket() {
    if (this.isDestroyed || !this.ownWhiteId) return;

    try {
      if (this.ws) {
        try {
          this.ws.close();
        } catch {}
        this.ws = null;
      }

      const wsProtocol = RELAY_BASE_URL.startsWith('https') ? 'wss:' : 'ws:';
      const cleanHost = RELAY_BASE_URL.replace(/^https?:\/\//, '').replace(/\/$/, '');
      const wsUrl = `${wsProtocol}//${cleanHost}/ws?whiteId=${encodeURIComponent(
        this.ownWhiteId
      )}&role=${encodeURIComponent(this.ownRole)}&tenant=${encodeURIComponent(
        this.tenantBlindId
      )}`;

      this.ws = new WebSocket(wsUrl);

      this.ws.onopen = () => {
        // Send initial keepalive
        this.sendPing();
      };

      this.ws.onmessage = async (event) => {
        try {
          const data = JSON.parse(event.data);
          if (data?.type === 'AUTH_ACTION' || data?.type === 'AUTH_REFRESH') await this.refreshAuthority();
        } catch (err) {
          console.warn('[EphemeralAuth] Message parse error:', err);
        }
      };

      this.ws.onerror = (e) => {
        // Silent error handler; will fallback to HTTP or reconnect
      };

      this.ws.onclose = () => {
        this.ws = null;
        if (!this.isDestroyed) {
          // Reconnect with backoff
          clearTimeout(this.reconnectTimer);
          this.reconnectTimer = setTimeout(() => this.connectWebSocket(), 15_000);
        }
      };
    } catch (e) {
      // Ignore initial connection failure in offline mode
    }
  }

  private sendPing() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(JSON.stringify({ type: 'PING' }));
      } catch {}
    }
  }

  /**
   * Security Rule (Y2/Y3): a WebSocket message or a push is only a wakeup. The role is always re-read from
   * `GET /api/auth/me`; listeners hear about it only when something really changed.
   */
  public async refreshAuthority(): Promise<void> {
    await helpDeskAuthService.syncAuthoritativeRoleFromServer();
  }

  private async handleAuthorityChange(e: AuthorityChangeEvent): Promise<void> {
    if (!this.ownWhiteId) return;
    if (e.role === 'none' && e.previousRole !== 'none') await this.wipeLocalAdminVault();
    this.ownRole = e.role === 'none' ? 'user' : e.role;
    invalidateHelpDeskRoleCache();
    const action: AuthActionPayload = {
      action: e.removedFromEnterprise ? 'REMOVED' : e.role === 'none' ? 'REVOKE' : 'PROMOTE',
      targetWhiteId: this.ownWhiteId,
      targetRole: e.role === 'founder' ? 'global_admin' : e.role,
      tenantBlindId: e.enterpriseBlindId || this.tenantBlindId,
      enterpriseName: e.enterpriseName || undefined,
      timestamp: Date.now(),
    };
    for (const listener of this.listeners) {
      try {
        listener(action);
      } catch (err) {
        console.warn('[EphemeralAuth] Listener error:', err);
      }
    }
  }

  /**
   * Complete remote vault wipe: Clears all local admin tokens, returning device to pure User role.
   */
  public async wipeLocalAdminVault() {
    await SafeSecureStore.deleteItemAsync(STORAGE_KEYS.ADMIN_ROLE);
    await SafeSecureStore.deleteItemAsync(STORAGE_KEYS.ADMIN_ENTERPRISE_NAME);
    await SafeSecureStore.deleteItemAsync(STORAGE_KEYS.ADMIN_ENTERPRISE_BLIND_ID);
    await SafeSecureStore.deleteItemAsync(STORAGE_KEYS.ADMIN_WHITE_ID);
    await SafeSecureStore.deleteItemAsync(STORAGE_KEYS.ADMIN_ORG_PUB);
    await SafeSecureStore.deleteItemAsync(STORAGE_KEYS.CUSTOM_ALIAS);
    await SafeSecureStore.deleteItemAsync('inwhite_helpdesk_admin_role');
    await SafeSecureStore.deleteItemAsync('inwhite_helpdesk_admin_enterprise_name');

    await SafeSecureStore.setItemAsync(STORAGE_KEYS.ADMIN_ROLE, 'none');
    this.ownRole = 'user';
    invalidateHelpDeskRoleCache();
  }

  public destroy() {
    this.isDestroyed = true;
    clearTimeout(this.reconnectTimer);
    if (this.ws) {
      try {
        this.ws.close();
      } catch {}
      this.ws = null;
    }
    this.listeners.clear();
  }
}

export const ephemeralAuthService = new EphemeralAuthService();
