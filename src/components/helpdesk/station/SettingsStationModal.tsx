import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  StyleSheet,
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  TextInput,
  Modal,
  Switch,
  PanResponder,
  DeviceEventEmitter,
  LayoutChangeEvent,
} from 'react-native';
import Svg, { Defs, LinearGradient, Stop, Rect } from 'react-native-svg';
import {
  Settings,
  X,
  AlignLeft,
  AlignCenter,
  AlignRight,
  Crop,
  Trash2,
  Image as ImageIcon,
  UploadCloud,
  Plus,
  AlertCircle,
  Building2,
  ShieldCheck,
  ListPlus,
  Palette,
  Check,
  ChevronDown,
  ChevronUp,
} from 'lucide-react-native';
import { TenantLogo } from '../../TenantLogo';
import { useTranslation } from '../../../services/i18nService';
import {
  buttonThemeService,
  ButtonTheme,
  CORPORATE_COLOR_FAMILIES,
  CorporateThemeConfig,
  ThemeEditTargetKey,
  sanitizeCorporateThemeConfig,
  resolveSlotColors,
  buildButtonThemeFromConfig,
  shiftTrueTone,
  hexToHsl,
  hueToCorporateHex,
  normalizeHexColor,
  isLightHex,
} from '../../../services/helpdesk/buttonThemeService';
import { helpDeskLicenseService } from '../../../services/helpdesk/helpDeskLicenseService';
import { CALM_THEME } from '../theme/calmTheme';

export interface CustomFieldItem {
  key: string;
  label: string;
  required?: boolean;
}

export interface SettingsStationModalProps {
  visible: boolean;
  onClose: () => void;
  adminModalHeight: number;
  currentEnterpriseName: string;
  editTenantNameInput: string;
  onChangeTenantNameInput: (text: string) => void;
  editTenantDescInput?: string;
  onChangeTenantDescInput?: (text: string) => void;
  onSaveEnterpriseName: () => void;
  tenantLogoUri: string | null;
  tenantLogoAlign: 'left' | 'center' | 'right';
  onLongPressLogoToCrop: () => void;
  onSaveLogoAlign: (align: 'left' | 'center' | 'right') => void;
  onRemoveLogo: () => void;
  onPickLogo: () => void;
  onPickDocumentForCrop: () => void;
  tenantCustomFields: CustomFieldItem[];
  onRemoveCustomField: (key: string) => void;
  newCustomFieldName: string;
  onChangeNewCustomFieldName: (text: string) => void;
  onAddCustomField: () => void;
  onAddChip?: (label: string) => void;
  language: string;
  allowNameEntry?: boolean;
  onToggleAllowNameEntry?: (val: boolean) => void;
  loginIssueEnabled?: boolean;
  onToggleLoginIssue?: (val: boolean) => void;
  activeEnterpriseBlindId?: string;
  onThemeChanged?: (theme: ButtonTheme) => void;
}

const TONE_STEPS = [-3, -2, -1, 0, 1, 2, 3] as const;
const MIX_RATIOS = [
  { label: '65/35', value: 0.35 },
  { label: '50/50', value: 0.5 },
  { label: '35/65', value: 0.65 },
] as const;

