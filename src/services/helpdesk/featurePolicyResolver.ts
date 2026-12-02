import {
  AdvancedFeaturesConfig,
  DEFAULT_ADVANCED_FEATURES_CONFIG,
  UserAdvancedPreferences,
  DEFAULT_USER_ADVANCED_PREFERENCES,
} from '../../components/helpdesk/types';
import { TenantLicenseData } from './types';
import { PiiRedactionOptions } from '../piiSanitizer';

export interface UserToggleState {
  value: boolean;
  locked: boolean;
}

export interface ResolvedUserPreferenceLocks {
  voiceCall: UserToggleState;
  ticketPtt: UserToggleState;
  radioBroadcast: UserToggleState;
  remoteDesktop: UserToggleState;
  autoDownloadReceipt: UserToggleState;
  piiRedaction: UserToggleState;
}

/**
 * Deep-merges partial AdvancedFeaturesConfig with defaults so nested sub-toggles never become undefined.
 */
export function mergeAdvancedFeaturesConfig(
  raw?: Partial<AdvancedFeaturesConfig> | null
): AdvancedFeaturesConfig {
  const src = raw || {};
  return {
    ...DEFAULT_ADVANCED_FEATURES_CONFIG,
    ...src,
    voiceCall: {
      ...DEFAULT_ADVANCED_FEATURES_CONFIG.voiceCall,
      ...(src.voiceCall || {}),
    },
    pushToTalk: {
      ...DEFAULT_ADVANCED_FEATURES_CONFIG.pushToTalk,
      ...(src.pushToTalk || {}),
    },
    remoteDesktop: {
      ...DEFAULT_ADVANCED_FEATURES_CONFIG.remoteDesktop!,
      ...(src.remoteDesktop || {}),
    },
    selfDestruct: {
      ...DEFAULT_ADVANCED_FEATURES_CONFIG.selfDestruct,
      ...(src.selfDestruct || {}),
    },
    escalation: {
      ...DEFAULT_ADVANCED_FEATURES_CONFIG.escalation,
      ...(src.escalation || {}),
    },
    proofOfIntegrity: {
      ...DEFAULT_ADVANCED_FEATURES_CONFIG.proofOfIntegrity,
      ...(src.proofOfIntegrity || {}),
    },
    piiRedaction: {
      ...DEFAULT_ADVANCED_FEATURES_CONFIG.piiRedaction!,
      ...(src.piiRedaction || {}),
    },
  };
}

/**
 * Determines whether the tenant currently has active LIVE capabilities.
 * Both 7-Day Free Trial ('trial') and 'live' packages grant live capabilities while not expired (including grace period).
 * 'core' package or fully expired licenses do NOT have live capabilities.
 */
export function hasLiveCapabilities(
  license?: TenantLicenseData | null,
  isFounder: boolean = false
): boolean {
  if (isFounder) return true;
  if (!license) return true;
  if (license.status === 'expired' || license.isGraceExpired) return false;
  return license.planId === 'live' || license.planId === 'trial';
}

function resolveSingleToggle(
  adminMasterEnabled: boolean,
  allowUserControl: boolean,
  userPrefValue: boolean | undefined
): UserToggleState {
  if (!adminMasterEnabled) {
    return { value: false, locked: true };
  }
  if (!allowUserControl) {
    return { value: true, locked: true };
  }
  return {
    value: userPrefValue !== false,
    locked: false,
  };
}

/**
 * Resolves the exact switch value + locked state for all 6 user preference rows,
 * as well as the effective runtime state of each feature for a given user.
 */
