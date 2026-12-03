import React from 'react';
import {
  StyleSheet,
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  TextInput,
  StatusBar,
  ActivityIndicator,
  Animated,
  Platform,
  Modal,
  KeyboardAvoidingView,
  Keyboard,
  Dimensions,
} from 'react-native';
import {
  ChevronLeft,
  Edit3,
  X,
  Camera,
  FileText,
  Phone,
  Mic,
  Send,
  Tag,
  MoreVertical,
  MoreHorizontal,
  Leaf,
  Image as ImageIcon,
  Activity,
  Cpu,
  Monitor,
  ArrowRight,
  Lock,
  Search,
  Check,
  AlertCircle,
  ShieldCheck,
  User,
  Plus,
  FileSpreadsheet,
  FileImage,
  FileAudio,
  FileVideo,
  Presentation,
  Music,
  Video,
  FileArchive,
  FileCode,
  File as FileIcon,
} from 'lucide-react-native';
import { HelpDeskTicket, HelpDeskMessage, TicketStatus, OrgEntry, helpDeskService } from '../../../services/helpDeskService';
import { piiSanitizer } from '../../../services/piiSanitizer';
import { WhiteDeskCrypto } from '../../../whitedesk-sdk';
import { AdminBadge, tierFromRole, tierFromCategory } from '../AdminBadge';
import { AttachedFile, RemoteDesktopScope } from '../types';
import { isImageFile, getFileMimeType, getFileCategory, FileCategory } from '../utils/fileMimeUtils';
import { formatDisplayBlindId } from '../utils/helpdeskFormatters';
import { remoteDesktopService, RemoteDesktopSession } from '../../../services/remoteDesktopService';
import { i18nService } from '../../../services/i18nService';
import { TenantLogo } from '../../TenantLogo';

// M3 MIME Tinted Ek Kutusu Standardı · Köşe 10px · Dolgu %3.0 · Kenarlık %9.5 · Metin #1E293B
type MimeTint = { color: string; rgb: string; Icon: React.ComponentType<any> };
const getMimeTint = (category: FileCategory): MimeTint => {
  switch (category) {
    case 'pdf':
      return { color: '#EF4444', rgb: '239, 68, 68', Icon: FileText };
    case 'image':
      return { color: '#0284C7', rgb: '2, 132, 199', Icon: FileImage };
    case 'word':
      return { color: '#2563EB', rgb: '37, 99, 235', Icon: FileText };
    case 'excel':
      return { color: '#10B981', rgb: '16, 185, 129', Icon: FileSpreadsheet };
    case 'powerpoint':
      return { color: '#F97316', rgb: '249, 115, 22', Icon: Presentation };
    case 'audio':
      return { color: '#8B5CF6', rgb: '139, 92, 246', Icon: FileAudio };
    case 'video':
      return { color: '#EC4899', rgb: '236, 72, 153', Icon: FileVideo };
    case 'archive':
      return { color: '#D97706', rgb: '100, 116, 139', Icon: FileArchive };
    case 'diagnostic':
      return { color: '#0D9488', rgb: '13, 148, 136', Icon: Activity };
    default:
      return { color: '#64748B', rgb: '100, 116, 139', Icon: FileIcon };
  }
};
const MIME_CHIP_GAP = 5;
const mimeChipWidth = (stripWidth: number) =>
  stripWidth > 0 ? Math.max(56, (stripWidth - 5 - MIME_CHIP_GAP * 3) / 4) : 72;

interface TicketDetailViewProps {
  safeTop: number;
  keyboardHeight: number;
  insetsBottom: number;
  scrollY: Animated.Value;
  messagesScrollRef: React.RefObject<ScrollView | null>;
  selectedTicket: HelpDeskTicket;
  ticketMessages: HelpDeskMessage[];
  ownWhiteId: string;
  isAdmin: boolean;
  customAlias: string | null;
  editingMessage: HelpDeskMessage | null;
  setEditingMessage: (m: HelpDeskMessage | null) => void;
  replyText: string;
  setReplyText: (t: string) => void;
  replyFocused: boolean;
  setReplyFocused: (f: boolean) => void;
  attachedFile: AttachedFile | null;
  setAttachedFile: (f: AttachedFile | null) => void;
  attachedFiles?: AttachedFile[];
  onRemoveAttachedFile?: (index: number) => void;
  onSetAttachedFiles?: (files: AttachedFile[]) => void;
  sending: boolean;
  language: string;
  getLabel: (
    key: string,
    trOrParams?: string | Record<string, string | number>,
    en?: string,
    maybeParams?: Record<string, string | number>
  ) => string;
  formatWhiteId: (id: string) => string;
  formatAppId: (id?: string) => string;
  formatTicketDate: (ts: number, showTime?: boolean) => string;
  getCategoryLabel: (cat?: string) => string;
  showResolutionCheck?: boolean;
  isAutoClosed?: boolean;
  isSecondReminder?: boolean;
  onResolutionClose?: () => void;
  onResolutionAsk?: () => void;
  onBack: () => void;
  onToggleStatus: () => void;
  onTicketLongPress?: (t: HelpDeskTicket) => void;
  onTicketMenuPress?: (t: HelpDeskTicket, pageY?: number) => void;
  onOpenDocument: (name: string, data: string) => void;
  onPreviewImage: (uri: string, name?: string) => void;
  onPickCamera: () => void;
  onPickGallery: () => void;
  onPickDocument: () => void;
  onCallPress: () => void;
  onPttPress?: () => void;
  onReplyTicket: () => void;
  showVoiceCall?: boolean;
  showPushToTalk?: boolean;
  onPttPressIn?: () => void;
  onPttPressOut?: () => void;
  isPttActive?: boolean;
  onOpenRating?: () => void;
  onStartSelfDestruct?: () => void;
  onCancelSelfDestruct?: () => void;
  onInspectDiagnostics?: (ticket: HelpDeskTicket, diagnosticAttachment?: any) => void;
  attachDiagnostics?: boolean;
  setAttachDiagnostics?: (v: boolean) => void;
  onMainMenuPress?: () => void;
  onRemoteDesktopPress?: () => void;
  showRemoteDesktop?: boolean;
  userRemoteDesktopEnabled?: boolean;
  userRemoteDesktopScope?: RemoteDesktopScope;
  isTransferMode?: boolean;
  selectedTransferAdmin?: { white_id: string; blind_id: string; alias: string; role?: string } | null;
  transferSearchText?: string;
  setTransferSearchText?: (text: string) => void;
  transferBottomSheetVisible?: boolean;
  setTransferBottomSheetVisible?: (val: boolean) => void;
  enterpriseAdminsList?: Array<{
    white_id: string;
    blind_id: string;
    alias: string;
    role: string;
    assigned_tickets_count: number;
  }>;
  onSelectTransferAdmin?: (admin: any) => void;
  onCancelTransfer?: () => void;
  onSendTransfer?: () => void;
  onAcceptTransfer?: () => void;
  onOpenReject?: () => void;
  rejectModalVisible?: boolean;
  setRejectModalVisible?: (val: boolean) => void;
  rejectReason?: string;
  setRejectReason?: (val: string) => void;
  onConfirmReject?: () => void;
  isInspectMode?: boolean;
  setIsInspectMode?: (val: boolean) => void;
  onTriggerWhisperAt?: () => void;
  onTakeOverTicket?: (ticket: HelpDeskTicket) => void;
  tenantLogoUri?: string | null;
  orgsList?: OrgEntry[];
}

