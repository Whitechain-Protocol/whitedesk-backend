import { i18nService } from './i18nService';
import { signedApiFetch } from './helpdesk/db';

/**
 * WhiteDesk Sovereign Push Client (Google FCM & Apple APNs)
 * Zero Personal Data: Only verified P-256 signed requests + Blind ID topics.
 */

const DEFAULT_BACKEND_URL = process.env.EXPO_PUBLIC_BACKEND_URL || 'https://api.whitedesk.one';

export const pushClient = {
  async registerPushToken(
    whiteId: string,
    pushToken: string,
    language?: string,
    backendUrl: string = DEFAULT_BACKEND_URL
  ): Promise<boolean> {
    try {
      const res = await signedApiFetch('/api/register-push', {
        method: 'POST',
        baseUrl: backendUrl,
        body: { whiteId, pushToken, language },
      });
      return res.ok;
    } catch (err) {
      console.warn('pushClient: Failed to register push token:', err);
      return false;
    }
  },

  async registerFcmToken(
    whiteId: string,
    fcmToken: string,
    language?: string,
    backendUrl: string = DEFAULT_BACKEND_URL
  ): Promise<boolean> {
    try {
      const res = await signedApiFetch('/api/push', {
        method: 'POST',
        baseUrl: backendUrl,
        body: { action: 'register', whiteId, pushToken: fcmToken, platform: 'android', language },
      });
      return res.ok;
    } catch (err) {
      console.warn('pushClient: Failed to register FCM token:', err);
      return false;
    }
  },

  async updatePushLanguage(
    whiteId: string,
    language: string,
    backendUrl: string = DEFAULT_BACKEND_URL
  ): Promise<boolean> {
    try {
      const res = await signedApiFetch('/api/register-push', {
        method: 'POST',
        baseUrl: backendUrl,
        body: { whiteId, language },
      });
      return res.ok;
    } catch (err) {
      console.warn('pushClient: Failed to update push language:', err);
      return false;
    }
  },

  async sendCallPushNotification(
    targetWhiteId: string,
    callerAlias: string,
    callerWhiteId: string,
    ticketId: string,
    callType: 'call' | 'ptt' | 'remote_desktop' = 'call',
    backendUrl: string = DEFAULT_BACKEND_URL,
    tenantId?: string
  ): Promise<boolean> {
    try {
      const res = await signedApiFetch('/api/push', {
        method: 'POST',
        baseUrl: backendUrl,
        body: {
          action: 'send_call',
          type: callType === 'ptt' ? 'direct_ptt' : callType === 'remote_desktop' ? 'remote_desktop_offer' : 'incoming_call',
          targetWhiteId,
          callerAlias,
          callerWhiteId,
          ticketId,
          callType,
          tenantId,
        },
      });
      return res.ok;
    } catch (err) {
      console.warn('pushClient: Failed to send call push notification:', err);
      return false;
    }
  },

  async sendCancelCallPushNotification(
    targetWhiteId: string,
    callerWhiteId: string,
    ticketId: string,
    backendUrl: string = DEFAULT_BACKEND_URL
  ): Promise<boolean> {
    try {
      const res = await signedApiFetch('/api/push', {
        method: 'POST',
        baseUrl: backendUrl,
        body: {
          action: 'cancel_call',
          targetWhiteId,
          callerWhiteId,
          ticketId,
        },
      });
      return res.ok;
    } catch (err) {
      console.warn('pushClient: Failed to send cancel call push notification:', err);
      return false;
    }
  },

  async sendBroadcastPttPushNotification(
    callerWhiteId: string,
    callerAlias: string,
    orgName: string,
    orgId: string,
    ticketId?: string,
    tenantId?: string,
    targetMembers?: string[],
    backendUrl: string = DEFAULT_BACKEND_URL
  ): Promise<boolean> {
    try {
      const res = await signedApiFetch('/api/push', {
        method: 'POST',
        baseUrl: backendUrl,
        body: {
          action: 'broadcast_org',
          callerWhiteId,
          callerAlias,
          orgName,
          orgId,
          ticketId,
          tenantId: tenantId || 'default',
          targetMembers: targetMembers || [],
        },
      });
      return res.ok;
    } catch (err) {
      console.warn('pushClient: Failed to send broadcast PTT push notification:', err);
      return false;
    }
  },

  async sendCancelBroadcastPttPushNotification(
    callerWhiteId: string,
    orgId: string,
    ticketId?: string,
    tenantId?: string,
    targetMembers?: string[],
    backendUrl: string = DEFAULT_BACKEND_URL
  ): Promise<boolean> {
    try {
      const res = await signedApiFetch('/api/push', {
        method: 'POST',
        baseUrl: backendUrl,
        body: {
          action: 'cancel_broadcast_org',
          callerWhiteId,
          orgId,
          ticketId,
          tenantId: tenantId || 'default',
          targetMembers: targetMembers || [],
        },
      });
      return res.ok;
    } catch (err) {
      console.warn('pushClient: Failed to send cancel broadcast PTT push notification:', err);
      return false;
    }
  },

  async registerVoipToken(
    whiteId: string,
    voipToken: string,
    backendUrl: string = DEFAULT_BACKEND_URL
  ): Promise<boolean> {
    try {
      const res = await signedApiFetch('/api/register-push', {
        method: 'POST',
        baseUrl: backendUrl,
        body: { whiteId, voipToken },
      });
      return res.ok;
    } catch (err) {
      console.warn('pushClient: Failed to register VoIP token:', err);
      return false;
    }
  },

  async sendWakeUpPushNotification(
    targetWhiteId: string,
    callerWhiteId: string,
    callerName: string,
    pushToken?: string,
    callType: 'voice' | 'video' = 'voice',
    channelName?: string,
    callerPublicKey?: string,
    backendUrl: string = DEFAULT_BACKEND_URL,
    transportMode?: 'p2p' | 'cloud' | 'stealth'
  ): Promise<boolean> {
    try {
      const res = await signedApiFetch('/api/push-notify', {
        method: 'POST',
        baseUrl: backendUrl,
        body: {
          targetWhiteId,
          callerWhiteId,
          callerName,
          pushToken,
          callType,
          type: callType,
          channelName,
          callerPublicKey,
          transportMode: transportMode || 'cloud',
          priority: 'high',
          timestamp: Date.now(),
        },
      });
      return res.ok;
    } catch (pushErr) {
      console.warn('pushClient: Failed to send remote VoIP push notify:', pushErr);
      return false;
    }
  },

  async sendChatMessagePushNotification(
    targetWhiteId: string,
    senderWhiteId: string,
    senderName: string,
    messageText: string,
    backendUrl: string = DEFAULT_BACKEND_URL,
    encryptedPayload?: { senderPublicKey: string; encV: number; ct: string }
  ): Promise<boolean> {
    try {
      const res = await signedApiFetch('/api/push-notify', {
        method: 'POST',
        baseUrl: backendUrl,
        body: {
          targetWhiteId,
          senderWhiteId,
          senderName,
          messageText,
          isChatMessage: true,
          priority: 'high',
          timestamp: Date.now(),
          encryptedPayload,
        },
      });
      return res.ok;
    } catch (pushErr) {
      console.warn('pushClient: Failed to send chat message push notify:', pushErr);
      return false;
    }
  },

  async sendHelpDeskPushNotification(
    targetWhiteId: string,
    senderWhiteId: string,
    payloadOrTitle:
      | string
      | {
          titleTr?: string;
          titleEn?: string;
          bodyTr?: string;
          bodyEn?: string;
          title?: string;
          body?: string;
          ticketId?: string;
          eventType?: 'NEW_TICKET' | 'ADMIN_REPLY' | 'USER_REPLY' | 'WHISPER';
        },
    body?: string,
    ticketId?: string,
    backendUrl: string = DEFAULT_BACKEND_URL
  ): Promise<boolean> {
    try {
      const defaultSupportTitle = i18nService.t('ticket_service.push_support_title');
      let title = defaultSupportTitle;
      let bodyText = '';
      let titleTr: string | undefined;
      let titleEn: string | undefined;
      let bodyTr: string | undefined;
      let bodyEn: string | undefined;
      let finalTicketId: string | undefined;
      let eventType: string | undefined;

      if (typeof payloadOrTitle === 'object' && payloadOrTitle !== null) {
        titleTr = payloadOrTitle.titleTr;
        titleEn = payloadOrTitle.titleEn;
        bodyTr = payloadOrTitle.bodyTr;
        bodyEn = payloadOrTitle.bodyEn;
        title = payloadOrTitle.title || titleTr || titleEn || defaultSupportTitle;
        bodyText = payloadOrTitle.body || bodyTr || bodyEn || '';
        finalTicketId = payloadOrTitle.ticketId;
        eventType = payloadOrTitle.eventType;
      } else {
        title = payloadOrTitle || defaultSupportTitle;
        bodyText = body || '';
        finalTicketId = ticketId;
      }

      const res = await signedApiFetch('/api/push-notify', {
        method: 'POST',
        baseUrl: backendUrl,
        body: {
          targetWhiteId,
          senderWhiteId,
          senderName: defaultSupportTitle,
          title,
          body: bodyText,
          title_tr: titleTr,
          title_en: titleEn,
          body_tr: bodyTr,
          body_en: bodyEn,
          messageText: bodyText,
          isHelpDesk: true,
          ticketId: finalTicketId,
          event_type: eventType,
          priority: 'high',
          timestamp: Date.now(),
        },
      });
      return res.ok;
    } catch (pushErr) {
      console.warn('pushClient: Failed to send helpdesk push notify:', pushErr);
      return false;
    }
  },

  async sendChatAck(
    targetWhiteId: string,
    senderWhiteId: string,
    ackType: 'delivered' | 'read',
    messageId?: string,
    backendUrl: string = DEFAULT_BACKEND_URL
  ): Promise<boolean> {
    try {
      const sdpPayload = JSON.stringify({ ackType, messageId: messageId || '' });
      const res = await signedApiFetch('/api/push-notify', {
        method: 'POST',
        baseUrl: backendUrl,
        body: {
          targetWhiteId,
          senderWhiteId,
          roomName: 'inwhite-ack',
          isWebRtcSignal: true,
          signalType: 'chat-ack',
          sdp: sdpPayload,
          isChatAck: true,
          ackType,
          messageId: messageId || '',
          priority: 'high',
          timestamp: Date.now(),
        },
      });
      return res.ok;
    } catch (err) {
      console.warn('pushClient: Failed to send chat ack push notify:', err);
      return false;
    }
  },

  async sendWebRtcSignal(
    targetWhiteId: string,
    senderWhiteId: string,
    roomName: string,
    signalType:
      | 'offer'
      | 'answer'
      | 'ice-candidate'
      | 'hangup'
      | 'reject'
      | 'busy'
      | 'answered'
      | 'fallback-relay'
      | 'mode-switch',
    sdp?: string,
    candidate?: string,
    targetMode?: string,
    backendUrl: string = DEFAULT_BACKEND_URL
  ): Promise<boolean> {
    try {
      const res = await signedApiFetch('/api/push-notify', {
        method: 'POST',
        baseUrl: backendUrl,
        body: {
          targetWhiteId,
          senderWhiteId,
          roomName,
          isWebRtcSignal: true,
          signalType,
          sdp,
          candidate,
          targetMode,
          priority: 'high',
          timestamp: Date.now(),
        },
      });
      return res.ok;
    } catch (err) {
      console.warn('pushClient: Failed to send WebRTC signal:', err);
      return false;
    }
  },
};

export default pushClient;
