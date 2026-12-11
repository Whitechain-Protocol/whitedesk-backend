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
  useWindowDimensions,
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
  X,
  Search,
  Tag,
  Package,
  HelpCircle,
  ShieldCheck,
  Activity,
  MoreHorizontal,
} from 'lucide-react-native';
import { piiSanitizer } from '../../../services/piiSanitizer';
import { HelpDeskCategory } from '../../../services/helpDeskService';
import { AttachedFile, CustomFieldDef, CatalogItem } from '../types';
import { getFileCategory, FileCategory } from '../utils/fileMimeUtils';
import { buttonThemeService, ButtonTheme } from '../../../services/helpdesk/buttonThemeService';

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
  showDualComposeTabs?: boolean;
  onSwitchComposeMode?: (toDiscussion: boolean) => void;
  attachDiagnostics?: boolean;
  setAttachDiagnostics?: (v: boolean) => void;
  tenantLogoUri?: string | null;
  pendingApprovalsCount?: number;
  onOpenApprovals?: () => void;
  onOpenScanner?: () => void;
  onOpenMainMenu?: () => void;
  buttonTheme?: ButtonTheme;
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
  composeSubject,
  setComposeSubject,
  composeMessage,
  setComposeMessage,
  attachedFile,
  setAttachedFile,
  attachedFiles = [],
  onRemoveAttachedFile,
  isSendActive,
  isHelpCommand = false,
  sending,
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
  isCreatingDiscussion = false,
  showDualComposeTabs = false,
  onSwitchComposeMode,
  buttonTheme,
}) => {
  const { height: windowHeight } = useWindowDimensions();
  const [activeFieldKey, setActiveFieldKey] = React.useState<string | null>(null);
  const [isCustomFieldsExpanded, setIsCustomFieldsExpanded] = React.useState<boolean>(false);
  const [subjectFocused, setSubjectFocused] = React.useState<boolean>(false);
  const [messageFocused, setMessageFocused] = React.useState<boolean>(false);
  const [topSectionHeight, setTopSectionHeight] = React.useState<number>(
    showDualComposeTabs ? 164 : 118
  );
  const [messageLabelHeight, setMessageLabelHeight] = React.useState<number>(20);
  const [bottomSectionHeight, setBottomSectionHeight] = React.useState<number>(138);

  const stagedScrollRef = React.useRef<ScrollView | null>(null);
  const [stagedMetrics, setStagedMetrics] = React.useState({ cw: 0, sw: 0, sx: 0 });

  const hasPiiDetected = React.useMemo(() => {
    return piiSanitizer.hasPii(composeSubject) || piiSanitizer.hasPii(composeMessage);
  }, [composeSubject, composeMessage]);

  const effectiveAttachedFiles = React.useMemo(
    () => (attachedFiles.length > 0 ? attachedFiles : attachedFile ? [attachedFile] : []),
    [attachedFiles, attachedFile]
  );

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

  const theme = buttonTheme || buttonThemeService.getDefaultTheme();
  const discAccentColor = theme.disc?.bg || '#1F6CE7';
  const ticketAccentColor = theme.ticket?.bg || '#1F6CE7';
  const activeAccentColor = isCreatingDiscussion ? discAccentColor : ticketAccentColor;
  const shouldRenderDualTabs = Boolean(showDualComposeTabs && onSwitchComposeMode);

  const activeModeLabel =
    supportTicketTarget === 'thewhite'
      ? getLabel('helpdesk.cat_thewhite_support')
      : isCreatingDiscussion
        ? getLabel('helpdesk.compose_start_discussion')
        : getLabel('helpdesk.compose_create_ticket');

  // Floating Bottom Sheet Geometry:
  // Initial height ~55% (55–60% band), auto-grows upward natively as MESSAGE lines expand up to 80% cap,
  // then clamps modal at 80% and activates internal vertical scrolling inside MESSAGE.
  const bottomMargin = keyboardHeight > 0 ? keyboardHeight + 8 : Math.max(insetsBottom + 8, 12);
  const maxAvailableAboveKb = Math.max(260, windowHeight - bottomMargin - (safeTop + 8));
  const maxSheetHeight = Math.min(Math.round(windowHeight * 0.8), maxAvailableAboveKb);
  const minSheetHeight = Math.min(Math.round(windowHeight * 0.55), maxSheetHeight);

  // Card border (2) + message section vertical pad (10) + message box border & vertical pad (22) = 34
  const nonInputChromeHeight = topSectionHeight + bottomSectionHeight + messageLabelHeight + 34;
  const baseInnerMessageHeight = Math.max(68, minSheetHeight - nonInputChromeHeight);
  const maxInnerMessageHeight = Math.max(
    baseInnerMessageHeight,
    maxSheetHeight - nonInputChromeHeight
  );

  return (
    <View style={styles.backdropOverlay}>
      <StatusBar barStyle="light-content" backgroundColor="transparent" translucent={true} />

      {/* Tap outside on low-opacity bg-black/30 overlay to close */}
      <TouchableOpacity
        style={StyleSheet.absoluteFill}
        activeOpacity={1}
        onPress={onBack}
        accessibilityLabel={getLabel('common.close')}
      />

      {/* Floating Rounded Bottom Sheet Card */}
      <View
        style={[
          styles.floatingSheetCard,
          {
            minHeight: minSheetHeight,
            maxHeight: maxSheetHeight,
            marginBottom: bottomMargin,
          },
        ]}
      >
        {/* TOP CHROME: Header + Optional Admin Dual Pill Tabs + Subject (+ Optional Enterprise Custom Fields) */}
        <View
          style={styles.topChromeContainer}
          onLayout={(e) => {
            const h = Math.ceil(e.nativeEvent.layout.height);
            if (h > 0 && Math.abs(h - topSectionHeight) > 1) {
              setTopSectionHeight(h);
            }
          }}
        >
          {/* 1. Header Row: Active Title Left + Close (X) Right */}
          <View style={styles.sheetHeaderRow}>
            <Text style={styles.sheetTitleText} numberOfLines={1}>
              {activeModeLabel}
            </Text>
            <TouchableOpacity
              style={styles.sheetCloseBtn}
              onPress={onBack}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              activeOpacity={0.75}
              accessibilityLabel={getLabel('common.close')}
            >
              <X size={16} color="#475569" strokeWidth={2.3} />
            </TouchableOpacity>
          </View>

          {/* 2. Pill-Shaped Tab Switch — ONLY rendered for Admins when BOTH buttons are visible on the main screen */}
          {shouldRenderDualTabs && (
            <View style={styles.pillTabOuterWrap}>
              <View style={styles.pillTabTrack}>
                <TouchableOpacity
                  style={[
                    styles.pillTabItem,
                    isCreatingDiscussion && { backgroundColor: discAccentColor },
                  ]}
                  onPress={() => onSwitchComposeMode?.(true)}
                  activeOpacity={0.82}
                >
                  <Text
                    style={[
                      styles.pillTabText,
                      isCreatingDiscussion && styles.pillTabTextActive,
                    ]}
                    numberOfLines={1}
                  >
                    {getLabel('helpdesk.compose_start_discussion')}
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[
                    styles.pillTabItem,
                    !isCreatingDiscussion && { backgroundColor: ticketAccentColor },
                  ]}
                  onPress={() => onSwitchComposeMode?.(false)}
                  activeOpacity={0.82}
                >
                  <Text
                    style={[
                      styles.pillTabText,
                      !isCreatingDiscussion && styles.pillTabTextActive,
                    ]}
                    numberOfLines={1}
                  >
                    {getLabel('helpdesk.compose_create_ticket')}
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          )}

          {/* 3. KONU Input */}
          <View style={styles.subjectSectionWrap}>
            <Text style={styles.fieldSectionLabel}>{getLabel('helpdesk.subject')}</Text>
            <View
              style={[
                styles.subjectInputBox,
                subjectFocused && { borderColor: activeAccentColor },
              ]}
            >
              <TextInput
                style={styles.subjectInput}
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

          {/* Collapsible Enterprise Custom Fields & Catalog Autocomplete (Only if configured for tenant) */}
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
                  <Tag size={12} color={ticketAccentColor} style={{ marginRight: 5 }} />
                  <Text style={[styles.customFieldsSectionTitle, { color: ticketAccentColor }]}>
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
                <ScrollView
                  style={{ maxHeight: 136, marginTop: 4 }}
                  showsVerticalScrollIndicator={false}
                  keyboardShouldPersistTaps="handled"
                  nestedScrollEnabled={true}
                >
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
                                {getLabel('helpdesk.catalog_matches_count', {
                                  count: suggestions.length,
                                })}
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
                                  <Package
                                    size={13}
                                    color="#2563EB"
                                    style={{ marginRight: 8, marginTop: 2 }}
                                  />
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
                </ScrollView>
              )}
            </View>
          )}
        </View>

        {/* 4. DYNAMIC AUTO-GROW MESAJ AREA (Expands sheet up to 80% cap, then scrolls internally) */}
        <View style={styles.messageFlexSection}>
          <Text
            style={styles.fieldSectionLabel}
            onLayout={(e) => {
              const h = Math.ceil(e.nativeEvent.layout.height + 5);
              if (h > 0 && Math.abs(h - messageLabelHeight) > 1) {
                setMessageLabelHeight(h);
              }
            }}
          >
            {getLabel('helpdesk.message')}
          </Text>
          <View
            style={[
              styles.messageInputBox,
              messageFocused && { borderColor: activeAccentColor },
            ]}
          >
            <TextInput
              style={[
                styles.messageInput,
                {
                  minHeight: baseInnerMessageHeight,
                  maxHeight: maxInnerMessageHeight,
                },
              ]}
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
              onFocus={() => setMessageFocused(true)}
              onBlur={() => setMessageFocused(false)}
            />
          </View>
        </View>

        {/* BOTTOM CHROME: Optional Help/PII/Staged Chips + "Ek" Circular Buttons + Full-Width Submit Button */}
        <View
          style={styles.bottomChromeContainer}
          onLayout={(e) => {
            const h = Math.ceil(e.nativeEvent.layout.height);
            if (h > 0 && Math.abs(h - bottomSectionHeight) > 1) {
              setBottomSectionHeight(h);
            }
          }}
        >
          {isHelpCommand && (
            <ScrollView
              style={styles.helpCommandScrollWrap}
              showsVerticalScrollIndicator={false}
              nestedScrollEnabled={true}
              keyboardShouldPersistTaps="handled"
            >
              <View style={styles.helpCommandCard}>
                <View style={styles.helpCommandCardHeader}>
                  <HelpCircle
                    size={13}
                    color="#3B82F6"
                    strokeWidth={2.2}
                    style={{ marginRight: 5 }}
                  />
                  <Text style={styles.helpCommandCardTitle}>
                    {getLabel('helpdesk.discussion_routing_commands_title')}
                  </Text>
                </View>
                {[
                  { cmd: '/help', desc: getLabel('helpdesk.cmd_help_desc') },
                  {
                    cmd: getLabel('helpdesk.cmd_admin_syntax'),
                    desc: getLabel('helpdesk.cmd_admin_desc'),
                  },
                  {
                    cmd: getLabel('helpdesk.cmd_tenant_syntax'),
                    desc: getLabel('helpdesk.cmd_tenant_desc'),
                  },
                  {
                    cmd: getLabel('helpdesk.cmd_alias_syntax'),
                    desc: getLabel('helpdesk.cmd_alias_desc'),
                  },
                  {
                    cmd: getLabel('helpdesk.cmd_default_syntax'),
                    desc: getLabel('helpdesk.cmd_default_desc'),
                  },
                ].map((item, idx) => (
                  <View key={idx} style={styles.helpCommandRow}>
                    <Text style={styles.helpCommandCode}>{item.cmd}</Text>
                    <Text style={styles.helpCommandDesc}>{item.desc}</Text>
                  </View>
                ))}
              </View>
            </ScrollView>
          )}

          {hasPiiDetected && (
            <View style={styles.piiShieldBadge}>
              <ShieldCheck
                size={14}
                color="#059669"
                strokeWidth={2.5}
                style={{ marginRight: 6 }}
              />
              <Text style={styles.piiShieldText}>
                {getLabel('helpdesk.pii_protected_notice')}
              </Text>
            </View>
          )}

          {/* 5. "Ek" Heading + Staged Attachments Strip + Circular Buttons (Camera, Paperclip, Template/Note) */}
          <View style={styles.attachmentSectionWrap}>
            <Text style={styles.attachmentHeadingText}>{getLabel('helpdesk.attachment')}</Text>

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
                          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                          style={styles.mimeChipCloseBadge}
                          accessibilityLabel={getLabel('common.delete')}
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

            <View style={styles.attachButtonsRow}>
              <TouchableOpacity
                style={styles.attachCircleBtn}
                onPress={onPickCamera}
                activeOpacity={0.75}
                accessibilityLabel={getLabel('helpdesk.camera')}
              >
                <Camera size={16} color="#475569" strokeWidth={1.9} />
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.attachCircleBtn}
                onPress={onPickGallery}
                activeOpacity={0.75}
                accessibilityLabel={getLabel('helpdesk.attachTitle')}
              >
                <Paperclip size={16} color="#475569" strokeWidth={1.9} />
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.attachCircleBtn}
                onPress={onPickDocument}
                activeOpacity={0.75}
                accessibilityLabel={getLabel('helpdesk.document')}
              >
                <FileText size={16} color="#475569" strokeWidth={1.9} />
              </TouchableOpacity>
            </View>
          </View>

          {/* 6. Full-Width Rounded Action Submit Button */}
          <TouchableOpacity
            style={[
              styles.submitFullWidthBtn,
              {
                backgroundColor: activeAccentColor,
                opacity: isSendActive && !sending ? 1 : 0.55,
              },
            ]}
            onPress={onCreateTicket}
            disabled={!isSendActive || sending}
            activeOpacity={0.85}
          >
            {sending ? (
              <ActivityIndicator size="small" color="#FFFFFF" />
            ) : (
              <Text style={styles.submitFullWidthBtnText} numberOfLines={1}>
                {activeModeLabel}
              </Text>
            )}
          </TouchableOpacity>
        </View>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  backdropOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.30)',
    justifyContent: 'flex-end',
  },
  floatingSheetCard: {
    marginHorizontal: 10,
    backgroundColor: '#FFFFFF',
    borderRadius: 24,
    borderWidth: 1,
    borderColor: '#F1F5F9',
    overflow: 'hidden',
    flexDirection: 'column',
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: -4 },
    shadowOpacity: 0.16,
    shadowRadius: 22,
    elevation: 22,
  },
  topChromeContainer: {
    flexShrink: 0,
  },
  sheetHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  sheetTitleText: {
    fontSize: 15,
    fontWeight: '700',
    color: '#0F172A',
    flex: 1,
    marginRight: 10,
  },
  sheetCloseBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  pillTabOuterWrap: {
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 2,
  },
  pillTabTrack: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F1F5F9',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 999,
    padding: 3,
    gap: 4,
  },
  pillTabItem: {
    flex: 1,
    paddingVertical: 7,
    paddingHorizontal: 10,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pillTabItemDiscussionActive: {
    backgroundColor: '#EA6A15',
  },
  pillTabItemTicketActive: {
    backgroundColor: '#2563EB',
  },
  pillTabText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#64748B',
  },
  pillTabTextActive: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
  subjectSectionWrap: {
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 6,
  },
  fieldSectionLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: '#475569',
    marginBottom: 5,
    letterSpacing: 0.3,
  },
  subjectInputBox: {
    width: '100%',
    height: 38,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 13,
    paddingHorizontal: 14,
    justifyContent: 'center',
  },
  subjectInput: {
    width: '100%',
    fontSize: 12.5,
    color: '#1E293B',
    paddingVertical: 0,
  },
  messageFlexSection: {
    flexShrink: 1,
    paddingHorizontal: 16,
    paddingTop: 4,
    paddingBottom: 6,
    flexDirection: 'column',
  },
  messageInputBox: {
    flexShrink: 1,
    width: '100%',
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 13,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  messageInput: {
    width: '100%',
    fontSize: 12.5,
    lineHeight: 18,
    color: '#1E293B',
    paddingVertical: 0,
  },
  bottomChromeContainer: {
    flexShrink: 0,
    paddingHorizontal: 16,
    paddingTop: 4,
    paddingBottom: 14,
  },
  attachmentSectionWrap: {
    marginBottom: 12,
  },
  attachmentHeadingText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#475569',
    marginBottom: 6,
  },
  attachButtonsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  attachCircleBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  submitFullWidthBtn: {
    width: '100%',
    height: 43,
    borderRadius: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 0,
    shadowOpacity: 0,
  },
  submitFullWidthBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#FFFFFF',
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
  customFieldsSection: {
    marginHorizontal: 16,
    marginTop: 2,
    marginBottom: 4,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 13,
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
  helpCommandScrollWrap: {
    maxHeight: 110,
    marginBottom: 8,
  },
  helpCommandCard: {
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
    paddingVertical: 2,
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
  piiShieldBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#ECFDF5',
    borderWidth: 1,
    borderColor: '#A7F3D0',
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 6,
    marginBottom: 8,
  },
  piiShieldText: {
    flex: 1,
    fontSize: 11,
    color: '#065F46',
    fontWeight: '600',
  },
});