export const TicketDetailView: React.FC<TicketDetailViewProps> = ({
  safeTop,
  keyboardHeight,
  insetsBottom,
  scrollY,
  messagesScrollRef,
  selectedTicket,
  ticketMessages,
  ownWhiteId,
  isAdmin,
  customAlias,
  editingMessage,
  setEditingMessage,
  replyText,
  setReplyText,
  replyFocused,
  setReplyFocused,
  attachedFile,
  setAttachedFile,
  attachedFiles = [],
  onRemoveAttachedFile,
  onSetAttachedFiles,
  sending,
  getLabel,
  formatTicketDate,
  getCategoryLabel,
  showResolutionCheck = false,
  onResolutionClose,
  onResolutionAsk,
  onBack,
  onToggleStatus,
  onTicketMenuPress,
  onOpenDocument,
  onPreviewImage,
  onPickCamera,
  onPickGallery,
  onPickDocument,
  onCallPress,
  onPttPress,
  onReplyTicket,
  showVoiceCall = false,
  showPushToTalk = false,
  onPttPressIn,
  onPttPressOut,
  isPttActive = false,
  onInspectDiagnostics,
  attachDiagnostics = false,
  setAttachDiagnostics,
  onMainMenuPress,
  onRemoteDesktopPress,
  showRemoteDesktop = true,
  userRemoteDesktopEnabled = true,
  isTransferMode = false,
  selectedTransferAdmin = null,
  transferSearchText = '',
  setTransferSearchText,
  transferBottomSheetVisible = false,
  setTransferBottomSheetVisible,
  enterpriseAdminsList = [],
  onSelectTransferAdmin,
  onCancelTransfer,
  onSendTransfer,
  onAcceptTransfer,
  onOpenReject,
  rejectModalVisible = false,
  setRejectModalVisible,
  rejectReason = '',
  setRejectReason,
  onConfirmReject,
  onTriggerWhisperAt,
  tenantLogoUri = null,
  orgsList,
}) => {
  const t = getLabel;
  const [rdSession, setRdSession] = React.useState<RemoteDesktopSession | null>(
    remoteDesktopService.getSession()
  );
  const [attachPopoverOpen, setAttachPopoverOpen] = React.useState<boolean>(false);
  const [mobReplyInputHeight, setMobReplyInputHeight] = React.useState<number>(20);

  const msgAttScrollRefs = React.useRef<Record<string, ScrollView | null>>({});
  const [msgAttScrollMetrics, setMsgAttScrollMetrics] = React.useState<
    Record<string, { cw: number; sw: number; sx: number }>
  >({});

  const stagedScrollRef = React.useRef<ScrollView | null>(null);
  const [stagedMetrics, setStagedMetrics] = React.useState({ cw: 0, sw: 0, sx: 0 });

  React.useEffect(() => {
    if (!replyText) {
      setMobReplyInputHeight(20);
    }
  }, [replyText]);

  React.useEffect(() => {
    if (keyboardHeight > 0) {
      setAttachPopoverOpen(false);
    }
  }, [keyboardHeight]);

  // Parse message attachments once when ticketMessages changes (0 JSON.parse per keystroke)
  const parsedAttachmentsByMsgId = React.useMemo(() => {
    const map = new Map<string, AttachedFile[]>();
    for (const msg of ticketMessages || []) {
      let msgAttachments: AttachedFile[] = [];
      if (msg.attachments && Array.isArray(msg.attachments) && msg.attachments.length > 0) {
        msgAttachments = msg.attachments.map((a: any, aIdx: number) => {
          const effectiveName = a.name || getLabel('helpdesk.attachment_numbered', { index: aIdx + 1 });
          const effectiveMime = a.mimeType || getFileMimeType(effectiveName);
          const isImg = isImageFile(effectiveName, effectiveMime, a.data);
          return {
            name: effectiveName,
            data: a.data || '',
            type: (isImg ? 'image' : (a.type || 'document')) as any,
            mimeType: effectiveMime,
          };
        });
      } else if (msg.attachment_data) {
        if (
          msg.attachment_type === 'multi' ||
          msg.attachment_data.startsWith('[') ||
          msg.attachment_data.startsWith('{"')
        ) {
          try {
            const parsed = JSON.parse(msg.attachment_data);
            if (Array.isArray(parsed)) {
              msgAttachments = parsed.map((a: any, aIdx: number) => {
                const effectiveName = a.name || getLabel('helpdesk.attachment_numbered', { index: aIdx + 1 });
                const effectiveMime = a.mimeType || getFileMimeType(effectiveName);
                const isImg = isImageFile(effectiveName, effectiveMime, a.data);
                return {
                  name: effectiveName,
                  data: a.data || '',
                  type: (isImg ? 'image' : (a.type || 'document')) as any,
                  mimeType: effectiveMime,
                };
              });
            } else if (parsed && typeof parsed === 'object') {
              const effectiveName =
                parsed.name || msg.attachment_name || getLabel('helpdesk.attachment_file_default');
              const effectiveMime = parsed.mimeType || getFileMimeType(effectiveName);
              const isImg = isImageFile(effectiveName, effectiveMime, parsed.data);
              msgAttachments = [
                {
                  name: effectiveName,
                  data: parsed.data || msg.attachment_data,
                  type: (isImg ? 'image' : (parsed.type || 'document')) as any,
                  mimeType: effectiveMime,
                },
              ];
            }
          } catch {
            const effectiveName = msg.attachment_name || t('helpdesk.attachment_file_default');
            const effectiveMime = getFileMimeType(effectiveName);
            const isImg = isImageFile(effectiveName, effectiveMime, msg.attachment_data);
            msgAttachments = [
              {
                name: effectiveName,
                data: msg.attachment_data,
                type: (isImg ? 'image' : msg.attachment_type === 'image' ? 'image' : 'document') as any,
                mimeType: effectiveMime,
              },
            ];
          }
        } else {
          const effectiveName =
            msg.attachment_name ||
            (msg.attachment_type === 'image'
              ? t('helpdesk.attachment_photo_default')
              : t('helpdesk.attachment_file_default'));
          const effectiveMime = getFileMimeType(effectiveName);
          const isImg = isImageFile(effectiveName, effectiveMime, msg.attachment_data);
          msgAttachments = [
            {
              name: effectiveName,
              data: msg.attachment_data,
              type: (isImg ? 'image' : 'document') as any,
              mimeType: effectiveMime,
            },
          ];
        }
      }
      map.set(msg.id, msgAttachments);
    }
    return map;
  }, [ticketMessages, getLabel, t]);

  const renderAttachmentIcon = (category: FileCategory, size: number = 12) => {
    const s = { marginRight: 5, flexShrink: 0 } as const;
    switch (category) {
      case 'diagnostic':
        return <Activity size={size} color="#0D9488" style={s} />;
      case 'image':
        return <ImageIcon size={size} color="#4F46E5" style={s} />;
      case 'pdf':
        return <FileText size={size} color="#DC2626" style={s} />;
      case 'word':
        return <FileText size={size} color="#2563EB" style={s} />;
      case 'excel':
        return <FileSpreadsheet size={size} color="#16A34A" style={s} />;
      case 'powerpoint':
        return <Presentation size={size} color="#EA580C" style={s} />;
      case 'audio':
        return <Music size={size} color="#9333EA" style={s} />;
      case 'video':
        return <Video size={size} color="#E11D48" style={s} />;
      case 'archive':
        return <FileArchive size={size} color="#D97706" style={s} />;
      case 'code':
        return <FileCode size={size} color="#475569" style={s} />;
      default:
        return <FileIcon size={size} color="#64748B" style={s} />;
    }
  };

  React.useEffect(() => {
    const unsub = remoteDesktopService.subscribe(setRdSession);
    return () => unsub();
  }, []);

  React.useEffect(() => {
    if (!selectedTicket?.id) return;
    const stopWatch = remoteDesktopService.startUserWatcher(
      selectedTicket.id,
      isAdmin,
      userRemoteDesktopEnabled !== false
    );
    return () => stopWatch();
  }, [selectedTicket?.id, isAdmin, userRemoteDesktopEnabled]);

  const diagnosticAttachment = React.useMemo(() => {
    if (
      selectedTicket?.attachment_name?.includes('diagnostics.whitedesk') ||
      selectedTicket?.attachment_type === 'diagnostic'
    ) {
      return {
        name: selectedTicket.attachment_name || 'diagnostics.whitedesk',
        data: selectedTicket.attachment_data,
        type: 'diagnostic',
      };
    }
    if (Array.isArray(selectedTicket?.attachments)) {
      const found = selectedTicket.attachments.find(
        (f: any) => f.name?.includes('diagnostics.whitedesk') || f.type === 'diagnostic'
      );
      if (found) return found;
    }
    if (selectedTicket?.attachment_data && selectedTicket.attachment_data.startsWith('[')) {
      try {
        const parsed = JSON.parse(selectedTicket.attachment_data);
        if (Array.isArray(parsed)) {
          const found = parsed.find(
            (f: any) => f.name?.includes('diagnostics.whitedesk') || f.type === 'diagnostic'
          );
          if (found) return found;
        }
      } catch {}
    }
    for (const msg of ticketMessages || []) {
      if (
        msg.attachment_name?.includes('diagnostics.whitedesk') ||
        msg.attachment_type === 'diagnostic'
      ) {
        return {
          name: msg.attachment_name || 'diagnostics.whitedesk',
          data: msg.attachment_data,
          type: 'diagnostic',
        };
      }
      if (Array.isArray(msg.attachments)) {
        const found = msg.attachments.find(
          (f: any) => f.name?.includes('diagnostics.whitedesk') || f.type === 'diagnostic'
        );
        if (found) return found;
      }
      if (msg.attachment_data && msg.attachment_data.startsWith('[')) {
        try {
          const parsed = JSON.parse(msg.attachment_data);
          if (Array.isArray(parsed)) {
            const found = parsed.find(
              (f: any) => f.name?.includes('diagnostics.whitedesk') || f.type === 'diagnostic'
            );
            if (found) return found;
          }
        } catch {}
      }
    }
    return null;
  }, [selectedTicket, ticketMessages]);

  const hasDiagnostics = !!diagnosticAttachment;
  const isClosed = selectedTicket?.status === 'closed';
  const selfDestructInfo =
    typeof helpDeskService?.getTicketSelfDestructInfo === 'function'
      ? helpDeskService.getTicketSelfDestructInfo(selectedTicket)
      : { inDestruction: false };

  const effectiveAttachedFiles = React.useMemo(
    () => (attachedFiles.length > 0 ? attachedFiles : attachedFile ? [attachedFile] : []),
    [attachedFiles, attachedFile]
  );

  const totalStagedItems = effectiveAttachedFiles.length + (attachDiagnostics ? 1 : 0);
  const stagedChipW = mimeChipWidth(stagedMetrics.cw);
  const stagedHasMoreRight =
    stagedMetrics.sw > stagedMetrics.cw + 4 &&
    stagedMetrics.sx + stagedMetrics.cw < stagedMetrics.sw - 4;

  const replyReady = Boolean(
    isTransferMode
      ? selectedTransferAdmin
      : replyText.trim() || effectiveAttachedFiles.length > 0 || attachDiagnostics
  );

  const renderStatusPill = (status: TicketStatus) => {
    if (status === 'revoked') {
      return (
        <View style={styles.pillRevoked}>
          <Text style={styles.pillRevokedText}>{getLabel('helpdesk.in_pool')}</Text>
        </View>
      );
    }
    if (status === 'answered') {
      return (
        <View style={styles.pillAnswered}>
          <Text style={styles.pillAnsweredText}>{getLabel('helpdesk.filterAnswered')}</Text>
        </View>
      );
    }
    if (status === 'closed') {
      return (
        <View style={styles.pillClosed}>
          <Text style={styles.pillClosedText}>{getLabel('helpdesk.filterClosed')}</Text>
        </View>
      );
    }
    return (
      <View style={styles.pillOpen}>
        <Text style={styles.pillOpenText}>{getLabel('helpdesk.filterOpen')}</Text>
      </View>
    );
  };

  // Resolve top bar unit/category & metadata strip creator/representative
  const effectiveCategory = selectedTicket.is_discussion ? 'discussion' : selectedTicket.category;
  const headerBadgeTier = tierFromCategory(effectiveCategory);

  const orgOrCategorySub = React.useMemo(() => {
    const rawOrg = (selectedTicket.org_id || '').trim();
    if (rawOrg && rawOrg.toLowerCase() !== 'default' && rawOrg !== 'all') {
      const matchedOrg = orgsList?.find((o) => o.org_id.toLowerCase() === rawOrg.toLowerCase());
      return matchedOrg?.name || rawOrg;
    }
    return getCategoryLabel(selectedTicket.category) || '';
  }, [selectedTicket.org_id, selectedTicket.category, orgsList, getCategoryLabel]);

  const { creatorText, representativeText } = React.useMemo(() => {
    const rawCreatorName = (selectedTicket.user_alias || (selectedTicket as any).user_name || '').trim();
    const rawCreatorBlind = (selectedTicket.user_blind_id || selectedTicket.user_white_id || '').trim();
    let cText = getLabel('helpdesk.anonymous');
    if (rawCreatorName) {
      cText = rawCreatorName;
    } else if (rawCreatorBlind) {
      cText = formatDisplayBlindId(rawCreatorBlind);
    }

    const rawAdminName = (selectedTicket.assigned_admin_name || selectedTicket.assigned_admin_alias || '').trim();
    const cleanAdminName = rawAdminName.startsWith('@') ? rawAdminName.substring(1) : rawAdminName;
    const assignedBlind = (selectedTicket.assigned_admin_blind_id || '').trim();
    const newBlind = ((selectedTicket as any).reassigned_to || selectedTicket.transfer_target_blind_id || '').trim();
    const isRevoked = selectedTicket.status === 'revoked';
    const hasChanged =
      isRevoked ||
      Boolean((selectedTicket as any).reassigned_to) ||
      Boolean((selectedTicket as any).reassigned_from) ||
      Boolean(selectedTicket.transfer_target_blind_id) ||
      ((selectedTicket as any).escalation_stage && (selectedTicket as any).escalation_stage > 0);

    let rText = getLabel('helpdesk.in_pool');
    if (hasChanged) {
      const targetBlind =
        newBlind && newBlind !== 'unassigned'
          ? newBlind
          : assignedBlind && assignedBlind !== 'unassigned'
            ? assignedBlind
            : '';
      if (targetBlind) {
        rText = formatDisplayBlindId(targetBlind);
      }
    } else {
      const isPool = !assignedBlind || assignedBlind === 'unassigned';
      if (!isPool) {
        if (cleanAdminName) {
          rText = cleanAdminName;
        } else if (assignedBlind && assignedBlind !== 'unassigned') {
          rText = formatDisplayBlindId(assignedBlind);
        }
      }
    }
    return { creatorText: cText, representativeText: rText };
  }, [selectedTicket, getLabel]);

  return (
    <View style={[styles.screenContainer, { paddingTop: safeTop + 6 }]}>
      <StatusBar barStyle="dark-content" backgroundColor="transparent" translucent={true} />

      {/* 1. PRESERVED TOP WHITEDESK / CORPORATE LOGO ON #F4F7FA GROUND */}
      <View style={styles.groundLogoRow}>
        {tenantLogoUri ? (
          <TenantLogo uri={tenantLogoUri} autoSize={true} maxHeight={68} align="left" />
        ) : (
          <Text style={styles.logoText} numberOfLines={1} adjustsFontSizeToFit>
            WhiteDesk
          </Text>
        )}
      </View>

      {/* 2. GROUND ACTION BAR ABOVE MODAL: LEFT BACK (< Destek) + RIGHT CALL/PTT/REMOTE DESKTOP/3-DOT */}
      <View style={styles.groundActionBar}>
        <TouchableOpacity
          style={styles.backNavBtn}
          onPress={onBack}
          activeOpacity={0.65}
          hitSlop={{ top: 14, bottom: 14, left: 14, right: 20 }}
        >
          <ChevronLeft size={20} color="#475569" strokeWidth={2.3} style={{ marginRight: 3 }} />
          <Text style={styles.backNavText}>{getLabel('menu.helpDesk')}</Text>
        </TouchableOpacity>

        <View style={styles.groundRightActions}>
          {showVoiceCall && (
            <TouchableOpacity
              style={[styles.groundActionCircleBtn, { backgroundColor: '#ECFDF5', borderColor: '#A7F3D0' }]}
              onPress={onCallPress}
              activeOpacity={0.72}
              hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
            >
              <Phone size={15} color="#15803D" strokeWidth={2.2} />
            </TouchableOpacity>
          )}

          {showPushToTalk && (
            <TouchableOpacity
              style={[
                styles.groundActionCircleBtn,
                {
                  backgroundColor: isPttActive ? '#CCFBF1' : '#F0FDFA',
                  borderColor: isPttActive ? '#0F766E' : '#99F6E4',
                },
              ]}
              onPress={onPttPress}
              onPressIn={onPttPressIn}
              onPressOut={onPttPressOut}
              activeOpacity={0.72}
              hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
            >
              <Mic size={15} color="#0F766E" strokeWidth={2.2} />
            </TouchableOpacity>
          )}

          {isAdmin && showRemoteDesktop && !isClosed && (
            <TouchableOpacity
              style={[
                styles.groundActionCircleBtn,
                {
                  backgroundColor: rdSession?.status === 'active' ? '#DBEAFE' : '#EFF6FF',
                  borderColor: rdSession?.status === 'active' ? '#2563EB' : '#BFDBFE',
                },
              ]}
              onPress={() => {
                if (onRemoteDesktopPress) {
                  onRemoteDesktopPress();
                } else {
                  void remoteDesktopService.startAdminOffer(
                    selectedTicket.id,
                    customAlias || getLabel('helpdesk.admin_role_short'),
                    selectedTicket.user_white_id ||
                      selectedTicket.user_blind_id ||
                      (selectedTicket as any).created_by ||
                      '',
                    ownWhiteId || ''
                  );
                }
              }}
              activeOpacity={0.72}
              hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
            >
              <Monitor size={15} color="#2563EB" strokeWidth={2.2} />
            </TouchableOpacity>
          )}

          {(onTicketMenuPress || onMainMenuPress) && (
            <TouchableOpacity
              style={[
                styles.groundActionCircleBtn,
                {
                  backgroundColor: '#F8FAFC',
                  borderColor: '#E2E8F0',
                },
              ]}
              onPress={(e) => {
                if (onTicketMenuPress && selectedTicket) {
                  onTicketMenuPress(selectedTicket, e.nativeEvent?.pageY);
                } else if (onMainMenuPress) {
                  onMainMenuPress();
                }
              }}
              activeOpacity={0.72}
              hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
            >
              <MoreVertical
                size={15}
                color={selfDestructInfo.inDestruction ? '#10B981' : '#475569'}
                strokeWidth={2.2}
              />
            </TouchableOpacity>
          )}
        </View>
      </View>

      {/* 3. WHITEPDF M3 DETAIL MODAL CARD */}
      <View
        style={[
          styles.detailModalCard,
          {
            marginBottom: keyboardHeight > 0 ? keyboardHeight + 6 : Math.max(insetsBottom, 10),
          },
        ]}
      >
        {/* A. Compact M3 Top Bar Inside White Modal */}
        <View style={styles.mobDetailTopBar}>
          <View style={{ flex: 1, marginRight: 8 }}>
            <Text style={styles.mobDetailSubjectTitle} numberOfLines={1}>
              {piiSanitizer.sanitize(selectedTicket.subject).sanitizedText}
            </Text>
            <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 2 }}>
              <Text style={styles.mobDetailIdSub} numberOfLines={1}>
                {selectedTicket.id}
                {orgOrCategorySub ? ` · ${orgOrCategorySub}` : ''}
              </Text>
              {headerBadgeTier !== null && (
                <View style={{ marginLeft: 5 }}>
                  <AdminBadge tier={headerBadgeTier} size={11} />
                </View>
              )}
            </View>
          </View>

          {renderStatusPill(selectedTicket.status)}
        </View>

        {/* B. Slim Metadata Banner (#EAEFF5) */}
        <View style={styles.mobDetailMetaStrip}>
          <View style={styles.mobDetailMetaLeft}>
            <User size={11} color="#64748B" strokeWidth={2.2} style={{ marginRight: 3, flexShrink: 0 }} />
            <Text style={styles.mobDetailMetaCreator} numberOfLines={1}>
              {creatorText}
            </Text>
            <Text style={styles.mobDetailMetaDot}> · </Text>
            <Text style={styles.mobDetailMetaDate} numberOfLines={1}>
              {formatTicketDate(Number(selectedTicket.created_at), true)}
            </Text>
            <Text style={styles.mobDetailMetaDot}> · </Text>
            <ShieldCheck size={11} color="#2563EB" strokeWidth={2.2} style={{ marginRight: 3, flexShrink: 0 }} />
            <Text style={styles.mobDetailMetaRep} numberOfLines={1}>
              {representativeText}
            </Text>
            {Boolean(selfDestructInfo.inDestruction || selectedTicket.auto_delete_at) && (
              <Leaf size={11} color="#10B981" strokeWidth={2.3} style={{ marginLeft: 4, flexShrink: 0 }} />
            )}
          </View>

          {selectedTicket.status !== 'revoked' && (
            <TouchableOpacity
              onPress={onToggleStatus}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              activeOpacity={0.7}
            >
              <Text
                style={[
                  styles.mobDetailStatusToggleText,
                  isClosed && { color: '#2563EB' },
                ]}
              >
                {isClosed ? getLabel('helpdesk.filterOpen') : getLabel('common.close')}
              </Text>
            </TouchableOpacity>
          )}
        </View>

        {/* Optional Confidential Root Support Strip */}
        {selectedTicket.category === 'root_support' && (
          <View style={styles.rootConfidentialBanner}>
            <Lock size={12} color="#059669" style={{ marginRight: 6 }} />
            <Text style={styles.rootConfidentialBannerText}>
              {getLabel('helpdesk.root_confidential_banner')}
            </Text>
          </View>
        )}

        {/* Optional Transfer Selection / Pending Strip */}
        {(isTransferMode || selectedTicket.transfer_status === 'pending') && (
          <View style={styles.transferInfoRow}>
            <Text style={styles.transferInfoLabel}>{getLabel('helpdesk.hand_over_label')}</Text>
            {isTransferMode ? (
              <TouchableOpacity
                style={styles.transferAdminSelectBtn}
                onPress={() => setTransferBottomSheetVisible?.(true)}
                activeOpacity={0.7}
              >
                <Text style={styles.transferAdminSelectBtnText}>
                  {selectedTransferAdmin
                    ? `@${selectedTransferAdmin.alias}`
                    : getLabel('helpdesk.select_admin_placeholder')}
                </Text>
                <ChevronLeft size={13} color="#64748B" style={{ transform: [{ rotate: '-90deg' }] }} />
              </TouchableOpacity>
            ) : (
              <View style={styles.transferBadgeFixed}>
                <Text style={styles.transferBadgeFixedText}>
                  {selectedTicket.transfer_sender_alias ? `@${selectedTicket.transfer_sender_alias} ➔ ` : ''}
                  {selectedTicket.transfer_target_alias
                    ? `@${selectedTicket.transfer_target_alias}`
                    : getLabel('helpdesk.awaiting_approval')}
                </Text>
              </View>
            )}
            {isTransferMode && onCancelTransfer && (
              <TouchableOpacity
                style={styles.transferCancelMiniBtn}
                onPress={onCancelTransfer}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <X size={14} color="#64748B" />
              </TouchableOpacity>
            )}
          </View>
        )}

        {/* Optional User Resolution Confirmation Strip */}
        {showResolutionCheck && !isClosed && (onResolutionClose || onResolutionAsk) && (
          <View style={styles.resolutionCheckStrip}>
            <Text style={styles.resolutionCheckText} numberOfLines={1}>
              {getLabel('helpdesk.resolution_sheet_title', { ref: selectedTicket.id })}
            </Text>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              {onResolutionAsk && (
                <TouchableOpacity style={styles.resolutionAskBtn} onPress={onResolutionAsk} activeOpacity={0.75}>
                  <Text style={styles.resolutionAskBtnText}>
                    {getLabel('helpdesk.resolution_sheet_continue')}
                  </Text>
                </TouchableOpacity>
              )}
              {onResolutionClose && (
                <TouchableOpacity style={styles.resolutionConfirmBtn} onPress={onResolutionClose} activeOpacity={0.8}>
                  <Text style={styles.resolutionConfirmBtnText}>
                    {getLabel('helpdesk.resolution_sheet_confirm')}
                  </Text>
                </TouchableOpacity>
              )}
            </View>
          </View>
        )}

        {/* C. Scrollable Material 3 Conversation Stream */}
        <Animated.ScrollView
          key="helpdesk-detail-scroll"
          ref={messagesScrollRef}
          style={styles.mobMessagesScroll}
          contentContainerStyle={styles.mobMessagesScrollContent}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          onScroll={Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], {
            useNativeDriver: false,
          })}
          scrollEventThrottle={16}
          onContentSizeChange={() => messagesScrollRef.current?.scrollToEnd({ animated: true })}
        >
          {(() => {
            const ownBlindId =
              ownWhiteId && typeof WhiteDeskCrypto?.generateBlindId === 'function'
                ? WhiteDeskCrypto.generateBlindId(ownWhiteId)
                : '';
            const effectiveMessages = (ticketMessages || []).filter((msg) => {
              if (!isAdmin && (msg.is_internal || msg.is_whisper)) {
                return false;
              }
              return true;
            });

            return effectiveMessages.map((msg, index) => {
              const isMine =
                (msg.sender_blind_id && ownBlindId && msg.sender_blind_id === ownBlindId) ||
                (msg.sender_white_id && ownBlindId && msg.sender_white_id === ownBlindId) ||
                (msg.sender_white_id &&
                  ownWhiteId &&
                  msg.sender_white_id.toLowerCase() === ownWhiteId.toLowerCase());
              const isLastMessage = index === effectiveMessages.length - 1;
              const canEdit = isMine && isLastMessage && !isClosed;
              const isEditingThis = editingMessage?.id === msg.id;

              let senderLabel = '';
              if (isMine) {
                senderLabel = getLabel('helpdesk.me_sender');
              } else if (!msg.is_admin) {
                const rawAlias = msg.sender_alias?.trim();
                const lowerAlias = rawAlias ? rawAlias.toLowerCase() : '';
                const isGeneric =
                  !rawAlias ||
                  lowerAlias === getLabel('helpdesk.user').toLowerCase() ||
                  lowerAlias === 'kullanici' ||
                  lowerAlias === 'user' ||
                  lowerAlias === getLabel('helpdesk.support_fallback').toLowerCase() ||
                  rawAlias.startsWith('blind_') ||
                  rawAlias.length >= 30;
                senderLabel = isGeneric ? getLabel('helpdesk.user') : rawAlias;
              } else {
                const rawAlias = msg.sender_alias?.trim();
                const lowerAlias = rawAlias ? rawAlias.toLowerCase() : '';
                const isGeneric =
                  !rawAlias ||
                  lowerAlias === 'admin' ||
                  lowerAlias === 'operator' ||
                  lowerAlias === getLabel('helpdesk.admin_role_short').toLowerCase() ||
                  lowerAlias === getLabel('helpdesk.support_fallback').toLowerCase() ||
                  lowerAlias.includes('thewhite') ||
                  lowerAlias.includes('whitecosmos') ||
                  lowerAlias.includes('global admin') ||
                  lowerAlias.includes('küresel yönetici') ||
                  lowerAlias.includes('genel yönetici') ||
                  lowerAlias.startsWith('planet-') ||
                  rawAlias.startsWith('blind_') ||
                  rawAlias.length >= 30;
                senderLabel = isGeneric ? getLabel('helpdesk.admin_role_short') : rawAlias;
              }

              const msgAttachments: AttachedFile[] = parsedAttachmentsByMsgId.get(msg.id) || [];
              const mMetrics = msgAttScrollMetrics[msg.id];
              const msgChipW = mimeChipWidth(mMetrics?.cw || 0);
              const msgHasMoreRight = Boolean(
                mMetrics &&
                mMetrics.sw > mMetrics.cw + 4 &&
                mMetrics.sx + mMetrics.cw < mMetrics.sw - 4
              );

              return (
                <View
                  key={msg.id}
                  style={isMine ? styles.m3MsgOuterMine : styles.m3MsgOuterOther}
                >
                  {/* Outer Sender + Time Row */}
                  <View style={styles.m3MsgMetaRow}>
                    <Text
                      style={[
                        styles.m3MsgSenderText,
                        isMine && { color: '#2563EB' },
                      ]}
                      numberOfLines={1}
                    >
                      {senderLabel}
                    </Text>
                    {msg.is_admin && !isMine && (() => {
                      const tier = tierFromRole(msg.is_admin, msg.sender_role);
                      return tier !== null ? (
                        <View style={{ marginLeft: 3 }}>
                          <AdminBadge tier={tier} size={11} />
                        </View>
                      ) : null;
                    })()}
                    <Text style={styles.m3MsgTimeText}>
                      {` · ${formatTicketDate(msg.created_at, true)}`}
                    </Text>
                  </View>

                  {/* M3 Chat Bubble */}
                  <View
                    style={[
                      styles.m3BubbleBase,
                      isMine ? styles.m3BubbleMine : styles.m3BubbleOther,
                      msgAttachments.length > 0 && { width: '86%' },
                      isEditingThis && styles.m3BubbleEditing,
                    ]}
                  >
                    {/* Whisper Badge */}
                    {msg.is_whisper && (
                      <View style={styles.whisperBadgeRow}>
                        <Lock size={10} color="#7C3AED" style={{ marginRight: 3 }} />
                        <Text style={styles.whisperBadgeText}>
                          {msg.whisper_target_alias
                            ? getLabel('helpdesk.whisper_to_alias', { alias: msg.whisper_target_alias })
                            : getLabel('helpdesk.private_whisper')}
                        </Text>
                      </View>
                    )}

                    {/* Message Body + Custom Fields */}
                    {(() => {
                      const isWhisperTarget = Boolean(
                        (msg.whisper_target_blind_id &&
                          ownBlindId &&
                          msg.whisper_target_blind_id === ownBlindId) ||
                          (msg.whisper_target_white_id &&
                            ownWhiteId &&
                            msg.whisper_target_white_id.toLowerCase() === ownWhiteId.toLowerCase()) ||
                          (msg.whisper_target_alias &&
                            customAlias &&
                            msg.whisper_target_alias.toLowerCase() === customAlias.toLowerCase())
                      );
                      const canReadWhisper = !msg.is_whisper || isMine || isWhisperTarget;

                      if (!canReadWhisper) {
                        return (
                          <View style={{ paddingVertical: 2 }}>
                            <Text style={[styles.m3BubbleBodyText, { fontStyle: 'italic', color: '#6D28D9' }]}>
                              {getLabel('helpdesk.whisper_encrypted_for', {
                                alias: msg.whisper_target_alias || getLabel('provisioning.role_admin'),
                              })}
                            </Text>
                          </View>
                        );
                      }

                      if (!msg.message) return null;

                      const regHeader = getLabel('helpdesk.registration_info_header');
                      const dynamicDelimiter = `--- 📋 [${regHeader}] ---`;
                      const legacyDelimiter = i18nService.t('helpdesk.registration_info_delimiter_legacy');
                      const delimiter = msg.message.includes(dynamicDelimiter)
                        ? dynamicDelimiter
                        : legacyDelimiter;

                      if (msg.message.includes(delimiter)) {
                        const parts = msg.message.split(delimiter);
                        const mainText = parts[0] || '';
                        const customDetails = parts[1] || '';
                        const detailLines = customDetails
                          .trim()
                          .split('\n')
                          .filter((l) => l.trim().length > 0);
                        return (
                          <View>
                            {!!mainText.trim() && (
                              <TouchableOpacity
                                activeOpacity={canEdit ? 0.75 : 1}
                                disabled={!canEdit}
                                onLongPress={() => {
                                  if (canEdit) {
                                    setEditingMessage(msg);
                                    setReplyText(msg.message || '');
                                    if (msgAttachments.length > 0) {
                                      if (onSetAttachedFiles) onSetAttachedFiles(msgAttachments);
                                      else setAttachedFile(msgAttachments[0]);
                                    }
                                  }
                                }}
                              >
                                <Text style={styles.m3BubbleBodyText} selectable={!canEdit}>
                                  {piiSanitizer.sanitize(mainText.trim()).sanitizedText}
                                </Text>
                              </TouchableOpacity>
                            )}
                            <View
                              style={[
                                styles.customFieldsBubbleCard,
                                {
                                  backgroundColor: isMine ? '#F8FAFC' : '#F8FAFC',
                                },
                              ]}
                            >
                              <View style={styles.customFieldsBubbleHeader}>
                                <Tag size={11} color="#2563EB" style={{ marginRight: 4 }} />
                                <Text style={styles.customFieldsBubbleTitle}>
                                  {getLabel('helpdesk.record_info_title')}
                                </Text>
                              </View>
                              {detailLines.map((line, lIdx) => (
                                <Text key={`det_${lIdx}`} style={styles.customFieldsBubbleLine}>
                                  {piiSanitizer.sanitize(line.replace(/^•\s*/, '• ')).sanitizedText}
                                </Text>
                              ))}
                            </View>
                          </View>
                        );
                      }

                      return (
                        <TouchableOpacity
                          activeOpacity={canEdit ? 0.75 : 1}
                          disabled={!canEdit}
                          onLongPress={() => {
                            if (canEdit) {
                              setEditingMessage(msg);
                              setReplyText(msg.message || '');
                              if (msgAttachments.length > 0) {
                                if (onSetAttachedFiles) onSetAttachedFiles(msgAttachments);
                                else setAttachedFile(msgAttachments[0]);
                              }
                            }
                          }}
                        >
                          <Text style={styles.m3BubbleBodyText} selectable={!canEdit}>
                            {piiSanitizer.sanitize(msg.message).sanitizedText}
                          </Text>
                        </TouchableOpacity>
                      );
                    })()}

                    {/* M3 MIME Tinted Ek Kutuları (Okuma Modu · 4 kutu görünür + kaydırma) */}
                    {msgAttachments.length > 0 && (
                      <View style={styles.mimeStripRow}>
                        <ScrollView
                          ref={(r) => {
                            msgAttScrollRefs.current[msg.id] = r;
                          }}
                          horizontal={true}
                          nestedScrollEnabled={true}
                          showsHorizontalScrollIndicator={false}
                          style={{ flex: 1 }}
                          contentContainerStyle={styles.mimeStripContent}
                          onLayout={(e) => {
                            const cw = e.nativeEvent.layout.width;
                            setMsgAttScrollMetrics((prev) => ({
                              ...prev,
                              [msg.id]: { cw, sw: prev[msg.id]?.sw || 0, sx: prev[msg.id]?.sx || 0 },
                            }));
                          }}
                          onContentSizeChange={(sw) => {
                            setMsgAttScrollMetrics((prev) => ({
                              ...prev,
                              [msg.id]: { cw: prev[msg.id]?.cw || 0, sw, sx: prev[msg.id]?.sx || 0 },
                            }));
                          }}
                          onScroll={(e) => {
                            const sx = e.nativeEvent.contentOffset.x;
                            setMsgAttScrollMetrics((prev) => ({
                              ...prev,
                              [msg.id]: { cw: prev[msg.id]?.cw || 0, sw: prev[msg.id]?.sw || 0, sx },
                            }));
                          }}
                          scrollEventThrottle={16}
                        >
                          {msgAttachments.map((att, attIdx) => {
                            const fileCategory = getFileCategory(
                              att.name,
                              att.mimeType,
                              att.data,
                              (att as any).type
                            );
                            const isImg = fileCategory === 'image';
                            const tint = getMimeTint(fileCategory);
                            const TintIcon = tint.Icon;
                            return (
                              <TouchableOpacity
                                key={`msg_att_${msg.id}_${attIdx}`}
                                style={[
                                  styles.mimeChip,
                                  {
                                    width: msgChipW,
                                    backgroundColor: `rgba(${tint.rgb}, 0.030)`,
                                    borderColor: `rgba(${tint.rgb}, 0.095)`,
                                  },
                                ]}
                                onPress={() => {
                                  if (fileCategory === 'diagnostic') {
                                    onInspectDiagnostics?.(selectedTicket, att);
                                    return;
                                  }
                                  if (isImg) {
                                    const rawData = att.data || '';
                                    const uriToSend =
                                      rawData.startsWith('file://') ||
                                      rawData.startsWith('http://') ||
                                      rawData.startsWith('https://')
                                        ? rawData
                                        : rawData.startsWith('data:')
                                          ? rawData
                                          : `data:${att.mimeType || 'image/jpeg'};base64,${rawData}`;
                                    onPreviewImage(uriToSend, att.name || `image_${attIdx + 1}.jpg`);
                                  } else {
                                    onOpenDocument(att.name || 'document.pdf', att.data || '');
                                  }
                                }}
                                activeOpacity={0.72}
                              >
                                <TintIcon size={14} color={tint.color} strokeWidth={2} />
                                <Text style={styles.mimeChipName} numberOfLines={1} ellipsizeMode="tail">
                                  {att.name ||
                                    (isImg
                                      ? getLabel('helpdesk.image_numbered', { index: attIdx + 1 })
                                      : getLabel('helpdesk.document_numbered', { index: attIdx + 1 }))}
                                </Text>
                              </TouchableOpacity>
                            );
                          })}
                        </ScrollView>

                        {msgHasMoreRight && (
                          <TouchableOpacity
                            style={styles.mimeMoreBtn}
                            onPress={() => {
                              const m = msgAttScrollMetrics[msg.id];
                              const nextX = (m?.sx || 0) + (m?.cw || 200) * 0.75;
                              msgAttScrollRefs.current[msg.id]?.scrollTo({ x: nextX, animated: true });
                            }}
                            activeOpacity={0.75}
                          >
                            <MoreHorizontal size={13} color="#64748B" strokeWidth={2.4} />
                          </TouchableOpacity>
                        )}
                      </View>
                    )}
                  </View>
                </View>
              );
            });
          })()}
        </Animated.ScrollView>

        {/* D. Expandable + Attachment Tray + Docked Google Messages Pill Composer */}
        {selectedTicket?.status === 'revoked' ? (
          <View style={styles.revokedReadonlyDock}>
            <AlertCircle size={18} color="#D97706" style={{ marginRight: 8 }} />
            <Text style={styles.revokedReadonlyText}>
              {getLabel('helpdesk.sla_revoked_readonly_banner')}
            </Text>
          </View>
        ) : (
          <>
            {attachPopoverOpen && (
              <View style={styles.mobAttachGridTray}>
                <TouchableOpacity
                  style={[styles.mobAttachGridTile, { backgroundColor: '#EFF6FF' }]}
                  onPress={() => {
                    setAttachPopoverOpen(false);
                    onPickCamera();
                  }}
                  activeOpacity={0.78}
                >
                  <Camera size={18} color="#2563EB" strokeWidth={2} />
                  <Text style={[styles.mobAttachGridTileText, { color: '#1D4ED8' }]} numberOfLines={1}>
                    {getLabel('helpdesk.camera')}
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.mobAttachGridTile, { backgroundColor: '#ECFDF5' }]}
                  onPress={() => {
                    setAttachPopoverOpen(false);
                    onPickGallery();
                  }}
                  activeOpacity={0.78}
                >
                  <ImageIcon size={18} color="#059669" strokeWidth={2} />
                  <Text style={[styles.mobAttachGridTileText, { color: '#047857' }]} numberOfLines={1}>
                    {getLabel('helpdesk.gallery')}
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.mobAttachGridTile, { backgroundColor: '#EEF2FF' }]}
                  onPress={() => {
                    setAttachPopoverOpen(false);
                    onPickDocument();
                  }}
                  activeOpacity={0.78}
                >
                  <FileText size={18} color="#4F46E5" strokeWidth={2} />
                  <Text style={[styles.mobAttachGridTileText, { color: '#4338CA' }]} numberOfLines={1}>
                    {getLabel('helpdesk.document')}
                  </Text>
                </TouchableOpacity>

                {!hasDiagnostics && !isTransferMode && setAttachDiagnostics && (
                  <TouchableOpacity
                    style={[
                      styles.mobAttachGridTile,
                      {
                        backgroundColor: attachDiagnostics ? '#DCFCE7' : '#F0FDF4',
                        borderWidth: attachDiagnostics ? 1 : 0,
                        borderColor: '#86EFAC',
                      },
                    ]}
                    onPress={() => {
                      setAttachDiagnostics(!attachDiagnostics);
                      setAttachPopoverOpen(false);
                    }}
                    activeOpacity={0.78}
                  >
                    <Cpu size={18} color="#0D9488" strokeWidth={2} />
                    <Text style={[styles.mobAttachGridTileText, { color: '#0F766E' }]} numberOfLines={1}>
                      {getLabel('diagnostics.title')}
                    </Text>
                  </TouchableOpacity>
                )}
              </View>
            )}

            <View style={styles.mobReplyDockBar}>
              {/* Edit Mode Indicator */}
              {editingMessage && (
                <View style={styles.editIndicatorBar}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', flex: 1 }}>
                    <Edit3 size={14} color="#2563EB" style={{ marginRight: 6 }} />
                    <Text style={styles.editIndicatorText}>{getLabel('helpdesk.editingMessage')}</Text>
                  </View>
                  <TouchableOpacity
                    onPress={() => {
                      setEditingMessage(null);
                      setReplyText('');
                      setAttachedFile(null);
                      onSetAttachedFiles?.([]);
                    }}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                    style={styles.editCancelBtn}
                  >
                    <X size={15} color="#64748B" />
                  </TouchableOpacity>
                </View>
              )}

              {/* Recipient Transfer Action Row: [ Reddet ] [ Kabul Et ] */}
              {selectedTicket.transfer_status === 'pending' && (
                <View style={styles.transferRecipientActionRow}>
                  <TouchableOpacity
                    style={[styles.transferActionBtn, styles.transferRejectBtn]}
                    onPress={onOpenReject}
                    activeOpacity={0.7}
                  >
                    <X size={15} color="#DC2626" style={{ marginRight: 4 }} />
                    <Text style={styles.transferRejectBtnText}>{getLabel('helpdesk.reject_btn')}</Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={[styles.transferActionBtn, styles.transferAcceptBtn]}
                    onPress={onAcceptTransfer}
                    activeOpacity={0.7}
                  >
                    <Check size={15} color="#FFFFFF" style={{ marginRight: 4 }} />
                    <Text style={styles.transferAcceptBtnText}>{getLabel('helpdesk.accept_btn')}</Text>
                  </TouchableOpacity>
                </View>
              )}

              {/* M3 MIME Tinted Ek Kutuları (Yazma Modu · × kaldırma rozetli) */}
              {totalStagedItems > 0 && (
                <View style={[styles.mimeStripRow, { marginTop: 0, marginBottom: 6 }]}>
                  <ScrollView
                    ref={stagedScrollRef}
                    horizontal={true}
                    showsHorizontalScrollIndicator={false}
                    keyboardShouldPersistTaps="handled"
                    style={{ flex: 1 }}
                    contentContainerStyle={styles.mimeStripContent}
                    onLayout={(e) => {
                      const cw = e.nativeEvent.layout.width;
                      setStagedMetrics((prev) => ({ ...prev, cw }));
                    }}
                    onContentSizeChange={(sw) => {
                      setStagedMetrics((prev) => ({ ...prev, sw }));
                    }}
                    onScroll={(e) => {
                      const sx = e.nativeEvent.contentOffset.x;
                      setStagedMetrics((prev) => ({ ...prev, sx }));
                    }}
                    scrollEventThrottle={16}
                  >
                    {effectiveAttachedFiles.map((file, fIdx) => {
                      const fileCat = getFileCategory(
                        file.name,
                        file.mimeType,
                        file.data,
                        (file as any).type
                      );
                      const tint = getMimeTint(fileCat);
                      const TintIcon = tint.Icon;
                      return (
                        <View
                          key={`dock_att_${fIdx}`}
                          style={[
                            styles.mimeChip,
                            {
                              width: stagedChipW,
                              backgroundColor: `rgba(${tint.rgb}, 0.030)`,
                              borderColor: `rgba(${tint.rgb}, 0.095)`,
                            },
                          ]}
                        >
                          <TintIcon size={14} color={tint.color} strokeWidth={2} />
                          <Text style={styles.mimeChipName} numberOfLines={1} ellipsizeMode="tail">
                            {file.name}
                          </Text>
                          <TouchableOpacity
                            onPress={() => {
                              if (onRemoveAttachedFile) {
                                onRemoveAttachedFile(fIdx);
                              } else {
                                setAttachedFile(null);
                              }
                            }}
                            style={styles.mimeChipCloseBadge}
                            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                          >
                            <X size={8} color="#64748B" strokeWidth={2.8} />
                          </TouchableOpacity>
                        </View>
                      );
                    })}

                    {attachDiagnostics && setAttachDiagnostics && (() => {
                      const tint = getMimeTint('diagnostic');
                      const TintIcon = tint.Icon;
                      return (
                        <View
                          style={[
                            styles.mimeChip,
                            {
                              width: stagedChipW,
                              backgroundColor: `rgba(${tint.rgb}, 0.030)`,
                              borderColor: `rgba(${tint.rgb}, 0.095)`,
                            },
                          ]}
                        >
                          <TintIcon size={14} color={tint.color} strokeWidth={2} />
                          <Text style={styles.mimeChipName} numberOfLines={1} ellipsizeMode="tail">
                            {getLabel('diagnostics.title')}
                          </Text>
                          <TouchableOpacity
                            onPress={() => setAttachDiagnostics(false)}
                            style={styles.mimeChipCloseBadge}
                            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                          >
                            <X size={8} color="#64748B" strokeWidth={2.8} />
                          </TouchableOpacity>
                        </View>
                      );
                    })()}
                  </ScrollView>

                  {stagedHasMoreRight && (
                    <TouchableOpacity
                      style={styles.mimeMoreBtn}
                      onPress={() => {
                        const nextX = stagedMetrics.sx + (stagedMetrics.cw || 200) * 0.75;
                        stagedScrollRef.current?.scrollTo({ x: nextX, animated: true });
                      }}
                      activeOpacity={0.75}
                    >
                      <MoreHorizontal size={13} color="#64748B" strokeWidth={2.4} />
                    </TouchableOpacity>
                  )}
                </View>
              )}

              {/* Google Messages Pill Composer Row */}
              <View style={styles.mobReplyPillRow}>
                <TouchableOpacity
                  style={[
                    styles.mobPlusCircleBtn,
                    attachPopoverOpen && { backgroundColor: '#DBEAFE' },
                  ]}
                  onPress={() => {
                    if (!attachPopoverOpen) Keyboard.dismiss();
                    setAttachPopoverOpen((prev) => !prev);
                  }}
                  activeOpacity={0.78}
                >
                  <Plus size={20} color="#2563EB" strokeWidth={2.3} />
                </TouchableOpacity>

                <View
                  style={[
                    styles.mobReplyInputPill,
                    replyFocused && styles.mobReplyInputPillFocused,
                    isTransferMode && { borderColor: '#10B981', backgroundColor: '#FFFFFF' },
                  ]}
                >
                  <TextInput
                    style={[
                      styles.mobReplyTextInput,
                      { height: replyText ? mobReplyInputHeight : 20 },
                    ]}
                    placeholder={
                      isTransferMode
                        ? getLabel('helpdesk.transfer_reason_placeholder')
                        : isAdmin
                          ? getLabel('helpdesk.writeAdminReply')
                          : getLabel('helpdesk.writeReply')
                    }
                    placeholderTextColor="#94A3B8"
                    value={replyText}
                    onChangeText={(text) => {
                      setReplyText(text);
                      if (isAdmin && !isTransferMode && (text.endsWith('@') || text === '@')) {
                        onTriggerWhisperAt?.();
                      }
                    }}
                    onContentSizeChange={(e) => {
                      const h = e?.nativeEvent?.contentSize?.height;
                      if (typeof h === 'number' && h > 0) {
                        setMobReplyInputHeight(Math.min(78, Math.max(20, Math.ceil(h))));
                      }
                    }}
                    onFocus={() => {
                      setAttachPopoverOpen(false);
                      setReplyFocused(true);
                    }}
                    onBlur={() => setReplyFocused(false)}
                    multiline={true}
                    textAlignVertical="center"
                  />
                </View>

                <TouchableOpacity
                  style={[
                    styles.mobSendCircleBtn,
                    replyReady && styles.mobSendCircleBtnActive,
                    isTransferMode && replyReady && { backgroundColor: '#10B981' },
                  ]}
                  onPress={isTransferMode ? onSendTransfer : onReplyTicket}
                  disabled={!replyReady || sending}
                  activeOpacity={0.8}
                >
                  {sending ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  ) : isTransferMode ? (
                    <ArrowRight size={17} color={replyReady ? '#FFFFFF' : '#94A3B8'} strokeWidth={2.3} />
                  ) : (
                    <Send size={17} color={replyReady ? '#FFFFFF' : '#94A3B8'} strokeWidth={2.2} />
                  )}
                </TouchableOpacity>
              </View>
            </View>
          </>
        )}
      </View>

      {/* ─── ADMIN SELECTION BOTTOM SHEET ─── */}
      <Modal
        visible={transferBottomSheetVisible}
        transparent={true}
        animationType="slide"
        statusBarTranslucent={true}
        onRequestClose={() => setTransferBottomSheetVisible?.(false)}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={styles.bsOverlay}
        >
          <TouchableOpacity
            style={StyleSheet.absoluteFillObject}
            activeOpacity={1}
            onPress={() => setTransferBottomSheetVisible?.(false)}
          />
          <View
            style={[
              styles.bsContainer,
              {
                maxHeight:
                  keyboardHeight > 0
                    ? Dimensions.get('window').height - keyboardHeight - 40
                    : '75%',
                paddingBottom: keyboardHeight > 0 ? 8 : Math.max(insetsBottom, 16),
                marginBottom: keyboardHeight > 0 ? keyboardHeight : 0,
              },
            ]}
          >
            <View style={styles.bsHandle} />

            <View style={styles.bsHeader}>
              <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                <ArrowRight size={18} color="#475569" style={{ marginRight: 8 }} />
                <Text style={styles.bsTitle}>{getLabel('helpdesk.hand_over_ticket_title')}</Text>
              </View>
              <TouchableOpacity
                onPress={() => setTransferBottomSheetVisible?.(false)}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                style={styles.bsCloseBtn}
              >
                <X size={18} color="#64748B" />
              </TouchableOpacity>
            </View>

            <ScrollView
              style={[
                styles.bsAdminList,
                {
                  maxHeight:
                    keyboardHeight > 0
                      ? Math.max(160, Dimensions.get('window').height - keyboardHeight - 160)
                      : 340,
                },
              ]}
              showsVerticalScrollIndicator={true}
              keyboardShouldPersistTaps="handled"
            >
              {(() => {
                const query = (transferSearchText || '').trim().toLowerCase();
                const filtered = enterpriseAdminsList.filter(
                  (a) =>
                    !query ||
                    a.alias.toLowerCase().includes(query) ||
                    a.blind_id.toLowerCase().includes(query)
                );

                if (filtered.length === 0) {
                  return (
                    <View style={styles.bsEmptyBox}>
                      <Text style={styles.bsEmptyText}>
                        {getLabel('helpdesk.no_matching_admin')}
                      </Text>
                    </View>
                  );
                }

                return filtered.map((adm, idx) => {
                  const isSelected = selectedTransferAdmin?.blind_id === adm.blind_id;
                  const selfTestSuffix = getLabel('helpdesk.self_test_suffix');
                  const isSelf =
                    adm.alias.includes(`(${selfTestSuffix})`) ||
                    adm.alias.includes(i18nService.t('helpdesk.self_test_suffix_legacy'));
                  const shortBlind = adm.blind_id ? `#${adm.blind_id.substring(0, 6)}` : '';
                  return (
                    <TouchableOpacity
                      key={`adm_${idx}_${adm.blind_id}`}
                      style={[
                        styles.bsAdminRow,
                        isSelected && styles.bsAdminRowSelected,
                        isSelf && styles.bsAdminRowSelf,
                      ]}
                      onPress={() => onSelectTransferAdmin?.(adm)}
                      activeOpacity={0.7}
                    >
                      <View style={{ flex: 1 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                          <Text
                            style={[
                              styles.bsAdminAlias,
                              isSelected && { color: '#0F172A', fontWeight: '700' },
                            ]}
                          >
                            {adm.alias}
                          </Text>
                          {isSelf && (
                            <View style={styles.bsSelfBadge}>
                              <Text style={styles.bsSelfBadgeText}>
                                {getLabel('helpdesk.test_badge')}
                              </Text>
                            </View>
                          )}
                        </View>
                        <Text style={styles.bsAdminMeta}>
                          {shortBlind} •{' '}
                          {adm.role === 'global_admin'
                            ? getLabel('provisioning.role_global_admin')
                            : getLabel('helpdesk.admin_role_short')}{' '}
                          •{' '}
                          {getLabel('helpdesk.active_tickets_count', {
                            count: adm.assigned_tickets_count || 0,
                          })}
                        </Text>
                      </View>
                      {isSelected ? (
                        <Check size={18} color="#475569" strokeWidth={2.5} />
                      ) : (
                        <ArrowRight size={16} color="#94A3B8" />
                      )}
                    </TouchableOpacity>
                  );
                });
              })()}
            </ScrollView>

            <View style={[styles.bsSearchBox, { marginTop: 8, marginBottom: 4 }]}>
              <Search size={15} color="#94A3B8" style={{ marginRight: 8 }} />
              <TextInput
                style={styles.bsSearchInput}
                placeholder={getLabel('helpdesk.search_admin_placeholder')}
                placeholderTextColor="#94A3B8"
                value={transferSearchText}
                onChangeText={setTransferSearchText}
                autoCapitalize="none"
              />
              {!!transferSearchText && (
                <TouchableOpacity onPress={() => setTransferSearchText?.('')}>
                  <X size={14} color="#94A3B8" />
                </TouchableOpacity>
              )}
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* ─── REJECT REASON MODAL ─── */}
      <Modal
        visible={rejectModalVisible}
        transparent={true}
        animationType="fade"
        statusBarTranslucent={true}
        onRequestClose={() => setRejectModalVisible?.(false)}
      >
        <View style={styles.bsOverlay}>
          <TouchableOpacity
            style={StyleSheet.absoluteFillObject}
            activeOpacity={1}
            onPress={() => setRejectModalVisible?.(false)}
          />
          <View
            style={[
              styles.rejectCardContainer,
              { marginBottom: keyboardHeight > 0 ? keyboardHeight + 20 : 40 },
            ]}
          >
            <View style={styles.rejectCardHeader}>
              <X size={18} color="#DC2626" style={{ marginRight: 6 }} />
              <Text style={styles.rejectCardTitle}>
                {getLabel('helpdesk.reject_transfer_title')}
              </Text>
            </View>
            <Text style={styles.rejectCardSub}>
              {getLabel('helpdesk.reject_transfer_subtitle')}
            </Text>
            <TextInput
              style={styles.rejectInput}
              placeholder={getLabel('helpdesk.reject_reason_placeholder')}
              placeholderTextColor="#94A3B8"
              value={rejectReason}
              onChangeText={setRejectReason}
              multiline={true}
              numberOfLines={3}
              textAlignVertical="top"
            />
            <View style={styles.rejectBtnRow}>
              <TouchableOpacity
                style={styles.rejectCancelBtn}
                onPress={() => setRejectModalVisible?.(false)}
                activeOpacity={0.7}
              >
                <Text style={styles.rejectCancelBtnText}>{getLabel('helpdesk.cancel')}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.rejectConfirmBtn}
                onPress={onConfirmReject}
                activeOpacity={0.7}
              >
                <Text style={styles.rejectConfirmBtnText}>
                  {getLabel('helpdesk.reject_and_notify_btn')}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
};