export const SettingsStationModal: React.FC<SettingsStationModalProps> = ({
  visible,
  onClose,
  adminModalHeight,
  currentEnterpriseName,
  editTenantNameInput,
  onChangeTenantNameInput,
  editTenantDescInput = '',
  onChangeTenantDescInput,
  onSaveEnterpriseName,
  tenantLogoUri,
  tenantLogoAlign,
  onLongPressLogoToCrop,
  onSaveLogoAlign,
  onRemoveLogo,
  onPickLogo,
  onPickDocumentForCrop,
  tenantCustomFields,
  onRemoveCustomField,
  newCustomFieldName,
  onChangeNewCustomFieldName,
  onAddCustomField,
  onAddChip,
  allowNameEntry = false,
  onToggleAllowNameEntry,
  activeEnterpriseBlindId,
  onThemeChanged,
}) => {
  const { t } = useTranslation();

  const [themeConfig, setThemeConfig] = useState<CorporateThemeConfig>(
    buttonThemeService.getDefaultConfig()
  );
  const [editTarget, setEditTarget] = useState<ThemeEditTargetKey>('theme');
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [hexDraft, setHexDraft] = useState('#1F6CE7');
  const [isThemeSaved, setIsThemeSaved] = useState(false);
  const sliderWidthRef = useRef<number>(280);
  const [sliderWidthState, setSliderWidthState] = useState<number>(280);

  useEffect(() => {
    if (!visible) return;
    if (!editTenantNameInput && currentEnterpriseName) {
      onChangeTenantNameInput(currentEnterpriseName);
    }
    buttonThemeService.getSavedTheme().then((saved) => {
      const cfg = sanitizeCorporateThemeConfig(saved.corporateConfig);
      setThemeConfig(cfg);
      const slot = resolveSlotColors(cfg.targets[editTarget]);
      setHexDraft(slot.finalHex);
      setIsThemeSaved(true);
    });
  }, [visible]);

  const builtPreviewTheme = useMemo(
    () => buildButtonThemeFromConfig(themeConfig),
    [themeConfig]
  );

  const activeSlot = themeConfig.targets[editTarget];
  const activeResolved = useMemo(() => resolveSlotColors(activeSlot), [activeSlot]);
  const activeHue = useMemo(
    () => Math.round(hexToHsl(activeResolved.finalHex).h),
    [activeResolved.finalHex]
  );

  const commitLiveDraft = (nextConfig: CorporateThemeConfig, targetForHex: ThemeEditTargetKey = editTarget) => {
    const clean = sanitizeCorporateThemeConfig(nextConfig);
    setThemeConfig(clean);
    setIsThemeSaved(false);
    const slotRes = resolveSlotColors(clean.targets[targetForHex]);
    setHexDraft(slotRes.finalHex);
    const liveBuilt = buildButtonThemeFromConfig(clean);
    buttonThemeService.notifyTheme(liveBuilt);
    onThemeChanged?.(liveBuilt);
  };

  const handleSelectTarget = (target: ThemeEditTargetKey) => {
    setEditTarget(target);
    const res = resolveSlotColors(themeConfig.targets[target]);
    setHexDraft(res.finalHex);
  };

  const withUpdatedSlot = (
    base: CorporateThemeConfig,
    tgt: ThemeEditTargetKey,
    patch: Partial<CorporateThemeConfig['targets'][ThemeEditTargetKey]>
  ): CorporateThemeConfig => {
    const updatedSlot = {
      ...base.targets[tgt],
      ...patch,
    };
    const nextTargets: CorporateThemeConfig['targets'] = {
      ...base.targets,
      [tgt]: updatedSlot,
    };
    // "İletişim" sekmesi hem Bilet hem Tartışma slotlarını tek noktadan senkronize yönetir
    if (tgt === 'ticket' || tgt === 'disc') {
      nextTargets.ticket = { ...updatedSlot };
      nextTargets.disc = { ...updatedSlot };
    }
    return {
      ...base,
      targets: nextTargets,
    };
  };

  const handleTapSwatch = (fIdx: number, sIdx: number) => {
    const next = withUpdatedSlot(themeConfig, editTarget, {
      familyIdx: fIdx,
      swatchIdx: sIdx,
      customBaseHex: null,
      mixSwatch: null,
    });
    commitLiveDraft(next);
  };

  const handleLongPressSwatch = (fIdx: number, sIdx: number) => {
    const curr = themeConfig.targets[editTarget];
    const isSamePrimary = !curr.customBaseHex && curr.familyIdx === fIdx && curr.swatchIdx === sIdx;
    const isSameMix =
      Boolean(curr.mixSwatch) &&
      curr.mixSwatch!.familyIdx === fIdx &&
      curr.mixSwatch!.swatchIdx === sIdx;

    const nextMix = isSamePrimary || isSameMix ? null : { familyIdx: fIdx, swatchIdx: sIdx };
    const next = withUpdatedSlot(themeConfig, editTarget, {
      mixSwatch: nextMix,
      mixRatio: typeof curr.mixRatio === 'number' ? curr.mixRatio : 0.35,
    });
    commitLiveDraft(next);
  };

  const handleSetMixRatio = (ratio: number) => {
    const next = withUpdatedSlot(themeConfig, editTarget, {
      mixRatio: ratio,
    });
    commitLiveDraft(next);
  };

  const handleClearMix = () => {
    const next = withUpdatedSlot(themeConfig, editTarget, {
      mixSwatch: null,
    });
    commitLiveDraft(next);
  };

  const handleSelectStep = (st: number) => {
    const next = withUpdatedSlot(themeConfig, editTarget, {
      step: st,
    });
    commitLiveDraft(next);
  };

  const editTargetRef = useRef<ThemeEditTargetKey>(editTarget);
  editTargetRef.current = editTarget;

  const spectrumPanResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderGrant: (evt) => {
          const x = evt.nativeEvent.locationX;
          const w = Math.max(40, sliderWidthRef.current);
          const hue = Math.round((Math.max(0, Math.min(w, x)) / w) * 360);
          const hex = hueToCorporateHex(hue);
          const tgt = editTargetRef.current;
          setThemeConfig((prev) => {
            const clean = sanitizeCorporateThemeConfig(
              withUpdatedSlot(prev, tgt, {
                customBaseHex: hex,
                mixSwatch: null,
                step: 0,
              })
            );
            setHexDraft(hex);
            setIsThemeSaved(false);
            const liveBuilt = buildButtonThemeFromConfig(clean);
            buttonThemeService.notifyTheme(liveBuilt);
            return clean;
          });
        },
        onPanResponderMove: (evt) => {
          const x = evt.nativeEvent.locationX;
          const w = Math.max(40, sliderWidthRef.current);
          const hue = Math.round((Math.max(0, Math.min(w, x)) / w) * 360);
          const hex = hueToCorporateHex(hue);
          const tgt = editTargetRef.current;
          setThemeConfig((prev) => {
            const clean = sanitizeCorporateThemeConfig(
              withUpdatedSlot(prev, tgt, {
                customBaseHex: hex,
                mixSwatch: null,
                step: 0,
              })
            );
            setHexDraft(hex);
            setIsThemeSaved(false);
            const liveBuilt = buildButtonThemeFromConfig(clean);
            buttonThemeService.notifyTheme(liveBuilt);
            return clean;
          });
        },
      }),
    []
  );

  const handleHexTextChange = (txt: string) => {
    setHexDraft(txt);
    const cleaned = txt.trim().replace(/^#/, '');
    if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
      const validHex = `#${cleaned.toUpperCase()}`;
      const next = withUpdatedSlot(themeConfig, editTarget, {
        customBaseHex: validHex,
        mixSwatch: null,
        step: 0,
      });
      commitLiveDraft(next);
    }
  };

  const handleApplyHexInput = () => {
    const validHex = normalizeHexColor(hexDraft);
    if (!validHex) return;
    const next = withUpdatedSlot(themeConfig, editTarget, {
      customBaseHex: validHex,
      mixSwatch: null,
      step: 0,
    });
    commitLiveDraft(next);
  };

  const handleSaveTheme = async () => {
    const saved = await buttonThemeService.saveCorporateConfig(themeConfig);
    setIsThemeSaved(true);
    onThemeChanged?.(saved);

    if (activeEnterpriseBlindId && activeEnterpriseBlindId !== 'default') {
      try {
        const currConfig = await helpDeskLicenseService.getAdvancedFeaturesConfig(
          activeEnterpriseBlindId,
          false
        );
        const updatedCfg = {
          ...currConfig,
          corporateTheme: themeConfig,
        };
        await helpDeskLicenseService.updateAdvancedFeaturesConfig(
          activeEnterpriseBlindId,
          updatedCfg
        );
        DeviceEventEmitter.emit('onAdvancedConfigUpdated', { config: updatedCfg });
      } catch (e) {
        console.warn('[SettingsStationModal] Sync corporateTheme to D1 warning:', e);
      }
    }
  };

  const handleSpectrumLayout = (e: LayoutChangeEvent) => {
    const w = e.nativeEvent.layout.width;
    if (w > 20) {
      sliderWidthRef.current = w;
      setSliderWidthState(w);
    }
  };

  const targetTabs: Array<{ key: ThemeEditTargetKey; label: string; color: string }> = [
    { key: 'theme', label: t('settings.station.theme_tab_theme'), color: builtPreviewTheme.primaryHex },
    { key: 'ticket', label: t('settings.station.theme_tab_communication'), color: builtPreviewTheme.ticket.bg },
    { key: 'radio', label: t('settings.station.theme_tab_radio'), color: builtPreviewTheme.radio.bg },
    { key: 'adminBubble', label: t('helpdesk.admin_role_short'), color: builtPreviewTheme.adminBubble.bg },
    { key: 'userBubble', label: t('helpdesk.user'), color: builtPreviewTheme.userBubble.bg },
  ];

  const activeTargetLabel =
    targetTabs.find((tb) => tb.key === editTarget)?.label || t('settings.station.theme_tab_theme');

  const quickChips = [
    t('settings.station.chip_model'),
    t('settings.station.chip_serial_no'),
    t('settings.station.chip_product_name'),
    t('settings.station.chip_counter'),
    t('settings.station.chip_order_no'),
    t('settings.station.chip_color'),
    t('settings.station.chip_dimension'),
  ];

  const thumbLeft = Math.max(
    0,
    Math.min(sliderWidthState - 22, (activeHue / 360) * sliderWidthState - 11)
  );

  return (
    <Modal
      visible={visible}
      transparent={true}
      animationType="slide"
      statusBarTranslucent={true}
      onRequestClose={onClose}
    >
      <View style={styles.fullScreenOverlay}>
        <View style={[styles.cardContainer, { height: adminModalHeight }]}>
          {/* Header */}
          <View style={styles.consoleHeader}>
            <View style={{ flexDirection: 'row', alignItems: 'center', flex: 1 }}>
              <View
                style={[
                  styles.consoleIconBox,
                  { backgroundColor: builtPreviewTheme.primaryTintHex },
                ]}
              >
                <Settings size={20} color={builtPreviewTheme.primaryHex} strokeWidth={2.2} />
              </View>
              <View style={{ flex: 1, marginLeft: 10 }}>
                <Text style={styles.consoleTitleText}>{t('settings.station.title')}</Text>
                <Text style={styles.consoleSubtitleText} numberOfLines={1}>
                  {currentEnterpriseName} • {t('settings.station.subtitle')}
                </Text>
              </View>
            </View>
            <TouchableOpacity
              style={styles.consoleCloseBtn}
              onPress={onClose}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <X size={18} color="#64748B" />
            </TouchableOpacity>
          </View>

          <ScrollView
            style={{ flex: 1, width: '100%' }}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{ paddingBottom: 60, paddingTop: 14 }}
          >
            {/* CARD 1: FİRMA ADI & AÇIKLAMA / SLOGAN (D1 + YEREL SQLITE KAYITLI) */}
            <View style={styles.googleCard}>
              <View style={styles.cardHeaderRow}>
                <View
                  style={[
                    styles.cardIconBox,
                    { backgroundColor: builtPreviewTheme.primaryTintHex },
                  ]}
                >
                  <Building2 size={16} color={builtPreviewTheme.primaryHex} strokeWidth={2.2} />
                </View>
                <View style={{ flex: 1, marginLeft: 8 }}>
                  <Text style={styles.cardTitleText}>{t('settings.station.company_name_title')}</Text>
                  <Text style={styles.cardSubText}>{t('settings.station.company_name_sub')}</Text>
                </View>
              </View>

              <View style={{ gap: 8 }}>
                <TextInput
                  style={styles.stackedInputText}
                  placeholder={t('settings.station.company_name_placeholder')}
                  placeholderTextColor="#94A3B8"
                  value={editTenantNameInput}
                  onChangeText={onChangeTenantNameInput}
                />
                <TextInput
                  style={styles.stackedInputText}
                  placeholder={t('settings.station.company_desc_placeholder')}
                  placeholderTextColor="#94A3B8"
                  value={editTenantDescInput}
                  onChangeText={onChangeTenantDescInput}
                />
                <View style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>
                  <TouchableOpacity
                    style={[
                      styles.inlineAddButton,
                      { backgroundColor: builtPreviewTheme.primaryHex },
                    ]}
                    onPress={onSaveEnterpriseName}
                    activeOpacity={0.85}
                  >
                    <Text style={styles.inlineAddButtonText}>
                      {t('settings.station.update_btn')}
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>
            </View>

            {/* CARD 2: GİRİŞ VE GÜVENLİK İLKELERİ */}
            <View style={styles.googleCard}>
              <View style={styles.cardHeaderRow}>
                <View
                  style={[
                    styles.cardIconBox,
                    { backgroundColor: builtPreviewTheme.primaryTintHex },
                  ]}
                >
                  <ShieldCheck size={16} color={builtPreviewTheme.primaryHex} strokeWidth={2.2} />
                </View>
                <View style={{ flex: 1, marginLeft: 8 }}>
                  <Text style={styles.cardTitleText}>{t('settings.station.login_policies_title')}</Text>
                  <Text style={styles.cardSubText}>{t('settings.station.login_policies_sub')}</Text>
                </View>
              </View>

              <View style={styles.toggleRow}>
                <View style={{ flex: 1, paddingRight: 10 }}>
                  <Text style={styles.toggleTitle}>{t('settings.station.require_name_title')}</Text>
                  <Text style={styles.toggleDesc}>
                    {allowNameEntry
                      ? t('settings.station.require_name_desc_on')
                      : t('settings.station.require_name_desc_off')}
                  </Text>
                </View>
                <Switch
                  value={allowNameEntry}
                  onValueChange={onToggleAllowNameEntry}
                  trackColor={{ false: '#CBD5E1', true: builtPreviewTheme.primaryTintHex }}
                  thumbColor={allowNameEntry ? builtPreviewTheme.primaryHex : '#94A3B8'}
                />
              </View>

              {!allowNameEntry && (
                <View style={styles.warningNoteBox}>
                  <AlertCircle size={15} color="#D97706" style={{ marginRight: 6, marginTop: 1 }} />
                  <Text style={styles.warningNoteText}>
                    {t('settings.station.require_name_warning')}
                  </Text>
                </View>
              )}
            </View>

            {/* CARD 3: LOGO YÖNETİMİ */}
            <View style={styles.googleCard}>
              <View style={styles.cardHeaderRow}>
                <View
                  style={[
                    styles.cardIconBox,
                    { backgroundColor: builtPreviewTheme.primaryTintHex },
                  ]}
                >
                  <ImageIcon size={16} color={builtPreviewTheme.primaryHex} strokeWidth={2.2} />
                </View>
                <View style={{ flex: 1, marginLeft: 8 }}>
                  <Text style={styles.cardTitleText}>{t('settings.station.logo_title')}</Text>
                  <Text style={styles.cardSubText}>{t('settings.station.logo_sub')}</Text>
                </View>
              </View>

              {tenantLogoUri ? (
                <View style={{ width: '100%', alignItems: 'center' }}>
                  <TouchableOpacity
                    style={styles.settingsLogoPreviewWrapper}
                    onLongPress={onLongPressLogoToCrop}
                    delayLongPress={350}
                    activeOpacity={0.8}
                  >
                    <TenantLogo
                      uri={tenantLogoUri}
                      height={72}
                      maxWidth={320}
                      align={tenantLogoAlign}
                    />
                  </TouchableOpacity>

                  <Text style={styles.logoLongPressHint}>
                    {t('settings.station.logo_long_press_hint')}
                  </Text>

                  <View style={styles.alignControlsRow}>
                    <TouchableOpacity
                      style={[
                        styles.alignControlBtn,
                        tenantLogoAlign === 'left' && styles.alignControlBtnActive,
                      ]}
                      onPress={() => onSaveLogoAlign('left')}
                      activeOpacity={0.7}
                    >
                      <AlignLeft
                        size={18}
                        color={tenantLogoAlign === 'left' ? builtPreviewTheme.primaryHex : '#64748B'}
                        strokeWidth={tenantLogoAlign === 'left' ? 2.5 : 2}
                      />
                      <Text
                        style={[
                          styles.alignControlBtnText,
                          tenantLogoAlign === 'left' && {
                            color: builtPreviewTheme.primaryHex,
                            fontWeight: '700',
                          },
                        ]}
                      >
                        {t('settings.station.align_left')}
                      </Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={[
                        styles.alignControlBtn,
                        tenantLogoAlign === 'center' && styles.alignControlBtnActive,
                      ]}
                      onPress={() => onSaveLogoAlign('center')}
                      activeOpacity={0.7}
                    >
                      <AlignCenter
                        size={18}
                        color={tenantLogoAlign === 'center' ? builtPreviewTheme.primaryHex : '#64748B'}
                        strokeWidth={tenantLogoAlign === 'center' ? 2.5 : 2}
                      />
                      <Text
                        style={[
                          styles.alignControlBtnText,
                          tenantLogoAlign === 'center' && {
                            color: builtPreviewTheme.primaryHex,
                            fontWeight: '700',
                          },
                        ]}
                      >
                        {t('settings.station.align_center')}
                      </Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={[
                        styles.alignControlBtn,
                        tenantLogoAlign === 'right' && styles.alignControlBtnActive,
                      ]}
                      onPress={() => onSaveLogoAlign('right')}
                      activeOpacity={0.7}
                    >
                      <AlignRight
                        size={18}
                        color={tenantLogoAlign === 'right' ? builtPreviewTheme.primaryHex : '#64748B'}
                        strokeWidth={tenantLogoAlign === 'right' ? 2.5 : 2}
                      />
                      <Text
                        style={[
                          styles.alignControlBtnText,
                          tenantLogoAlign === 'right' && {
                            color: builtPreviewTheme.primaryHex,
                            fontWeight: '700',
                          },
                        ]}
                      >
                        {t('settings.station.align_right')}
                      </Text>
                    </TouchableOpacity>
                  </View>

                  <View style={{ flexDirection: 'row', gap: 10, marginTop: 12, width: '100%' }}>
                    <TouchableOpacity
                      style={[styles.snippingToolBtn, { flex: 1 }]}
                      onPress={onLongPressLogoToCrop}
                      activeOpacity={0.7}
                    >
                      <Crop size={16} color={builtPreviewTheme.primaryHex} style={{ marginRight: 6 }} />
                      <Text style={[styles.snippingToolBtnText, { color: builtPreviewTheme.primaryHex }]}>
                        {t('settings.station.recrop_btn')}
                      </Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={[styles.logoActionBtnDanger, { flex: 1 }]}
                      onPress={onRemoveLogo}
                      activeOpacity={0.7}
                    >
                      <Trash2 size={16} color="#DC2626" style={{ marginRight: 6 }} />
                      <Text style={styles.logoActionBtnDangerText}>
                        {t('settings.station.remove_logo_btn')}
                      </Text>
                    </TouchableOpacity>
                  </View>
                </View>
              ) : (
                <View style={{ alignItems: 'center', width: '100%' }}>
                  <View style={styles.logoPlaceholderBox}>
                    <ImageIcon size={32} color="#94A3B8" />
                    <Text style={{ fontSize: 12, color: '#94A3B8', marginTop: 6 }}>
                      {t('settings.station.no_logo_uploaded')}
                    </Text>
                  </View>
                  <View style={{ flexDirection: 'row', gap: 10, marginTop: 12, width: '100%' }}>
                    <TouchableOpacity
                      style={[
                        styles.bluePillButton,
                        { flex: 1, marginTop: 0, backgroundColor: builtPreviewTheme.primaryHex },
                      ]}
                      onPress={onPickLogo}
                      activeOpacity={0.7}
                    >
                      <UploadCloud size={16} color="#FFFFFF" style={{ marginRight: 6 }} />
                      <Text style={styles.bluePillButtonText}>
                        {t('settings.station.upload_logo_btn')}
                      </Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={[styles.snippingToolBtn, { flex: 1 }]}
                      onPress={onPickDocumentForCrop}
                      activeOpacity={0.7}
                    >
                      <Crop size={16} color={builtPreviewTheme.primaryHex} style={{ marginRight: 6 }} />
                      <Text style={[styles.snippingToolBtnText, { color: builtPreviewTheme.primaryHex }]}>
                        {t('settings.station.snipping_tool_btn')}
                      </Text>
                    </TouchableOpacity>
                  </View>
                </View>
              )}
            </View>

            {/* CARD 4: ÖZEL ALANLAR */}
            <View style={styles.googleCard}>
              <View style={styles.cardHeaderRow}>
                <View
                  style={[
                    styles.cardIconBox,
                    { backgroundColor: builtPreviewTheme.primaryTintHex },
                  ]}
                >
                  <ListPlus size={16} color={builtPreviewTheme.primaryHex} strokeWidth={2.2} />
                </View>
                <View style={{ flex: 1, marginLeft: 8 }}>
                  <Text style={styles.cardTitleText}>{t('settings.station.custom_fields_title')}</Text>
                  <Text style={styles.cardSubText}>{t('settings.station.custom_fields_sub')}</Text>
                </View>
              </View>

              <View style={{ marginBottom: 10 }}>
                <Text style={styles.quickChipsLabel}>{t('settings.station.quick_add_label')}</Text>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  style={{ marginTop: 6 }}
                >
                  {quickChips.map((chip) => {
                    const alreadyAdded = tenantCustomFields.some(
                      (f) => f.label.toLowerCase() === chip.toLowerCase()
                    );
                    return (
                      <TouchableOpacity
                        key={`qchip_${chip}`}
                        style={[styles.quickChip, alreadyAdded && styles.quickChipAdded]}
                        onPress={() => !alreadyAdded && onAddChip && onAddChip(chip)}
                        activeOpacity={0.7}
                      >
                        <Plus
                          size={12}
                          color={alreadyAdded ? '#16A34A' : builtPreviewTheme.primaryHex}
                          style={{ marginRight: 3 }}
                        />
                        <Text
                          style={[
                            styles.quickChipText,
                            { color: builtPreviewTheme.primaryHex },
                            alreadyAdded && styles.quickChipTextAdded,
                          ]}
                        >
                          {chip}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </ScrollView>
              </View>

              {tenantCustomFields.length === 0 ? (
                <Text style={{ fontSize: 12, color: '#94A3B8', marginVertical: 6, fontStyle: 'italic' }}>
                  {t('settings.station.no_custom_fields')}
                </Text>
              ) : (
                tenantCustomFields.map((field) => (
                  <View key={`cf_${field.key}`} style={styles.adminItemCard}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.adminItemName}>{field.label}</Text>
                      <Text style={styles.adminItemSub}>
                        {field.required
                          ? t('settings.station.field_required')
                          : t('settings.station.field_optional')}
                      </Text>
                    </View>
                    <TouchableOpacity
                      style={styles.deleteIconButton}
                      onPress={() => onRemoveCustomField(field.key)}
                      hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                    >
                      <Trash2 size={14} color="#EF4444" />
                    </TouchableOpacity>
                  </View>
                ))
              )}

              <View style={[styles.inlineInputRow, { marginTop: 10 }]}>
                <TextInput
                  style={styles.inlineInputText}
                  placeholder={t('settings.station.custom_field_placeholder')}
                  placeholderTextColor="#94A3B8"
                  value={newCustomFieldName}
                  onChangeText={onChangeNewCustomFieldName}
                />
                <TouchableOpacity
                  style={[
                    styles.inlineAddButton,
                    { backgroundColor: builtPreviewTheme.primaryHex },
                  ]}
                  onPress={onAddCustomField}
                  activeOpacity={0.85}
                >
                  <Text style={styles.inlineAddButtonText}>
                    {t('settings.station.add_custom_field_btn')}
                  </Text>
                </TouchableOpacity>
              </View>
            </View>

            {/* CARD 5: "TEMA" (4 Bağımsız Sekme: Tema | Tartışma | Telsiz | Bilet + Uzun Basma Karışım + Gelişmiş Spektrum & #HEX + Evrensel Alt Tonlar) */}
            <View style={styles.googleCard}>
              <View style={styles.cardHeaderRow}>
                <View
                  style={[
                    styles.cardIconBox,
                    { backgroundColor: builtPreviewTheme.primaryTintHex },
                  ]}
                >
                  <Palette size={16} color={builtPreviewTheme.primaryHex} strokeWidth={2.2} />
                </View>
                <View style={{ flex: 1, marginLeft: 8 }}>
                  <Text style={styles.cardTitleText}>{t('settings.station.theme_title')}</Text>
                  <Text style={styles.cardSubText}>{t('settings.station.theme_sub')}</Text>
                </View>
              </View>

              {/* Üst 5'li Seçici Sekme: Tema | İletişim | Telsiz | Yönetici | Kullanıcı */}
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.targetTabsContainer}
              >
                {targetTabs.map((tb) => {
                  const isActive = editTarget === tb.key;
                  const activeIsLight = isActive && isLightHex(tb.color);
                  return (
                    <TouchableOpacity
                      key={`ttab_${tb.key}`}
                      style={[
                        styles.targetTabBtn,
                        isActive && {
                          backgroundColor: tb.color,
                          borderColor: activeIsLight ? '#CBD5E1' : tb.color,
                        },
                      ]}
                      onPress={() => handleSelectTarget(tb.key)}
                      activeOpacity={0.8}
                    >
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.targetTabBtnText,
                          isActive && {
                            color: activeIsLight ? '#0F172A' : '#FFFFFF',
                            fontWeight: '700',
                          },
                        ]}
                      >
                        {tb.label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>

              {/* 3 Ana Renk Ailesi (Mavi / Garanti BBVA Yeşili / Turuncu) × 6 Ana Ton */}
              <View style={{ gap: 8, marginTop: 10 }}>
                {CORPORATE_COLOR_FAMILIES.map((fam, fIdx) => (
                  <View key={`cfam_${fam.key}`} style={styles.swatchFamilyPill}>
                    <Text style={styles.swatchFamilyLabel}>{`${t(fam.i18nKey)}:`}</Text>
                    <View style={styles.swatchDotsRow}>
                      {fam.swatches.map((sw, sIdx) => {
                        const isPrimary =
                          !activeSlot.customBaseHex &&
                          activeSlot.familyIdx === fIdx &&
                          activeSlot.swatchIdx === sIdx;
                        const isMix =
                          Boolean(activeSlot.mixSwatch) &&
                          activeSlot.mixSwatch!.familyIdx === fIdx &&
                          activeSlot.mixSwatch!.swatchIdx === sIdx;
                        return (
                          <TouchableOpacity
                            key={sw.id}
                            onPress={() => handleTapSwatch(fIdx, sIdx)}
                            onLongPress={() => handleLongPressSwatch(fIdx, sIdx)}
                            delayLongPress={280}
                            activeOpacity={0.8}
                            style={[
                              styles.swatchDotOuter,
                              (isPrimary || isMix) && styles.swatchDotOuterActive,
                            ]}
                          >
                            <View
                              style={[
                                styles.swatchDotInner,
                                { backgroundColor: sw.hex },
                              ]}
                            >
                              {isPrimary && <Text style={styles.swatchBadgeText}>{'•'}</Text>}
                              {!isPrimary && isMix && <Text style={styles.swatchBadgeText}>{'+'}</Text>}
                            </View>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                  </View>
                ))}
              </View>

              {/* Turuncu Satırının Hemen Altında: "Gelişmiş" Butonu + Tam Renk Paleti (0-360°) & #HEX Kutusu */}
              <View style={{ marginTop: 10 }}>
                <View style={styles.advancedHeaderRow}>
                  <TouchableOpacity
                    style={styles.advancedTogglePill}
                    onPress={() => setAdvancedOpen((prev) => !prev)}
                    activeOpacity={0.8}
                  >
                    <Text style={styles.advancedToggleText}>
                      {t('settings.station.theme_advanced_btn')}
                    </Text>
                    {advancedOpen ? (
                      <ChevronUp size={14} color="#334155" strokeWidth={2.3} />
                    ) : (
                      <ChevronDown size={14} color="#334155" strokeWidth={2.3} />
                    )}
                  </TouchableOpacity>

                  {activeSlot.customBaseHex ? (
                    <View style={styles.customHexMiniBadge}>
                      <Text style={styles.customHexMiniBadgeText}>{activeSlot.customBaseHex}</Text>
                    </View>
                  ) : null}
                </View>

                {advancedOpen && (
                  <View style={styles.advancedExpandedCard}>
                    <View style={styles.spectrumLabelRow}>
                      <Text style={styles.spectrumTitleText}>
                        {t('settings.station.theme_full_palette')}
                      </Text>
                      <Text style={styles.spectrumDegreeText}>{`${activeHue}°`}</Text>
                    </View>

                    <View
                      style={styles.spectrumBarTouchArea}
                      onLayout={handleSpectrumLayout}
                      {...spectrumPanResponder.panHandlers}
                    >
                      <Svg width="100%" height={18} style={{ borderRadius: 9 }}>
                        <Defs>
                          <LinearGradient id="wdFullSpectrumGrad" x1="0%" y1="0%" x2="100%" y2="0%">
                            <Stop offset="0%" stopColor="#DC2626" />
                            <Stop offset="12%" stopColor="#D95B16" />
                            <Stop offset="24%" stopColor="#CA8A04" />
                            <Stop offset="38%" stopColor="#009242" />
                            <Stop offset="51%" stopColor="#0C8481" />
                            <Stop offset="66%" stopColor="#1F6CE7" />
                            <Stop offset="81%" stopColor="#6D28D9" />
                            <Stop offset="92%" stopColor="#BE185D" />
                            <Stop offset="100%" stopColor="#DC2626" />
                          </LinearGradient>
                        </Defs>
                        <Rect
                          x="0"
                          y="0"
                          width="100%"
                          height="18"
                          rx="9"
                          ry="9"
                          fill="url(#wdFullSpectrumGrad)"
                        />
                      </Svg>
                      <View
                        pointerEvents="none"
                        style={[
                          styles.spectrumThumb,
                          {
                            left: thumbLeft,
                            backgroundColor: activeResolved.finalHex,
                          },
                        ]}
                      />
                    </View>

                    <View style={styles.hexInputRow}>
                      <View
                        style={[
                          styles.hexColorSwatchBox,
                          { backgroundColor: activeResolved.finalHex },
                        ]}
                      />
                      <TextInput
                        style={styles.hexTextInput}
                        value={hexDraft}
                        onChangeText={handleHexTextChange}
                        onSubmitEditing={handleApplyHexInput}
                        placeholder="#0F4C81"
                        placeholderTextColor="#94A3B8"
                        autoCapitalize="characters"
                        autoCorrect={false}
                        maxLength={7}
                      />
                      <TouchableOpacity
                        style={[
                          styles.hexApplyBtn,
                          { backgroundColor: builtPreviewTheme.primaryHex },
                        ]}
                        onPress={handleApplyHexInput}
                        activeOpacity={0.85}
                      >
                        <Text style={styles.hexApplyBtnText}>
                          {t('settings.station.theme_apply_btn')}
                        </Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                )}
              </View>

              {/* İkili Renk Karışım Denge Satırı (65/35 · 50/50 · 35/65 — örn. Petrol Yeşili / Petrol Mavisi) */}
              {activeResolved.isMixed && activeResolved.secHex && (
                <View style={styles.mixStatusRow}>
                  <View style={styles.mixSwatchesCluster}>
                    <View style={[styles.mixMiniDot, { backgroundColor: activeResolved.baseHex }]} />
                    <Text style={styles.mixSymbolText}>{'+'}</Text>
                    <View style={[styles.mixMiniDot, { backgroundColor: activeResolved.secHex }]} />
                    <Text style={styles.mixSymbolText}>{'→'}</Text>
                    <View style={[styles.mixMiniDot, { backgroundColor: activeResolved.finalHex }]} />
                  </View>

                  <View style={styles.mixRatioBtnsCluster}>
                    {MIX_RATIOS.map((mr) => {
                      const active = Math.abs(activeResolved.mixRatio - mr.value) < 0.05;
                      return (
                        <TouchableOpacity
                          key={mr.label}
                          style={[styles.mixRatioPill, active && styles.mixRatioPillActive]}
                          onPress={() => handleSetMixRatio(mr.value)}
                          activeOpacity={0.8}
                        >
                          <Text
                            style={[
                              styles.mixRatioPillText,
                              active && styles.mixRatioPillTextActive,
                            ]}
                          >
                            {mr.label}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>

                  <TouchableOpacity
                    onPress={handleClearMix}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  >
                    <X size={15} color="#64748B" />
                  </TouchableOpacity>
                </View>
              )}

              {/* Evrensel Alt Tonlar (-3 ↔ +3) — 4 Öğenin Tamamına Uygulanır */}
              <View style={{ marginTop: 12 }}>
                <Text style={styles.subtonesSectionLabel}>
                  {t('settings.station.theme_subtones_label', { target: activeTargetLabel })}
                </Text>
                <View style={styles.subtonesPillBar}>
                  {TONE_STEPS.map((st) => {
                    const stepHex = shiftTrueTone(activeResolved.baseMixedHex, st);
                    const isSelectedStep = activeSlot.step === st;
                    const stepLabel = st > 0 ? `+${st}` : `${st}`;
                    return (
                      <TouchableOpacity
                        key={`tstep_${st}`}
                        style={[
                          styles.subtoneStepBtn,
                          { backgroundColor: stepHex },
                          isSelectedStep && styles.subtoneStepBtnActive,
                        ]}
                        onPress={() => handleSelectStep(st)}
                        activeOpacity={0.85}
                      >
                        <Text style={styles.subtoneStepBtnText}>{stepLabel}</Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>

              {/* Alt Aktif Hex Kodu & Kaydet Butonu (Yanlara Işık Saçma / Glow Yok) */}
              <View style={styles.themeSaveFooterRow}>
                <View style={styles.activeHexBadge}>
                  <Text style={styles.activeHexBadgeText}>
                    {`${activeTargetLabel}: ${activeResolved.finalHex}`}
                  </Text>
                </View>

                <TouchableOpacity
                  style={[
                    styles.saveThemeFlatBtn,
                    { backgroundColor: builtPreviewTheme.primaryHex },
                  ]}
                  onPress={handleSaveTheme}
                  activeOpacity={0.85}
                >
                  {isThemeSaved && (
                    <Check size={15} color="#FFFFFF" strokeWidth={2.6} style={{ marginRight: 5 }} />
                  )}
                  <Text style={styles.saveThemeFlatBtnText}>{t('common.save')}</Text>
                </TouchableOpacity>
              </View>
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  fullScreenOverlay: {
    flex: 1,
    backgroundColor: CALM_THEME.backdrop,
    justifyContent: 'flex-end',
  },
  cardContainer: {
    backgroundColor: CALM_THEME.sheetBg,
    borderTopLeftRadius: CALM_THEME.radiusSheet,
    borderTopRightRadius: CALM_THEME.radiusSheet,
    paddingHorizontal: 18,
    paddingTop: 18,
  },
  consoleHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBottom: 14,
    borderBottomWidth: 1,
    borderBottomColor: CALM_THEME.divider,
  },
  consoleIconBox: {
    width: 42,
    height: 42,
    borderRadius: 14,
    backgroundColor: CALM_THEME.accentSoft,
    borderWidth: 1,
    borderColor: CALM_THEME.accentBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  consoleTitleText: {
    fontSize: 17,
    fontWeight: '700',
    color: CALM_THEME.ink,
    letterSpacing: -0.2,
  },
  consoleSubtitleText: {
    fontSize: 12.5,
    color: CALM_THEME.inkMuted,
    marginTop: 1,
  },
  consoleCloseBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: CALM_THEME.surfaceStrong,
    borderWidth: 1,
    borderColor: CALM_THEME.divider,
    alignItems: 'center',
    justifyContent: 'center',
  },
  googleCard: {
    backgroundColor: CALM_THEME.sheetBg,
    borderRadius: CALM_THEME.radiusCard,
    borderWidth: 1,
    borderColor: CALM_THEME.border,
    padding: 16,
    marginBottom: 14,
  },
  cardHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 12,
  },
  cardIconBox: {
    width: 32,
    height: 32,
    borderRadius: 10,
    backgroundColor: CALM_THEME.accentSoft,
    borderWidth: 1,
    borderColor: CALM_THEME.accentBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardTitleText: {
    fontSize: 14,
    fontWeight: '700',
    color: CALM_THEME.ink,
    letterSpacing: 0.1,
  },
  cardSubText: {
    fontSize: 12,
    color: CALM_THEME.inkMuted,
    marginTop: 1,
  },
  stackedInputText: {
    width: '100%',
    backgroundColor: CALM_THEME.surface,
    borderWidth: 1,
    borderColor: CALM_THEME.border,
    borderRadius: CALM_THEME.radiusControl,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 13.5,
    color: CALM_THEME.ink,
  },
  inlineInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  inlineInputText: {
    flex: 1,
    backgroundColor: CALM_THEME.surface,
    borderWidth: 1,
    borderColor: CALM_THEME.border,
    borderRadius: CALM_THEME.radiusControl,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 13.5,
    color: CALM_THEME.ink,
  },
  inlineAddButton: {
    backgroundColor: CALM_THEME.accent,
    paddingHorizontal: 16,
    paddingVertical: 10.5,
    borderRadius: CALM_THEME.radiusControl,
    alignItems: 'center',
    justifyContent: 'center',
  },
  inlineAddButtonText: {
    color: '#FFFFFF',
    fontSize: 12.5,
    fontWeight: '700',
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  toggleTitle: {
    fontSize: 13.5,
    fontWeight: '600',
    color: CALM_THEME.ink,
  },
  toggleDesc: {
    fontSize: 12,
    color: CALM_THEME.inkMuted,
    marginTop: 2,
  },
  warningNoteBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    backgroundColor: '#FEF3C7',
    borderWidth: 1,
    borderColor: '#FCD34D',
    borderRadius: 10,
    padding: 10,
    marginTop: 10,
  },
  warningNoteText: {
    flex: 1,
    fontSize: 11,
    color: '#92400E',
    lineHeight: 15,
  },
  settingsLogoPreviewWrapper: {
    width: '100%',
    backgroundColor: CALM_THEME.surface,
    borderRadius: CALM_THEME.radiusControl,
    borderWidth: 1,
    borderColor: CALM_THEME.border,
    padding: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  logoLongPressHint: {
    fontSize: 11.5,
    color: CALM_THEME.inkMuted,
    marginTop: 6,
    textAlign: 'center',
  },
  alignControlsRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 12,
    width: '100%',
  },
  alignControlBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: CALM_THEME.sheetBg,
    borderWidth: 1,
    borderColor: CALM_THEME.border,
    borderRadius: CALM_THEME.radiusPill,
    paddingVertical: 8.5,
    gap: 6,
  },
  alignControlBtnActive: {
    backgroundColor: CALM_THEME.accentSoft,
    borderColor: CALM_THEME.accent,
  },
  alignControlBtnText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#64748B',
  },
  snippingToolBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 10,
    paddingVertical: 9,
  },
  snippingToolBtnText: {
    color: '#1F6CE7',
    fontSize: 12,
    fontWeight: '700',
  },
  logoActionBtnDanger: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FECACA',
    borderRadius: 10,
    paddingVertical: 9,
  },
  logoActionBtnDangerText: {
    color: '#DC2626',
    fontSize: 12,
    fontWeight: '700',
  },
  logoPlaceholderBox: {
    width: '100%',
    height: 90,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: '#E2E8F0',
    borderStyle: 'dashed',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#F8FAFC',
  },
  bluePillButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#1F6CE7',
    borderRadius: 10,
    paddingVertical: 9,
  },
  bluePillButtonText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },
  quickChipsLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: '#64748B',
  },
  quickChip: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    marginRight: 6,
  },
  quickChipAdded: {
    backgroundColor: '#F0FDF4',
    borderColor: '#BBF7D0',
  },
  quickChipText: {
    fontSize: 11,
    fontWeight: '600',
  },
  quickChipTextAdded: {
    color: '#16A34A',
  },
  adminItemCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginBottom: 6,
  },
  adminItemName: {
    fontSize: 12,
    fontWeight: '700',
    color: '#1E293B',
  },
  adminItemSub: {
    fontSize: 10,
    color: '#64748B',
    marginTop: 1,
  },
  deleteIconButton: {
    padding: 6,
  },
  // ─── NEW UNIFIED "TEMA" STYLES ──────────────────────────────────────────────
  targetTabsContainer: {
    flexDirection: 'row',
    flexGrow: 1,
    backgroundColor: '#F1F5F9',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    padding: 4,
    gap: 4,
  },
  targetTabBtn: {
    paddingVertical: 7,
    paddingHorizontal: 11,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: 'transparent',
    alignItems: 'center',
    justifyContent: 'center',
  },
  targetTabBtnText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#475569',
  },
  swatchFamilyPill: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  swatchFamilyLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: '#475569',
  },
  swatchDotsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  swatchDotOuter: {
    width: 26,
    height: 26,
    borderRadius: 13,
    padding: 1.5,
    borderWidth: 1.5,
    borderColor: '#CBD5E1',
    alignItems: 'center',
    justifyContent: 'center',
  },
  swatchDotOuterActive: {
    borderWidth: 2,
    borderColor: '#0F172A',
    transform: [{ scale: 1.12 }],
  },
  swatchDotInner: {
    width: '100%',
    height: '100%',
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  swatchBadgeText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '900',
    lineHeight: 13,
  },
  advancedHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  advancedTogglePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  advancedToggleText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#334155',
  },
  customHexMiniBadge: {
    backgroundColor: '#F1F5F9',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  customHexMiniBadgeText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#334155',
    fontFamily: 'monospace',
  },
  advancedExpandedCard: {
    marginTop: 8,
    padding: 11,
    borderRadius: 14,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 10,
  },
  spectrumLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  spectrumTitleText: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#475569',
  },
  spectrumDegreeText: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#475569',
    fontFamily: 'monospace',
  },
  spectrumBarTouchArea: {
    width: '100%',
    height: 28,
    justifyContent: 'center',
    position: 'relative',
  },
  spectrumThumb: {
    position: 'absolute',
    top: 3,
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 2.5,
    borderColor: '#FFFFFF',
  },
  hexInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  hexColorSwatchBox: {
    width: 32,
    height: 32,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: '#CBD5E1',
  },
  hexTextInput: {
    flex: 1,
    height: 34,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 10,
    paddingHorizontal: 10,
    fontSize: 12.5,
    fontWeight: '700',
    color: '#0F172A',
    fontFamily: 'monospace',
  },
  hexApplyBtn: {
    height: 34,
    paddingHorizontal: 13,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  hexApplyBtnText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },
  mixStatusRow: {
    marginTop: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 12,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  mixSwatchesCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  mixMiniDot: {
    width: 15,
    height: 15,
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: '#FFFFFF',
  },
  mixSymbolText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#475569',
  },
  mixRatioBtnsCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  mixRatioPill: {
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 6,
    backgroundColor: '#E2E8F0',
  },
  mixRatioPillActive: {
    backgroundColor: '#0F172A',
  },
  mixRatioPillText: {
    fontSize: 10.5,
    fontWeight: '700',
    color: '#334155',
  },
  mixRatioPillTextActive: {
    color: '#FFFFFF',
  },
  subtonesSectionLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: '#475569',
    marginBottom: 6,
  },
  subtonesPillBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    padding: 4,
    borderRadius: 999,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  subtoneStepBtn: {
    flex: 1,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 2,
    borderColor: 'transparent',
    alignItems: 'center',
    justifyContent: 'center',
  },
  subtoneStepBtnActive: {
    borderColor: '#0F172A',
  },
  subtoneStepBtnText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '800',
  },
  miniPreviewGrid: {
    marginTop: 12,
    gap: 6,
  },
  miniPreviewRow: {
    flexDirection: 'row',
    gap: 6,
  },
  miniPreviewItem: {
    flex: 1,
    paddingVertical: 8,
    paddingHorizontal: 8,
    borderRadius: 11,
    borderWidth: 2,
    borderColor: 'transparent',
    alignItems: 'center',
    justifyContent: 'center',
    opacity: 0.86,
  },
  miniPreviewItemSelected: {
    borderColor: '#0F172A',
    opacity: 1,
  },
  miniPreviewItemText: {
    color: '#FFFFFF',
    fontSize: 11.5,
    fontWeight: '700',
  },
  themeSaveFooterRow: {
    marginTop: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  activeHexBadge: {
    backgroundColor: '#F1F5F9',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  activeHexBadgeText: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#334155',
    fontFamily: 'monospace',
  },
  saveThemeFlatBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderRadius: 11,
    elevation: 0,
    shadowOpacity: 0,
  },
  saveThemeFlatBtnText: {
    color: '#FFFFFF',
    fontSize: 12.5,
    fontWeight: '700',
  },
});
