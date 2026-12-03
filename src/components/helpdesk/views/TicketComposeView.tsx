import React from 'react';
import {
  StyleSheet,
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  TextInput,
  Platform,
  StatusBar,
  ActivityIndicator,
  Modal,
} from 'react-native';
import {
  ChevronDown,
  ChevronUp,
  Camera,
  Paperclip,
  FileText,
  FileSpreadsheet,
  FileImage,
  FileAudio,
  FileVideo,
  Presentation,
  FileArchive,
  File as FileIcon,
  Send,
  X,
  Search,
  Tag,
  Package,
  HelpCircle,
  ShieldCheck,
  Activity,
  MoreVertical,
  MoreHorizontal,
  Cpu,
  Image as ImageIcon,
  UserCheck,
  ScanLine,
} from 'lucide-react-native';
import { piiSanitizer } from '../../../services/piiSanitizer';
import { useTranslation } from '../../../services/i18nService';
import { HelpDeskCategory } from '../../../services/helpDeskService';
import { AttachedFile, CustomFieldDef, CatalogItem } from '../types';
import { getFileCategory, FileCategory } from '../utils/fileMimeUtils';
import { TenantLogo } from '../../TenantLogo';

interface TicketComposeViewProps {
  safeTop: number;
  insetsBottom?: number;
  keyboardHeight: number;
  composeScrollRef: React.RefObject<ScrollView | null>;
  composeSubject: string;
  setComposeSubject: (s: string) => void;
  composeMessage: string;
  setComposeMessage: (m: string) => void;
  composeCategory: string;
  setComposeCategory: (c: string) => void;
  availableCategories: HelpDeskCategory[];
  attachedFile: AttachedFile | null;
  setAttachedFile: (f: AttachedFile | null) => void;
  attachedFiles?: AttachedFile[];
  onRemoveAttachedFile?: (index: number) => void;
  isSendActive: boolean;
  isHelpCommand?: boolean;
  sending: boolean;
  language: string;
  getLabel: (
    key: string,
    trOrParams?: string | Record<string, string | number>,
    en?: string,
    maybeParams?: Record<string, string | number>
  ) => string;
  onBack: () => void;
  onPickCamera: () => void;
  onPickGallery: () => void;
  onPickDocument: () => void;
  onCreateTicket: () => void;
  customFields?: CustomFieldDef[];
  customFieldValues?: Record<string, string>;
  setCustomFieldValues?: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  catalog?: CatalogItem[];
  supportTicketTarget?: 'none' | 'thewhite' | 'global_admin';
  isAdmin?: boolean;
  isFounder?: boolean;
  enterpriseName?: string | null;
  isCreatingDiscussion?: boolean;
  attachDiagnostics?: boolean;
  setAttachDiagnostics?: (v: boolean) => void;
  tenantLogoUri?: string | null;
  pendingApprovalsCount?: number;
  onOpenApprovals?: () => void;
  onOpenScanner?: () => void;
  onOpenMainMenu?: () => void;
}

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

