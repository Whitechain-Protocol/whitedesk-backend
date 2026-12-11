import { useState, useCallback, useRef, useMemo, useEffect } from 'react';
import { Keyboard, BackHandler, AppState, DeviceEventEmitter } from 'react-native';
import { AppAlert } from '../../../services/appAlert';
import ReactNativeBlobUtil from 'react-native-blob-util';
import * as Sharing from 'expo-sharing';
import {
  helpDeskService,
  HelpDeskTicket,
  HelpDeskMessage,
  HelpDeskCategory,
  TicketStatus,
  AdminEntry,
  OrgEntry,
  AppCatEntry,
  TenantEntry,
  ApprovalEntry,
  CURRENT_APP_ID,
} from '../../../services/helpDeskService';
import { SafeSecureStore } from '../../../services/storageService';
import { CryptoService } from '../../../services/cryptoService';
import { WhiteDeskCrypto } from '../../../whitedesk-sdk';
import { NotificationService } from '../../../services/notificationService';
import { piiSanitizer } from '../../../services/piiSanitizer';
import { diagnosticRecorder, DiagnosticPackage } from '../../../services/diagnosticRecorder';
import { apiClient } from '../../../services/apiClient';
import { keystoreTicketVault } from '../../../services/keystoreTicketVault';
import { keystoreConfigVault } from '../../../services/keystoreConfigVault';
import { relayClient } from '../../../services/relayClient';
import { resolveAttachmentsRealTotalBytes } from './useHelpDeskAttachments';
import { voiceCallService } from '../../../services/voiceCallService';
import { markStartupStage } from '../../../services/startupTelemetry';
import { onAuthorityChange } from '../../../services/helpdesk/authorityCheckPolicy';
import { initCoreServices, isOfflineLocalModeForced } from '../../../services/coreInitService';
import { i18nService } from '../../../services/i18nService';
import {
  AttachedFile,
  AdvancedFeaturesConfig,
  UserAdvancedPreferences,
  DEFAULT_ADVANCED_FEATURES_CONFIG,
  DEFAULT_USER_ADVANCED_PREFERENCES,
  CustomFieldDef,
  CatalogItem,
} from '../types';
import { useTicketFilter } from './useTicketFilter';
import {
  canRateTicket,
  getClosureTimes,
  resolveClosurePolicy,
  resolveEffectivePiiOptions,
  resolveUserPreferenceLocks,
} from '../../../services/helpdesk/featurePolicyResolver';
import { receiptFile } from '../../../services/helpdesk/ticketReceipt';

export interface UseHelpDeskTicketStateProps {
  language: 'tr' | 'en';
  ownWhiteId: string;
  setOwnWhiteId: (id: string) => void;
  isAdmin: boolean;
  setIsAdmin: (val: boolean) => void;
  adminRole: 'founder' | 'global_admin' | 'admin' | 'none';
  setAdminRole: (role: 'founder' | 'global_admin' | 'admin' | 'none') => void;
  isFounder: boolean;
  setIsFounder: (val: boolean) => void;
  isMasterAdmin: boolean;
  setIsMasterAdmin: (val: boolean) => void;
  customAlias: string | null;
  setCustomAlias: (alias: string | null) => void;
  activeEnterpriseBlindId: string;
  setActiveEnterpriseBlindId: (id: string) => void;
  currentEnterpriseName: string;
  setCurrentEnterpriseName: (name: string) => void;
  selectedTenantBlindId: string;
  setSelectedTenantBlindId: (id: string) => void;
  setPttTenantId: (id: string) => void;
  setPttTenantName: (name: string) => void;
  setAdminsList: React.Dispatch<React.SetStateAction<AdminEntry[]>>;
  setOrgsList: React.Dispatch<React.SetStateAction<OrgEntry[]>>;
  setAppsList: React.Dispatch<React.SetStateAction<AppCatEntry[]>>;
  setTenantsList: React.Dispatch<React.SetStateAction<TenantEntry[]>>;
  setPendingApprovals: React.Dispatch<React.SetStateAction<ApprovalEntry[]>>;
  setTenantLogoUri?: (uri: string | null) => void;
  setTenantLogoAlign?: (align: 'left' | 'center' | 'right') => void;
  advancedFeaturesConfig: AdvancedFeaturesConfig;
  setAdvancedFeaturesConfig: React.Dispatch<React.SetStateAction<AdvancedFeaturesConfig>>;
  userAdvancedPrefs: UserAdvancedPreferences;
  setUserAdvancedPrefs: React.Dispatch<React.SetStateAction<UserAdvancedPreferences>>;
  setTicketClientPrefs: React.Dispatch<React.SetStateAction<UserAdvancedPreferences>>;
  tenantCustomFields?: CustomFieldDef[];
  getTenantCustomFields?: () => CustomFieldDef[];
  setTenantCustomFields?: React.Dispatch<React.SetStateAction<CustomFieldDef[]>>;
  setTenantCatalog?: React.Dispatch<React.SetStateAction<CatalogItem[]>>;
  attachedFiles: AttachedFile[];
  setAttachedFiles: React.Dispatch<React.SetStateAction<AttachedFile[]>>;
  formatAttachmentForSend: (files: any[]) => { data: string; name: string; type: string } | null;
  exportOrgPubCertificate?: (claimResult: any) => Promise<void>;
  loadConsoleData?: () => Promise<void>;
  setConfirmSheet: React.Dispatch<React.SetStateAction<any>>;
  scrollY: any;
  messagesScrollRef: React.RefObject<any>;
  listScrollRef: React.RefObject<any>;
  routeParams?: any;
}

