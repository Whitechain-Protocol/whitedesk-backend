import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
  StyleSheet,
  View,
  Text,
  TextInput,
  ScrollView,
  TouchableOpacity,
  Platform,
  StatusBar,
  UIManager,
  Animated,
  Keyboard,
  RefreshControl,
  useWindowDimensions,
  DeviceEventEmitter,
} from 'react-native';
import { useNavigation, useFocusEffect, useRoute } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Path } from 'react-native-svg';
import {
  ScanLine,
  Search,
} from 'lucide-react-native';
import { BRAND } from '../config/brand';
import { 
  helpDeskService, 
  HelpDeskTicket, 
  HelpDeskMessage, 
  TicketStatus,
  HelpDeskCategory,
  AppCatEntry,
  AdminEntry,
  AdminAllocEntry,
  OrgEntry,
  AppRegStatus,
  AppRequestEntry,
  TenantEntry,
  ApprovalEntry,
  TenantLicenseData,
  CURRENT_APP_ID,
} from '../services/helpDeskService';
import { TenantLogo } from '../components/TenantLogo';
import { TicketComposeView } from '../components/helpdesk/views/TicketComposeView';
import { TicketDetailView } from '../components/helpdesk/views/TicketDetailView';
import { remoteDesktopService } from '../services/remoteDesktopService';
import { WhiteDeskCrypto } from '../whitedesk-sdk';
import { TicketListView } from '../components/helpdesk/views/TicketListView';
import { buttonThemeService, ButtonTheme } from '../services/helpdesk/buttonThemeService';
import { 
  useHelpDeskAttachments,
  useHelpDeskVoice,
  useHelpDeskGovernance,
  useHelpDeskStation,
  useHelpDeskTicketState,
  useHelpDeskModalsProps,
  useHelpDeskConsoleData,
  useHelpDeskI18n,
} from '../components/helpdesk/hooks';
import {
  formatTicketDate as formatTicketDateUtil,
  formatWhiteId as formatWhiteIdUtil,
  formatAppId,
  getCategoryLabel as getCategoryLabelUtil,
} from '../components/helpdesk/utils/helpdeskFormatters';
import { 
  AttachedFile, 
  CustomFieldDef, 
  CatalogItem,
  AdvancedFeaturesConfig,
  DEFAULT_ADVANCED_FEATURES_CONFIG,
  UserAdvancedPreferences,
  DEFAULT_USER_ADVANCED_PREFERENCES,
} from '../components/helpdesk/types';
import { HelpDeskModalsContainer, HelpDeskModalsContainerProps } from '../components/helpdesk/modals/HelpDeskModalsContainer';
import { exportOrgPubCertificate } from '../components/helpdesk/station/certUtils';
import { voiceCallService } from '../services/voiceCallService';
import { NotificationService } from '../services/notificationService';
import { piiSanitizer } from '../services/piiSanitizer';
import {
  hasLiveCapabilities,
  resolveNativePushPermissions,
  resolveEffectivePiiOptions,
  resolveTicketDetailActions,
  resolveUserPreferenceLocks,
} from '../services/helpdesk/featurePolicyResolver';

if (Platform.OS === 'android' && UIManager.setLayoutAnimationEnabledExperimental) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