const styles = StyleSheet.create({
  screenContainer: {
    flex: 1,
    backgroundColor: '#F4F7FA',
  },
  groundLogoRow: {
    paddingHorizontal: 10,
    paddingTop: 2,
    paddingBottom: 4,
    width: '100%',
    alignItems: 'flex-start',
  },
  logoText: {
    fontSize: 52,
    fontWeight: '900',
    color: '#FFFFFF',
    letterSpacing: -1.8,
    fontFamily: 'Arial Black',
    includeFontPadding: false,
    textAlignVertical: 'center',
    textShadowColor: 'rgba(0, 0, 0, 0.18)',
    textShadowOffset: { width: 0, height: 2.5 },
    textShadowRadius: 4.5,
  },
  groundActionBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingBottom: 8,
    width: '100%',
  },
  backNavBtn: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  backNavText: {
    fontSize: 16,
    fontWeight: '700',
    color: '#0F172A',
    letterSpacing: -0.2,
  },
  groundRightActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  groundActionCircleBtn: {
    width: 34,
    height: 34,
    borderRadius: 10,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  detailModalCard: {
    flex: 1,
    marginHorizontal: 8,
    backgroundColor: '#FFFFFF',
    borderRadius: 24,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    overflow: 'hidden',
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.06,
    shadowRadius: 18,
    elevation: 4,
  },
  mobDetailTopBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#EEF2F6',
  },
  mobDetailSubjectTitle: {
    fontSize: 14,
    fontWeight: '600',
    color: '#0F172A',
  },
  mobDetailIdSub: {
    fontSize: 11,
    color: '#94A3B8',
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
  mobDetailMetaStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 7,
    backgroundColor: '#EAEFF5',
    borderBottomWidth: 1,
    borderBottomColor: '#DCE4EE',
  },
  mobDetailMetaLeft: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    marginRight: 8,
    overflow: 'hidden',
  },
  mobDetailMetaCreator: {
    fontSize: 11,
    fontWeight: '600',
    color: '#475569',
    flexShrink: 1,
  },
  mobDetailMetaDot: {
    fontSize: 11,
    color: '#94A3B8',
    fontWeight: '700',
  },
  mobDetailMetaDate: {
    fontSize: 11,
    color: '#64748B',
    flexShrink: 0,
  },
  mobDetailMetaRep: {
    fontSize: 11,
    fontWeight: '600',
    color: '#2563EB',
    flexShrink: 1,
  },
  mobDetailStatusToggleText: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#DC2626',
  },
  pillOpen: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#EFF6FF',
    borderWidth: 1,
    borderColor: '#DBEAFE',
    paddingHorizontal: 9,
    paddingVertical: 3.5,
    borderRadius: 12,
  },
  pillOpenText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#1D4ED8',
    letterSpacing: -0.1,
  },
  pillAnswered: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F0FDF4',
    borderWidth: 1,
    borderColor: '#DCFCE7',
    paddingHorizontal: 9,
    paddingVertical: 3.5,
    borderRadius: 12,
  },
  pillAnsweredText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#15803D',
    letterSpacing: -0.1,
  },
  pillClosed: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    paddingHorizontal: 9,
    paddingVertical: 3.5,
    borderRadius: 12,
  },
  pillClosedText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#64748B',
    letterSpacing: -0.1,
  },
  pillRevoked: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FEF3C7',
    borderWidth: 1,
    borderColor: '#FDE68A',
    paddingHorizontal: 9,
    paddingVertical: 3.5,
    borderRadius: 12,
  },
  pillRevokedText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#D97706',
    letterSpacing: -0.1,
  },
  rootConfidentialBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#ECFDF5',
    borderBottomWidth: 1,
    borderBottomColor: '#A7F3D0',
    paddingHorizontal: 14,
    paddingVertical: 6,
  },
  rootConfidentialBannerText: {
    flex: 1,
    fontSize: 11,
    fontWeight: '700',
    color: '#065F46',
  },
  transferInfoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 6,
    backgroundColor: '#F8FAFC',
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
  },
  transferInfoLabel: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#64748B',
    marginRight: 8,
  },
  transferAdminSelectBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderColor: '#CBD5E1',
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 9,
    paddingVertical: 3.5,
  },
  transferAdminSelectBtnText: {
    fontSize: 11.5,
    fontWeight: '600',
    color: '#334155',
    marginRight: 5,
  },
  transferBadgeFixed: {
    backgroundColor: '#FFFFFF',
    borderColor: '#E2E8F0',
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  transferBadgeFixedText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#475569',
  },
  transferCancelMiniBtn: {
    marginLeft: 8,
    padding: 4,
  },
  resolutionCheckStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 7,
    backgroundColor: '#F0FDF4',
    borderBottomWidth: 1,
    borderBottomColor: '#BBF7D0',
    gap: 8,
  },
  resolutionCheckText: {
    flex: 1,
    fontSize: 11.5,
    fontWeight: '700',
    color: '#065F46',
  },
  resolutionAskBtn: {
    paddingHorizontal: 9,
    paddingVertical: 4.5,
    borderRadius: 8,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#CBD5E1',
  },
  resolutionAskBtnText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#475569',
  },
  resolutionConfirmBtn: {
    paddingHorizontal: 10,
    paddingVertical: 4.5,
    borderRadius: 8,
    backgroundColor: '#10B981',
  },
  resolutionConfirmBtnText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  mobMessagesScroll: {
    flex: 1,
    backgroundColor: '#FAFBFD',
  },
  mobMessagesScrollContent: {
    paddingHorizontal: 12,
    paddingTop: 12,
    paddingBottom: 14,
  },
  m3MsgOuterMine: {
    alignItems: 'flex-end',
    marginBottom: 12,
  },
  m3MsgOuterOther: {
    alignItems: 'flex-start',
    marginBottom: 12,
  },
  m3MsgMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 4,
    marginBottom: 3,
  },
  m3MsgSenderText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#475569',
  },
  m3MsgTimeText: {
    fontSize: 10.5,
    color: '#94A3B8',
  },
  m3BubbleBase: {
    maxWidth: '86%',
    paddingVertical: 10,
    paddingHorizontal: 13,
  },
  m3BubbleMine: {
    backgroundColor: '#EAF2FA',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 6,
    borderBottomLeftRadius: 20,
    borderBottomRightRadius: 20,
  },
  m3BubbleOther: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: 'rgba(226, 232, 240, 0.95)',
    borderTopLeftRadius: 6,
    borderTopRightRadius: 20,
    borderBottomLeftRadius: 20,
    borderBottomRightRadius: 20,
  },
  m3BubbleEditing: {
    borderWidth: 1.5,
    borderColor: '#2563EB',
    backgroundColor: '#DCEBFC',
  },
  m3BubbleBodyText: {
    fontSize: 13.5,
    lineHeight: 19,
    color: '#0F172A',
  },
  whisperBadgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F5F3FF',
    borderColor: '#DDD6FE',
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
    marginBottom: 4,
    alignSelf: 'flex-start',
  },
  whisperBadgeText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#7C3AED',
  },
  customFieldsBubbleCard: {
    marginTop: 8,
    borderRadius: 10,
    padding: 9,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  customFieldsBubbleHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 5,
  },
  customFieldsBubbleTitle: {
    fontSize: 10.5,
    fontWeight: '700',
    color: '#334155',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  customFieldsBubbleLine: {
    fontSize: 12,
    lineHeight: 17,
    color: '#1E293B',
    fontWeight: '500',
  },
  mimeStripRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    width: '100%',
    marginTop: 5,
  },
  mimeStripContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: MIME_CHIP_GAP,
    paddingTop: 6,
    paddingRight: 5,
    paddingBottom: 2,
    paddingLeft: 0,
  },
  mimeChip: {
    position: 'relative',
    height: 32,
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 6,
    gap: 4,
    flexShrink: 0,
  },
  mimeChipName: {
    fontSize: 10.5,
    fontWeight: '500',
    color: '#1E293B',
    flex: 1,
    minWidth: 0,
  },
  mimeChipCloseBadge: {
    position: 'absolute',
    top: -5,
    right: -4,
    width: 14,
    height: 14,
    borderRadius: 7,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.08,
    shadowRadius: 2,
    elevation: 2,
  },
  mimeMoreBtn: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
    marginTop: 4,
  },
  mobAttachGridTray: {
    flexDirection: 'row',
    gap: 7,
    paddingHorizontal: 10,
    paddingVertical: 9,
    backgroundColor: '#FFFFFF',
    borderTopWidth: 1,
    borderTopColor: '#EEF2F6',
  },
  mobAttachGridTile: {
    flex: 1,
    borderRadius: 14,
    paddingVertical: 10,
    paddingHorizontal: 4,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  mobAttachGridTileText: {
    fontSize: 10.5,
    fontWeight: '600',
  },
  mobReplyDockBar: {
    paddingHorizontal: 10,
    paddingTop: 7,
    paddingBottom: 9,
    backgroundColor: '#FFFFFF',
    borderTopWidth: 1,
    borderTopColor: '#EEF2F6',
  },
  editIndicatorBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBottom: 6,
    marginBottom: 6,
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  editIndicatorText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#2563EB',
  },
  editCancelBtn: {
    padding: 4,
  },
  transferRecipientActionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBottom: 7,
    marginBottom: 6,
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
    gap: 8,
  },
  transferActionBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 7,
    borderRadius: 10,
  },
  transferRejectBtn: {
    backgroundColor: '#FEF2F2',
    borderColor: '#FECACA',
    borderWidth: 1,
  },
  transferRejectBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#DC2626',
  },
  transferAcceptBtn: {
    backgroundColor: '#10B981',
  },
  transferAcceptBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  stagedRowContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 7,
    gap: 5,
  },
  stagedScrollContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingRight: 2,
  },
  stagedCompactPill: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 27,
    borderRadius: 999,
    backgroundColor: '#F1F5F9',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  stagedCompactPillText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#334155',
  },
  stagedRemoveHit: {
    marginLeft: 4,
    padding: 1,
  },
  mobReplyPillRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 7,
  },
  mobPlusCircleBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: '#EAF2FA',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  mobReplyInputPill: {
    flex: 1,
    minHeight: 38,
    maxHeight: 96,
    borderRadius: 20,
    backgroundColor: '#F1F5F9',
    borderWidth: 1.5,
    borderColor: 'transparent',
    paddingHorizontal: 13,
    paddingVertical: 7,
    justifyContent: 'center',
  },
  mobReplyInputPillFocused: {
    backgroundColor: '#FFFFFF',
    borderColor: '#2563EB',
  },
  mobReplyTextInput: {
    fontSize: 13.5,
    lineHeight: 19,
    color: '#0F172A',
    paddingVertical: 0,
    paddingHorizontal: 0,
  },
  mobSendCircleBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: '#E2E8F0',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  mobSendCircleBtnActive: {
    backgroundColor: '#2563EB',
  },
  revokedReadonlyDock: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FEF3C7',
    borderTopWidth: 1,
    borderTopColor: '#F59E0B',
    paddingVertical: 12,
    paddingHorizontal: 14,
  },
  revokedReadonlyText: {
    flex: 1,
    fontSize: 12,
    color: '#92400E',
    fontWeight: '700',
    lineHeight: 17,
  },
  bsOverlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.45)',
    justifyContent: 'flex-end',
  },
  bsContainer: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingHorizontal: 16,
    paddingTop: 8,
  },
  bsHandle: {
    width: 36,
    height: 4,
    backgroundColor: '#E2E8F0',
    borderRadius: 2,
    alignSelf: 'center',
    marginBottom: 10,
  },
  bsHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  bsTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: '#0F172A',
  },
  bsCloseBtn: {
    padding: 4,
  },
  bsSearchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F8FAFC',
    borderColor: '#E2E8F0',
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    height: 38,
    marginBottom: 10,
  },
  bsSearchInput: {
    flex: 1,
    fontSize: 13,
    color: '#0F172A',
    paddingVertical: 0,
  },
  bsAdminList: {
    maxHeight: 280,
  },
  bsAdminRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 10,
    paddingHorizontal: 10,
    borderRadius: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#F8FAFC',
  },
  bsAdminRowSelected: {
    backgroundColor: '#F0FDF4',
  },
  bsAdminRowSelf: {
    backgroundColor: '#F8FAFC',
  },
  bsAdminAlias: {
    fontSize: 14,
    fontWeight: '700',
    color: '#0F172A',
  },
  bsAdminMeta: {
    fontSize: 11,
    color: '#64748B',
    marginTop: 2,
  },
  bsSelfBadge: {
    backgroundColor: '#E0E7FF',
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 4,
    marginLeft: 6,
  },
  bsSelfBadgeText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#4338CA',
  },
  bsEmptyBox: {
    paddingVertical: 24,
    alignItems: 'center',
  },
  bsEmptyText: {
    fontSize: 13,
    color: '#94A3B8',
  },
  rejectCardContainer: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    marginHorizontal: 20,
    padding: 16,
  },
  rejectCardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 6,
  },
  rejectCardTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: '#0F172A',
  },
  rejectCardSub: {
    fontSize: 12,
    color: '#64748B',
    marginBottom: 10,
  },
  rejectInput: {
    backgroundColor: '#F8FAFC',
    borderColor: '#E2E8F0',
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
    fontSize: 13,
    color: '#0F172A',
    minHeight: 70,
    marginBottom: 12,
  },
  rejectBtnRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 8,
  },
  rejectCancelBtn: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: '#F1F5F9',
  },
  rejectCancelBtnText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#475569',
  },
  rejectConfirmBtn: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: '#DC2626',
  },
  rejectConfirmBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#FFFFFF',
  },
});
