import React, { useCallback, useState, useEffect } from 'react';
import {
  StyleSheet,
  View,
  Text,
  TouchableOpacity,
  TouchableWithoutFeedback,
  Modal,
  ScrollView,
  NativeModules,
  TextInput,
  Platform,
  KeyboardAvoidingView,
} from 'react-native';
import { AppAlert } from '../../../../services/appAlert';
import { X, User, Copy, Check, Info, Key, ChevronRight } from 'lucide-react-native';
import QRCode from 'react-native-qrcode-svg';
import * as Clipboard from 'expo-clipboard';
import * as LocalAuthentication from 'expo-local-authentication';
import { CryptoService } from '../../../../services/cryptoService';
import { helpDeskService } from '../../../../services/helpDeskService';
import { helpDeskAuthService } from '../../../../services/helpdesk/helpDeskAuthService';
import { useTranslation } from '../../../../services/i18nService';
import { WorkStatusSection } from './WorkStatusSection';
import { RecoveryWordsModal } from './RecoveryWordsModal';
import { CALM_THEME } from '../../theme/calmTheme';

export interface ProfileModalProps {
  visible: boolean;
  onClose: () => void;
  ownWhiteId: string;
  customAlias: string | null;
  onSaveCustomAlias?: (newAlias: string) => void | Promise<void>;
  isAdmin: boolean;
  adminRole: 'founder' | 'global_admin' | 'admin' | 'none';
  isMasterAdmin: boolean;
  isFounder: boolean;
  currentEnterpriseName?: string;
}