export function resolveUserPreferenceLocks(
  rawConfig?: Partial<AdvancedFeaturesConfig> | null,
  rawPrefs?: Partial<UserAdvancedPreferences> | null,
  hasLive: boolean = true
): ResolvedUserPreferenceLocks {
  const cfg = mergeAdvancedFeaturesConfig(rawConfig);
  const prefs = { ...DEFAULT_USER_ADVANCED_PREFERENCES, ...(rawPrefs || {}) };

  const voiceMaster = hasLive && Boolean(cfg.voiceCall.enabled) && cfg.voiceCall.policy !== 'disabled';
  const voiceUserCtrl = cfg.voiceCall.allowUserToggle !== false;

  const pttMaster = hasLive && Boolean(cfg.pushToTalk.enabled);
  const pttUserCtrl = cfg.pushToTalk.allowUserPttToggle !== false;

  const radioMaster = hasLive && (cfg.pushToTalk.radioEnabled !== false);
  const radioUserCtrl = cfg.pushToTalk.allowUserRadioToggle !== false;

  const rdMaster = hasLive && (cfg.remoteDesktop?.enabled !== false);
  const rdUserCtrl = cfg.remoteDesktop?.allowUserToggle !== false;

  const receiptMaster = Boolean(cfg.proofOfIntegrity?.enabled && cfg.proofOfIntegrity?.autoDownloadReceipt);
  const receiptUserCtrl = cfg.proofOfIntegrity?.allowUserToggle !== false;

  const piiMaster = cfg.piiRedaction?.enabled !== false;
  const piiUserCtrl = cfg.piiRedaction?.allowUserToggle !== false;

  return {
    voiceCall: resolveSingleToggle(voiceMaster, voiceUserCtrl, prefs.voiceCallEnabled),
    ticketPtt: resolveSingleToggle(pttMaster, pttUserCtrl, prefs.pushToTalkEnabled),
    radioBroadcast: resolveSingleToggle(radioMaster, radioUserCtrl, prefs.radioBroadcastEnabled),
    remoteDesktop: resolveSingleToggle(rdMaster, rdUserCtrl, prefs.remoteDesktopEnabled),
    autoDownloadReceipt: resolveSingleToggle(receiptMaster, receiptUserCtrl, prefs.autoDownloadReceipt),
    piiRedaction: resolveSingleToggle(piiMaster, piiUserCtrl, prefs.piiRedactionEnabled),
  };
}

/**
 * Resolves header icon visibility inside TicketDetailView.
 * - Admin sees Phone / Mic / Monitor whenever Admin's master toggle (and Live license) is ON
 *   (if the user disabled it in UserPreferences, tapping shows the localized notice without ringing the user).
 * - User sees Phone / Mic ONLY when Admin master is ON, 'Kullanıcı başlatabilsin' is ON, AND User's effective toggle is ON.
 */
export function resolveTicketDetailActions(params: {
  config?: Partial<AdvancedFeaturesConfig> | null;
  hasLive: boolean;
  isAdmin: boolean;
  ownPrefs?: Partial<UserAdvancedPreferences> | null;
  isClosed?: boolean;
}): {
  showVoiceCall: boolean;
  showPushToTalk: boolean;
  showRemoteDesktop: boolean;
} {
  const cfg = mergeAdvancedFeaturesConfig(params.config);
  const ownResolved = resolveUserPreferenceLocks(cfg, params.ownPrefs, params.hasLive);

  const voiceMaster = params.hasLive && Boolean(cfg.voiceCall.enabled) && cfg.voiceCall.policy !== 'disabled';
  const pttMaster = params.hasLive && Boolean(cfg.pushToTalk.enabled);
  const rdMaster = params.hasLive && (cfg.remoteDesktop?.enabled !== false);

  if (params.isAdmin) {
    return {
      showVoiceCall: voiceMaster,
      showPushToTalk: pttMaster,
      showRemoteDesktop: rdMaster && !params.isClosed,
    };
  }

  const canUserInitVoice = cfg.voiceCall.allowUserInitiate !== false;
  const canUserInitPtt = cfg.pushToTalk.allowUserPtt !== false;

  return {
    showVoiceCall: voiceMaster && canUserInitVoice && ownResolved.voiceCall.value,
    showPushToTalk: pttMaster && canUserInitPtt && ownResolved.ticketPtt.value,
    showRemoteDesktop: false,
  };
}

