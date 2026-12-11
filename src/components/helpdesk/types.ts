import { 
  HelpDeskTicket, 
  HelpDeskMessage, 
  HelpDeskCategory, 
  AdminEntry, 
  ApprovalEntry 
} from '../../services/helpDeskService';

export interface AttachedFile {
  data: string;
  name: string;
  type: 'image' | 'document';
  mimeType: string;
  url?: string;
}

export type TicketViewType = 'list' | 'detail' | 'compose';

export type TicketFilterStatus = 'all' | 'open' | 'answered' | 'closed';

export type GeminiSectionKey = 'tenant' | 'license' | 'operators' | null;

export interface CustomFieldDef {
  key: string;
  label: string;
  required?: boolean;
}

export type CatalogItem = Record<string, string>;

export type RemoteDesktopScope = 'in_app' | 'selected_window' | 'full_screen';

export interface AdvancedFeaturesConfig {
  /** Ad soyad: true = kuruluş zorunlu tutuyor, boş veya false = isteğe bağlı. */
  allowNameEntry?: boolean;
  voiceCall: {
    enabled: boolean;
    policy: 'mutual_consent' | 'always_allow_vip' | 'disabled';
    allowUserInitiate?: boolean;   // Kullanıcı başlatabilsin
    allowUserToggle?: boolean;     // Kullanıcı kontrolü
  };
  pushToTalk: {
    enabled: boolean;              // Bilet İçi Bas-Konuş
    radioEnabled?: boolean;        // Telsiz Yayını
    allowUserPtt?: boolean;        // Kullanıcı başlatabilsin (Bilet İçi Bas-Konuş)
    allowUserPttToggle?: boolean;  // Kullanıcı kontrolü (Bilet İçi Bas-Konuş)
    allowGroupBroadcast?: boolean; // Kullanıcı başlatabilsin (Telsiz Yayını)
    allowUserRadioToggle?: boolean;// Kullanıcı kontrolü (Telsiz Yayını)
    allowedOrgs: string[];         // Yalnızca yetkilendirilmiş birim/org kimlikleri
    maxBurstSeconds: number;       // Varsayılan: 15 saniye
  };
  remoteDesktop?: {
    enabled: boolean;              // Bilet İçi Uzak Masaüstü
    allowFullScreen?: boolean;     // Pencere / Sistem geneli paylaşımına izin ver
    allowUserToggle?: boolean;     // Kullanıcı kontrolü
  };
  selfDestruct: {
    enabled: boolean;
    retentionAfterResolvedHours: 24 | 72 | 168 | 0;
    escalationSlaHours?: number;
  };
  escalation: {
    enabled: boolean;
    slaHours: number;
    slaMinutes?: number;
  };
  proofOfIntegrity: {
    enabled: boolean;
    autoDownloadReceipt: boolean;
    allowUserToggle?: boolean;     // Kullanıcı kontrolü
  };
  closure?: {
    requireUserConfirmation: boolean;
    autoCloseHours: number;
  };
  rating?: {
    enabled: boolean;
    allowInstantRating: boolean;
  };
  piiRedaction?: {
    enabled: boolean;
    allowUserToggle?: boolean;     // Kullanıcı kontrolü
    maskCards: boolean;
    maskIdentity: boolean;
    maskIban: boolean;
    maskSecrets: boolean;
  };
  buttonThemeId?: number;
  corporateTheme?: Record<string, any>;
}

export const DEFAULT_ADVANCED_FEATURES_CONFIG: AdvancedFeaturesConfig = {
  voiceCall: {
    enabled: true,
    policy: 'mutual_consent',
    allowUserInitiate: true,
    allowUserToggle: true,
  },
  pushToTalk: {
    enabled: true,
    radioEnabled: true,
    allowedOrgs: [],
    maxBurstSeconds: 15,
    allowUserPtt: true,
    allowUserPttToggle: true,
    allowGroupBroadcast: true,
    allowUserRadioToggle: true,
  },
  remoteDesktop: {
    enabled: true,
    allowFullScreen: true,
    allowUserToggle: true,
  },
  selfDestruct: {
    enabled: false,
    retentionAfterResolvedHours: 72,
    escalationSlaHours: 4,
  },
  escalation: {
    enabled: false,
    slaHours: 4,
  },
  proofOfIntegrity: {
    enabled: true,
    autoDownloadReceipt: true,
    allowUserToggle: true,
  },
  closure: {
    requireUserConfirmation: true,
    autoCloseHours: 48,
  },
  rating: {
    enabled: true,
    allowInstantRating: true,
  },
  piiRedaction: {
    enabled: true,
    allowUserToggle: true,
    maskCards: true,
    maskIdentity: true,
    maskIban: true,
    maskSecrets: true,
  },
  buttonThemeId: 1,
};

export interface UserAdvancedPreferences {
  voiceCallEnabled: boolean;
  pushToTalkEnabled: boolean;
  radioBroadcastEnabled?: boolean;
  remoteDesktopEnabled?: boolean;
  remoteDesktopScope?: RemoteDesktopScope;
  autoDownloadReceipt: boolean;
  piiRedactionEnabled?: boolean;
}

export const DEFAULT_USER_ADVANCED_PREFERENCES: UserAdvancedPreferences = {
  voiceCallEnabled: true,
  pushToTalkEnabled: true,
  radioBroadcastEnabled: true,
  remoteDesktopEnabled: true,
  remoteDesktopScope: 'in_app',
  autoDownloadReceipt: true,
  piiRedactionEnabled: true,
};