export const TicketComposeView: React.FC<TicketComposeViewProps> = ({
  safeTop,
  insetsBottom = 0,
  keyboardHeight,
  composeScrollRef,
  composeSubject,
  setComposeSubject,
  composeMessage,
  setComposeMessage,
  composeCategory,
  setComposeCategory,
  availableCategories,
  attachedFile,
  setAttachedFile,
  attachedFiles = [],
  onRemoveAttachedFile,
  isSendActive,
  isHelpCommand = false,
  sending,
  language,
  getLabel,
  onBack,
  onPickCamera,
  onPickGallery,
  onPickDocument,
  onCreateTicket,
  customFields = [],
  customFieldValues = {},
  setCustomFieldValues,
  catalog = [],
  supportTicketTarget = 'none',
  isAdmin = false,
  isCreatingDiscussion = false,
  attachDiagnostics = false,
  setAttachDiagnostics,
  tenantLogoUri = null,
  pendingApprovalsCount = 0,
  onOpenApprovals,
  onOpenScanner,
  onOpenMainMenu,
}) => {
  const { t } = useTranslation();
  const [activeFieldKey, setActiveFieldKey] = React.useState<string | null>(null);
  const [isCustomFieldsExpanded, setIsCustomFieldsExpanded] = React.useState<boolean>(false);
  const [isDiagConsentModalVisible, setIsDiagConsentModalVisible] = React.useState<boolean>(false);
  const [subjectFocused, setSubjectFocused] = React.useState<boolean>(false);
  const [messageFocused, setMessageFocused] = React.useState<boolean>(false);
  const stagedScrollRef = React.useRef<ScrollView | null>(null);
  const [stagedMetrics, setStagedMetrics] = React.useState({ cw: 0, sw: 0, sx: 0 });

  const hasPiiDetected = React.useMemo(() => {
    return piiSanitizer.hasPii(composeSubject) || piiSanitizer.hasPii(composeMessage);
  }, [composeSubject, composeMessage]);

  const effectiveAttachedFiles = React.useMemo(
    () => (attachedFiles.length > 0 ? attachedFiles : attachedFile ? [attachedFile] : []),
    [attachedFiles, attachedFile]
  );

  // M3 MIME Tinted 4-chip horizontal strip sizing
  const stagedChipW = mimeChipWidth(stagedMetrics.cw);
  const hasMoreRight =
    stagedMetrics.sw > stagedMetrics.cw + 4 &&
    stagedMetrics.sx + stagedMetrics.cw < stagedMetrics.sw - 4;

  const getCatalogValue = (item: CatalogItem, field: CustomFieldDef): string | undefined => {
    if (item[field.key] !== undefined) return String(item[field.key]);
    if (item[field.label] !== undefined) return String(item[field.label]);
    const normKey = field.key.toLowerCase().replace(/[^a-z0-9]/g, '');
    const normLabel = field.label.toLowerCase().replace(/[^a-z0-9]/g, '');
    for (const [k, v] of Object.entries(item)) {
      const normK = k.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (normK === normKey || normK === normLabel) return String(v);
    }
    return undefined;
  };

  const getItemSubtitle = (item: CatalogItem, currentFieldKey: string): string => {
    const parts: string[] = [];
    for (const [k, v] of Object.entries(item)) {
      if (k.toLowerCase() === currentFieldKey.toLowerCase()) continue;
      if (v && String(v).trim()) {
        parts.push(`${k}: ${v}`);
      }
    }
    return parts.slice(0, 3).join(' • ');
  };

  const getCatalogSuggestions = (field: CustomFieldDef, query: string): CatalogItem[] => {
    if (!catalog || catalog.length === 0 || !query || query.trim().length < 2) return [];
    const q = query.toLowerCase().trim();
    return catalog
      .filter((item) => {
        const val = getCatalogValue(item, field);
        if (val && val.toLowerCase().includes(q)) return true;
        for (const v of Object.values(item)) {
          if (typeof v === 'string' && v.toLowerCase().includes(q)) return true;
        }
        return false;
      })
      .slice(0, 5);
  };

  const handleSelectCatalogItem = (selectedItem: CatalogItem, currentField: CustomFieldDef) => {
    if (!setCustomFieldValues) return;
    setCustomFieldValues((prev) => {
      const updated = { ...(prev || {}) };
      const currentVal = getCatalogValue(selectedItem, currentField);
      if (currentVal) {
        updated[currentField.key] = currentVal;
      }
      customFields.forEach((f) => {
        const matchVal = getCatalogValue(selectedItem, f);
        if (matchVal) {
          updated[f.key] = matchVal;
        }
      });
      return updated;
    });
    setActiveFieldKey(null);
  };

  const activeAccentColor = isCreatingDiscussion ? '#EA6A15' : '#2563EB';

  const modalTitleText =
    supportTicketTarget === 'thewhite'
      ? getLabel('helpdesk.cat_thewhite_support')
      : isCreatingDiscussion
        ? getLabel('helpdesk.start_new_discussion_header')
        : getLabel('helpdesk.create_new_ticket_btn');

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

      {/* 2. RIGHT-ALIGNED GROUND ACTION BUTTONS ABOVE MODAL */}
      <View style={styles.groundActionsRow}>
        {isAdmin && pendingApprovalsCount > 0 && onOpenApprovals && (
          <TouchableOpacity
            style={[styles.groundRoundBtn, { backgroundColor: '#FEF3C7', borderColor: '#FDE68A' }]}
            onPress={onOpenApprovals}
            activeOpacity={0.7}
            hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
          >
            <UserCheck size={15} color="#D97706" strokeWidth={2.1} />
            <View style={styles.pendingBadgeCircle}>
              <Text style={styles.pendingBadgeCircleText}>{pendingApprovalsCount}</Text>
            </View>
          </TouchableOpacity>
        )}

        {onOpenScanner && (
          <TouchableOpacity
            style={styles.groundRoundBtn}
            onPress={onOpenScanner}
            activeOpacity={0.7}
            hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
          >
            <ScanLine size={15} color="#475569" strokeWidth={2.1} />
          </TouchableOpacity>
        )}

        {onOpenMainMenu && (
          <TouchableOpacity
            style={[
              styles.groundRoundBtn,
              {
                backgroundColor: isAdmin ? '#EFF6FF' : '#F8FAFC',
                borderColor: isAdmin ? '#BFDBFE' : '#E2E8F0',
              },
            ]}
            onPress={onOpenMainMenu}
            activeOpacity={0.7}
            hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
          >
            <MoreVertical size={15} color={isAdmin ? '#2563EB' : '#475569'} strokeWidth={2.2} />
          </TouchableOpacity>
        )}
      </View>

      {/* 3. SUBTLE DIM CONTAINER + KEYBOARD-AWARE WHITEPDF MODAL CARD */}
      <View
        style={[
          styles.modalBackdropShell,
          {
            marginBottom: keyboardHeight > 0 ? keyboardHeight + 6 : Math.max(insetsBottom, 10),
          },
        ]}
      >
        <TouchableOpacity style={StyleSheet.absoluteFill} activeOpacity={1} onPress={onBack} />

        <View style={styles.newTicketModalCard}>
          {/* Modal Header */}
          <View style={styles.newTicketModalHeader}>
            <Text style={styles.newTicketModalTitle} numberOfLines={1}>
              {modalTitleText}
            </Text>
            <TouchableOpacity
              style={styles.newTicketModalCloseBtn}
              onPress={onBack}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              activeOpacity={0.75}
            >
              <X size={16} color="#475569" strokeWidth={2.2} />
            </TouchableOpacity>
          </View>

          {/* Scrollable Form Body */}
          <ScrollView
            ref={composeScrollRef}
            style={styles.newTicketModalScroll}
            contentContainerStyle={styles.newTicketModalScrollContent}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
          >
            {/* Category Pills (Hidden in Discussion Mode) */}
            {!isCreatingDiscussion && availableCategories && availableCategories.length > 0 && (
              <View style={styles.newTicketSectionBlock}>
                <Text style={styles.newTicketSectionLabel}>{getLabel('helpdesk.category')}</Text>
                <ScrollView
                  horizontal={true}
                  showsHorizontalScrollIndicator={false}
                  keyboardShouldPersistTaps="handled"
                  contentContainerStyle={styles.newTicketCatsScrollRow}
                >
                  {availableCategories.map((cat) => {
                    const isSelected = composeCategory === cat.id;
                    const i18nCat = t(`helpdesk.cat_${cat.id}`);
                    const catLabel =
                      i18nCat !== `helpdesk.cat_${cat.id}`
                        ? i18nCat
                        : language === 'tr'
                          ? cat.labelTr
                          : cat.labelEn || cat.labelTr;
                    return (
                      <TouchableOpacity
                        key={`cmp_cat_${cat.id}`}
                        style={[
                          styles.newTicketCatPill,
                          isSelected && styles.newTicketCatPillActive,
                        ]}
                        onPress={() => setComposeCategory(cat.id)}
                        activeOpacity={0.78}
                      >
                        <Text
                          style={[
                            styles.newTicketCatPillText,
                            isSelected && styles.newTicketCatPillTextActive,
                          ]}
                        >
                          {catLabel}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </ScrollView>
              </View>
            )}

            {/* Subject Box */}
            <View style={styles.newTicketSectionBlock}>
              <Text style={styles.newTicketSectionLabel}>{getLabel('helpdesk.subject')}</Text>
              <View
                style={[
                  styles.newTicketSubjectBox,
                  subjectFocused && { borderColor: activeAccentColor },
                ]}
              >
                <TextInput
                  style={styles.newTicketSubjectInput}
                  placeholder={
                    supportTicketTarget === 'thewhite'
                      ? getLabel('helpdesk.theWhiteSubjectPlaceholder')
                      : supportTicketTarget === 'global_admin'
                        ? getLabel('helpdesk.globalAdminSubjectPlaceholder')
                        : getLabel('helpdesk.subjectPlaceholder')
                  }
                  placeholderTextColor="#94A3B8"
                  value={composeSubject}
                  onChangeText={setComposeSubject}
                  onFocus={() => setSubjectFocused(true)}
                  onBlur={() => setSubjectFocused(false)}
                />
              </View>
            </View>

            {/* Collapsible Enterprise Custom Fields & Catalog Autocomplete */}
            {!isCreatingDiscussion && customFields && customFields.length > 0 && (
              <View style={styles.customFieldsSection}>
                <TouchableOpacity
                  style={[
                    styles.customFieldsHeaderRow,
                    { justifyContent: 'space-between', marginBottom: isCustomFieldsExpanded ? 8 : 0 },
                  ]}
                  onPress={() => setIsCustomFieldsExpanded((prev) => !prev)}
                  activeOpacity={0.7}
                >
                  <View style={{ flexDirection: 'row', alignItems: 'center', flex: 1 }}>
                    <Tag size={12} color="#2563EB" style={{ marginRight: 5 }} />
                    <Text style={styles.customFieldsSectionTitle}>
                      {getLabel('helpdesk.customFieldsTitle')}
                    </Text>
                  </View>
                  {isCustomFieldsExpanded ? (
                    <ChevronUp size={15} color="#64748B" strokeWidth={2.3} />
                  ) : (
                    <ChevronDown size={15} color="#64748B" strokeWidth={2.3} />
                  )}
                </TouchableOpacity>

                {isCustomFieldsExpanded && (
                  <View style={{ marginTop: 4 }}>
                    {customFields.map((field) => {
                      const currentValue = customFieldValues?.[field.key] || '';
                      const suggestions =
                        activeFieldKey === field.key ? getCatalogSuggestions(field, currentValue) : [];
                      const hasSuggestions = suggestions.length > 0;

                      return (
                        <View key={field.key} style={styles.customFieldItem}>
                          <View style={styles.customFieldLabelRow}>
                            <Text style={styles.customFieldLabelText}>
                              {field.label}
                              {field.required && <Text style={{ color: '#EF4444' }}> *</Text>}
                            </Text>
                            {catalog && catalog.length > 0 && (
                              <View style={styles.catalogSearchBadge}>
                                <Search size={10} color="#2563EB" style={{ marginRight: 3 }} />
                                <Text style={styles.catalogSearchBadgeText}>
                                  {getLabel('helpdesk.search_from_catalog')}
                                </Text>
                              </View>
                            )}
                          </View>

                          <View style={styles.customFieldInputWrap}>
                            <TextInput
                              style={styles.customFieldInput}
                              placeholder={
                                catalog && catalog.length > 0
                                  ? getLabel('helpdesk.search_or_type_field', { label: field.label })
                                  : getLabel('helpdesk.enter_field', { label: field.label })
                              }
                              placeholderTextColor="#94A3B8"
                              value={currentValue}
                              onChangeText={(text) => {
                                setCustomFieldValues?.((prev) => ({
                                  ...(prev || {}),
                                  [field.key]: text,
                                }));
                                setActiveFieldKey(field.key);
                              }}
                              onFocus={() => setActiveFieldKey(field.key)}
                            />
                            {currentValue.length > 0 && (
                              <TouchableOpacity
                                style={styles.customFieldClearBtn}
                                onPress={() => {
                                  setCustomFieldValues?.((prev) => ({
                                    ...(prev || {}),
                                    [field.key]: '',
                                  }));
                                  setActiveFieldKey(null);
                                }}
                                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                              >
                                <X size={13} color="#94A3B8" />
                              </TouchableOpacity>
                            )}
                          </View>

                          {hasSuggestions && (
                            <View style={styles.suggestionsDropdown}>
                              <View style={styles.suggestionsHeader}>
                                <Text style={styles.suggestionsHeaderText}>
                                  {getLabel('helpdesk.catalog_matches_count', { count: suggestions.length })}
                                </Text>
                                <TouchableOpacity onPress={() => setActiveFieldKey(null)}>
                                  <X size={13} color="#94A3B8" />
                                </TouchableOpacity>
                              </View>
                              {suggestions.map((item, idx) => {
                                const mainVal =
                                  getCatalogValue(item, field) || Object.values(item)[0] || '';
                                const subText = getItemSubtitle(item, field.key);
                                return (
                                  <TouchableOpacity
                                    key={`sug_${idx}`}
                                    style={styles.suggestionRow}
                                    onPress={() => handleSelectCatalogItem(item, field)}
                                    activeOpacity={0.7}
                                  >
                                    <Package size={13} color="#2563EB" style={{ marginRight: 8, marginTop: 2 }} />
                                    <View style={{ flex: 1 }}>
                                      <Text style={styles.suggestionMainText}>{mainVal}</Text>
                                      {subText ? (
                                        <Text style={styles.suggestionSubText} numberOfLines={1}>
                                          {subText}
                                        </Text>
                                      ) : null}
                                    </View>
                                  </TouchableOpacity>
                                );
                              })}
                            </View>
                          )}
                        </View>
                      );
                    })}
                  </View>
                )}
              </View>
            )}

            {/* Message Multiline Box */}
            <View style={styles.newTicketSectionBlock}>
              <Text style={styles.newTicketSectionLabel}>{getLabel('helpdesk.message')}</Text>
              <View
                style={[
                  styles.newTicketMessageBox,
                  messageFocused && { borderColor: activeAccentColor },
                ]}
              >
                <TextInput
                  style={styles.newTicketMessageInput}
                  placeholder={
                    supportTicketTarget === 'thewhite'
                      ? getLabel('helpdesk.theWhiteMessagePlaceholder')
                      : supportTicketTarget === 'global_admin'
                        ? getLabel('helpdesk.globalAdminMessagePlaceholder')
                        : getLabel('helpdesk.messagePlaceholder')
                  }
                  placeholderTextColor="#94A3B8"
                  value={composeMessage}
                  onChangeText={setComposeMessage}
                  multiline={true}
                  scrollEnabled={true}
                  textAlignVertical="top"
                  onFocus={() => {
                    setMessageFocused(true);
                    setTimeout(() => {
                      composeScrollRef.current?.scrollTo({ y: 90, animated: true });
                    }, 90);
                  }}
                  onBlur={() => setMessageFocused(false)}
                />
              </View>

              {isHelpCommand && (
                <View style={styles.helpCommandCard}>
                  <View style={styles.helpCommandCardHeader}>
                    <HelpCircle size={13} color="#3B82F6" strokeWidth={2.2} style={{ marginRight: 5 }} />
                    <Text style={styles.helpCommandCardTitle}>
                      {getLabel('helpdesk.discussion_routing_commands_title')}
                    </Text>
                  </View>
                  {[
                    { cmd: '/help', desc: getLabel('helpdesk.cmd_help_desc') },
                    { cmd: getLabel('helpdesk.cmd_admin_syntax'), desc: getLabel('helpdesk.cmd_admin_desc') },
                    { cmd: getLabel('helpdesk.cmd_tenant_syntax'), desc: getLabel('helpdesk.cmd_tenant_desc') },
                    { cmd: getLabel('helpdesk.cmd_alias_syntax'), desc: getLabel('helpdesk.cmd_alias_desc') },
                    { cmd: getLabel('helpdesk.cmd_default_syntax'), desc: getLabel('helpdesk.cmd_default_desc') },
                  ].map((item, idx) => (
                    <View key={idx} style={styles.helpCommandRow}>
                      <Text style={styles.helpCommandCode}>{item.cmd}</Text>
                      <Text style={styles.helpCommandDesc}>{item.desc}</Text>
                    </View>
                  ))}
                </View>
              )}
            </View>

            {/* Staged Attachments Row (2-3 visible side-by-side simultaneously, NO "Ek" label) + Round Icon Buttons */}
            <View style={{ marginBottom: 14 }}>
              {effectiveAttachedFiles.length > 0 && (
                <View style={styles.stagedRowWrapper}>
                  <ScrollView
                    ref={stagedScrollRef}
                    horizontal={true}
                    showsHorizontalScrollIndicator={false}
                    keyboardShouldPersistTaps="handled"
                    contentContainerStyle={styles.m3StagedRowContent}
                    style={{ flex: 1 }}
                    scrollEventThrottle={16}
                    onLayout={(e) => {
                      const w = e.nativeEvent.layout.width || 0;
                      if (w > 0) setStagedMetrics((p) => (p.cw === w ? p : { ...p, cw: w }));
                    }}
                    onContentSizeChange={(w) => {
                      if (w > 0) setStagedMetrics((p) => (p.sw === w ? p : { ...p, sw: w }));
                    }}
                    onScroll={(e) => {
                      const sx = e.nativeEvent.contentOffset.x || 0;
                      const cw = e.nativeEvent.layoutMeasurement.width || stagedMetrics.cw;
                      const sw = e.nativeEvent.contentSize.width || stagedMetrics.sw;
                      setStagedMetrics({ cw, sw, sx });
                    }}
                  >
                    {effectiveAttachedFiles.map((file, fIdx) => {
                      const fileCat = getFileCategory(file.name, file.mimeType, file.data, (file as any).type);
                      const tint = getMimeTint(fileCat);
                      const TintIcon = tint.Icon;
                      return (
                        <View
                          key={`compose_att_${fIdx}`}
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
                          <Text
                            style={styles.mimeChipName}
                            numberOfLines={1}
                            ellipsizeMode="tail"
                          >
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
                            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                            style={styles.mimeChipCloseBadge}
                          >
                            <X size={8} color="#64748B" strokeWidth={2.8} />
                          </TouchableOpacity>
                        </View>
                      );
                    })}
                  </ScrollView>
                  {hasMoreRight && (
                    <TouchableOpacity
                      style={styles.stagedMoreIndicator}
                      onPress={() =>
                        stagedScrollRef.current?.scrollTo({
                          x: stagedMetrics.sx + Math.max(80, Math.round(stagedMetrics.cw * 0.75)),
                          animated: true,
                        })
                      }
                      activeOpacity={0.7}
                    >
                      <MoreHorizontal size={13} color="#64748B" strokeWidth={2.4} />
                    </TouchableOpacity>
                  )}
                </View>
              )}

              <View style={styles.newTicketAttachRow}>
                <TouchableOpacity
                  style={styles.newTicketAttachCircleBtn}
                  onPress={onPickCamera}
                  activeOpacity={0.75}
                >
                  <Camera size={16} color="#64748B" strokeWidth={1.8} />
                </TouchableOpacity>

                <TouchableOpacity
                  style={styles.newTicketAttachCircleBtn}
                  onPress={onPickGallery}
                  activeOpacity={0.75}
                >
                  <Paperclip size={16} color="#64748B" strokeWidth={1.8} />
                </TouchableOpacity>

                <TouchableOpacity
                  style={styles.newTicketAttachCircleBtn}
                  onPress={onPickDocument}
                  activeOpacity={0.75}
                >
                  <FileText size={16} color="#64748B" strokeWidth={1.8} />
                </TouchableOpacity>

                <TouchableOpacity
                  style={[
                    styles.newTicketAttachCircleBtn,
                    attachDiagnostics && styles.attachCircleBtnActiveDiag,
                  ]}
                  onPress={() => setIsDiagConsentModalVisible(true)}
                  activeOpacity={0.75}
                >
                  <Cpu size={16} color={attachDiagnostics ? '#15803D' : '#64748B'} strokeWidth={1.8} />
                  {attachDiagnostics && <View style={styles.attachActiveDot} />}
                </TouchableOpacity>
              </View>
            </View>

            {attachDiagnostics && (
              <View style={styles.diagNoticeBox}>
                <Activity size={13} color="#15803D" style={{ marginRight: 6 }} />
                <Text style={styles.diagNoticeText}>{getLabel('helpdesk.diag_encrypted_notice')}</Text>
              </View>
            )}

            {hasPiiDetected && (
              <View style={styles.piiShieldBadge}>
                <ShieldCheck size={14} color="#059669" strokeWidth={2.5} style={{ marginRight: 6 }} />
                <Text style={styles.piiShieldText}>{getLabel('helpdesk.pii_protected_notice')}</Text>
              </View>
            )}

            {/* Submit Button (#2563EB Blue for Ticket, #EA6A15 Orange for Discussion) */}
            <TouchableOpacity
              style={[
                styles.newTicketSubmitBtn,
                isSendActive &&
                  !sending &&
                  (isCreatingDiscussion
                    ? styles.newTicketSubmitBtnDiscussionActive
                    : styles.newTicketSubmitBtnActive),
              ]}
              onPress={onCreateTicket}
              disabled={!isSendActive || sending}
              activeOpacity={0.84}
            >
              {sending ? (
                <ActivityIndicator size="small" color="#FFFFFF" />
              ) : (
                <>
                  <Send
                    size={15}
                    color={isSendActive ? '#FFFFFF' : '#94A3B8'}
                    strokeWidth={2.2}
                  />
                  <Text
                    style={[
                      styles.newTicketSubmitBtnText,
                      isSendActive && styles.newTicketSubmitBtnTextActive,
                    ]}
                  >
                    {isCreatingDiscussion
                      ? getLabel('helpdesk.start_new_discussion_header')
                      : getLabel('helpdesk.send')}
                  </Text>
                </>
              )}
            </TouchableOpacity>
          </ScrollView>
        </View>
      </View>

      {/* SİSTEM TANISI BİLGİLENDİRME VE ONAY MODALI */}
      <Modal
        visible={isDiagConsentModalVisible}
        transparent={true}
        animationType="fade"
        statusBarTranslucent={true}
        onRequestClose={() => setIsDiagConsentModalVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <TouchableOpacity
            style={StyleSheet.absoluteFill}
            activeOpacity={1}
            onPress={() => setIsDiagConsentModalVisible(false)}
          />
          <View style={styles.modalContent}>
            <View style={styles.modalHeaderRow}>
              <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                <View style={[styles.modalOptionIconBox, { backgroundColor: 'rgba(37, 99, 235, 0.1)', marginRight: 10 }]}>
                  <Cpu size={20} color="#2563EB" />
                </View>
                <View>
                  <Text style={styles.modalTitle}>{getLabel('helpdesk.system_diag_title')}</Text>
                  <Text style={styles.modalSubtitle}>{getLabel('helpdesk.system_diag_subtitle')}</Text>
                </View>
              </View>
              <TouchableOpacity
                onPress={() => setIsDiagConsentModalVisible(false)}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <X size={18} color="#94A3B8" />
              </TouchableOpacity>
            </View>

            <View style={styles.diagConsentInfoBox}>
              <Text style={styles.diagConsentText}>{getLabel('helpdesk.system_diag_info_text')}</Text>
              <View style={{ marginTop: 8, gap: 4 }}>
                <Text style={styles.diagConsentBullet}>{getLabel('helpdesk.system_diag_bullet_zero_pii')}</Text>
                <Text style={styles.diagConsentBullet}>{getLabel('helpdesk.system_diag_bullet_e2ee')}</Text>
              </View>
            </View>

            <View style={[styles.diagStatusBanner, attachDiagnostics ? styles.diagStatusBannerActive : styles.diagStatusBannerInactive]}>
              <Text style={[styles.diagStatusBannerText, attachDiagnostics ? styles.diagStatusBannerTextActive : styles.diagStatusBannerTextInactive]}>
                {attachDiagnostics
                  ? getLabel('helpdesk.system_diag_status_attached')
                  : getLabel('helpdesk.system_diag_status_not_attached')}
              </Text>
            </View>

            <TouchableOpacity
              style={[styles.modalPrimaryBtn, attachDiagnostics && { backgroundColor: '#DC2626' }]}
              onPress={() => {
                if (setAttachDiagnostics) {
                  setAttachDiagnostics(!attachDiagnostics);
                }
                setIsDiagConsentModalVisible(false);
              }}
              activeOpacity={0.8}
            >
              <Text style={styles.modalPrimaryBtnText}>
                {attachDiagnostics
                  ? getLabel('helpdesk.remove_system_diag')
                  : getLabel('helpdesk.confirm_and_add')}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.modalCancelBtn}
              onPress={() => setIsDiagConsentModalVisible(false)}
              activeOpacity={0.7}
            >
              <Text style={styles.modalCancelBtnText}>{getLabel('helpdesk.cancel')}</Text>
            </TouchableOpacity>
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
    paddingHorizontal: 12,
    paddingTop: 2,
    paddingBottom: 4,
    alignItems: 'flex-start',
    flexShrink: 0,
  },
  logoText: {
    fontSize: 52,
    fontWeight: '900',
    color: '#FFFFFF',
    letterSpacing: -1.8,
    fontFamily: Platform.OS === 'android' ? 'sans-serif-black' : 'Arial Black',
    includeFontPadding: false,
    textAlignVertical: 'center',
    textShadowColor: 'rgba(0, 0, 0, 0.18)',
    textShadowOffset: { width: 0, height: 2.5 },
    textShadowRadius: 4.5,
  },
  groundActionsRow: {
    paddingHorizontal: 12,
    paddingBottom: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 8,
    flexShrink: 0,
  },
  groundRoundBtn: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  pendingBadgeCircle: {
    position: 'absolute',
    top: -4,
    right: -4,
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    backgroundColor: '#EF4444',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 3,
  },
  pendingBadgeCircleText: {
    fontSize: 9.5,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  modalBackdropShell: {
    flex: 1,
    marginHorizontal: 8,
    borderRadius: 24,
    backgroundColor: 'rgba(15, 23, 42, 0.16)',
    justifyContent: 'flex-end',
    overflow: 'hidden',
  },
  newTicketModalCard: {
    width: '100%',
    maxHeight: '100%',
    backgroundColor: '#FFFFFF',
    borderRadius: 22,
    borderWidth: 1,
    borderColor: '#F1F5F9',
    overflow: 'hidden',
    flexShrink: 1,
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: -4 },
    shadowOpacity: 0.14,
    shadowRadius: 20,
    elevation: 20,
  },
  newTicketModalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
    flexShrink: 0,
  },
  newTicketModalTitle: {
    fontSize: 13.5,
    fontWeight: '600',
    color: '#1E293B',
    flex: 1,
    marginRight: 10,
  },
  newTicketModalCloseBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  newTicketModalScroll: {
    flexShrink: 1,
  },
  newTicketModalScrollContent: {
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 16,
  },
  newTicketSectionBlock: {
    marginBottom: 12,
  },
  newTicketSectionLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: '#475569',
    marginBottom: 6,
  },
  newTicketCatsScrollRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 1,
  },
  newTicketCatPill: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: '#EFF6FF',
    borderWidth: 1,
    borderColor: '#DBEAFE',
  },
  newTicketCatPillActive: {
    backgroundColor: '#2563EB',
    borderColor: '#2563EB',
  },
  newTicketCatPillText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#2563EB',
  },
  newTicketCatPillTextActive: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
  newTicketSubjectBox: {
    width: '100%',
    height: 38,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 14,
    paddingHorizontal: 14,
    justifyContent: 'center',
  },
  newTicketSubjectInput: {
    width: '100%',
    fontSize: 12,
    color: '#334155',
    paddingVertical: 0,
  },
  newTicketMessageBox: {
    width: '100%',
    minHeight: 96,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  newTicketMessageInput: {
    width: '100%',
    minHeight: 76,
    maxHeight: 150,
    fontSize: 12,
    lineHeight: 18,
    color: '#334155',
    paddingVertical: 0,
  },
  stagedRowWrapper: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 8,
    width: '100%',
  },
  m3StagedRowContent: {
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
  stagedMoreIndicator: {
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
  newTicketAttachRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  newTicketAttachCircleBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  attachCircleBtnActiveDiag: {
    backgroundColor: '#F0FDF4',
    borderColor: '#BBF7D0',
  },
  attachActiveDot: {
    position: 'absolute',
    top: 5,
    right: 5,
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: '#16A34A',
  },
  newTicketSubmitBtn: {
    width: '100%',
    height: 40,
    borderRadius: 14,
    backgroundColor: '#F1F5F9',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
  },
  newTicketSubmitBtnActive: {
    backgroundColor: '#2563EB',
    borderColor: '#2563EB',
  },
  newTicketSubmitBtnDiscussionActive: {
    backgroundColor: '#EA6A15',
    borderColor: '#EA6A15',
  },
  newTicketSubmitBtnText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#94A3B8',
  },
  newTicketSubmitBtnTextActive: {
    color: '#FFFFFF',
  },
  customFieldsSection: {
    marginBottom: 12,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 14,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  customFieldsHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  customFieldsSectionTitle: {
    fontSize: 11.5,
    fontWeight: '600',
    color: '#2563EB',
  },
  customFieldItem: {
    marginBottom: 8,
  },
  customFieldLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  customFieldLabelText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#475569',
  },
  catalogSearchBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#EFF6FF',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  catalogSearchBadgeText: {
    fontSize: 9.5,
    fontWeight: '600',
    color: '#2563EB',
  },
  customFieldInputWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 10,
    paddingHorizontal: 10,
    height: 34,
  },
  customFieldInput: {
    flex: 1,
    fontSize: 11.5,
    color: '#334155',
    paddingVertical: 0,
  },
  customFieldClearBtn: {
    paddingLeft: 6,
  },
  suggestionsDropdown: {
    marginTop: 4,
    backgroundColor: '#FFFFFF',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    overflow: 'hidden',
  },
  suggestionsHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    paddingVertical: 5,
    backgroundColor: '#F8FAFC',
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  suggestionsHeaderText: {
    fontSize: 10,
    fontWeight: '600',
    color: '#64748B',
  },
  suggestionRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  suggestionMainText: {
    fontSize: 11.5,
    fontWeight: '600',
    color: '#1E293B',
  },
  suggestionSubText: {
    fontSize: 10.5,
    color: '#64748B',
    marginTop: 1,
  },
  helpCommandCard: {
    marginTop: 8,
    padding: 10,
    borderRadius: 12,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  helpCommandCardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 6,
  },
  helpCommandCardTitle: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#1E293B',
  },
  helpCommandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 3,
  },
  helpCommandCode: {
    fontSize: 11,
    fontWeight: '700',
    color: '#2563EB',
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    marginRight: 8,
  },
  helpCommandDesc: {
    flex: 1,
    fontSize: 11,
    color: '#64748B',
    textAlign: 'right',
  },
  diagNoticeBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F0FDF4',
    borderWidth: 1,
    borderColor: '#BBF7D0',
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 7,
    marginBottom: 10,
  },
  diagNoticeText: {
    flex: 1,
    fontSize: 11,
    color: '#166534',
    fontWeight: '500',
  },
  piiShieldBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#ECFDF5',
    borderWidth: 1,
    borderColor: '#A7F3D0',
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 7,
    marginBottom: 10,
  },
  piiShieldText: {
    flex: 1,
    fontSize: 11,
    color: '#065F46',
    fontWeight: '600',
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.45)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 18,
  },
  modalContent: {
    width: '100%',
    maxWidth: 400,
    backgroundColor: '#FFFFFF',
    borderRadius: 20,
    padding: 18,
  },
  modalHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  modalOptionIconBox: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: '#0F172A',
  },
  modalSubtitle: {
    fontSize: 11.5,
    color: '#64748B',
    marginTop: 1,
  },
  diagConsentInfoBox: {
    backgroundColor: '#F8FAFC',
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    marginBottom: 12,
  },
  diagConsentText: {
    fontSize: 12,
    color: '#334155',
    lineHeight: 17,
  },
  diagConsentBullet: {
    fontSize: 11.5,
    color: '#475569',
    fontWeight: '500',
  },
  diagStatusBanner: {
    borderRadius: 10,
    paddingVertical: 8,
    paddingHorizontal: 12,
    marginBottom: 12,
    alignItems: 'center',
  },
  diagStatusBannerActive: {
    backgroundColor: '#DCFCE7',
  },
  diagStatusBannerInactive: {
    backgroundColor: '#F1F5F9',
  },
  diagStatusBannerText: {
    fontSize: 12,
    fontWeight: '700',
  },
  diagStatusBannerTextActive: {
    color: '#15803D',
  },
  diagStatusBannerTextInactive: {
    color: '#64748B',
  },
  modalPrimaryBtn: {
    backgroundColor: '#2563EB',
    borderRadius: 12,
    paddingVertical: 11,
    alignItems: 'center',
    marginBottom: 8,
  },
  modalPrimaryBtnText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
  },
  modalCancelBtn: {
    borderRadius: 12,
    paddingVertical: 10,
    alignItems: 'center',
    backgroundColor: '#F1F5F9',
  },
  modalCancelBtnText: {
    color: '#475569',
    fontSize: 12.5,
    fontWeight: '600',
  },
});
