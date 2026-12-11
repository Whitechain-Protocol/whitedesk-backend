import { apiClient } from '../apiClient';
import { i18nService } from '../i18nService';
import { VoiceCallSession } from './types';

/**
 * Kurumsal telsiz (PTT_broadcast) odası için tenant adını kanonikleştirir.
 * Her şirketin kendi bağımsız WebRTC telsiz odasında kalması için benzersiz tenantId'yi korur.
 */
/**
 * Kurumsal telsiz (PTT_broadcast) odası için KESİN VE KIRILAMAZ İZOLASYONLU oda adı üretir.
 * 1. Firma (Tenant) İzolasyonu: Tenant ID benzersiz bir ön ek olarak odaya kilitlenir.
 * 2. Birim (Org) İzolasyonu: Eğer birim seçilmişse sadece o birime, seçilmemişse tenant geneline (all) kilitlenir.
 */
export function buildPttRoomName(tenantId?: string, orgId?: string): string {
  // Unknown enterprise: the server resolves `unassigned` to the caller's own enterprise
  const cleanTenant = (tenantId || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_') || 'unassigned';
  const cleanOrg = (!orgId || orgId === 'all' || orgId === '*' || orgId === 'global')
    ? 'all'
    : orgId.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_');
  return `wd_ptt_t_${cleanTenant}_org_${cleanOrg}`;
}

/** Radio only rings inside one enterprise; an unknown enterprise on either side is a refusal. */
export function isSameEnterprise(a?: string | null, b?: string | null): boolean {
  const left = (a || '').trim().toLowerCase();
  const right = (b || '').trim().toLowerCase();
  return Boolean(left) && left !== 'default' && left !== 'unassigned' && left === right;
}

export function normalizeOrgPttTenant(tenantId?: string): string {
  if (!tenantId || tenantId === 'all') return 'default';
  const clean = tenantId.trim().toLowerCase();
  return clean.replace(/[^a-z0-9_-]/g, '_') || 'default';
}

/**
 * KURAL 5: İsim girilmediğinde Blind ID `124495...77343` formatında
 * (`blind_` sonrasındaki ilk 6 karakter, 7-8-9. karakterler yerine `...`, ve 10-14. karakterler) gösterilir.
 */
export function formatPttBlindId(rawBlindId?: string | null): string {
  if (!rawBlindId) return '';
  const cleanBlind = rawBlindId.startsWith('blind_') ? rawBlindId.substring(6) : rawBlindId;
  if (cleanBlind.length >= 14) {
    return `${cleanBlind.substring(0, 6)}...${cleanBlind.substring(9, 14)}`;
  } else if (cleanBlind.length >= 10) {
    return `${cleanBlind.substring(0, 6)}...${cleanBlind.substring(9)}`;
  } else if (cleanBlind.length > 6) {
    return `${cleanBlind.substring(0, 6)}...`;
  }
  return cleanBlind;
}

const GENERIC_PTT_ALIAS_KEYS = [
  'voice.ptt.alias_user',
  'voice.ptt.alias_you',
  'voice.ptt.alias_someone',
  'voice.ptt.alias_unit_radio',
  'voice.ptt.alias_corporate_radio',
  'voice.ptt.alias_field_officer',
  'voice.ptt.alias_operator',
  'voice.ptt.alias_support_operator',
  'voice.ptt.alias_support_specialist',
  'voice.ptt.alias_authorized',
  'voice.ptt.alias_general',
  'voice.ptt.alias_admin',
] as const;

const GENERIC_PTT_ALIASES = new Set([
  'user',
  'you',
  'someone',
  'general',
  'admin',
  'whitedesk admin',
]);

function isGenericPttAlias(lowerAlias: string): boolean {
  if (GENERIC_PTT_ALIASES.has(lowerAlias)) return true;
  for (const key of GENERIC_PTT_ALIAS_KEYS) {
    if (i18nService.t(key).toLowerCase() === lowerAlias) {
      return true;
    }
  }
  return false;
}

/**
 * İsim girilmişse gerçek ismi, girilmemişse veya jenerik bir ifade ise `124495...77343` formatında Blind ID'yi döndürür.
 */
export function resolvePttPeerDisplayName(alias?: string | null, blindId?: string | null): string {
  const trimmed = (alias || '').trim();
  if (
    trimmed &&
    !isGenericPttAlias(trimmed.toLowerCase()) &&
    !trimmed.toLowerCase().startsWith('blind_') &&
    !trimmed.toLowerCase().startsWith('wh_') &&
    !trimmed.toLowerCase().startsWith('usr_') &&
    !trimmed.includes('...')
  ) {
    return trimmed;
  }
  if (blindId && blindId.trim()) {
    return formatPttBlindId(blindId.trim());
  }
  return trimmed || i18nService.t('voice.ptt.default_user');
}

/**
 * PttBroadcastService: Kurumsal Saha Grubu Telsizi (PTT_broadcast) Motoru
 * - Çok kullanıcılı kurumsal veya birim telsiz kanalı.
 * - Anlık anons yayını, aktif konuşmacı tespiti (speaker_start/stop), odaya katıldı/ayrıldı (peer_join/leave) olayları.
 */
export class PttBroadcastService {
  /**
   * PTT_broadcast Bekleme Konsolu Oturumu (Standby)
   */
  createStandbySession(
    tenantId: string,
    orgId: string,
    orgName: string,
    callerWhiteId: string,
    callerAlias: string
  ): VoiceCallSession {
    const cleanOrgId = orgId && orgId !== 'all' ? orgId : 'all';
    const roomName = buildPttRoomName(tenantId, cleanOrgId);
    const requestTs = Date.now();

    return {
      ticketId: `org_${cleanOrgId}`,
      roomName,
      callerWhiteId,
      callerAlias,
      calleeWhiteId: '',
      calleeAlias: orgName || '',
      state: 'connected',
      connectionMode: 'p2p_direct',
      durationSeconds: 0,
      isMuted: true,
      isSpeaker: true,
      role: 'caller',
      requestTs,
      callType: 'ptt',
      scope: 'org_group',
      pttMode: 'PTT_broadcast',
      targetOrgId: cleanOrgId,
      targetOrgName: orgName,
      activeSpeakerAlias: '',
      activeSpeakerWhiteId: '',
      isStandby: true,
    };
  }

  /**
   * PTT_broadcast Aktif Yayın Oturumu
   */
  createActiveSession(
    tenantId: string,
    orgId: string,
    orgName: string,
    callerWhiteId: string,
    callerAlias: string,
    initialState: 'outgoing_ringing' | 'connected' = 'outgoing_ringing'
  ): VoiceCallSession {
    const cleanOrgId = orgId && orgId !== 'all' ? orgId : 'all';
    const roomName = buildPttRoomName(tenantId, cleanOrgId);
    const requestTs = Date.now();

    return {
      ticketId: `org_${cleanOrgId}`,
      roomName,
      callerWhiteId,
      callerAlias,
      calleeWhiteId: '',
      calleeAlias: orgName || '',
      state: initialState,
      connectionMode: 'p2p_direct',
      durationSeconds: 0,
      isMuted: true,
      isSpeaker: true,
      role: 'caller',
      requestTs,
      callType: 'ptt',
      scope: 'org_group',
      pttMode: 'PTT_broadcast',
      targetOrgId: cleanOrgId,
      targetOrgName: orgName,
      activeSpeakerAlias: '',
      activeSpeakerWhiteId: '',
      isStandby: false,
    };
  }

  /**
   * PTT_broadcast Hedef Grubu / Birimi Güncelleme
   */
  updateTarget(session: VoiceCallSession, orgId: string, orgName: string, tenantId?: string): void {
    const cleanOrgId = orgId && orgId !== 'all' ? orgId : 'all';
    session.targetOrgId = cleanOrgId;
    session.targetOrgName = orgName;
    session.calleeAlias = orgName;
    if (tenantId) {
      session.roomName = buildPttRoomName(tenantId, cleanOrgId);
    }
  }

  /**
   * PTT_broadcast Sinyal Yükü Oluşturma
   */
  buildBroadcastPayload(
    session: VoiceCallSession,
    tenantId: string,
    sdpToSend: string
  ): string {
    return JSON.stringify({
      type: 'org_ptt_broadcast',
      pttMode: 'PTT_broadcast',
      tenantId,
      orgId: session.targetOrgId,
      orgName: session.targetOrgName,
      callerWhiteId: session.callerWhiteId,
      callerAlias: session.callerAlias,
      ts: session.requestTs,
      sdp: sdpToSend,
      callType: 'ptt',
      scope: 'org_group',
    });
  }

  /**
   * PTT_broadcast Yayın Sinyalini İlgili Odalara ve Üyelere Dağıtma (Fan-out)
   */
  async dispatchBroadcastOffer(
    session: VoiceCallSession,
    tenantId: string,
    payload: string,
    targetMembers: string[] = [],
    skipPush: boolean = false
  ): Promise<void> {
    console.warn('[PttBroadcastService] >>> DISPATCHING PTT_BROADCAST to room:', session.roomName, 'tenant:', tenantId, 'org:', session.targetOrgName, 'targetMembers:', targetMembers, 'skipPush:', skipPush);

    await apiClient.publishFastSignal(
      session.roomName,
      'caller',
      'offer',
      payload,
      'org_ptt_broadcast'
    );

    if (skipPush) {
      return;
    }

    // Hedef kayıtlı üyelerin özel odalarına fırlat (yalnızca havuzda bağlı olmayanlara)
    if (targetMembers && targetMembers.length > 0) {
      for (const mId of targetMembers) {
        if (!mId || mId.toLowerCase() === session.callerWhiteId.toLowerCase()) continue;
        const userDirectRoom = `whitedesk_user_signal_${mId.toLowerCase().trim()}`;
        void apiClient.publishFastSignal(
          userDirectRoom,
          'caller',
          'offer',
          payload,
          'org_ptt_broadcast'
        );
      }
    }

    // Google FCM push ile havuzda bağlı olmayan şirket üyelerini uyandır (firma izolasyonu korunarak)
    void apiClient.sendBroadcastPttPushNotification(
      session.callerWhiteId,
      session.callerAlias,
      session.targetOrgName || '',
      session.targetOrgId || 'global',
      undefined,
      tenantId,
      targetMembers
    );
  }

  /**
   * PTT_broadcast Aktif Konuşmacı Sinyali (speaker_start / speaker_stop)
   */
  async broadcastSpeakerState(
    roomName: string,
    role: 'caller' | 'callee',
    isSpeaking: boolean,
    alias: string,
    whiteId: string,
    callsSessionId?: string | null,
    trackName?: string | null
  ): Promise<void> {
    if (!roomName) return;
    if (isSpeaking) {
      void apiClient.publishFastSignal(
        roomName,
        role,
        'mode-switch',
        JSON.stringify({
          isSpeaking: true,
          alias,
          whiteId,
          callsSessionId: callsSessionId || undefined,
          trackName: trackName || undefined,
        }),
        'speaker_start'
      );
    } else {
      void apiClient.publishFastSignal(
        roomName,
        role,
        'mode-switch',
        JSON.stringify({ isSpeaking: false, alias, whiteId }),
        'speaker_stop'
      );
    }
  }

  /**
   * PTT_broadcast Kanala Katılma / Ayrılma Sinyali (peer_join / peer_leave)
   */
  async broadcastPeerEvent(
    roomName: string,
    role: 'caller' | 'callee',
    action: 'joined' | 'left',
    alias: string,
    whiteId: string
  ): Promise<void> {
    if (!roomName) return;
    void apiClient.publishFastSignal(
      roomName,
      role,
      'mode-switch',
      JSON.stringify({ action, alias, whiteId }),
      action === 'joined' ? 'peer_join' : 'peer_leave'
    );
  }
}

export const pttBroadcastService = new PttBroadcastService();
