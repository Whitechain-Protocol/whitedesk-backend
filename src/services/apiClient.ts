import { pushClient } from './pushClient';
import { relayClient, RelayInboxMessage } from './relayClient';
import { signedApiFetch } from './helpdesk/db';
import { i18nService } from './i18nService';

/**
 * WhiteDesk Sovereign Client API Gateway (100% P-256 Signed Requests)
 */

const DEFAULT_BACKEND_URL = process.env.EXPO_PUBLIC_BACKEND_URL || 'https://api.whitedesk.one';
const SIGNAL_RELAY_BACKEND_URL = DEFAULT_BACKEND_URL;

export const apiClient = {
  async checkBackendHealth(backendUrl: string = SIGNAL_RELAY_BACKEND_URL): Promise<boolean> {
    try {
      const sanitizedUrl = (backendUrl || SIGNAL_RELAY_BACKEND_URL).replace(/\/$/, '');
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 4000);

      const response = await fetch(`${sanitizedUrl}/api/signal?roomName=net_ping&role=callee`, {
        method: 'GET',
        signal: controller.signal,
      });
      clearTimeout(timeoutId);
      return response.status >= 200 && response.status < 500;
    } catch (err) {
      console.warn('apiClient: Backend health check failed:', err);
      return false;
    }
  },

  registerPushToken: pushClient.registerPushToken,
  registerFcmToken: pushClient.registerFcmToken,
  updatePushLanguage: pushClient.updatePushLanguage,
  sendCallPushNotification: pushClient.sendCallPushNotification,
  sendCancelCallPushNotification: pushClient.sendCancelCallPushNotification,
  sendBroadcastPttPushNotification: pushClient.sendBroadcastPttPushNotification,
  sendCancelBroadcastPttPushNotification: pushClient.sendCancelBroadcastPttPushNotification,
  registerVoipToken: pushClient.registerVoipToken,
  sendWakeUpPushNotification: pushClient.sendWakeUpPushNotification,
  sendChatMessagePushNotification: pushClient.sendChatMessagePushNotification,
  sendHelpDeskPushNotification: pushClient.sendHelpDeskPushNotification,
  sendChatAck: pushClient.sendChatAck,
  sendWebRtcSignal: pushClient.sendWebRtcSignal,

  async publishFastSignal(
    roomName: string,
    role: 'caller' | 'callee',
    signalType:
      | 'offer'
      | 'answer'
      | 'hangup'
      | 'reject'
      | 'busy'
      | 'answered'
      | 'fallback-relay'
      | 'mode-switch'
      | 'ice-candidate',
    sdp?: string,
    targetMode?: string,
    candidate?: string,
    backendUrl: string = SIGNAL_RELAY_BACKEND_URL
  ): Promise<boolean> {
    try {
      const sanitizedUrl = backendUrl.replace(/\/$/, '');
      const res = await signedApiFetch('/api/signal', {
        method: 'POST',
        baseUrl: sanitizedUrl,
        body: { roomName, role, signalType, sdp, targetMode, candidate },
      });
      if (!res.ok) {
        console.warn(`[apiClient] publishFastSignal failed: HTTP ${res.status} from ${sanitizedUrl}/api/signal`);
        return false;
      }
      return true;
    } catch (err) {
      console.warn('[apiClient] publishFastSignal network error:', err);
      return false;
    }
  },

  async fetchFastSignal(
    roomName: string,
    role: 'caller' | 'callee',
    backendUrl: string = SIGNAL_RELAY_BACKEND_URL
  ): Promise<{
    found: boolean;
    offerSdp?: string;
    answerSdp?: string;
    signalType?: string;
    targetMode?: string;
    candidates?: string[];
  } | null> {
    try {
      const sanitizedUrl = backendUrl.replace(/\/$/, '');
      const res = await signedApiFetch<any>(
        `/api/signal?roomName=${encodeURIComponent(roomName)}&role=${role}`,
        { method: 'GET', baseUrl: sanitizedUrl }
      );
      if (!res.ok) {
        console.warn(`[apiClient] fetchFastSignal failed: HTTP ${res.status} from ${sanitizedUrl}/api/signal`);
        return null;
      }
      return res.data;
    } catch (err) {
      console.warn('[apiClient] fetchFastSignal network error:', err);
      return null;
    }
  },

  async deleteFastSignal(
    roomName: string,
    backendUrl: string = SIGNAL_RELAY_BACKEND_URL
  ): Promise<boolean> {
    try {
      const sanitizedUrl = backendUrl.replace(/\/$/, '');
      const res = await signedApiFetch(`/api/signal?roomName=${encodeURIComponent(roomName)}`, {
        method: 'DELETE',
        baseUrl: sanitizedUrl,
      });
      return res.ok;
    } catch {
      return false;
    }
  },

  async createCallsSession(
    offerSdp: string,
    tracks?: any[],
    backendUrl: string = DEFAULT_BACKEND_URL
  ): Promise<{ sessionId: string; sessionDescription: { type: 'answer'; sdp: string } } | null> {
    try {
      const sanitizedUrl = backendUrl.replace(/\/$/, '');
      const bodyPayload: any = {
        action: 'new-session',
        sessionDescription: { type: 'offer', sdp: offerSdp },
      };
      if (tracks) bodyPayload.tracks = tracks;

      const res = await signedApiFetch<any>('/api/calls', {
        method: 'POST',
        baseUrl: sanitizedUrl,
        body: bodyPayload,
      });
      if (!res.ok) {
        console.warn(`[apiClient] createCallsSession failed: HTTP ${res.status}`);
        return null;
      }
      return res.data;
    } catch (e) {
      console.warn('[apiClient] createCallsSession error:', e);
      return null;
    }
  },

  async publishCallsTrack(
    sessionId: string,
    offerSdp: string,
    trackName: string,
    mid: string = '0',
    backendUrl: string = DEFAULT_BACKEND_URL
  ): Promise<{ sessionDescription?: { type: 'answer'; sdp: string }; tracks?: any[] } | null> {
    try {
      const sanitizedUrl = backendUrl.replace(/\/$/, '');
      const res = await signedApiFetch<any>('/api/calls', {
        method: 'POST',
        baseUrl: sanitizedUrl,
        body: {
          action: 'new-tracks',
          sessionId,
          sessionDescription: { type: 'offer', sdp: offerSdp },
          tracks: [{ location: 'local', mid, trackName }],
        },
      });
      if (!res.ok) {
        console.warn(`[apiClient] publishCallsTrack failed: HTTP ${res.status}`);
        return null;
      }
      return res.data;
    } catch (e) {
      console.warn('[apiClient] publishCallsTrack error:', e);
      return null;
    }
  },

  async subscribeCallsTrack(
    listenerSessionId: string,
    speakerSessionId: string,
    trackName: string,
    backendUrl: string = DEFAULT_BACKEND_URL
  ): Promise<{ sessionDescription?: { type: 'answer'; sdp: string }; tracks?: any[] } | null> {
    try {
      const sanitizedUrl = backendUrl.replace(/\/$/, '');
      const res = await signedApiFetch<any>('/api/calls', {
        method: 'POST',
        baseUrl: sanitizedUrl,
        body: {
          action: 'new-tracks',
          sessionId: listenerSessionId,
          tracks: [{ location: 'remote', sessionId: speakerSessionId, trackName }],
        },
      });
      if (!res.ok) {
        console.warn(`[apiClient] subscribeCallsTrack failed: HTTP ${res.status}`);
        return null;
      }
      return res.data;
    } catch (e) {
      console.warn('[apiClient] subscribeCallsTrack error:', e);
      return null;
    }
  },

  async renegotiateCallsSession(
    sessionId: string,
    answerSdp: string,
    backendUrl: string = DEFAULT_BACKEND_URL
  ): Promise<boolean> {
    try {
      const sanitizedUrl = backendUrl.replace(/\/$/, '');
      const res = await signedApiFetch('/api/calls', {
        method: 'POST',
        baseUrl: sanitizedUrl,
        body: {
          action: 'renegotiate',
          sessionId,
          sessionDescription: { type: 'answer', sdp: answerSdp },
        },
      });
      return res.ok;
    } catch (e) {
      console.warn('[apiClient] renegotiateCallsSession error:', e);
      return false;
    }
  },

  async closeCallsTrack(
    sessionId: string,
    trackName: string,
    backendUrl: string = DEFAULT_BACKEND_URL
  ): Promise<boolean> {
    try {
      const sanitizedUrl = backendUrl.replace(/\/$/, '');
      const res = await signedApiFetch('/api/calls', {
        method: 'POST',
        baseUrl: sanitizedUrl,
        body: {
          action: 'close-tracks',
          sessionId,
          tracks: [{ trackName }],
        },
      });
      return res.ok;
    } catch (e) {
      console.warn('[apiClient] closeCallsTrack error:', e);
      return false;
    }
  },

  async fetchTurnCredentials(
    backendUrl: string = SIGNAL_RELAY_BACKEND_URL
  ): Promise<{
    iceServers: Array<{ urls: string | string[]; username?: string; credential?: string }>;
    provider?: string;
  } | null> {
    try {
      const sanitizedUrl = backendUrl.replace(/\/$/, '');
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 4000);

      const res = await signedApiFetch<any>('/api/get-turn-credentials', {
        method: 'GET',
        baseUrl: sanitizedUrl,
        signal: controller.signal,
      });
      clearTimeout(timeoutId);
      if (!res.ok) return null;
      return res.data;
    } catch (err) {
      console.warn('apiClient: fetchTurnCredentials failed:', err);
      return null;
    }
  },

  async sendFeedback(
    category: 'technical' | 'language' | 'suggestion',
    message: string,
    deviceInfo?: { model?: string; os?: string; appVersion?: string; language?: string },
    backendUrl: string = DEFAULT_BACKEND_URL
  ): Promise<{ success: boolean; ticketId?: string; error?: string }> {
    try {
      const sanitizedUrl = backendUrl.replace(/\/$/, '');
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 8000);

      const response = await fetch(`${sanitizedUrl}/api/feedback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ category, message, deviceInfo }),
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      if (!response.ok) {
        const errText = await response.text();
        return { success: false, error: errText || i18nService.t('api.server_error') };
      }

      const json = await response.json();
      return { success: !!json.success, ticketId: json.ticketId };
    } catch (err: any) {
      console.warn('apiClient: sendFeedback error:', err);
      return { success: false, error: err.message || i18nService.t('api.network_error') };
    }
  },

  sendRelayMessage: relayClient.sendRelayMessage,
  fetchRelayInbox: relayClient.fetchRelayInbox,
  confirmRelayAck: relayClient.confirmRelayAck,
  uploadRelayAttachmentBase64: relayClient.uploadRelayAttachmentBase64,
  fetchRelayAttachment: relayClient.fetchRelayAttachment,
  sendRosterHeartbeat: relayClient.sendRosterHeartbeat,
  syncUserBinding: relayClient.syncUserBinding,
  allocateTicketAdmin: relayClient.allocateTicketAdmin,
  reissueTwinTickets: relayClient.reissueTwinTickets,
  fetchAdminRoster: relayClient.fetchAdminRoster,
  claimNextPoolTicket: relayClient.claimNextPoolTicket,
};

export { pushClient } from './pushClient';
export { relayClient, RelayInboxMessage } from './relayClient';