export default function HelpDeskScreen() {
  const { language, currentLanguage, t, getLabel } = useHelpDeskI18n();
  const navigation = useNavigation<any>();
  const route = useRoute<any>();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const adminModalHeight = Math.round(windowHeight * 0.86);

  const safeTop = Math.max(insets.top, StatusBar.currentHeight || 0, Platform.OS === 'android' ? 42 : 44);

  const scrollY = useRef(new Animated.Value(0)).current;
  const messagesScrollRef = useRef<ScrollView>(null);
  const listScrollRef = useRef<ScrollView>(null);
  const composeScrollRef = useRef<ScrollView>(null);
  const searchInputRef = useRef<TextInput | null>(null);
  const [searchBarExpanded, setSearchBarExpanded] = useState(false);

  // Admin & Identity States
  const [ownWhiteId, setOwnWhiteId] = useState<string>('');
  const [isAdmin, setIsAdmin] = useState<boolean>(false);
  const [adminRole, setAdminRole] = useState<'founder' | 'global_admin' | 'admin' | 'none'>('none');
  const [isFounder, setIsFounder] = useState(false);
  const [isMasterAdmin, setIsMasterAdmin] = useState(false);
  const [customAlias, setCustomAlias] = useState<string | null>(null);
  const [keyboardHeight, setKeyboardHeight] = useState(0);
  const [searchFocused, setSearchFocused] = useState(false);
  const isSearchActive = Boolean(searchFocused && keyboardHeight > 0);

  // Filter Modal Visibility
  const [filterModalVisible, setFilterModalVisible] = useState(false);

  // Console & Tenant Data States
  const [consoleVisible, setConsoleVisible] = useState(false);
  const [adminGuideVisible, setAdminGuideVisible] = useState(false);
  const [userGuideVisible, setUserGuideVisible] = useState(false);
  const [securityPrivacyVisible, setSecurityPrivacyVisible] = useState(false);
  const [adminsList, setAdminsList] = useState<AdminEntry[]>([]);
  const [orgsList, setOrgsList] = useState<OrgEntry[]>([]);
  const [appsList, setAppsList] = useState<AppCatEntry[]>([]);
  const [selectedAdminId, setSelectedAdminId] = useState<string>('');
  const [selectedOrgId, setSelectedOrgId] = useState<string>('*');
  const [selectedAppId, setSelectedAppId] = useState<string>('all');
  const [selectedCatIds, setSelectedCatIds] = useState<string[]>(['all']);
  const [approvalsModalVisible, setApprovalsModalVisible] = useState(false);
  const [pendingApprovals, setPendingApprovals] = useState<ApprovalEntry[]>([]);
  const [tenantsList, setTenantsList] = useState<TenantEntry[]>([]);
  const [selectedTenantBlindId, setSelectedTenantBlindId] = useState<string>('all');
  const [currentEnterpriseName, setCurrentEnterpriseName] = useState<string>('');

  // Gemini-Style Global Admin Console State
  const [expandedGeminiSection, setExpandedGeminiSection] = useState<'tenant' | 'license' | 'operators' | null>('tenant');
  const [tenantStats, setTenantStats] = useState<{ adminCount: number; userCount: number }>({ adminCount: 1, userCount: 0 });
  const [activeEnterpriseBlindId, setActiveEnterpriseBlindId] = useState<string>('');
  const [generatedOperatorHash, setGeneratedOperatorHash] = useState<string | null>(null);
  const [generatedUserHash, setGeneratedUserHash] = useState<string | null>(null);
  const [copiedConsoleHash, setCopiedConsoleHash] = useState<string | null>(null);

  // 3-Dots Admin Menu Modal State
  const [adminMenuVisible, setAdminMenuVisible] = useState(false);
  const [harvestModalVisible, setHarvestModalVisible] = useState(false);
  const [auditModalVisible, setAuditModalVisible] = useState(false);
  const [adminScreenType, setAdminScreenType] = useState<'provisioning' | 'license' | 'settings' | 'advanced' | null>(null);

  // New Integration, Provisioning & Rating States
  const [sdkIntegrationVisible, setSdkIntegrationVisible] = useState(false);
  const [adminRatingsVisible, setAdminRatingsVisible] = useState(false);

  // Advanced Features, License & User Preferences States
  const [advancedFeaturesConfig, setAdvancedFeaturesConfig] = useState<AdvancedFeaturesConfig>(DEFAULT_ADVANCED_FEATURES_CONFIG);
  const [userAdvancedPrefs, setUserAdvancedPrefs] = useState<UserAdvancedPreferences>(DEFAULT_USER_ADVANCED_PREFERENCES);
  const [ticketClientPrefs, setTicketClientPrefs] = useState<UserAdvancedPreferences>(DEFAULT_USER_ADVANCED_PREFERENCES);
  const [userPrefsModalVisible, setUserPrefsModalVisible] = useState(false);
  const [savingAdvancedConfig, setSavingAdvancedConfig] = useState(false);
  const [activeLicense, setActiveLicense] = useState<TenantLicenseData | null>(null);

  const refreshActiveLicense = useCallback(async (entOverride?: string) => {
    const entId = (entOverride || activeEnterpriseBlindId || 'default').trim();
    if (!entId || entId === 'all') return;
    try {
      const localLic = await helpDeskService.getTenantActiveLicense(entId, false);
      if (localLic) setActiveLicense(localLic);
      // Shares its request with the background refresh started above
      const remoteLic = await helpDeskService.fetchAndCacheTenantLicenseFromD1(entId);
      if (remoteLic) setActiveLicense(remoteLic);
    } catch {}
  }, [activeEnterpriseBlindId]);

  useEffect(() => {
    void refreshActiveLicense();
  }, [refreshActiveLicense]);

  useEffect(() => {
    const cfgSub = DeviceEventEmitter.addListener('onAdvancedConfigUpdated', (evt: any) => {
      if (evt?.config) setAdvancedFeaturesConfig(evt.config);
    });
    const prefSub = DeviceEventEmitter.addListener('onUserPrefsUpdated', (evt: any) => {
      if (evt?.prefs) setUserAdvancedPrefs(evt.prefs);
    });
    return () => {
      cfgSub.remove();
      prefSub.remove();
    };
  }, []);

  const hasLiveLicense = useMemo(
    () => hasLiveCapabilities(activeLicense, isFounder),
    [activeLicense, isFounder]
  );

  useEffect(() => {
    const perms = resolveNativePushPermissions(
      advancedFeaturesConfig,
      userAdvancedPrefs,
      hasLiveLicense,
      isAdmin
    );
    NotificationService.setFeaturePermissions(perms);
  }, [advancedFeaturesConfig, userAdvancedPrefs, hasLiveLicense, isAdmin]);

  // Before the lists are drawn: the screen masks exactly what the setting says
  useMemo(() => {
    piiSanitizer.setDisplayOptions(resolveEffectivePiiOptions(advancedFeaturesConfig, userAdvancedPrefs, isAdmin));
  }, [advancedFeaturesConfig, userAdvancedPrefs, isAdmin]);

  // Button Theme State
  const [buttonTheme, setButtonTheme] = useState<ButtonTheme>(buttonThemeService.getDefaultTheme());

  useEffect(() => {
    buttonThemeService.getSavedTheme().then(setButtonTheme);
    const unsub = buttonThemeService.subscribe(setButtonTheme);
    return () => unsub();
  }, []);

  useEffect(() => {
    if (advancedFeaturesConfig?.corporateTheme) {
      const theme = buttonThemeService.fromCorporateConfig(advancedFeaturesConfig.corporateTheme);
      setButtonTheme(theme);
    } else if (advancedFeaturesConfig?.buttonThemeId) {
      const theme = buttonThemeService.getThemeById(advancedFeaturesConfig.buttonThemeId);
      setButtonTheme(theme);
    }
  }, [advancedFeaturesConfig?.corporateTheme, advancedFeaturesConfig?.buttonThemeId]);

  const [confirmSheet, setConfirmSheet] = useState<{
    visible: boolean;
    title: string;
    description: string;
    actionText: string;
    actionColor?: string;
    cancelText?: string;
    onAction: () => void;
    onCancel?: () => void;
  }>({
    visible: false,
    title: '',
    description: '',
    actionText: '',
    onAction: () => {},
  });

  const [replyFocused, setReplyFocused] = useState(false);

  // SLA Escalation Toast Notification
  const [slaToast, setSlaToast] = useState<{ visible: boolean; ticketId: string; subject: string } | null>(null);

  useEffect(() => {
    const unsub = helpDeskService.onSlaEscalated((ticketId: string, subject: string) => {
      setSlaToast({ visible: true, ticketId, subject });
      setTimeout(() => {
        setSlaToast(null);
      }, 6000);
    });
    return unsub;
  }, []);

  // Modular Attachments Hook
  const attachments = useHelpDeskAttachments();
  const {
    attachedFiles,
    setAttachedFiles,
    attachedFile,
    setAttachedFile,
    handleRemoveAttachedFile,
    clearAttachments,
    attachMenuVisible,
    setAttachMenuVisible,
    formatAttachmentForSend,
    handlePickCamera,
    handlePickGallery,
    handlePickDocument,
    previewImageUri,
    setPreviewImageUri,
    previewFileName,
    setPreviewFileName,
    handleOpenDocument,
    handlePreviewImage,
  } = attachments;

  // ─── MODULAR HELPDESK TICKET STATE HOOK ────────────────────────────────────
  const loadConsoleDataRef = useRef<() => Promise<void>>(async () => {});
  const pttSettersRef = useRef<{ setPttTenantId?: (id: string) => void; setPttTenantName?: (name: string) => void }>({});
  const tenantStationRef = useRef<{
    setTenantLogoUri?: (uri: string | null) => void;
    setTenantLogoAlign?: (align: 'left' | 'center' | 'right') => void;
    setTenantCustomFields?: React.Dispatch<React.SetStateAction<CustomFieldDef[]>>;
    setTenantCatalog?: React.Dispatch<React.SetStateAction<CatalogItem[]>>;
    getTenantCustomFields?: () => CustomFieldDef[];
  }>({});

  const handleSetPttTenantId = useCallback((id: string) => { pttSettersRef.current.setPttTenantId?.(id); }, []);
  const handleSetPttTenantName = useCallback((name: string) => { pttSettersRef.current.setPttTenantName?.(name); }, []);
  const handleSetTenantLogoUri = useCallback((uri: string | null) => { tenantStationRef.current.setTenantLogoUri?.(uri); }, []);
  const handleSetTenantLogoAlign = useCallback((align: 'left' | 'center' | 'right') => { tenantStationRef.current.setTenantLogoAlign?.(align); }, []);
  const handleGetTenantCustomFields = useCallback(() => tenantStationRef.current.getTenantCustomFields?.() || [], []);
  const handleSetTenantCustomFields = useCallback((fields: any) => { tenantStationRef.current.setTenantCustomFields?.(fields); }, []);
  const handleSetTenantCatalog = useCallback((cat: any) => { tenantStationRef.current.setTenantCatalog?.(cat); }, []);
  const handleLoadConsoleData = useCallback(async () => { await loadConsoleDataRef.current(); }, []);

  const ticketState = useHelpDeskTicketState({
    language: (language === 'tr' ? 'tr' : 'en'),
    ownWhiteId, setOwnWhiteId,
    isAdmin, setIsAdmin,
    adminRole, setAdminRole,
    isFounder, setIsFounder,
    isMasterAdmin, setIsMasterAdmin,
    customAlias, setCustomAlias,
    activeEnterpriseBlindId, setActiveEnterpriseBlindId,
    currentEnterpriseName, setCurrentEnterpriseName,
    selectedTenantBlindId, setSelectedTenantBlindId,
    setPttTenantId: handleSetPttTenantId,
    setPttTenantName: handleSetPttTenantName,
    setAdminsList, setOrgsList, setAppsList, setTenantsList, setPendingApprovals,
    setTenantLogoUri: handleSetTenantLogoUri,
    setTenantLogoAlign: handleSetTenantLogoAlign,
    advancedFeaturesConfig, setAdvancedFeaturesConfig,
    userAdvancedPrefs, setUserAdvancedPrefs,
    setTicketClientPrefs,
    getTenantCustomFields: handleGetTenantCustomFields,
    setTenantCustomFields: handleSetTenantCustomFields,
    setTenantCatalog: handleSetTenantCatalog,
    attachedFiles, setAttachedFiles,
    formatAttachmentForSend, exportOrgPubCertificate,
    loadConsoleData: handleLoadConsoleData,
    setConfirmSheet, scrollY, messagesScrollRef, listScrollRef,
    routeParams: route.params,
  });

  const {
    currentView,
    setCurrentView,
    tickets,
    setTickets,
    selectedTicket,
    setSelectedTicket,
    ticketMessages,
    setTicketMessages,
    loading,
    setLoading,
    sending,
    setSending,
    replyText,
    setReplyText,
    editingMessage,
    setEditingMessage,
    composeSubject,
    setComposeSubject,
    composeMessage,
    setComposeMessage,
    composeCategory,
    setComposeCategory,
    customFieldValues,
    setCustomFieldValues,
    availableCategories,
    setAvailableCategories,
    isCreatingDiscussion,
    attachDiagnostics,
    setAttachDiagnostics,
    handleInspectDiagnostics,
    setIsCreatingDiscussion,
    escalationTarget,
    setEscalationTarget,
    ticketSearchQuery,
    setTicketSearchQuery,
    statusFilter,
    setStatusFilter,
    filterTenantBlindId,
    setFilterTenantBlindId,
    filterOrgId,
    setFilterOrgId,
    filterAppId,
    setFilterAppId,
    filterCategoryId,
    setFilterCategoryId,
    hasActiveHierarchyFilters,
    handleResetHierarchyFilters,
    filteredTickets,
    handleBackToList,
    loadData,
    openTicketDetail,
    handleToggleStatus,
    handleCreateTicket,
    handleReplyTicket,
    handleOpenRating,
    handleFeedbackSubmit,
    handleFeedbackClose,
    handleUserCloseTicket,
    isSendActive,
    shouldShowResolutionCheck,
  } = ticketState;

  // Modular Voice & PTT Hook
  const voice = useHelpDeskVoice({
    ownWhiteId,
    customAlias,
    isAdmin,
    isFounder,
    adminRole,
    activeEnterpriseBlindId,
    currentEnterpriseName,
    selectedTicket,
    ticketMessages,
    orgsList,
    adminsList,
    tenantsList,
    tickets,
    filterOrgId,
    currentView,
    language: currentLanguage,
    setConfirmSheet,
    advancedFeaturesConfig,
    userAdvancedPrefs,
    ticketClientPrefs,
    hasLiveLicense,
  });

  const {
    callSession,
    activeOrgChannelId,
    setActiveOrgChannelId,
    pttTenantId,
    setPttTenantId,
    pttTenantName,
    setPttTenantName,
    availableOrgChannels,
    canStartRadio,
    setAllSystemOrgs,
    currentChannelMemberCount,
    handleCallPress,
    handlePttPress,
    handleChangePttTenant,
    handleOrgGroupPttPress,
    handleChangeOrgChannel,
    handleBroadcastChannelInvite,
    effectiveVoiceCall,
    effectivePushToTalk,
  } = voice;


  pttSettersRef.current = { setPttTenantId, setPttTenantName };

  // Dynamic Keyboard Tracking (Never sinks under keyboard)
  useEffect(() => {
    const showSub = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow',
      (e) => {
        setKeyboardHeight(e.endCoordinates.height);
        setTimeout(() => {
          messagesScrollRef.current?.scrollToEnd({ animated: true });
          composeScrollRef.current?.scrollToEnd({ animated: true });
        }, 80);
      }
    );
    const hideSub = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide',
      () => {
        setKeyboardHeight(0);
        setSearchFocused(false);
      }
    );
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  // Main Screen Live Search Keyboard-Docked Auto-Scroll (Always keeps last record + search bar right above keyboard)
  useEffect(() => {
    if (isSearchActive) {
      const timer = setTimeout(() => {
        listScrollRef.current?.scrollToEnd({ animated: true });
      }, 50);
      return () => clearTimeout(timer);
    }
  }, [isSearchActive, keyboardHeight, ticketSearchQuery, statusFilter]);

  // Formatters
  const formatTicketDate = useCallback((timestamp: number, showTime: boolean = false) => {
    return formatTicketDateUtil(timestamp, showTime, t);
  }, [t]);

  const formatWhiteId = useCallback((id: string | null | undefined): string => {
    return formatWhiteIdUtil(id, ownWhiteId, language === 'tr');
  }, [ownWhiteId, language]);

  const getCategoryLabel = useCallback((catKey?: string | null) => {
    return getCategoryLabelUtil(catKey, availableCategories, language === 'tr');
  }, [availableCategories, language]);

  const loadDataRef = useRef(loadData);
  loadDataRef.current = loadData;

  useFocusEffect(
    useCallback(() => {
      loadDataRef.current();
    }, [])
  );

  // Console & Tenant Data Hook
  const {
    licensePlans,
    loadConsoleData,
  } = useHelpDeskConsoleData({
    ownWhiteId,
    adminRole,
    selectedTenantBlindId,
    activeEnterpriseBlindId,
    setActiveEnterpriseBlindId,
    setIsFounder,
    setIsMasterAdmin,
    setAdminsList,
    setAppsList,
    setOrgsList,
    setAllSystemOrgs,
    setSelectedAdminId,
    setSelectedAppId,
    setSelectedOrgId,
    setAvailableCategories,
    language: currentLanguage,
    loadData,
  });

  loadConsoleDataRef.current = loadConsoleData;

  // Modular Station & Provisioning Hook
  const station = useHelpDeskStation({
    ownWhiteId,
    isMasterAdmin,
    activeEnterpriseBlindId,
    selectedTenantBlindId,
    currentEnterpriseName,
    setCurrentEnterpriseName,
    adminsList,
    appsList,
    availableCategories,
    setAvailableCategories,
    selectedAppId,
    setSelectedAppId,
    selectedOrgId,
    setSelectedOrgId,
    selectedCatIds,
    setSelectedCatIds,
    selectedAdminId,
    setSelectedAdminId,
    language: currentLanguage,
    getLabel,
    formatWhiteId,
    formatAppId,
    getCategoryLabel,
    setConfirmSheet,
    loadConsoleData,
    loadData,
    CURRENT_APP_ID,
  });

  const {
    tenantLogoUri,
    setTenantLogoUri,
    tenantLogoAlign,
    setTenantLogoAlign,
    tenantCustomFields,
    setTenantCustomFields,
    tenantCatalog,
    setTenantCatalog,
    currentEnterpriseDescription,
    setCurrentEnterpriseDescription,
  } = station;

  useEffect(() => {
    const entSub = DeviceEventEmitter.addListener('onEnterpriseProfileUpdated', (evt: any) => {
      if (!evt) return;
      const targetId = (activeEnterpriseBlindId || '').trim();
      if (!targetId || targetId === 'all' || !evt.enterpriseBlindId || evt.enterpriseBlindId === targetId) {
        if (typeof evt.name === 'string' && evt.name.trim()) {
          setCurrentEnterpriseName(evt.name.trim());
        }
        if (typeof evt.description === 'string') {
          setCurrentEnterpriseDescription(evt.description.trim());
        }
      }
    });
    return () => entSub.remove();
  }, [activeEnterpriseBlindId, setCurrentEnterpriseDescription]);

  tenantStationRef.current = {
    setTenantLogoUri,
    setTenantLogoAlign,
    setTenantCustomFields,
    setTenantCatalog,
    getTenantCustomFields: () => tenantCustomFields,
  };

  // Modular Ticket Governance Hook
  // Member counts are read only for the screens that show them
  const showsMemberCounts = consoleVisible || adminScreenType === 'license';
  useEffect(() => {
    const ent = selectedTenantBlindId !== 'all' ? selectedTenantBlindId : activeEnterpriseBlindId;
    if (!showsMemberCounts || !ent) return;
    let active = true;
    void helpDeskService.getTenantStats(ent).then((stats) => {
      if (active && stats) setTenantStats(stats);
    });
    return () => {
      active = false;
    };
  }, [showsMemberCounts, selectedTenantBlindId, activeEnterpriseBlindId]);

  const governance = useHelpDeskGovernance({
    ownWhiteId,
    adminRole,
    adminsList,
    isAdmin,
    isMasterAdmin,
    isFounder,
    activeEnterpriseBlindId,
    selectedTenantBlindId,
    currentEnterpriseName,
    selectedTicket,
    setSelectedTicket,
    setTickets,
    advancedFeaturesConfig,
    language: currentLanguage,
    getLabel,
    formatWhiteId,
    setConfirmSheet,
    handleBackToList,
    loadData,
    loadConsoleData,
    setAssigningTicket: (station as any).setAssigningTicket,
    setNewAdminIdInput: (station as any).setNewAdminIdInput,
    setSuggestPrefixIndex: (station as any).setSuggestPrefixIndex,
    setSuggestCount: (station as any).setSuggestCount,
    setNewAdminAliasInput: (station as any).setNewAdminAliasInput,
    setAssignAppId: (station as any).setAssignAppId,
    setAssignCatId: (station as any).setAssignCatId,
    setAddAdminModalVisible: (station as any).setAddAdminModalVisible,
  });

  const {
    handleTicketMenuPress,
    handleTicketLongPress,
    handleStartSelfDestruct,
    handleCancelSelfDestruct,
  } = governance;


  const isHelpCommand = composeMessage.trim().toLowerCase() === '/help';

  const handleUserAskQuestion = () => {
    setReplyFocused(true);
  };

  // Sıfır-Polling Kuralı (KURAL 7): Boşta arka plan veya ön plan polling döngüsü çalıştırılmaz.
  // Uzak masaüstü ve çağrı uyandırmaları FCM Push (WhiteDeskMessagingService) üzerinden yürütülür.

  const handleRemoteDesktopPress = useCallback(() => {
    if (!selectedTicket) return;

    const sess = remoteDesktopService.getSession();
    if (sess && sess.status === 'active' && String(sess.ticketId) === String(selectedTicket.id)) {
      remoteDesktopService.notify();
      return;
    }

    const callerWhiteId = WhiteDeskCrypto.generateBlindId(ownWhiteId || '');
    const callerAlias = customAlias || (isAdmin ? t('helpdesk.support_specialist') : t('helpdesk.user'));

    let targetWhiteId = selectedTicket.user_blind_id || selectedTicket.user_white_id || '';
    const ownBlind = callerWhiteId.toLowerCase();

    const isSelf = (id?: string) => {
      if (!id) return false;
      const b = WhiteDeskCrypto.generateBlindId(id.trim()).toLowerCase();
      return b === ownBlind;
    };

    if (!targetWhiteId || isSelf(targetWhiteId)) {
      const clientMsg = [...ticketMessages].reverse().find(m => {
        const sender = ((m as any).sender_blind_id || m.sender_white_id || '').trim();
        return !m.is_admin && sender && !isSelf(sender);
      });
      if (clientMsg) {
        targetWhiteId = (clientMsg as any).sender_blind_id || clientMsg.sender_white_id || '';
      }
    }

    const ticketCreatedBy = (selectedTicket as any).created_by;
    if ((!targetWhiteId || isSelf(targetWhiteId)) && ticketCreatedBy && !isSelf(ticketCreatedBy)) {
      targetWhiteId = ticketCreatedBy;
    }
    if (targetWhiteId) {
      targetWhiteId = WhiteDeskCrypto.generateBlindId(targetWhiteId);
    }

    setConfirmSheet({
      visible: true,
      title: t('helpdesk.remote_desktop_title'),
      description: t('helpdesk.remote_desktop_request_confirm', { ticketId: selectedTicket.id }),
      actionText: t('helpdesk.send_request_btn'),
      actionColor: '#2563EB',
      cancelText: t('helpdesk.cancel'),
      onCancel: () => setConfirmSheet((prev: any) => ({ ...prev, visible: false })),
      onAction: async () => {
        setConfirmSheet((prev: any) => ({ ...prev, visible: false }));
        console.warn('[RemoteDesktop] startAdminOffer ticketId:', selectedTicket.id, 'targetWhiteId:', targetWhiteId, 'caller:', callerWhiteId);
        await remoteDesktopService.startAdminOffer(
          String(selectedTicket.id),
          callerAlias,
          targetWhiteId,
          callerWhiteId
        );
      },
    });
  }, [selectedTicket, ownWhiteId, customAlias, isAdmin, t, setConfirmSheet, ticketMessages]);

  const modalsContainerProps = useHelpDeskModalsProps({
    language: (language === 'tr' ? 'tr' : 'en'),
    getLabel,
    t,
    safeTop,
    adminModalHeight,
    navigation,
    setConfirmSheet,
    confirmSheet,

    isAdmin,
    isMasterAdmin,
    isFounder,
    adminRole,
    ownWhiteId,
    customAlias,
    setCustomAlias,
    activeEnterpriseBlindId,
    currentEnterpriseName,
    formatWhiteId,
    formatAppId,

    adminGuideVisible,
    setAdminGuideVisible,
    userGuideVisible,
    setUserGuideVisible,
    securityPrivacyVisible,
    setSecurityPrivacyVisible,
    adminMenuVisible,
    setAdminMenuVisible,
    harvestModalVisible,
    setHarvestModalVisible,
    auditModalVisible,
    setAuditModalVisible,

    adminScreenType,
    setAdminScreenType,
    consoleVisible,
    setConsoleVisible,

    station,
    governance,
    voice,
    attachments,
    ticketState,

    advancedFeaturesConfig,
    setAdvancedFeaturesConfig,
    savingAdvancedConfig,
    setSavingAdvancedConfig,
    userAdvancedPrefs,
    setUserAdvancedPrefs,
    userPrefsModalVisible,
    setUserPrefsModalVisible,
    approvalsModalVisible,
    setApprovalsModalVisible,
    pendingApprovals,
    setPendingApprovals,
    tenantsList,
    filterModalVisible,
    setFilterModalVisible,
    sdkIntegrationVisible,
    setSdkIntegrationVisible,
    adminRatingsVisible,
    setAdminRatingsVisible,
    expandedGeminiSection,
    setExpandedGeminiSection,
    copiedConsoleHash,
    setCopiedConsoleHash,
    setGeneratedOperatorHash,
    setGeneratedUserHash,
    licensePlans,
    tenantStats,
    adminsList,
    orgsList,
    appsList,
    selectedTenantBlindId,
    hasLiveLicense,
    onRefreshLicense: () => refreshActiveLicense(),
    onSelectTenant: async (blindId: string) => {
      setSelectedTenantBlindId(blindId);
      const matched = tenantsList.find(t => t.enterprise_blind_id === blindId);
      const targetName = matched?.name || '';
      if (targetName) setCurrentEnterpriseName(targetName);

      // 🛑 KESİN VE KIRILAMAZ FİRMA İZOLASYONU: Telsiz ve ses servislerini anında yeni firmaya kilitle!
      if (blindId && blindId !== 'all') {
        setActiveEnterpriseBlindId(blindId);
        handleSetPttTenantId(blindId);
        if (targetName) handleSetPttTenantName(targetName);
        voiceCallService.setActiveEnterpriseBlindId(blindId);
        NotificationService.setOwnTenantId(blindId);
        void refreshActiveLicense(blindId);
      }

      await loadConsoleData(blindId);
    },
  });

  // Admin Mola / Çalışma Durumu D1 Roster & Foreground Senkronizasyonu (Sıfır Polling)
  useEffect(() => {
    if (isAdmin && ownWhiteId && activeEnterpriseBlindId && activeEnterpriseBlindId !== 'all') {
      helpDeskService.startAdminHeartbeat({
        whiteId: ownWhiteId,
        enterpriseBlindId: activeEnterpriseBlindId,
        alias: customAlias || undefined,
      });
    }
    return () => {
      if (!isAdmin) {
        helpDeskService.stopAdminHeartbeat();
      }
    };
  }, [isAdmin, ownWhiteId, activeEnterpriseBlindId, customAlias]);

  const handleNewTicketPress = useCallback(() => {
    setIsCreatingDiscussion(false);
    setEscalationTarget('none');
    setComposeCategory(availableCategories[0]?.id || '');
    setCurrentView('compose');
  }, [availableCategories, setIsCreatingDiscussion, setEscalationTarget, setComposeCategory, setCurrentView]);

  const handleNewDiscussionPress = useCallback(() => {
    setIsCreatingDiscussion(true);
    setEscalationTarget('none');
    setCurrentView('compose');
  }, [setIsCreatingDiscussion, setEscalationTarget, setCurrentView]);

  const handleAdminSupportTicketPress = useMemo(() => {
    const canEscalateToWhite =
      isAdmin &&
      !isMasterAdmin &&
      !isFounder &&
      !(currentEnterpriseName && (currentEnterpriseName.toLowerCase().includes('thewhite') || currentEnterpriseName.toLowerCase().includes('the white')));
    if (!canEscalateToWhite) return undefined;
    return () => {
      setIsCreatingDiscussion(false);
      setEscalationTarget('thewhite');
      setComposeCategory('internal_admin_ticket');
      setCurrentView('compose');
    };
  }, [isAdmin, isMasterAdmin, isFounder, currentEnterpriseName, setIsCreatingDiscussion, setEscalationTarget, setComposeCategory, setCurrentView]);

  const handleOpenFilterModal = useCallback(() => {
    setFilterModalVisible(true);
  }, []);

  const isTheWhiteEnterprise = Boolean(
    currentEnterpriseName &&
      (currentEnterpriseName.toLowerCase().includes('thewhite') ||
        currentEnterpriseName.toLowerCase().includes('the white'))
  );
  const isTicketBtnVisibleOnScreen =
    !isFounder && !isTheWhiteEnterprise && (!isMasterAdmin || adminRole === 'global_admin');
  const isDiscussionBtnVisibleOnScreen = Boolean(
    isAdmin || isFounder || isMasterAdmin || isTheWhiteEnterprise
  );
  const showDualComposeTabs = Boolean(
    isAdmin &&
      escalationTarget === 'none' &&
      isTicketBtnVisibleOnScreen &&
      isDiscussionBtnVisibleOnScreen
  );

  const handleSwitchComposeMode = useCallback(
    (toDiscussion: boolean) => {
      if (toDiscussion) {
        handleNewDiscussionPress();
      } else {
        handleNewTicketPress();
      }
    },
    [handleNewDiscussionPress, handleNewTicketPress]
  );

  const primaryHex = buttonTheme?.primaryHex || '#1F6CE7';

  // ─────────────────────────────────────────────────────────────────────────────
  // RENDER VIEWS WITH CLEAN SHARED CONTAINER (0ms INSTANT BACK NAVIGATION)
  // ─────────────────────────────────────────────────────────────────────────────
  return (
    <View style={[styles.screenContainer, { backgroundColor: primaryHex }]}>
      <StatusBar barStyle="light-content" backgroundColor="transparent" translucent={true} />

      {/* LIST LAYER — KEPT MOUNTED & VISIBLE BEHIND COMPOSE BOTTOM SHEET */}
      <View
        style={[StyleSheet.absoluteFill, currentView === 'detail' && { opacity: 0 }]}
        pointerEvents={currentView === 'list' ? 'auto' : 'none'}
        importantForAccessibility={currentView === 'list' ? 'auto' : 'no-hide-descendants'}
      >
        {/* Bottom white backdrop so bottom overscroll stays crisp #FFFFFF */}
        <View style={styles.bottomWhiteBackdrop} pointerEvents="none" />

        {/* FLUID LIST CONTENT */}
        <Animated.ScrollView
          key="helpdesk-list-scroll"
          ref={listScrollRef}
          style={[
            StyleSheet.absoluteFillObject,
            isSearchActive ? { bottom: keyboardHeight } : null,
          ]}
          contentContainerStyle={[
            styles.scrollContainerFluid,
            {
              paddingTop: isSearchActive ? safeTop + 6 : safeTop + 8,
              paddingBottom: 0,
              flexGrow: 1,
              justifyContent: isSearchActive ? 'flex-end' : undefined,
            },
          ]}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          onContentSizeChange={() => {
            if (isSearchActive) {
              listScrollRef.current?.scrollToEnd({ animated: false });
            }
          }}
          onScroll={Animated.event(
            [{ nativeEvent: { contentOffset: { y: scrollY } } }],
            { useNativeDriver: false }
          )}
          scrollEventThrottle={16}
          refreshControl={
            <RefreshControl
              refreshing={loading}
              onRefresh={loadData}
              tintColor="#FFFFFF"
              colors={[primaryHex]}
              progressViewOffset={safeTop + 28}
            />
          }
        >
          {/* COLORED CORPORATE TOP HEADER: 42x42 White Logo Capsule + Company Name & Description + Right QR Only */}
          {!isSearchActive && (
            <View style={styles.corporateTopHeader}>
              <View style={styles.corporateBrandLeft}>
                <View style={styles.corporateLogoCapsule}>
                  {tenantLogoUri ? (
                    <TenantLogo
                      uri={tenantLogoUri}
                      maxHeight={30}
                      maxWidth={30}
                      align="center"
                    />
                  ) : (
                    <Svg width={22} height={22} viewBox="0 0 24 24" fill="none">
                      <Path
                        d="M12 2L2 7l10 5 10-5-10-5z"
                        stroke={primaryHex}
                        strokeWidth={2.1}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                      <Path
                        d="M2 17l10 5 10-5"
                        stroke={primaryHex}
                        strokeWidth={2.1}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                      <Path
                        d="M2 12l10 5 10-5"
                        stroke={primaryHex}
                        strokeWidth={2.1}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </Svg>
                  )}
                </View>

                <View style={styles.corporateTitleCol}>
                  <Text style={styles.corporateNameText} numberOfLines={1}>
                    {currentEnterpriseName || BRAND.whitedesk}
                  </Text>
                  {Boolean(currentEnterpriseDescription?.trim()) && (
                    <Text style={styles.corporateDescText} numberOfLines={1}>
                      {currentEnterpriseDescription.trim()}
                    </Text>
                  )}
                </View>
              </View>

              <TouchableOpacity
                style={styles.corporateQrCircleBtn}
                onPress={() => (navigation as any).navigate('WhiteDeskScanner')}
                activeOpacity={0.75}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <ScanLine size={17} color="#FFFFFF" strokeWidth={2.1} />
              </TouchableOpacity>
            </View>
          )}

          {/* ROUNDED 26PX WHITE PANEL CONTAINER (MODULAR TICKET LIST VIEW) */}
          <TicketListView
            isSearchActive={isSearchActive}
            onSearchFocusChange={setSearchFocused}
            isAdmin={isAdmin}
            isFounder={isFounder}
            isMasterAdmin={isMasterAdmin}
            isGlobalAdmin={adminRole === 'global_admin'}
            currentEnterpriseName={currentEnterpriseName || ''}
            customAlias={customAlias}
            onNewTicketPress={handleNewTicketPress}
            onNewDiscussionPress={handleNewDiscussionPress}
            ticketSearchQuery={ticketSearchQuery}
            setTicketSearchQuery={setTicketSearchQuery}
            statusFilter={statusFilter}
            setStatusFilter={setStatusFilter}
            filteredTickets={filteredTickets}
            openTicketDetail={openTicketDetail}
            handleTicketLongPress={handleTicketLongPress}
            getLabel={getLabel}
            formatWhiteId={formatWhiteId}
            formatAppId={formatAppId}
            formatTicketDate={formatTicketDate}
            getCategoryLabel={getCategoryLabel}
            language={language}
            onAdminSupportTicketPress={handleAdminSupportTicketPress}
            onTicketMenuPress={handleTicketMenuPress}
            onFilterPress={handleOpenFilterModal}
            hasActiveFilters={hasActiveHierarchyFilters}
            filterTenantBlindId={filterTenantBlindId}
            setFilterTenantBlindId={setFilterTenantBlindId}
            filterOrgId={filterOrgId}
            setFilterOrgId={setFilterOrgId}
            filterAppId={filterAppId}
            setFilterAppId={setFilterAppId}
            filterCategoryId={filterCategoryId}
            setFilterCategoryId={setFilterCategoryId}
            tenantsList={tenantsList}
            orgsList={orgsList}
            appsList={appsList}
            onResetHierarchyFilters={handleResetHierarchyFilters}
            showRadioBroadcastBar={canStartRadio}
            onRadioBroadcastPress={handleOrgGroupPttPress}
            buttonTheme={buttonTheme}
            pendingApprovalsCount={pendingApprovals.length}
            onOpenApprovals={() => setApprovalsModalVisible(true)}
            onOpenMenu={() => setAdminMenuVisible(true)}
            searchBarExpanded={searchBarExpanded}
            onCloseSearchBar={() => setSearchBarExpanded(false)}
            searchInputRef={searchInputRef}
            onRefresh={loadData}
            refreshing={loading}
          />
        </Animated.ScrollView>

        {/* FLOATING BOTTOM-RIGHT 50x50 SEARCH FAB (ZERO GLOW) */}
        {currentView === 'list' && !isSearchActive && (
          <TouchableOpacity
            style={[
              styles.floatingSearchFab,
              {
                backgroundColor: primaryHex,
                bottom: Math.max(insets.bottom, 16) + 6,
              },
            ]}
            onPress={() => {
              setSearchBarExpanded((prev) => {
                const next = !prev;
                if (next) {
                  setTimeout(() => {
                    searchInputRef.current?.focus();
                  }, 80);
                } else {
                  setTicketSearchQuery('');
                  Keyboard.dismiss();
                }
                return next;
              });
            }}
            activeOpacity={0.85}
          >
            <Search size={21} color="#FFFFFF" strokeWidth={2.3} />
          </TouchableOpacity>
        )}
      </View>

      {/* COMPOSE OVERLAY LAYER (FLOATING BOTTOM SHEET OVER LIVE LIST) */}
      {currentView === 'compose' && (
        <View style={[StyleSheet.absoluteFill, { backgroundColor: 'transparent', zIndex: 60 }]}>
          <TicketComposeView
            safeTop={safeTop}
            insetsBottom={insets.bottom}
            keyboardHeight={keyboardHeight}
            composeScrollRef={composeScrollRef}
            composeSubject={composeSubject}
            setComposeSubject={setComposeSubject}
            composeMessage={composeMessage}
            setComposeMessage={setComposeMessage}
            composeCategory={composeCategory}
            setComposeCategory={setComposeCategory}
            availableCategories={availableCategories}
            attachedFile={attachedFile}
            setAttachedFile={setAttachedFile}
            attachedFiles={attachedFiles}
            onRemoveAttachedFile={handleRemoveAttachedFile}
            isSendActive={isSendActive}
            sending={sending}
            language={language}
            getLabel={getLabel}
            onBack={handleBackToList}
            onPickCamera={handlePickCamera}
            onPickGallery={handlePickGallery}
            onPickDocument={handlePickDocument}
            onCreateTicket={handleCreateTicket}
            customFields={tenantCustomFields}
            customFieldValues={customFieldValues}
            setCustomFieldValues={setCustomFieldValues}
            catalog={tenantCatalog}
            supportTicketTarget={escalationTarget}
            isHelpCommand={isHelpCommand}
            isAdmin={isAdmin}
            isFounder={isFounder}
            enterpriseName={currentEnterpriseName}
            isCreatingDiscussion={isCreatingDiscussion}
            showDualComposeTabs={showDualComposeTabs}
            onSwitchComposeMode={handleSwitchComposeMode}
            attachDiagnostics={attachDiagnostics}
            setAttachDiagnostics={setAttachDiagnostics}
            tenantLogoUri={tenantLogoUri}
            pendingApprovalsCount={pendingApprovals.length}
            onOpenApprovals={() => setApprovalsModalVisible(true)}
            onOpenScanner={() => (navigation as any).navigate('WhiteDeskScanner')}
            onOpenMainMenu={() => setAdminMenuVisible(true)}
            buttonTheme={buttonTheme}
          />
        </View>
      )}

      {/* DETAIL OVERLAY LAYER (THREAD MESSAGES) — FLUID & RESPONSIVE */}
      {currentView === 'detail' && selectedTicket && (
        <View style={[StyleSheet.absoluteFill, { backgroundColor: primaryHex, zIndex: 60 }]}>
          <TicketDetailView
            safeTop={safeTop}
            keyboardHeight={keyboardHeight}
            insetsBottom={insets.bottom}
            scrollY={scrollY}
            messagesScrollRef={messagesScrollRef}
            selectedTicket={selectedTicket}
            ticketMessages={ticketMessages}
            ownWhiteId={ownWhiteId}
            isAdmin={isAdmin}
            customAlias={customAlias}
            editingMessage={editingMessage}
            setEditingMessage={setEditingMessage}
            replyText={replyText}
            setReplyText={setReplyText}
            replyFocused={replyFocused}
            setReplyFocused={setReplyFocused}
            attachedFile={attachedFile}
            setAttachedFile={setAttachedFile}
            attachedFiles={attachedFiles}
            onRemoveAttachedFile={handleRemoveAttachedFile}
            onSetAttachedFiles={setAttachedFiles}
            sending={sending}
            language={language}
            getLabel={getLabel}
            formatWhiteId={formatWhiteId}
            formatAppId={formatAppId}
            formatTicketDate={formatTicketDate}
            getCategoryLabel={getCategoryLabel}
            showResolutionCheck={shouldShowResolutionCheck}
            onResolutionClose={handleUserCloseTicket}
            onResolutionAsk={handleUserAskQuestion}
            onBack={handleBackToList}
            onToggleStatus={handleToggleStatus}
            onTicketLongPress={handleTicketLongPress}
            onTicketMenuPress={handleTicketMenuPress}
            onOpenDocument={handleOpenDocument}
            onPreviewImage={handlePreviewImage}
            onPickCamera={handlePickCamera}
            onPickGallery={handlePickGallery}
            onPickDocument={handlePickDocument}
            onCallPress={handleCallPress}
            onPttPress={handlePttPress}
            onReplyTicket={ticketState.isTransferMode ? ticketState.handleSendTransfer : handleReplyTicket}
            showVoiceCall={effectiveVoiceCall}
            showPushToTalk={effectivePushToTalk}
            onOpenRating={() => handleOpenRating(selectedTicket)}
            onStartSelfDestruct={() => handleStartSelfDestruct(selectedTicket)}
            onCancelSelfDestruct={() => handleCancelSelfDestruct(selectedTicket)}
            onInspectDiagnostics={handleInspectDiagnostics}
            attachDiagnostics={attachDiagnostics}
            setAttachDiagnostics={setAttachDiagnostics}
            onMainMenuPress={() => setAdminMenuVisible(true)}
            onRemoteDesktopPress={handleRemoteDesktopPress}
            showRemoteDesktop={
              resolveTicketDetailActions({
                config: advancedFeaturesConfig,
                hasLive: hasLiveLicense,
                isAdmin,
                ownPrefs: userAdvancedPrefs,
                isClosed: selectedTicket?.status === 'resolved' || selectedTicket?.status === 'closed',
              }).showRemoteDesktop
            }
            userRemoteDesktopEnabled={
              resolveUserPreferenceLocks(advancedFeaturesConfig, userAdvancedPrefs, hasLiveLicense)
                .remoteDesktop.value
            }
            userRemoteDesktopScope={userAdvancedPrefs?.remoteDesktopScope || 'in_app'}
            isTransferMode={ticketState.isTransferMode}
            selectedTransferAdmin={ticketState.selectedTransferAdmin}
            transferSearchText={ticketState.transferSearchText}
            setTransferSearchText={ticketState.setTransferSearchText}
            transferBottomSheetVisible={ticketState.transferBottomSheetVisible}
            setTransferBottomSheetVisible={ticketState.setTransferBottomSheetVisible}
            enterpriseAdminsList={ticketState.enterpriseAdminsList}
            onSelectTransferAdmin={ticketState.handleSelectTransferAdmin}
            onCancelTransfer={ticketState.handleCancelTransfer}
            onSendTransfer={ticketState.handleSendTransfer}
            onAcceptTransfer={ticketState.handleAcceptTransfer}
            onOpenReject={ticketState.handleOpenReject}
            rejectModalVisible={ticketState.rejectModalVisible}
            setRejectModalVisible={ticketState.setRejectModalVisible}
            rejectReason={ticketState.rejectReason}
            setRejectReason={ticketState.setRejectReason}
            onConfirmReject={ticketState.handleConfirmReject}
            isInspectMode={ticketState.isInspectMode}
            setIsInspectMode={ticketState.setIsInspectMode}
            onTriggerWhisperAt={ticketState.handleTriggerWhisperAt}
            onTakeOverTicket={ticketState.handleTakeOverTicket}
            tenantLogoUri={tenantLogoUri}
            orgsList={orgsList}
            buttonTheme={buttonTheme}
          />
        </View>
      )}

      {/* UNIFIED MODULAR MODALS CONTAINER */}
      <HelpDeskModalsContainer {...modalsContainerProps} />
      {slaToast?.visible && (
        <View style={styles.slaToastContainer}>
          <View style={styles.slaToastDot} />
          <Text style={styles.slaToastText} numberOfLines={2}>
            {t('helpdesk.sla_delayed_transferred_toast', { ticketId: slaToast.ticketId })}
          </Text>
        </View>
      )}
    </View>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// FLUID & RESPONSIVE STYLESHEET (ADAPTS 100% TO TABLET AND PHONE)
// ─────────────────────────────────────────────────────────────────────────────
const styles = StyleSheet.create({
  screenContainer: {
    flex: 1,
    backgroundColor: '#1F6CE7',
  },
  bottomWhiteBackdrop: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: '46%',
    backgroundColor: '#FFFFFF',
  },
  scrollContainerFluid: {
    paddingHorizontal: 0,
    width: '100%',
    alignSelf: 'stretch',
  },
  corporateTopHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingBottom: 14,
    width: '100%',
  },
  corporateBrandLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    minWidth: 0,
    marginRight: 12,
  },
  corporateLogoCapsule: {
    width: 42,
    height: 42,
    borderRadius: 12,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 11,
    flexShrink: 0,
    overflow: 'hidden',
  },
  corporateTitleCol: {
    flex: 1,
    minWidth: 0,
    justifyContent: 'center',
  },
  corporateNameText: {
    fontSize: 17,
    fontWeight: '700',
    color: '#FFFFFF',
    letterSpacing: -0.2,
  },
  corporateDescText: {
    fontSize: 12,
    fontWeight: '400',
    color: 'rgba(255, 255, 255, 0.85)',
    marginTop: 1.5,
  },
  corporateQrCircleBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: 'rgba(255, 255, 255, 0.16)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.25)',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  floatingSearchFab: {
    position: 'absolute',
    right: 16,
    width: 50,
    height: 50,
    borderRadius: 25,
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 0,
    shadowOpacity: 0,
    zIndex: 40,
  },
  slaToastContainer: {
    position: 'absolute',
    bottom: 24,
    left: 16,
    right: 16,
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.12,
    shadowRadius: 8,
    elevation: 8,
    zIndex: 99999,
    flexDirection: 'row',
    alignItems: 'center',
  },
  slaToastDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#3B82F6',
    marginRight: 10,
  },
  slaToastText: {
    flex: 1,
    fontSize: 13,
    color: '#0F172A',
    fontWeight: '600',
    lineHeight: 18,
  },
});