const isValidTwoWordName = (name: string | null | undefined): boolean => {
  if (!name) return false;
  const cleaned = name.trim().replace(/[.,/#!$%^&*;:{}=\-_`~()0-9]/g, '');
  const words = cleaned.split(/\s+/).filter(w => w.length >= 2);
  return words.length >= 2;
};

export const ProfileModal: React.FC<ProfileModalProps> = ({
  visible,
  onClose,
  ownWhiteId,
  customAlias,
  onSaveCustomAlias,
  isAdmin,
  adminRole,
  isMasterAdmin,
  isFounder,
  currentEnterpriseName,
}) => {
  const { t } = useTranslation();
  const [membership, setMembership] = useState<{ enterpriseName: string | null; unitName: string | null } | null>(null);
  const [recoverySaved, setRecoverySaved] = useState<boolean | null>(null);
  const [recoveryWords, setRecoveryWords] = useState<string[] | null>(null);
  const [copied, setCopied] = useState(false);
  const [infoVisible, setInfoVisible] = useState(false);
  const [profileNameInput, setProfileNameInput] = useState<string>(customAlias || '');
  const [isSavingName, setIsSavingName] = useState(false);
  const [showRequiredHint, setShowRequiredHint] = useState(false);
  /** Kuruluş ayarı: true ise en az iki kelime ad soyad zorunludur, değilse isteğe bağlıdır. */
  const [isNameRequired, setIsNameRequired] = useState(false);

  useEffect(() => {
    if (visible) {
      setProfileNameInput(customAlias || '');
      setShowRequiredHint(false);
    }
  }, [visible, customAlias]);

  useEffect(() => {
    if (!visible) return;
    void helpDeskService
      .getTenantLoginSettings()
      .then((settings) => setIsNameRequired(settings.allowNameEntry))
      .catch(() => {});
  }, [visible]);

  const effectiveRole: 'founder' | 'global_admin' | 'admin' | 'user' =
    isFounder || adminRole === 'founder'
      ? 'founder'
      : isMasterAdmin || adminRole === 'global_admin'
      ? 'global_admin'
      : isAdmin || adminRole === 'admin'
      ? 'admin'
      : 'user';

  const roleLabel =
    effectiveRole === 'founder'
      ? t('profile.modal.role_founder')
      : effectiveRole === 'global_admin'
      ? t('profile.modal.role_global_admin')
      : effectiveRole === 'admin'
      ? t('profile.modal.role_admin')
      : t('profile.modal.role_user');

  // Saklanan kuruluş ve birim hemen gösterilir, sunucunun yanıtı gelince yenilenir
  useEffect(() => {
    if (!visible) return;
    let mounted = true;
    const read = async () => {
      const own = await helpDeskService.getOwnMembership(isAdmin);
      if (mounted) setMembership(own);
    };
    void (async () => {
      try {
        const saved = await CryptoService.isRecoverySaved();
        if (mounted) setRecoverySaved(saved);
        await read();
        await helpDeskAuthService.syncAuthoritativeRoleFromServer();
        await read();
      } catch (e) {
        console.warn('[ProfileModal] load error:', e);
      }
    })();
    return () => {
      mounted = false;
    };
  }, [visible, isAdmin]);

  const hasId = Boolean(ownWhiteId) && ownWhiteId !== 'anonymous';
  const savedName = (customAlias || '').trim();
  const trimmedInput = profileNameInput.trim();
  const isNameDirty = trimmedInput !== savedName;
  const isNameInputValid = isNameRequired ? isValidTwoWordName(trimmedInput) : true;
  const isCloseBlocked = isNameRequired && !isValidTwoWordName(savedName);

  // Kuruluş ad soyad zorunlu kılmışsa geçerli bir ad kaydedilmeden çıkılamaz
  const handleClose = () => {
    if (isCloseBlocked) {
      setShowRequiredHint(true);
      return;
    }
    onClose();
  };

  const handleSaveProfileName = async () => {
    if (!isNameInputValid) {
      setShowRequiredHint(true);
      return;
    }
    setIsSavingName(true);
    try {
      if (onSaveCustomAlias) await onSaveCustomAlias(trimmedInput);
      else await helpDeskService.setCustomAlias(ownWhiteId, trimmedInput, isAdmin);
      setShowRequiredHint(false);
    } catch (err: any) {
      console.warn('[ProfileModal] action failed:', err);
      AppAlert.alert(t('common.error'), t('profile.modal.save_failed'));
    } finally {
      setIsSavingName(false);
    }
  };

  const handleCopy = async () => {
    if (!ownWhiteId) return;
    await Clipboard.setStringAsync(ownWhiteId);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  // Kurtarma kelimeleri her seferinde parmak izi / yüz ister; tanımlı değilse telefonun PIN'i veya deseni
  const handleOpenRecovery = async () => {
    try {
      const level = await LocalAuthentication.getEnrolledLevelAsync();
      if (level === LocalAuthentication.SecurityLevel.NONE) {
        AppAlert.alert(t('profile.recovery.title'), t('profile.recovery.no_screen_lock'));
        return;
      }
      const result = await LocalAuthentication.authenticateAsync({
        promptMessage: t('profile.recovery.title'),
        cancelLabel: t('common.cancel'),
        disableDeviceFallback: false,
      });
      if (!result.success) return;
      const mnemonic = await CryptoService.getMnemonic();
      if (!mnemonic) throw new Error('no recovery words on this phone');
      // Pencereden önce açılmalı: yeni pencere ekran görüntüsü korumasını açılırken devralır
      await NativeModules.WhiteDeskNotificationModule.setScreenProtected(true);
      setRecoveryWords(mnemonic.trim().split(/\s+/));
    } catch (e) {
      console.warn('[ProfileModal] recovery words error:', e);
      AppAlert.alert(t('profile.recovery.title'), t('profile.modal.auth_failed_title'));
    }
  };

  const closeRecovery = useCallback(() => {
    setRecoveryWords(null);
    void NativeModules.WhiteDeskNotificationModule.setScreenProtected(false);
  }, []);

  const handleRecoveryVerified = async () => {
    closeRecovery();
    await CryptoService.markRecoverySaved();
    setRecoverySaved(true);
  };

  const infoRows = [
    { label: t('profile.modal.role_label'), value: roleLabel },
    { label: t('profile.modal.default_org'), value: membership?.enterpriseName || currentEnterpriseName },
    { label: t('provisioning.section_organization'), value: membership?.unitName },
  ].filter((row) => Boolean(row.value));

  return (
    <Modal
      visible={visible}
      transparent={true}
      animationType="slide"
      statusBarTranslucent={true}
      onRequestClose={handleClose}
    >
      <View style={styles.backdrop}>
        <TouchableWithoutFeedback onPress={handleClose}>
          <View style={StyleSheet.absoluteFillObject} />
        </TouchableWithoutFeedback>

        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={styles.keyboardWrap}
        >
          <View style={styles.sheet}>
            {/* Başlık: profil simgesi + Profil + Kapat */}
            <View style={styles.headerRow}>
              <View style={styles.headerLeftRow}>
                <View style={styles.headerIconBox}>
                  <User size={22} color="#2563EB" strokeWidth={2} />
                </View>
                <Text style={styles.headerTitle}>{t('profile.modal.title')}</Text>
              </View>
              <TouchableOpacity
                onPress={handleClose}
                style={[styles.closeBtn, isCloseBlocked && styles.closeBtnDisabled]}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                activeOpacity={0.7}
                accessibilityLabel={t('common.close')}
              >
                <X size={20} color={isCloseBlocked ? '#CBD5E1' : '#64748B'} strokeWidth={2} />
              </TouchableOpacity>
            </View>
            <View style={styles.headerDivider} />

            <ScrollView
              showsVerticalScrollIndicator={false}
              contentContainerStyle={styles.scrollContent}
              keyboardShouldPersistTaps="handled"
            >
              <View style={styles.column}>
                {/* QR ve altında WhiteDesk kimliği; kimlik gizli değildir, yetki vermez */}
                {hasId && (
                  <View style={styles.idBlock}>
                    <View style={styles.qrWrap}>
                      <QRCode value={ownWhiteId} size={148} color="#0F172A" backgroundColor="#FFFFFF" />
                    </View>
                    <TouchableOpacity
                      onPress={handleCopy}
                      activeOpacity={0.75}
                      style={styles.idRow}
                      accessibilityRole="button"
                      accessibilityLabel={`${t('profile.modal.whitedesk_id_label')} ${ownWhiteId}`}
                      accessibilityHint={t('common.copy')}
                    >
                      <Text style={styles.idText} numberOfLines={1} ellipsizeMode="middle">
                        {ownWhiteId}
                      </Text>
                      {copied ? (
                        <Check size={16} color="#10B981" strokeWidth={2.5} />
                      ) : (
                        <Copy size={16} color="#64748B" strokeWidth={2} />
                      )}
                    </TouchableOpacity>
                  </View>
                )}

                {/* Ad soyad */}
                <View
                  style={[
                    styles.nameInputContainer,
                    showRequiredHint && !isNameInputValid && styles.nameInputContainerError,
                  ]}
                >
                  <TextInput
                    style={styles.nameInput}
                    placeholder={
                      isNameRequired
                        ? t('profile.modal.fullname_placeholder')
                        : t('profile.modal.fullname_placeholder_optional')
                    }
                    placeholderTextColor="#94A3B8"
                    value={profileNameInput}
                    onChangeText={(text) => {
                      setProfileNameInput(text);
                      setShowRequiredHint(false);
                    }}
                    autoCapitalize="words"
                    maxLength={40}
                  />
                  <TouchableOpacity
                    onPress={() => setInfoVisible(true)}
                    style={styles.infoIconBtn}
                    hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                  >
                    <Info size={21} color="#2563EB" strokeWidth={2} />
                  </TouchableOpacity>
                </View>

                {isNameRequired &&
                  (showRequiredHint || (trimmedInput.length > 0 && !isNameInputValid)) && (
                    <Text style={styles.nameHint}>{t('profile.modal.fullname_validation_hint')}</Text>
                  )}

                {isNameDirty && (
                  <TouchableOpacity
                    onPress={handleSaveProfileName}
                    disabled={!isNameInputValid || isSavingName}
                    activeOpacity={0.8}
                    style={[styles.saveBtn, (!isNameInputValid || isSavingName) && styles.saveBtnDisabled]}
                  >
                    <Text style={styles.saveBtnText}>{t('common.save')}</Text>
                  </TouchableOpacity>
                )}

                {/* Kurtarma kelimeleri */}
                <TouchableOpacity
                  onPress={handleOpenRecovery}
                  activeOpacity={0.75}
                  style={styles.lineBox}
                  accessibilityRole="button"
                >
                  <Key size={20} color="#2563EB" strokeWidth={2} style={{ marginRight: 14 }} />
                  <View style={styles.lineTextCol}>
                    <Text style={styles.lineTitle}>{t('profile.recovery.title')}</Text>
                    {recoverySaved !== null && (
                      <Text style={[styles.lineNote, recoverySaved ? styles.noteSaved : styles.noteNotSaved]}>
                        {recoverySaved ? t('profile.recovery.saved') : t('profile.recovery.not_saved')}
                      </Text>
                    )}
                  </View>
                  <ChevronRight size={20} color="#94A3B8" strokeWidth={2} />
                </TouchableOpacity>

                {/* Çalışma durumu: kullanıcı bilet karşılamadığı için görmez */}
                {effectiveRole !== 'user' && <WorkStatusSection />}

                {/* Ünvan, kuruluş, birim */}
                <View style={styles.infoBox}>
                  {infoRows.map((row, index) => (
                    <View key={row.label} style={[styles.infoRow, index > 0 && styles.infoRowLine]}>
                      <Text style={styles.infoLabel}>{row.label}</Text>
                      <Text style={[styles.infoValue, index === 0 && styles.infoValueRole]} numberOfLines={2}>
                        {row.value}
                      </Text>
                    </View>
                  ))}
                </View>
              </View>
            </ScrollView>
          </View>
        </KeyboardAvoidingView>

        {recoveryWords && (
          <RecoveryWordsModal words={recoveryWords} onClose={closeRecovery} onVerified={handleRecoveryVerified} />
        )}

        {/* Ad soyad bilgi penceresi */}
        <Modal
          visible={infoVisible}
          transparent={true}
          animationType="fade"
          onRequestClose={() => setInfoVisible(false)}
        >
          <TouchableOpacity
            style={styles.infoOverlay}
            activeOpacity={1}
            onPress={() => setInfoVisible(false)}
          >
            <View style={styles.infoCard}>
              <View style={styles.infoHeaderRow}>
                <Info size={20} color="#2563EB" strokeWidth={2.2} style={{ marginRight: 8 }} />
                <Text style={styles.infoDesc}>{t('identity.modal.subtitle_name_allowed')}</Text>
              </View>
              <TouchableOpacity
                onPress={() => setInfoVisible(false)}
                style={styles.infoOkBtn}
                activeOpacity={0.8}
              >
                <Text style={styles.infoOkBtnText}>{t('common.ok')}</Text>
              </TouchableOpacity>
            </View>
          </TouchableOpacity>
        </Modal>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.48)',
    justifyContent: 'flex-end',
  },
  keyboardWrap: {
    width: '100%',
    maxHeight: '88%',
    justifyContent: 'flex-end',
  },
  sheet: {
    width: '100%',
    maxHeight: '100%',
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    overflow: 'hidden',
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: -10 },
    shadowOpacity: 0.14,
    shadowRadius: 24,
    elevation: 24,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 22,
    paddingTop: 18,
    paddingBottom: 14,
  },
  headerLeftRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
  },
  headerIconBox: {
    width: 44,
    height: 44,
    borderRadius: 14,
    backgroundColor: CALM_THEME.accentSoft,
    borderWidth: 1,
    borderColor: CALM_THEME.accentBorder,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  headerTitle: {
    fontSize: 17,
    fontWeight: '700',
    color: CALM_THEME.ink,
  },
  closeBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: CALM_THEME.surfaceStrong,
    borderWidth: 1,
    borderColor: CALM_THEME.divider,
  },
  closeBtnDisabled: {
    opacity: 0.6,
  },
  headerDivider: {
    height: 1,
    marginHorizontal: 22,
    backgroundColor: CALM_THEME.divider,
  },
  scrollContent: {
    alignItems: 'center',
    paddingHorizontal: 22,
    paddingTop: 20,
    paddingBottom: 36,
  },
  column: {
    width: '100%',
    maxWidth: 400,
    alignItems: 'center',
  },
  infoBox: {
    width: '100%',
    marginTop: 16,
    paddingHorizontal: 18,
    paddingVertical: 4,
    backgroundColor: CALM_THEME.sheetBg,
    borderWidth: 1,
    borderColor: CALM_THEME.border,
    borderRadius: CALM_THEME.radiusCard,
  },
  infoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
  },
  infoRowLine: {
    borderTopWidth: 1,
    borderTopColor: CALM_THEME.divider,
  },
  infoLabel: {
    marginRight: 16,
    fontSize: 14,
    color: CALM_THEME.inkMuted,
  },
  infoValue: {
    flex: 1,
    textAlign: 'right',
    fontSize: 14,
    fontWeight: '600',
    color: CALM_THEME.ink,
  },
  infoValueRole: {
    color: CALM_THEME.accent,
  },
  lineBox: {
    width: '100%',
    minHeight: 64,
    marginTop: 16,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: CALM_THEME.surface,
    borderWidth: 1,
    borderColor: CALM_THEME.border,
    borderRadius: CALM_THEME.radiusCard,
    paddingHorizontal: 18,
    paddingVertical: 12,
  },
  lineTextCol: {
    flex: 1,
  },
  lineTitle: {
    fontSize: 15,
    fontWeight: '600',
    color: CALM_THEME.ink,
  },
  lineNote: {
    fontSize: 13,
    color: CALM_THEME.inkMuted,
  },
  noteSaved: {
    color: '#047857',
  },
  noteNotSaved: {
    color: '#B45309',
  },
  idBlock: {
    width: '100%',
    alignItems: 'center',
    marginBottom: 16,
  },
  qrWrap: {
    padding: 12,
    borderRadius: CALM_THEME.radiusCard,
    borderWidth: 1,
    borderColor: CALM_THEME.border,
    backgroundColor: CALM_THEME.sheetBg,
  },
  idRow: {
    maxWidth: '100%',
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  idText: {
    flexShrink: 1,
    fontSize: 12,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    color: '#334155',
  },
  nameInputContainer: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: CALM_THEME.surface,
    borderWidth: 1,
    borderColor: CALM_THEME.border,
    borderRadius: CALM_THEME.radiusCard,
    paddingHorizontal: 18,
    paddingVertical: 4,
  },
  nameInputContainerError: {
    borderColor: '#DC2626',
  },
  nameInput: {
    flex: 1,
    fontSize: 16,
    color: '#0F172A',
    paddingVertical: 12,
  },
  infoIconBtn: {
    marginLeft: 8,
  },
  nameHint: {
    alignSelf: 'flex-start',
    fontSize: 12,
    color: '#DC2626',
    marginTop: 6,
    fontWeight: '500',
  },
  saveBtn: {
    width: '100%',
    height: 50,
    borderRadius: 18,
    backgroundColor: '#2563EB',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 10,
  },
  saveBtnDisabled: {
    backgroundColor: '#CBD5E1',
  },
  saveBtnText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  infoOverlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.5)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  infoCard: {
    width: '100%',
    maxWidth: 340,
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 20,
  },
  infoHeaderRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginBottom: 16,
  },
  infoDesc: {
    flex: 1,
    fontSize: 14,
    color: '#334155',
    lineHeight: 20,
  },
  infoOkBtn: {
    alignSelf: 'flex-end',
    paddingHorizontal: 18,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: '#2563EB',
  },
  infoOkBtnText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#FFFFFF',
  },
});