/**
 * Resolves Home Screen 'Bir telsiz yayını başlat' bar visibility.
 * - If Live license is inactive OR radioEnabled === false: hidden for EVERYONE (Admin & User).
 * - For Admin: visible when radioMaster is ON.
 * - For User: visible when radioMaster is ON, 'Kullanıcı başlatabilsin' (allowGroupBroadcast) is ON,
 *   and User's effective radioBroadcast toggle is ON (and org matches allowedOrgs if restricted).
 */
export function resolveRadioBroadcastVisibility(params: {
  config?: Partial<AdvancedFeaturesConfig> | null;
  hasLive: boolean;
  isAdmin: boolean;
  ownPrefs?: Partial<UserAdvancedPreferences> | null;
  userOrgId?: string | null;
}): boolean {
  const cfg = mergeAdvancedFeaturesConfig(params.config);
  const radioMaster = params.hasLive && (cfg.pushToTalk.radioEnabled !== false);
  if (!radioMaster) return false;

  const allowedOrgs = cfg.pushToTalk.allowedOrgs || [];
  if (allowedOrgs.length > 0 && params.userOrgId && params.userOrgId !== 'all' && params.userOrgId !== '*') {
    const lowerOrg = params.userOrgId.trim().toLowerCase();
    const matched = allowedOrgs.some((o) => o.trim().toLowerCase() === lowerOrg);
    if (!matched && !params.isAdmin) {
      return false;
    }
  }

  if (params.isAdmin) {
    return true;
  }

  const canUserBroadcast = cfg.pushToTalk.allowGroupBroadcast !== false;
  if (!canUserBroadcast) return false;

  const ownResolved = resolveUserPreferenceLocks(cfg, params.ownPrefs, params.hasLive);
  return ownResolved.radioBroadcast.value;
}

/**
 * Resolves effective PII sanitization options; returns null when PII masking is disabled.
 */
export function resolveEffectivePiiOptions(
  config?: Partial<AdvancedFeaturesConfig> | null,
  ownPrefs?: Partial<UserAdvancedPreferences> | null,
  isAdmin: boolean = false
): PiiRedactionOptions | null {
  const cfg = mergeAdvancedFeaturesConfig(config);
  if (cfg.piiRedaction?.enabled === false) {
    return null;
  }
  if (!isAdmin) {
    const resolved = resolveUserPreferenceLocks(cfg, ownPrefs, true);
    if (!resolved.piiRedaction.value) {
      return null;
    }
  }
  return {
    maskCards: cfg.piiRedaction?.maskCards !== false,
    maskIdentity: cfg.piiRedaction?.maskIdentity !== false,
    maskIban: cfg.piiRedaction?.maskIban !== false,
    maskSecrets: cfg.piiRedaction?.maskSecrets !== false,
  };
}

/**
 * Resolves native push permission flags for background FCM call/PTT/radio/RD filtering.
 */
export function resolveNativePushPermissions(
  config?: Partial<AdvancedFeaturesConfig> | null,
  ownPrefs?: Partial<UserAdvancedPreferences> | null,
  hasLive: boolean = true,
  isAdmin: boolean = false
): { voice: boolean; ptt: boolean; radio: boolean; rd: boolean } {
  const cfg = mergeAdvancedFeaturesConfig(config);
  const voiceMaster = hasLive && Boolean(cfg.voiceCall.enabled) && cfg.voiceCall.policy !== 'disabled';
  const pttMaster = hasLive && Boolean(cfg.pushToTalk.enabled);
  const radioMaster = hasLive && (cfg.pushToTalk.radioEnabled !== false);
  const rdMaster = hasLive && (cfg.remoteDesktop?.enabled !== false);

  if (isAdmin) {
    return {
      voice: voiceMaster,
      ptt: pttMaster,
      radio: radioMaster,
      rd: rdMaster,
    };
  }

  const resolved = resolveUserPreferenceLocks(cfg, ownPrefs, hasLive);
  return {
    voice: resolved.voiceCall.value,
    ptt: resolved.ticketPtt.value,
    radio: resolved.radioBroadcast.value,
    rd: resolved.remoteDesktop.value,
  };
}