export function useHelpDeskTicketState({
  language,
  ownWhiteId,
  setOwnWhiteId,
  isAdmin,
  setIsAdmin,
  adminRole,
  setAdminRole,
  isFounder,
  setIsFounder,
  isMasterAdmin,
  setIsMasterAdmin,
  customAlias,
  setCustomAlias,
  activeEnterpriseBlindId,
  setActiveEnterpriseBlindId,
  currentEnterpriseName,
  setCurrentEnterpriseName,
  selectedTenantBlindId,
  setSelectedTenantBlindId,
  setPttTenantId,
  setPttTenantName,
  setAdminsList,
  setOrgsList,
  setAppsList,
  setTenantsList,
  setPendingApprovals,
  setTenantLogoUri,
  setTenantLogoAlign,
  advancedFeaturesConfig,
  setAdvancedFeaturesConfig,
  userAdvancedPrefs,
  setUserAdvancedPrefs,
  setTicketClientPrefs,
  tenantCustomFields,
  getTenantCustomFields,
  setTenantCustomFields,
  setTenantCatalog,
  attachedFiles,
  setAttachedFiles,
  formatAttachmentForSend,
  exportOrgPubCertificate,
  loadConsoleData,
  setConfirmSheet,
  scrollY,
  messagesScrollRef,
  listScrollRef,
  routeParams,
}: UseHelpDeskTicketStateProps) {
  // Navigation & View States
  const [currentView, setCurrentView] = useState<'list' | 'detail' | 'compose'>('list');
  const [tickets, setTickets] = useState<HelpDeskTicket[]>([]);
  const [selectedTicket, setSelectedTicket] = useState<HelpDeskTicket | null>(null);
  const [ticketMessages, setTicketMessages] = useState<HelpDeskMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);

  // Message & Reply States
  const [replyText, setReplyText] = useState('');
  const [editingMessage, setEditingMessage] = useState<HelpDeskMessage | null>(null);

  // Compose View States
  const [composeSubject, setComposeSubject] = useState('');
  const [composeMessage, setComposeMessage] = useState('');
  const [composeCategory, setComposeCategory] = useState<string>('');
  const [customFieldValues, setCustomFieldValues] = useState<Record<string, string>>({});
  const [availableCategories, setAvailableCategories] = useState<HelpDeskCategory[]>([]);
  const [isCreatingDiscussion, setIsCreatingDiscussion] = useState(false);
  const [escalationTarget, setEscalationTarget] = useState<'none' | 'thewhite' | 'global_admin'>('none');

  // Rating & Action Targets
  const [ratingTargetTicket, setRatingTargetTicket] = useState<HelpDeskTicket | null>(null);
  const [feedbackDialogVisible, setFeedbackDialogVisible] = useState(false);

  // Diagnostic (BlackBox & Replay) States
  const [attachDiagnostics, setAttachDiagnostics] = useState<boolean>(false);
  const [diagnosticModalVisible, setDiagnosticModalVisible] = useState<boolean>(false);
  const [selectedDiagnosticData, setSelectedDiagnosticData] = useState<DiagnosticPackage | null>(null);
  const [targetDiagnosticTicket, setTargetDiagnosticTicket] = useState<HelpDeskTicket | null>(null);
  const dismissedResolutionChecks = useRef<Set<string>>(new Set());

  // Ticket Transfer (İlet) States
  const [isTransferMode, setIsTransferMode] = useState<boolean>(false);
  const [adminSelectorMode, setAdminSelectorMode] = useState<'transfer' | 'whisper'>('transfer');
  const [selectedTransferAdmin, setSelectedTransferAdmin] = useState<{ white_id: string; blind_id: string; alias: string; role?: string } | null>(null);
  const [transferSearchText, setTransferSearchText] = useState<string>('');
  const [transferBottomSheetVisible, setTransferBottomSheetVisible] = useState<boolean>(false);
  const [rejectModalVisible, setRejectModalVisible] = useState<boolean>(false);
  const [rejectReason, setRejectReason] = useState<string>('');
  const [isInspectMode, setIsInspectMode] = useState<boolean>(false);
  const [enterpriseAdminsList, setEnterpriseAdminsList] = useState<Array<{ white_id: string; blind_id: string; alias: string; role: string; assigned_tickets_count: number }>>([]);

  // Ticket Hierarchy & Search Filtering Hook
  const {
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
  } = useTicketFilter({ tickets, isFounder });

  // Return to ticket list (0ms instant switch — list layer remains mounted)
  const handleBackToList = useCallback(() => {
    Keyboard.dismiss();
    scrollY.setValue(0);
    listScrollRef.current?.scrollTo({ y: 0, animated: false });
    setCurrentView('list');
    requestAnimationFrame(() => {
      diagnosticRecorder.recordNavigation(i18nService.t('helpdesk.diag_nav_list'));
      setSelectedTicket(null);
      setIsCreatingDiscussion(false);
      setEscalationTarget('none');
      setAttachDiagnostics(false);
    });
  }, [scrollY, listScrollRef]);

  // Record view changes (compose / detail / list)
  useEffect(() => {
    if (currentView === 'compose') {
      diagnosticRecorder.recordNavigation(i18nService.t('helpdesk.diag_nav_compose'), {
        mod: isCreatingDiscussion ? i18nService.t('helpdesk.diag_mode_discussion') : i18nService.t('helpdesk.diag_mode_support'),
      });
    } else if (currentView === 'list') {
      diagnosticRecorder.recordNavigation(i18nService.t('helpdesk.diag_nav_list'));
    }
  }, [currentView, isCreatingDiscussion]);

  const authorityChanged = useRef(false);
  useEffect(
    () =>
      onAuthorityChange((e) => {
        authorityChanged.current = true;
        if (e.removedFromEnterprise) {
          setSelectedTicket(null);
          setCurrentView('list');
        }
      }),
    []
  );

  // Load identity and tickets
  const loadData = useCallback(async (opts?: { overrideTenantId?: string; overrideTenantName?: string }) => {
    try {
      const myId = await helpDeskService.getOwnWhiteId();
      setOwnWhiteId(myId);

      const [
        alias,
        localRole,
        localEntName,
        localEntBlindId,
        userEntName,
        userEntBlindId,
        localAdminOrgId,
        localUserOrgId,
        activeTenantBlindId,
      ] = await Promise.all([
        helpDeskService.getCustomAlias(),
        SafeSecureStore.getItemAsync('inwhite_helpdesk_admin_role'),
        SafeSecureStore.getItemAsync('inwhite_helpdesk_admin_enterprise_name'),
        SafeSecureStore.getItemAsync('inwhite_helpdesk_admin_enterprise_blind_id'),
        SafeSecureStore.getItemAsync('inwhite_helpdesk_user_enterprise_name'),
        SafeSecureStore.getItemAsync('inwhite_helpdesk_user_org_blind_id'),
        SafeSecureStore.getItemAsync('inwhite_helpdesk_admin_org_id'),
        SafeSecureStore.getItemAsync('inwhite_helpdesk_user_org_id'),
        SafeSecureStore.getItemAsync('inwhite_helpdesk_active_tenant_blind_id'),
      ]);

      // After the server changed the role, the values this screen was opened with are old
      const openedWith = authorityChanged.current ? undefined : routeParams;
      const paramRole = openedWith?.role;
      const paramEntName = openedWith?.enterpriseName;

      const isExplicitUser = (paramRole as string) === 'user';
      let effectiveRole: 'founder' | 'global_admin' | 'admin' | 'none' = 'none';

      if (isExplicitUser) {
        effectiveRole = 'none';
      } else if (paramRole && paramRole !== 'none' && (paramRole as string) !== 'user') {
        effectiveRole = paramRole;
      } else if (localRole && localRole !== 'none') {
        effectiveRole = localRole as any;
      }

      const admin = effectiveRole !== 'none';
      setIsAdmin(admin);
      setAdminRole(effectiveRole);
      const isFounderUser = effectiveRole === 'founder' || (effectiveRole as string) === 'master';
      setIsFounder(isFounderUser);
      setIsMasterAdmin(isFounderUser || effectiveRole === 'global_admin');
      if (alias) setCustomAlias(alias);

      // ⚡ 0ms ANINDA YEREL KASA OKUMASI: Hiçbir sunucu isteği beklemeden doğrudan yerel değerlerle biletleri ekrana bas
      const resolvedLocalEntBlindId = localEntBlindId;
      const resolvedLocalEntName = localEntName;
      const resolvedUserEntBlindId = userEntBlindId;
      const resolvedUserEntName = userEntName;
      const resolvedOrgId = admin ? (localAdminOrgId || null) : (localUserOrgId || null);

      const resolvedEntName = opts?.overrideTenantName || paramEntName || resolvedLocalEntName || resolvedUserEntName || (isFounderUser ? i18nService.t('helpdesk.founder_enterprise_default') : i18nService.t('helpdesk.tenant_enterprise_default'));
      setCurrentEnterpriseName(resolvedEntName);
      setPttTenantName(resolvedEntName);

      const targetTenantId = opts?.overrideTenantId || (selectedTenantBlindId !== 'all' ? selectedTenantBlindId : (isFounderUser ? 'blind_11fcac28453c3eaa3a06a5db6caf4ca1' : resolvedLocalEntBlindId || resolvedUserEntBlindId || activeTenantBlindId || undefined));
      if (targetTenantId) {
        setActiveEnterpriseBlindId(targetTenantId);
        setPttTenantId(targetTenantId);
        NotificationService.setOwnTenantId(targetTenantId);
        voiceCallService.setActiveEnterpriseBlindId(targetTenantId);
      }

      if (resolvedOrgId && resolvedOrgId !== 'all' && resolvedOrgId !== '*') {
        voiceCallService.setActiveOrgId(resolvedOrgId);
        NotificationService.setOwnOrgId(resolvedOrgId);
      }

      const tenantFilter = isFounderUser ? (selectedTenantBlindId !== 'all' ? selectedTenantBlindId : null) : targetTenantId;

      // ⚡ 0ms ANINDA YEREL KASA OKUMASI: Uzak SQL sorgularını beklemeden biletleri anında ekrana bas
      await initCoreServices();
      const list = await helpDeskService.getTickets(myId, admin, CURRENT_APP_ID, tenantFilter, effectiveRole);
      setTickets(list);
      setLoading(false);
      markStartupStage('storage_ready', { localTickets: list.length });

      // İlk yerel kare çizildikten hemen sonra arka plan paralel senkronizasyonunu başlat (Sıfır Beklemeli Açılış)
      requestAnimationFrame(() => {
        markStartupStage('first_paint', { localTickets: list.length });

        if (isOfflineLocalModeForced()) {
          markStartupStage('background_sync_done', { localModeOnly: true });
          return;
        }

        void (async () => {
          try {
            // 1. Yerel/uzak yapılandırma + D1 Relay Inbox paralel (tekil deduplicated çağrı)
            const [
              savedLogoRes,
              savedAlignRes,
              advConfigRes,
              userPrefsRes,
              catsRes,
              orgsRes,
              appsRes,
              tenantMetaRes,
              inboxSyncRes,
            ] = await Promise.allSettled([
              helpDeskService.getTenantLogo(targetTenantId || 'default'),
              helpDeskService.getTenantLogoAlign(targetTenantId || 'default'),
              helpDeskService.getAdvancedFeaturesConfig(targetTenantId),
              helpDeskService.getUserAdvancedPreferences(myId),
              helpDeskService.getCategories({ enterpriseBlindId: targetTenantId || undefined }),
              helpDeskService.getOrgsList(targetTenantId),
              helpDeskService.getAppCatList(targetTenantId),
              helpDeskService.getTenantCustomFieldsAndCatalog(targetTenantId),
              helpDeskService.syncRelayInbox(myId, tenantFilter, effectiveRole),
            ]);

            if (savedLogoRes.status === 'fulfilled' && savedLogoRes.value) {
              setTenantLogoUri?.(savedLogoRes.value);
            }
            if (savedAlignRes.status === 'fulfilled' && savedAlignRes.value) {
              setTenantLogoAlign?.(savedAlignRes.value as any);
            }
            if (advConfigRes.status === 'fulfilled' && advConfigRes.value) {
              setAdvancedFeaturesConfig(advConfigRes.value);
            }
            if (userPrefsRes.status === 'fulfilled' && userPrefsRes.value) {
              setUserAdvancedPrefs(userPrefsRes.value);
            }
            if (tenantMetaRes.status === 'fulfilled' && tenantMetaRes.value) {
              if (tenantMetaRes.value.customFields) {
                setTenantCustomFields?.(tenantMetaRes.value.customFields);
              }
              if (tenantMetaRes.value.catalog) {
                setTenantCatalog?.(tenantMetaRes.value.catalog);
              }
            }
            if (catsRes.status === 'fulfilled' && catsRes.value && catsRes.value.length > 0) {
              const cats = catsRes.value;
              setAvailableCategories(cats);
              setComposeCategory((prev) =>
                prev && cats.some((c) => c.id === prev) ? prev : cats[0].id || ''
              );
            }
            if (orgsRes.status === 'fulfilled' && orgsRes.value && orgsRes.value.length > 0) {
              setOrgsList(orgsRes.value);
            }
            if (appsRes.status === 'fulfilled' && appsRes.value && appsRes.value.length > 0) {
              setAppsList(appsRes.value);
            }
            if (inboxSyncRes.status === 'fulfilled' && inboxSyncRes.value) {
              const updatedImmediate = await helpDeskService.getTickets(
                myId,
                admin,
                CURRENT_APP_ID,
                tenantFilter,
                effectiveRole
              );
              setTickets(updatedImmediate);
            }

            // 2. Arka Plan Self-Healing (eksik tenant/org varsa)
            if (((!resolvedLocalEntBlindId && !resolvedUserEntBlindId) || !resolvedOrgId) && myId && myId !== 'anonymous') {
              try {
                const healed = admin
                  ? await helpDeskService.getAdminEnterprise(myId)
                  : await helpDeskService.getUserEnterprise(myId);
                if (healed.enterpriseBlindId && !targetTenantId) {
                  setActiveEnterpriseBlindId(healed.enterpriseBlindId);
                  setPttTenantId(healed.enterpriseBlindId);
                  NotificationService.setOwnTenantId(healed.enterpriseBlindId);
                  voiceCallService.setActiveEnterpriseBlindId(healed.enterpriseBlindId);
                  if (healed.enterpriseName) {
                    setCurrentEnterpriseName(healed.enterpriseName);
                    setPttTenantName(healed.enterpriseName);
                  }
                  const refreshed = await helpDeskService.getTickets(
                    myId,
                    admin,
                    CURRENT_APP_ID,
                    healed.enterpriseBlindId,
                    effectiveRole
                  );
                  setTickets(refreshed);
                }
                if (healed.orgId && healed.orgId !== 'all' && healed.orgId !== '*') {
                  voiceCallService.setActiveOrgId(healed.orgId);
                  NotificationService.setOwnOrgId(healed.orgId);
                }
              } catch {}
            }

            // 3. Push kaydı, SLA kontrolü ve yönetici onay/kiracı senkronizasyonu (tamamı paralel)
            if (myId) {
              void NotificationService.init(myId);
              // Asks the server only when 24 hours have passed or a silent push arrived while the app was closed
              if (!admin) void helpDeskService.getAdminRole(myId);
            }

            const secondaryTasks: Promise<any>[] = [
              helpDeskService.checkAndEscalateTickets({ ownWhiteId: myId }).then(async (slaRes) => {
                const closedCount = await helpDeskService.closeExpiredTickets(myId);
                if (closedCount > 0 || (slaRes && slaRes.escalatedCount > 0)) {
                  const updated = await helpDeskService.getTickets(
                    myId,
                    admin,
                    CURRENT_APP_ID,
                    tenantFilter,
                    effectiveRole
                  );
                  setTickets(updated);
                }
              }),
            ];

            if (admin) {
              secondaryTasks.push(
                Promise.all([
                  helpDeskService.getAdminRole(myId).catch(() => effectiveRole),
                  helpDeskService
                    .getPendingApprovals(
                      effectiveRole,
                      selectedTenantBlindId !== 'all' ? selectedTenantBlindId : undefined
                    )
                    .catch(() => []),
                  helpDeskService
                    .getAdminEnterprise(myId)
                    .catch(() => ({ enterpriseBlindId: 'default' })),
                  helpDeskService.getAdminAlias(myId).catch(() => null),
                ]).then(([freshRole, approvals, adminEnt, adminAlias]) => {
                  if (freshRole && freshRole !== effectiveRole) {
                    setAdminRole(freshRole);
                    setIsAdmin(freshRole !== 'none');
                  }
                  if (approvals) setPendingApprovals(approvals);
                  const entBlindId =
                    adminEnt?.enterpriseBlindId || selectedTenantBlindId || 'default';
                  helpDeskService.startAdminHeartbeat({
                    whiteId: myId,
                    enterpriseBlindId: entBlindId,
                    alias: adminAlias || undefined,
                  });
                })
              );
            }

            if (isFounderUser || admin) {
              secondaryTasks.push(
                helpDeskService
                  .getAllTenants()
                  .then((tenants) => {
                    if (tenants && tenants.length > 0) setTenantsList(tenants);
                  })
                  .catch(() => {})
              );
            }

            await Promise.allSettled(secondaryTasks);
          } catch (bgErr) {
            console.warn('[useHelpDeskTicketState] Background idle sync warning:', bgErr);
          } finally {
            markStartupStage('background_sync_done');
          }
        })();
      });

    } catch (err) {
      console.warn('[useHelpDeskTicketState] loadData error:', err);
      setLoading(false);
    }
  }, [
    routeParams,
    selectedTenantBlindId,
    setOwnWhiteId,
    setIsAdmin,
    setAdminRole,
    setIsFounder,
    setIsMasterAdmin,
    setCustomAlias,
    setCurrentEnterpriseName,
    setPttTenantName,
    setActiveEnterpriseBlindId,
    setPttTenantId,
    setTenantLogoUri,
    setTenantLogoAlign,
    setAdvancedFeaturesConfig,
    setUserAdvancedPrefs,
    setTenantCustomFields,
    setTenantCatalog,
    setOrgsList,
    setAppsList,
    setPendingApprovals,
    setTenantsList,
  ]);

  // 0-Polling FCM Push & AppState Foreground Wakeup Listener:
  // Yeni destek bileti veya mesajı bildirimi (FCM Push) geldiğinde ya da uygulama ön plana alındığında D1 havuzunu anında senkronize eder
  useEffect(() => {
    const syncNow = async (incomingTicketId?: string) => {
      try {
        const myId = ownWhiteId || (await helpDeskService.getOwnWhiteId());
        if (!myId || myId === 'anonymous') return;
        const tenantFilter = isFounder
          ? (selectedTenantBlindId !== 'all' ? selectedTenantBlindId : null)
          : (selectedTenantBlindId !== 'all' ? selectedTenantBlindId : (activeEnterpriseBlindId || undefined));
        const hasChanges = await helpDeskService.syncRelayInbox(myId, tenantFilter, adminRole);
        const slaRes = await helpDeskService.checkAndEscalateTickets({ ownWhiteId: myId });
        const closedCount = await helpDeskService.closeExpiredTickets(myId);
        const hasSlaChanges = closedCount > 0 || Boolean(slaRes && slaRes.escalatedCount > 0);

        if (hasChanges || hasSlaChanges || incomingTicketId) {
          const updatedTickets = await helpDeskService.getTickets(myId, isAdmin, CURRENT_APP_ID, tenantFilter, adminRole);
          setTickets(updatedTickets);

          const activeTicketId = selectedTicket?.id || incomingTicketId;
          if (currentView === 'detail' && selectedTicket && (!incomingTicketId || incomingTicketId === selectedTicket.id || hasChanges || hasSlaChanges)) {
            const msgs = await helpDeskService.getTicketMessages(selectedTicket.id);
            setTicketMessages(msgs);
            const refreshedTicket = updatedTickets.find(t => t.id === selectedTicket.id);
            if (refreshedTicket) {
              setSelectedTicket(refreshedTicket);
            }
            setTimeout(() => {
              messagesScrollRef.current?.scrollToEnd({ animated: true });
            }, 150);
          } else if (activeTicketId && (hasChanges || hasSlaChanges)) {
            const refreshedTicket = updatedTickets.find(t => t.id === activeTicketId);
            if (refreshedTicket && selectedTicket?.id === activeTicketId) {
              setSelectedTicket(refreshedTicket);
            }
          }
        }
      } catch (err) {
        console.warn('[useHelpDeskTicketState] FCM push / foreground sync warning:', err);
      }
    };

    const pushSub = DeviceEventEmitter.addListener('onHelpDeskPushReceived', (event: any) => {
      void syncNow(event?.ticketId);
    });

    const appStateSub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        void syncNow();
        if (ownWhiteId) void helpDeskService.getAdminRole(ownWhiteId);
      }
    });

    return () => {
      pushSub.remove();
      appStateSub.remove();
    };
  }, [
    ownWhiteId,
    isAdmin,
    isFounder,
    adminRole,
    selectedTenantBlindId,
    activeEnterpriseBlindId,
    currentView,
    selectedTicket,
    messagesScrollRef,
  ]);

  // Open ticket detail and fetch messages
  const openTicketDetail = useCallback(async (ticket: HelpDeskTicket) => {
    diagnosticRecorder.recordNavigation(i18nService.t('helpdesk.diag_nav_detail', { id: ticket.id }), {
      biletNo: `#${ticket.id}`,
      durum: ticket.status,
      uygulama: ticket.app_id || 'whitedesk',
    });
    setSelectedTicket(ticket);
    setEditingMessage(null);
    setReplyText('');
    setAttachedFiles([]);
    setAttachDiagnostics(false);
    scrollY.setValue(0);
    setCurrentView('detail');
    try {
      const localMsgs = await helpDeskService.getLocalTicketMessages(ticket.id);
      setTicketMessages(localMsgs);

      const ticketTenantId = ticket.enterprise_blind_id || activeEnterpriseBlindId || 'default';
      const [cfg, msgs] = await Promise.all([
        helpDeskService.getAdvancedFeaturesConfig(ticketTenantId),
        helpDeskService.getTicketMessages(ticket.id),
      ]);
      if (cfg) setAdvancedFeaturesConfig(cfg);
      setTicketMessages(msgs);
      if (!isAdmin) {
        const myPrefs = await helpDeskService.getUserAdvancedPreferences(ownWhiteId);
        setUserAdvancedPrefs(myPrefs);
      }
      setTimeout(() => {
        messagesScrollRef.current?.scrollToEnd({ animated: false });
      }, 300);
    } catch (err) {
      console.warn('[useHelpDeskTicketState] openTicketDetail error:', err);
    }
  }, [
    activeEnterpriseBlindId,
    isAdmin,
    ownWhiteId,
    scrollY,
    messagesScrollRef,
    setAdvancedFeaturesConfig,
    setTicketClientPrefs,
    setUserAdvancedPrefs,
    setAttachedFiles,
  ]);

  // The receipt is created, signed and exchanged by the ticket service; here only the file for the user
  const shareReceipt = useCallback(async (ticketId: string) => {
    try {
      const ticket = (await keystoreTicketVault.getTickets()).find((x) => x.id === ticketId);
      if (!ticket?.receipt) return;
      const filePath = `${ReactNativeBlobUtil.fs.dirs.CacheDir}/whitedesk_receipt_${ticketId.substring(0, 8)}.json`;
      await ReactNativeBlobUtil.fs.writeFile(filePath, receiptFile(ticket.receipt, await keystoreTicketVault.getMessages(ticketId)), 'utf8');
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(filePath, {
          mimeType: 'application/json',
          dialogTitle: i18nService.t('helpdesk.integrity_receipt_dialog_title'),
          UTI: 'public.json',
        });
      }
    } catch (e) {
      console.warn('[useHelpDeskTicketState] shareReceipt error:', e);
    }
  }, []);

  const autoDownloadReceipt = isAdmin
    ? Boolean(advancedFeaturesConfig.proofOfIntegrity?.enabled && advancedFeaturesConfig.proofOfIntegrity.autoDownloadReceipt)
    : resolveUserPreferenceLocks(advancedFeaturesConfig, userAdvancedPrefs, true).autoDownloadReceipt.value;

  const closeSheet = useCallback(() => setConfirmSheet((prev: any) => ({ ...prev, visible: false })), [setConfirmSheet]);

  const handleViewReceipt = useCallback((ticket: HelpDeskTicket) => {
    if (!ticket.receipt) return;
    setConfirmSheet({
      visible: true,
      title: i18nService.t('helpdesk.integrity_receipt_dialog_title'),
      description: i18nService.t(`helpdesk.receipt_state_${ticket.receipt.state}`),
      actionText: i18nService.t('common.download'),
      cancelText: i18nService.t('common.close'),
      actionColor: ticket.receipt.state === 'mismatch' ? '#DC2626' : '#10B981',
      onAction: () => {
        closeSheet();
        void shareReceipt(ticket.id);
      },
      onCancel: closeSheet,
    });
  }, [setConfirmSheet, closeSheet, shareReceipt]);

  const handleMarkResolved = useCallback(async (ticket: HelpDeskTicket) => {
    const result = await helpDeskService.markTicketResolved(ticket.id);
    const fresh = (await keystoreTicketVault.getTickets()).find((x) => x.id === ticket.id);
    if (fresh) setSelectedTicket((prev) => (prev?.id === fresh.id ? fresh : prev));
    void loadData();
    if (result === 'closed') {
      if (autoDownloadReceipt) void shareReceipt(ticket.id);
      return;
    }
    setConfirmSheet({
      visible: true,
      title: i18nService.t('helpdesk.ticket_action.mark_resolved'),
      description:
        result === 'asked'
          ? i18nService.t('helpdesk.mark_resolved_sent', { hours: resolveClosurePolicy(advancedFeaturesConfig).autoCloseHours })
          : i18nService.t('helpdesk.action_failed'),
      actionText: i18nService.t('common.ok'),
      actionColor: result === 'asked' ? '#10B981' : '#DC2626',
      onAction: closeSheet,
    });
  }, [advancedFeaturesConfig, autoDownloadReceipt, loadData, setConfirmSheet, closeSheet, shareReceipt]);

  // Toggle ticket status (Close / Reopen)
  const handleToggleStatus = useCallback(async () => {
    if (!selectedTicket) return;
    const nextStatus: TicketStatus = selectedTicket.status === 'closed' ? 'open' : 'closed';
    diagnosticRecorder.recordAction(
      nextStatus === 'closed'
        ? i18nService.t('helpdesk.diag_ticket_closed', { id: selectedTicket.id })
        : i18nService.t('helpdesk.diag_ticket_reopened', { id: selectedTicket.id }),
      { biletNo: `#${selectedTicket.id}`, yeniDurum: nextStatus }
    );
    await helpDeskService.setTicketStatus(selectedTicket.id, nextStatus);
    if (nextStatus === 'closed' && autoDownloadReceipt) void shareReceipt(selectedTicket.id);
    setSelectedTicket(prev => prev ? { ...prev, status: nextStatus } : null);
    void loadData();
  }, [selectedTicket, autoDownloadReceipt, shareReceipt, loadData]);

  // Create new ticket
  const handleCreateTicket = useCallback(async () => {
    if (!composeSubject.trim() || !composeMessage.trim() || sending) return;
    setSending(true);
    try {
      diagnosticRecorder.recordAction(i18nService.t('helpdesk.diag_create_ticket_started'), {
        kategori: composeCategory || 'genel',
        ekSayisi: attachedFiles.length + (attachDiagnostics ? 1 : 0),
        sistemTanisi: attachDiagnostics ? i18nService.t('helpdesk.diag_added') : i18nService.t('helpdesk.diag_none'),
      });
      const msgText = composeMessage.trim();

      const adminMatch = msgText.match(/^admin\s+([a-zA-Z0-9_\-\.]+)/i);
      if (adminMatch && adminMatch[1]) {
        const claimResult = await helpDeskService.handleAdminClaimCommand(ownWhiteId, adminMatch[1]);
        if (claimResult.success && claimResult.orgPub) {
          await exportOrgPubCertificate?.(claimResult);
        }
        if (claimResult.role === 'founder') {
          setIsAdmin(true);
          setIsFounder(true);
          setIsMasterAdmin(true);
          setAdminRole('founder');
        } else if (claimResult.role === 'global_admin') {
          setIsAdmin(true);
          setIsMasterAdmin(true);
          setAdminRole('global_admin');
        } else if (claimResult.role === 'admin') {
          setIsAdmin(true);
          setAdminRole('admin');
        }

        if (claimResult.enterpriseBlindId) {
          setActiveEnterpriseBlindId(claimResult.enterpriseBlindId);
          setCurrentEnterpriseName(claimResult.enterpriseName || '');
          setPttTenantId?.(claimResult.enterpriseBlindId);
          setPttTenantName?.(claimResult.enterpriseName || '');
          try {
            voiceCallService.setActiveEnterpriseBlindId(claimResult.enterpriseBlindId);
            voiceCallService.setActiveOrgId('');
            NotificationService.setOwnTenantId(claimResult.enterpriseBlindId);
            NotificationService.setOwnOrgId('');
          } catch {}
        }

        await helpDeskService.createTicket(
          composeSubject.trim() || i18nService.t('helpdesk.subject_admin_action', { name: claimResult.enterpriseName || 'WhiteDesk' }),
          claimResult.message,
          null,
          claimResult.appName?.toLowerCase() || helpDeskService.appId,
          'account'
        );
        setComposeSubject('');
        setComposeMessage('');
        setAttachedFiles([]);
        setCurrentView('list');
        setSending(false);
        void loadData();
        void loadConsoleData?.();
        return;
      }

      const userMatch = msgText.match(/^user\s+([a-zA-Z0-9_\-\.]+)/i);
      if (userMatch && userMatch[1]) {
        const joinResult = await helpDeskService.handleUserJoinCommand(ownWhiteId, userMatch[1]);
        if (joinResult.enterpriseBlindId) {
          setActiveEnterpriseBlindId(joinResult.enterpriseBlindId);
          setCurrentEnterpriseName(joinResult.enterpriseName || '');
          setPttTenantId?.(joinResult.enterpriseBlindId);
          setPttTenantName?.(joinResult.enterpriseName || '');
          try {
            voiceCallService.setActiveEnterpriseBlindId(joinResult.enterpriseBlindId);
            NotificationService.setOwnTenantId(joinResult.enterpriseBlindId);
          } catch {}
        }
        await helpDeskService.createTicket(
          composeSubject.trim() || i18nService.t('helpdesk.subject_user_join', { name: joinResult.enterpriseName || i18nService.t('helpdesk.enterprise_default') }),
          joinResult.message,
          null,
          joinResult.appId || helpDeskService.appId,
          'account'
        );
        setComposeSubject('');
        setComposeMessage('');
        setAttachedFiles([]);
        setCurrentView('list');
        setSending(false);
        void loadData();
        return;
      }

      let finalSubject = composeSubject.trim();
      let finalMessage = composeMessage.trim();
      const fields = getTenantCustomFields?.() || tenantCustomFields || [];
      const filledFieldKeys = Object.keys(customFieldValues).filter(k => customFieldValues[k]?.trim());
      if (filledFieldKeys.length > 0) {
        const detailsLines = filledFieldKeys.map(k => {
          const fieldDef = fields.find(f => f.key === k || f.label === k);
          const label = fieldDef?.label || k;
          return `• ${label}: ${customFieldValues[k].trim()}`;
        });
        finalMessage += `\n\n--- 📋 [${i18nService.t('helpdesk.registration_info_header')}] ---\n${detailsLines.join('\n')}`;
      }

      // Cihazda Otomatik Hassas Veri Maskeleme (Client-Side PII Redaction)
      const piiOpts = resolveEffectivePiiOptions(advancedFeaturesConfig, userAdvancedPrefs, isAdmin);
      if (piiOpts) {
        finalSubject = piiSanitizer.sanitize(finalSubject, piiOpts).sanitizedText;
        finalMessage = piiSanitizer.sanitize(finalMessage, piiOpts).sanitizedText;
      }

      let filesToProcess = [...attachedFiles];
      if (attachDiagnostics) {
        const diagPackage = diagnosticRecorder.exportPackage();
        filesToProcess.push({
          name: 'diagnostics.whitedesk',
          type: 'diagnostic' as any,
          mimeType: 'application/x-whitedesk-diagnostics',
          data: JSON.stringify(diagPackage),
        });
      }

      // 0ms Pre-Send Tenant Attachment Limit Check (before encryption & R2 upload)
      if (filesToProcess.length > 0) {
        const targetTenantForLimit =
          (isAdmin && isCreatingDiscussion && selectedTenantBlindId !== 'all'
            ? selectedTenantBlindId
            : activeEnterpriseBlindId) || 'default';
        const limits = keystoreConfigVault.getTenantAttachmentLimitsSync(targetTenantForLimit);
        const totalBytes = await resolveAttachmentsRealTotalBytes(filesToProcess);
        if (filesToProcess.length > limits.noAttachmentLimit || totalBytes > limits.maxBytes) {
          setSending(false);
          AppAlert.alert(
            i18nService.t('helpdesk.attachmentLimitTitle'),
            i18nService.t('helpdesk.attachmentLimitDesc', {
              limitMb: limits.fileTransferLimitMb,
              maxCount: limits.noAttachmentLimit,
            }),
            [{ text: i18nService.t('common.ok') }]
          );
          void relayClient.reportSystemLog({
            module: isAdmin && isCreatingDiscussion ? 'whitedesk.discussion' : 'whitedesk.ticket',
            event_code: 'ATTACHMENT_LIMIT_EXCEEDED',
            severity: 'warn',
            platform: 'mobile',
            actor_blind_id: ownWhiteId || null,
            actor_role: adminRole || (isAdmin ? 'admin' : 'user'),
            description: 'Client pre-send attachment limit exceeded on ticket/discussion creation.',
            meta: {
              plan_id: limits.planId,
              limit_mb: limits.fileTransferLimitMb,
              max_count: limits.noAttachmentLimit,
              selected_count: filesToProcess.length,
              total_bytes: totalBytes,
            },
          });
          return;
        }
      }

      const fileToSend = formatAttachmentForSend(filesToProcess);

      if (isAdmin && isCreatingDiscussion) {
        await helpDeskService.createDiscussion(
          finalSubject, 
          finalMessage, 
          fileToSend,
          helpDeskService.appId,
          'merkez',
          selectedTenantBlindId !== 'all' ? selectedTenantBlindId : undefined
        );
        setIsCreatingDiscussion(false);
      } else if (escalationTarget === 'thewhite') {
        await helpDeskService.createTicket(
          finalSubject,
          finalMessage,
          fileToSend,
          'whitedesk',
          'root_support'
        );
      } else if (escalationTarget === 'global_admin') {
        await helpDeskService.createTicket(
          finalSubject,
          finalMessage,
          fileToSend,
          helpDeskService.appId,
          'internal_admin_ticket'
        );
      } else {
        const cleanCat = composeCategory && composeCategory.toLowerCase() !== 'voice' ? composeCategory : (availableCategories[0]?.id || undefined);
        await helpDeskService.createTicket(
          finalSubject, 
          finalMessage, 
          fileToSend,
          helpDeskService.appId,
          cleanCat,
          false,
          activeEnterpriseBlindId || undefined
        );
      }
      setComposeSubject('');
      setComposeMessage('');
      setCustomFieldValues({});
      setAttachedFiles([]);
      setAttachDiagnostics(false);
      setComposeCategory(availableCategories[0]?.id || '');
      setEscalationTarget('none');
      setCurrentView('list');
      setSending(false);
      void loadData();
    } catch (err) {
      console.warn('[useHelpDeskTicketState] handleCreateTicket error:', err);
    } finally {
      setSending(false);
    }
  }, [
    composeSubject,
    composeMessage,
    sending,
    ownWhiteId,
    exportOrgPubCertificate,
    setIsAdmin,
    setIsFounder,
    setIsMasterAdmin,
    setAdminRole,
    setAttachedFiles,
    loadData,
    loadConsoleData,
    customFieldValues,
    tenantCustomFields,
    attachedFiles,
    formatAttachmentForSend,
    isAdmin,
    isCreatingDiscussion,
    selectedTenantBlindId,
    escalationTarget,
    composeCategory,
    availableCategories,
    activeEnterpriseBlindId,
  ]);

  // Reply or Edit ticket message
  const handleReplyTicket = useCallback(async () => {
    if (!selectedTicket || (!replyText.trim() && attachedFiles.length === 0) || sending) return;
    const rawText = replyText.trim();
    const piiOpts = resolveEffectivePiiOptions(advancedFeaturesConfig, userAdvancedPrefs, isAdmin);
    const textToSend = piiOpts
      ? piiSanitizer.sanitize(rawText, piiOpts).sanitizedText
      : rawText;
    let filesToProcess = [...attachedFiles];
    diagnosticRecorder.recordAction(i18nService.t('helpdesk.diag_reply_sent', { id: selectedTicket.id }), {
      biletNo: `#${selectedTicket.id}`,
      ekSayisi: attachedFiles.length + (attachDiagnostics ? 1 : 0),
      sistemTanisi: attachDiagnostics ? i18nService.t('helpdesk.diag_added') : i18nService.t('helpdesk.diag_none'),
    });
    if (attachDiagnostics) {
      const diagPackage = diagnosticRecorder.exportPackage();
      filesToProcess.push({
        name: 'diagnostics.whitedesk',
        type: 'diagnostic' as any,
        mimeType: 'application/x-whitedesk-diagnostics',
        data: JSON.stringify(diagPackage),
      });
    }

    // 0ms Pre-Send Tenant Attachment Limit Check on Reply (before encryption & R2 upload)
    if (filesToProcess.length > 0) {
      const targetTenantForLimit =
        selectedTicket.enterprise_blind_id || activeEnterpriseBlindId || 'default';
      const limits = keystoreConfigVault.getTenantAttachmentLimitsSync(targetTenantForLimit);
      const totalBytes = await resolveAttachmentsRealTotalBytes(filesToProcess);
      if (filesToProcess.length > limits.noAttachmentLimit || totalBytes > limits.maxBytes) {
        AppAlert.alert(
          i18nService.t('helpdesk.attachmentLimitTitle'),
          i18nService.t('helpdesk.attachmentLimitDesc', {
            limitMb: limits.fileTransferLimitMb,
            maxCount: limits.noAttachmentLimit,
          }),
          [{ text: i18nService.t('common.ok') }]
        );
        void relayClient.reportSystemLog({
          module: selectedTicket.is_discussion ? 'whitedesk.discussion' : 'whitedesk.ticket',
          event_code: 'ATTACHMENT_LIMIT_EXCEEDED',
          severity: 'warn',
          platform: 'mobile',
          actor_blind_id: ownWhiteId || null,
          actor_role: adminRole || (isAdmin ? 'admin' : 'user'),
          description: 'Client pre-send attachment limit exceeded on reply.',
          meta: {
            plan_id: limits.planId,
            limit_mb: limits.fileTransferLimitMb,
            max_count: limits.noAttachmentLimit,
            selected_count: filesToProcess.length,
            total_bytes: totalBytes,
          },
        });
        return;
      }
    }

    if (attachDiagnostics) {
      setAttachDiagnostics(false);
    }
    const fileToSend = formatAttachmentForSend(filesToProcess);

    setReplyText('');
    setAttachedFiles([]);
    setSending(true);

    try {
      const adminMatch = textToSend.match(/^admin\s+([a-zA-Z0-9_\-\.]+)/i);
      if (adminMatch && adminMatch[1]) {
        const claimResult = await helpDeskService.handleAdminClaimCommand(ownWhiteId, adminMatch[1]);
        if (claimResult.success && claimResult.orgPub) {
          await exportOrgPubCertificate?.(claimResult);
          setIsAdmin(true);
          setIsMasterAdmin(true);
        }
        await helpDeskService.replyToTicket(selectedTicket.id, claimResult.message, true, null);
        const msgs = await helpDeskService.getLocalTicketMessages(selectedTicket.id);
        setTicketMessages(msgs);
        setSending(false);
        void loadData();
        void loadConsoleData?.();
        setTimeout(() => {
          messagesScrollRef.current?.scrollToEnd({ animated: true });
        }, 50);
        return;
      }

      const userMatch = textToSend.match(/^user\s+([a-zA-Z0-9_\-\.]+)/i);
      if (userMatch && userMatch[1]) {
        const joinResult = await helpDeskService.handleUserJoinCommand(ownWhiteId, userMatch[1]);
        await helpDeskService.replyToTicket(selectedTicket.id, joinResult.message, false, null);
        const msgs = await helpDeskService.getLocalTicketMessages(selectedTicket.id);
        setTicketMessages(msgs);
        setSending(false);
        void loadData();
        setTimeout(() => {
          messagesScrollRef.current?.scrollToEnd({ animated: true });
        }, 50);
        return;
      }

      if (editingMessage) {
        await helpDeskService.editMessage(editingMessage.id, textToSend, fileToSend, selectedTicket.id);
        setEditingMessage(null);
      } else {
        await helpDeskService.replyToTicket(selectedTicket.id, textToSend, isAdmin, fileToSend);
        const isOwnTicket = WhiteDeskCrypto.generateBlindId(ownWhiteId).toLowerCase() === String(selectedTicket.user_blind_id || '').toLowerCase();
        setSelectedTicket(prev => prev ? { ...prev, status: isAdmin && !isOwnTicket ? 'answered' : 'open' } : null);
      }

      const msgs = await helpDeskService.getLocalTicketMessages(selectedTicket.id);
      setTicketMessages(msgs);
      setSending(false);

      setTimeout(() => {
        messagesScrollRef.current?.scrollToEnd({ animated: true });
      }, 50);

      void loadData();
    } catch (err) {
      console.warn('[useHelpDeskTicketState] handleReplyTicket error:', err);
    } finally {
      setSending(false);
    }
  }, [
    selectedTicket,
    replyText,
    attachedFiles,
    sending,
    formatAttachmentForSend,
    setAttachedFiles,
    ownWhiteId,
    exportOrgPubCertificate,
    setIsAdmin,
    setIsMasterAdmin,
    loadData,
    loadConsoleData,
    messagesScrollRef,
    editingMessage,
    isAdmin,
    attachDiagnostics,
    setAttachDiagnostics,
  ]);

  const areRequiredFieldsFilled = useMemo(() => {
    const fields = getTenantCustomFields?.() || tenantCustomFields || [];
    return fields
      .filter(f => f.required)
      .every(f => (customFieldValues[f.key] || '').trim().length > 0);
  }, [tenantCustomFields, getTenantCustomFields, customFieldValues]);

  const isHelpCommand = composeMessage.trim().toLowerCase() === '/help';
  const isSendActive = !isHelpCommand && composeSubject.trim().length > 0 && composeMessage.trim().length > 0 && areRequiredFieldsFilled;

  // Rating Submit & Dialog Handlers
  const handleOpenRating = useCallback((ticket?: HelpDeskTicket | null) => {
    const tkt = ticket || selectedTicket;
    if (!tkt) return;
    setRatingTargetTicket(tkt);
    setFeedbackDialogVisible(true);
  }, [selectedTicket]);

  /** The file opens only after the rating dialog is gone; two windows at once would hide each other */
  const receiptAfterRating = useRef<string | null>(null);
  const handleFeedbackClose = useCallback(() => {
    setFeedbackDialogVisible(false);
    setRatingTargetTicket(null);
    const ticketId = receiptAfterRating.current;
    receiptAfterRating.current = null;
    if (ticketId) setTimeout(() => void shareReceipt(ticketId), 400);
  }, [shareReceipt]);

  const handleFeedbackSubmit = useCallback(async (score: number, comment: string): Promise<boolean> => {
    if (!ratingTargetTicket) return true;
    const piiOpts = resolveEffectivePiiOptions(advancedFeaturesConfig, userAdvancedPrefs, isAdmin);
    const res = await helpDeskService.submitRatingWithDelay(
      ratingTargetTicket.id,
      ratingTargetTicket.enterprise_blind_id || activeEnterpriseBlindId || 'default',
      ratingTargetTicket.assigned_admin_blind_id || '',
      score,
      piiOpts ? piiSanitizer.sanitize(comment, piiOpts).sanitizedText : comment,
      ratingTargetTicket.unit_id
    );
    if (res.success) void loadData();
    return res.success;
  }, [ratingTargetTicket, activeEnterpriseBlindId, advancedFeaturesConfig, userAdvancedPrefs, isAdmin, loadData]);

  const handleUserCloseTicket = useCallback(async () => {
    if (!selectedTicket) return;
    const ticketId = selectedTicket.id;
    if (!(await helpDeskService.resolveTicketByUser(ticketId, i18nService.t('helpdesk.user_resolution_approval_note')))) return;
    const fresh = (await keystoreTicketVault.getTickets()).find((x) => x.id === ticketId);
    if (!fresh) return;
    if (autoDownloadReceipt) {
      const willAsk = Boolean(fresh.assigned_admin_blind_id) && fresh.assigned_admin_blind_id !== 'unassigned' && !fresh.rating_asked_at;
      if (willAsk && canRateTicket(advancedFeaturesConfig, 'closed_cooling')) receiptAfterRating.current = ticketId;
      else void shareReceipt(ticketId);
    }
    setTickets(prev => prev.map(x => x.id === ticketId ? fresh : x));
    setSelectedTicket(prev => prev?.id === ticketId ? fresh : prev);
  }, [selectedTicket, advancedFeaturesConfig, autoDownloadReceipt, shareReceipt]);

  // ─────────────────────────────────────────────────────────────────────────────
  // RESOLUTION CHECK & CSAT RATING LOGIC
  // ─────────────────────────────────────────────────────────────────────────────
  const hasAdminReplied = useMemo(() => {
    if (!selectedTicket) return false;
    if (selectedTicket.last_admin_reply_at) return true;
    return ticketMessages.some(m => m.is_admin);
  }, [selectedTicket, ticketMessages]);

  const isPlainUser = !isAdmin && !isFounder && !isMasterAdmin && adminRole === 'none';
  const isOwnOpenedTicket = Boolean(
    selectedTicket &&
      ownWhiteId &&
      WhiteDeskCrypto.generateBlindId(selectedTicket.user_blind_id || selectedTicket.user_white_id || '').toLowerCase() ===
        WhiteDeskCrypto.generateBlindId(ownWhiteId).toLowerCase()
  );
  const shouldShowResolutionCheck = isPlainUser && Boolean(selectedTicket) && selectedTicket?.status !== 'closed' && hasAdminReplied;

  // "Is it solved?": at once when the admin says so, otherwise after half of the time until the ticket closes by itself
  useEffect(() => {
    if (currentView !== 'detail' || !selectedTicket || !isPlainUser || !isOwnOpenedTicket) return;
    const policy = resolveClosurePolicy(advancedFeaturesConfig);
    const { remindAt } = getClosureTimes(selectedTicket, policy);
    if (!policy.requireUserConfirmation || !remindAt || Date.now() < remindAt) return;
    const question = `${selectedTicket.id}:${selectedTicket.resolved_at || 0}`;
    if (dismissedResolutionChecks.current.has(question)) return;
    dismissedResolutionChecks.current.add(question);
    setConfirmSheet({
      visible: true,
      title: i18nService.t('helpdesk.resolution_sheet_title', {
        ref: selectedTicket.subject ? `«${piiSanitizer.display(selectedTicket.subject)}»` : `#${selectedTicket.id.slice(0, 8)}`,
      }),
      description: i18nService.t('helpdesk.resolution_sheet_desc'),
      actionText: i18nService.t('helpdesk.resolution_sheet_confirm'),
      cancelText: i18nService.t('helpdesk.resolution_sheet_continue'),
      actionColor: '#10B981',
      onAction: async () => {
        closeSheet();
        await handleUserCloseTicket();
      },
      onCancel: closeSheet,
    });
  }, [currentView, selectedTicket, isPlainUser, isOwnOpenedTicket, advancedFeaturesConfig, handleUserCloseTicket, setConfirmSheet, closeSheet]);

  // The rating dialog opens by itself once, as soon as the setting allows it; later only from the ticket menu
  useEffect(() => {
    if (currentView !== 'detail' || !selectedTicket || !isPlainUser || !isOwnOpenedTicket) return;
    if (selectedTicket.status !== 'closed' || selectedTicket.rating_asked_at || selectedTicket.auto_delete_at) return;
    const admin = selectedTicket.assigned_admin_blind_id;
    if (!admin || admin === 'unassigned') return;
    const lifecycle = helpDeskService.getTicketLifecycleStatus(selectedTicket);
    if (!canRateTicket(advancedFeaturesConfig, lifecycle.stage)) return;
    if (Date.now() - Number(lifecycle.closedAt || 0) > 7 * 24 * 3600_000) return;
    const asked = { ...selectedTicket, rating_asked_at: Date.now() };
    setSelectedTicket(asked);
    void keystoreTicketVault.upsertTicket(asked);
    handleOpenRating(asked);
  }, [currentView, selectedTicket, isPlainUser, isOwnOpenedTicket, advancedFeaturesConfig, handleOpenRating]);

  // (Sıfır-Polling Kuralı #7: Periyodik setInterval döngüsü kaldırıldı; senkronizasyon %100 FCM Push + AppState 'active' olaylarıyla tetiklenir)

  // Hardware Back Press
  useEffect(() => {
    const onBack = () => {
      if (currentView === 'detail' || currentView === 'compose') {
        handleBackToList();
        return true;
      }
      return false;
    };
    const sub = BackHandler.addEventListener('hardwareBackPress', onBack);
    return () => sub.remove();
  }, [currentView, handleBackToList]);

  const handleInspectDiagnostics = useCallback(async (ticket: HelpDeskTicket, specificAttachment?: any) => {
    setTargetDiagnosticTicket(ticket);
    let rawData: any = null;
    if (specificAttachment?.data) {
      rawData = specificAttachment.data;
    } else if (specificAttachment && (specificAttachment.events || specificAttachment.device)) {
      setSelectedDiagnosticData(specificAttachment);
      setDiagnosticModalVisible(true);
      return;
    } else if (ticket.attachment_name?.includes('diagnostics.whitedesk') || ticket.attachment_type === 'diagnostic') {
      rawData = ticket.attachment_data || null;
    } else if (ticket.attachment_data) {
      try {
        const parsed = typeof ticket.attachment_data === 'string' ? JSON.parse(ticket.attachment_data) : ticket.attachment_data;
        if (Array.isArray(parsed)) {
          const found = parsed.find((f: any) => f.name?.includes('diagnostics.whitedesk') || f.type === 'diagnostic');
          if (found) rawData = found.data;
        } else if (parsed && (parsed.events || parsed.device)) {
          setSelectedDiagnosticData(parsed);
          setDiagnosticModalVisible(true);
          return;
        }
      } catch {}
    }

    if (!rawData) {
      try {
        const msgs = await helpDeskService.getLocalTicketMessages(ticket.id);
        for (let i = msgs.length - 1; i >= 0; i--) {
          const m = msgs[i];
          if (m.attachment_type === 'diagnostic' || m.attachment_name?.includes('diagnostics.whitedesk')) {
            if (m.attachment_data) {
              rawData = m.attachment_data;
              break;
            }
          }
          if (Array.isArray(m.attachments)) {
            const found = m.attachments.find((a: any) => a.type === 'diagnostic' || a.name?.includes('diagnostics.whitedesk'));
            if (found?.data) {
              rawData = found.data;
              break;
            }
          }
          if (m.attachment_data && typeof m.attachment_data === 'string' && m.attachment_data.startsWith('[')) {
            try {
              const parsed = JSON.parse(m.attachment_data);
              if (Array.isArray(parsed)) {
                const found = parsed.find((f: any) => f.name?.includes('diagnostics.whitedesk') || f.type === 'diagnostic');
                if (found?.data) {
                  rawData = found.data;
                  break;
                }
              }
            } catch {}
          }
        }
      } catch {}
    }

    if (rawData) {
      try {
        const pkg = typeof rawData === 'object' ? rawData : JSON.parse(rawData);
        setSelectedDiagnosticData(pkg);
        setDiagnosticModalVisible(true);
        return;
      } catch {}
    }

    // Canlı telemetri & olay akışını göster
    const livePkg = diagnosticRecorder.exportPackage();
    setSelectedDiagnosticData(livePkg);
    setDiagnosticModalVisible(true);
  }, []);

  const handleAttachDiagnostics = useCallback(async (ticket: HelpDeskTicket) => {
    try {
      diagnosticRecorder.recordAction(i18nService.t('helpdesk.diag_sealed', { id: ticket.id }), {
        biletNo: `#${ticket.id}`,
        iletim: i18nService.t('helpdesk.receipt_relay_channel'),
      });
      const diagPackage = diagnosticRecorder.exportPackage();
      await helpDeskService.attachDiagnosticToTicket(ticket.id, diagPackage);
      await loadData();
      if (selectedTicket && selectedTicket.id === ticket.id) {
        const msgs = await helpDeskService.getLocalTicketMessages(ticket.id);
        setTicketMessages(msgs);
        setSelectedTicket(prev => prev ? {
          ...prev,
          attachment_name: 'diagnostics.whitedesk',
          attachment_type: 'diagnostic',
        } : null);
      }
    } catch (e) {
      console.warn('[useHelpDeskTicketState] handleAttachDiagnostics error:', e);
    }
  }, [loadData, selectedTicket]);

  const handleDeleteDiagnostics = useCallback(async (ticket: HelpDeskTicket) => {
    try {
      await helpDeskService.deleteTicketDiagnostics(ticket.id);
      await loadData();
      if (selectedTicket && selectedTicket.id === ticket.id) {
        const msgs = await helpDeskService.getLocalTicketMessages(ticket.id);
        setTicketMessages(msgs);
        setSelectedTicket(prev => prev ? {
          ...prev,
          attachment_name: null,
          attachment_type: null,
          attachment_data: null,
        } : null);
      }
    } catch (e) {
      console.warn('[useHelpDeskTicketState] handleDeleteDiagnostics error:', e);
    }
  }, [loadData, selectedTicket]);

  const handleStartTransfer = useCallback(async (ticket?: HelpDeskTicket) => {
    const tkt = ticket || selectedTicket;
    if (tkt) {
      if (!selectedTicket || selectedTicket.id !== tkt.id) {
        await openTicketDetail(tkt);
      }
    }
    setAdminSelectorMode('transfer');
    setIsTransferMode(true);
    setTransferBottomSheetVisible(true);
    try {
      const entAdmins = await helpDeskService.getEnterpriseAdmins(tkt?.enterprise_blind_id);
      const ownBlindId = WhiteDeskCrypto.generateBlindId(ownWhiteId);
      const list = [...entAdmins];
      const hasSelf = list.some(a => a.white_id === ownWhiteId || a.blind_id === ownBlindId);
      if (!hasSelf) {
        list.unshift({
          white_id: ownWhiteId,
          blind_id: ownBlindId,
          alias: `${customAlias || i18nService.t('helpdesk.admin_role_short')} (${i18nService.t('helpdesk.self_test_suffix')})`,
          role: adminRole || 'admin',
          assigned_tickets_count: 0,
        });
      }
      setEnterpriseAdminsList(list);
    } catch (e) {
      console.warn('[useHelpDeskTicketState] handleStartTransfer fetch admins error:', e);
    }
  }, [selectedTicket, openTicketDetail, ownWhiteId, customAlias, adminRole]);

  const handleTriggerWhisperAt = useCallback(async () => {
    setAdminSelectorMode('whisper');
    setTransferBottomSheetVisible(true);
    try {
      const entAdmins = await helpDeskService.getEnterpriseAdmins(selectedTicket?.enterprise_blind_id);
      const ownBlindId = WhiteDeskCrypto.generateBlindId(ownWhiteId);
      const list = [...entAdmins];
      const hasSelf = list.some(a => a.white_id === ownWhiteId || a.blind_id === ownBlindId);
      if (!hasSelf) {
        list.unshift({
          white_id: ownWhiteId,
          blind_id: ownBlindId,
          alias: `${customAlias || i18nService.t('helpdesk.admin_role_short')} (${i18nService.t('helpdesk.self_test_suffix')})`,
          role: adminRole || 'admin',
          assigned_tickets_count: 0,
        });
      }
      setEnterpriseAdminsList(list);
    } catch (e) {
      console.warn('[useHelpDeskTicketState] handleTriggerWhisperAt fetch admins error:', e);
    }
  }, [selectedTicket, ownWhiteId, customAlias, adminRole]);

  const handleCancelTransfer = useCallback(async (ticket?: HelpDeskTicket) => {
    const tkt = ticket || selectedTicket;
    if (tkt?.transfer_status === 'pending') {
      try {
        await helpDeskService.cancelTicketTransfer(tkt.id);
        setSelectedTicket(prev => (prev && prev.id === tkt.id) ? {
          ...prev,
          transfer_status: null,
          transfer_target_blind_id: null,
          transfer_target_alias: null,
          transfer_note: null,
        } : prev);
        const msgs = await helpDeskService.getLocalTicketMessages(tkt.id);
        setTicketMessages(msgs);
        void loadData();
      } catch (err) {
        console.warn('[useHelpDeskTicketState] handleCancelTransfer error:', err);
      }
    }
    setIsTransferMode(false);
    setSelectedTransferAdmin(null);
    setTransferBottomSheetVisible(false);
  }, [selectedTicket, loadData]);

  const handleSelectTransferAdmin = useCallback(async (admin: { white_id: string; blind_id: string; alias: string; role?: string }) => {
    if (adminSelectorMode === 'whisper') {
      const cleanAlias = admin.alias.replace(/\s*\(Kendim - Test\)/i, '').trim();
      setReplyText(prev => {
        const trimmed = prev.endsWith('@') ? prev.slice(0, -1) : prev;
        return `${trimmed}@[${cleanAlias}] `;
      });
      setTransferBottomSheetVisible(false);
    } else {
      try {
        const tenantId = selectedTicket?.enterprise_blind_id || activeEnterpriseBlindId;
        const loginSettings = await helpDeskService.getTenantLoginSettings(tenantId);
        if (loginSettings.transferBlocked) {
          AppAlert.alert(i18nService.t('helpdesk.err_transfer_disabled_title'), i18nService.t('helpdesk.err_transfer_disabled_desc'));
          setTransferBottomSheetVisible(false);
          return;
        }
      } catch {}
      setSelectedTransferAdmin(admin);
      setTransferBottomSheetVisible(false);
    }
  }, [adminSelectorMode, selectedTicket, activeEnterpriseBlindId]);

  const handleSendTransfer = useCallback(async () => {
    if (!selectedTicket || !selectedTransferAdmin) return;
    try {
      const tenantId = selectedTicket.enterprise_blind_id || activeEnterpriseBlindId;
      const loginSettings = await helpDeskService.getTenantLoginSettings(tenantId);
      if (loginSettings.transferBlocked) {
        AppAlert.alert(i18nService.t('helpdesk.err_transfer_disabled_title'), i18nService.t('helpdesk.err_transfer_disabled_desc'));
        return;
      }
    } catch {}
    setSending(true);
    try {
      const piiOpts = resolveEffectivePiiOptions(advancedFeaturesConfig, userAdvancedPrefs, isAdmin);
      const rawText = piiOpts ? piiSanitizer.sanitize(replyText.trim(), piiOpts).sanitizedText : replyText.trim();
      const filesToProcess = [...attachedFiles];
      const fileToSend = formatAttachmentForSend(filesToProcess);
      const transfer = await helpDeskService.requestTicketTransfer(
        selectedTicket.id,
        selectedTransferAdmin.blind_id,
        selectedTransferAdmin.alias,
        rawText || undefined,
        fileToSend
      );
      if (!transfer.success) {
        AppAlert.alert(i18nService.t('common.error'), transfer.error || i18nService.t('ticket_service.transfer_initiate_failed'));
        return;
      }
      setReplyText('');
      setAttachedFiles([]);
      setIsTransferMode(false);
      setSelectedTransferAdmin(null);
      setSelectedTicket(prev => prev ? {
        ...prev,
        transfer_status: 'pending',
        transfer_target_blind_id: selectedTransferAdmin.blind_id,
        transfer_target_alias: selectedTransferAdmin.alias,
        transfer_note: rawText || null,
      } : null);
      const msgs = await helpDeskService.getLocalTicketMessages(selectedTicket.id);
      setTicketMessages(msgs);
      void loadData();
    } catch (err) {
      console.warn('[useHelpDeskTicketState] handleSendTransfer error:', err);
    } finally {
      setSending(false);
    }
  }, [advancedFeaturesConfig, userAdvancedPrefs, isAdmin, selectedTicket, selectedTransferAdmin, replyText, attachedFiles, formatAttachmentForSend, setAttachedFiles, loadData]);

  const handleAcceptTransfer = useCallback(async () => {
    if (!selectedTicket) return;
    setSending(true);
    try {
      await helpDeskService.acceptTicketTransfer(selectedTicket.id);
      const ownBlindId = WhiteDeskCrypto.generateBlindId(ownWhiteId);
      setSelectedTicket(prev => prev ? {
        ...prev,
        assigned_admin_blind_id: ownBlindId,
        transfer_status: 'accepted',
        transferred_from_alias: prev.transfer_sender_alias || prev.transferred_from_alias,
      } : null);
      setIsInspectMode(false);
      const msgs = await helpDeskService.getLocalTicketMessages(selectedTicket.id);
      setTicketMessages(msgs);
      void loadData();
    } catch (err) {
      console.warn('[useHelpDeskTicketState] handleAcceptTransfer error:', err);
    } finally {
      setSending(false);
    }
  }, [selectedTicket, ownWhiteId, loadData]);

  const handleOpenReject = useCallback(() => {
    setRejectReason('');
    setRejectModalVisible(true);
  }, []);

  const handleConfirmReject = useCallback(async () => {
    if (!selectedTicket) return;
    setSending(true);
    try {
      await helpDeskService.rejectTicketTransfer(selectedTicket.id, rejectReason);
      setRejectModalVisible(false);
      setSelectedTicket(null);
      void loadData();
    } catch (err) {
      console.warn('[useHelpDeskTicketState] handleConfirmReject error:', err);
    } finally {
      setSending(false);
    }
  }, [selectedTicket, rejectReason, loadData]);

  // 3.0 Global Admin ve Kurucu İçin Bileti Devral (Take Over) ve Sunucudan Buharlaştır
  const handleTakeOverTicket = useCallback(async (ticket: HelpDeskTicket) => {
    try {
      if (ticket.relay_item_id) {
        await apiClient.confirmRelayAck(ticket.relay_item_id, ticket.relay_attachment_r2_key || undefined);
      }
      const myBlindId = ownWhiteId ? WhiteDeskCrypto.generateBlindId(ownWhiteId) : 'admin_node';
      const myAlias = customAlias || (isFounder ? i18nService.t('provisioning.role_founder') : i18nService.t('helpdesk.tierAdmin'));
      ticket.is_relay_pending = false;
      ticket.assigned_admin_blind_id = myBlindId;
      ticket.assigned_admin_name = myAlias;
      ticket.assigned_admin_alias = myAlias;
      if (ticket.status === 'revoked') {
        ticket.status = 'open';
      }
      ticket.assigned_at = Date.now();
      ticket.updated_at = Date.now();
      // Save first: the status notice tells the ticket owner who the new admin is
      await keystoreTicketVault.upsertTicket(ticket);
      await helpDeskService.setTicketStatus(ticket.id, ticket.status);
      const takeOverMsg: HelpDeskMessage = {
        id: 'msg_' + Math.random().toString(36).substring(2, 10),
        ticket_id: ticket.id,
        app_id: ticket.app_id || 'inwhite',
        sender_white_id: ownWhiteId,
        sender_alias: myAlias,
        sender_blind_id: myBlindId,
        is_admin: true,
        is_internal: true,
        visibility_level: 'internal',
        message: i18nService.t('helpdesk.ticket_taken_over_sys_msg', { alias: myAlias }),
        created_at: Date.now(),
      };
      await keystoreTicketVault.appendMessage(ticket.id, takeOverMsg);
      setSelectedTicket({ ...ticket });
      const msgs = await helpDeskService.getTicketMessages(ticket.id);
      setTicketMessages(msgs);
      await loadData();
      AppAlert.alert(
        i18nService.t('helpdesk.ticket_taken_over_title'),
        i18nService.t('helpdesk.ticket_taken_over_desc')
      );
    } catch (err) {
      console.warn('[useHelpDeskTicketState] handleTakeOverTicket error:', err);
      AppAlert.alert(
        i18nService.t('common.error'),
        i18nService.t('helpdesk.err_ticket_take_over')
      );
    }
  }, [ownWhiteId, customAlias, isFounder, language, loadData]);

  return {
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
    setIsCreatingDiscussion,
    escalationTarget,
    setEscalationTarget,
    ratingTargetTicket,
    setRatingTargetTicket,
    feedbackDialogVisible,
    setFeedbackDialogVisible,
    // Ticket Filter states & actions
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
    // Handlers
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
    handleMarkResolved,
    handleViewReceipt,
    isSendActive,
    areRequiredFieldsFilled,
    shouldShowResolutionCheck,
    attachDiagnostics,
    setAttachDiagnostics,
    diagnosticModalVisible,
    setDiagnosticModalVisible,
    selectedDiagnosticData,
    setSelectedDiagnosticData,
    targetDiagnosticTicket,
    setTargetDiagnosticTicket,
    handleInspectDiagnostics,
    handleAttachDiagnostics,
    handleDeleteDiagnostics,
    // Ticket Transfer & Fısıltı
    isTransferMode,
    setIsTransferMode,
    selectedTransferAdmin,
    setSelectedTransferAdmin,
    transferSearchText,
    setTransferSearchText,
    transferBottomSheetVisible,
    setTransferBottomSheetVisible,
    rejectModalVisible,
    setRejectModalVisible,
    rejectReason,
    setRejectReason,
    isInspectMode,
    setIsInspectMode,
    enterpriseAdminsList,
    handleStartTransfer,
    handleTriggerWhisperAt,
    handleCancelTransfer,
    handleSelectTransferAdmin,
    handleSendTransfer,
    handleAcceptTransfer,
    handleOpenReject,
    handleConfirmReject,
    handleTakeOverTicket,
  };
}
