import React, { useState, useEffect } from 'react';
import { CALM_THEME } from '../theme/calmTheme';
import {
  StyleSheet,
  View,
  Text,
  TouchableOpacity,
  Modal,
  Switch,
  ActivityIndicator,
} from 'react-native';
import {
  Sliders,
  Phone,
  Mic,
  Radio,
  Monitor,
  FileCheck2,
  ShieldCheck,
  X,
  CheckCircle2,
} from 'lucide-react-native';
import { AdvancedFeaturesConfig, UserAdvancedPreferences } from '../types';
import { resolveUserPreferenceLocks, UserToggleState } from '../../../services/helpdesk/featurePolicyResolver';

interface UserPreferencesModalProps {
  visible: boolean;
  onClose: () => void;
  preferences: UserAdvancedPreferences;
  advancedConfig?: AdvancedFeaturesConfig;
  hasLiveLicense?: boolean;
  onSave: (newPrefs: UserAdvancedPreferences) => Promise<void>;
  language: string;
  getLabel: (key: string, tr?: string, en?: string) => string;
}

export const UserPreferencesModal: React.FC<UserPreferencesModalProps> = ({
  visible,
  onClose,
  preferences: initialPrefs,
  advancedConfig,
  hasLiveLicense = true,
  onSave,
  getLabel,
}) => {
  const [prefs, setPrefs] = useState<UserAdvancedPreferences>(initialPrefs);
  const [saving, setSaving] = useState(false);
  const [savedToast, setSavedToast] = useState(false);

  useEffect(() => {
    setPrefs(initialPrefs);
  }, [initialPrefs, visible]);

  const locks = resolveUserPreferenceLocks(advancedConfig, prefs, hasLiveLicense);

  const handleToggle = (key: keyof UserAdvancedPreferences, val: boolean, lockState: UserToggleState) => {
    if (lockState.locked) return;
    setPrefs((prev) => ({ ...prev, [key]: val }));
  };

  const handleSave = async () => {
    setSaving(true);
    await onSave(prefs);
    setSaving(false);
    setSavedToast(true);
    setTimeout(() => {
      setSavedToast(false);
      onClose();
    }, 1000);
  };

  const renderSwitch = (
    key: keyof UserAdvancedPreferences,
    lockState: UserToggleState,
    activeTrack = '#93C5FD',
    activeThumb = '#3B82F6'
  ) => (
    <Switch
      value={lockState.value}
      disabled={lockState.locked}
      onValueChange={(v) => handleToggle(key, v, lockState)}
      trackColor={
        lockState.locked
          ? { false: '#E2E8F0', true: '#CBD5E1' }
          : { false: '#CBD5E1', true: activeTrack }
      }
      thumbColor={lockState.locked ? '#94A3B8' : lockState.value ? activeThumb : '#FFFFFF'}
    />
  );

  return (
    <Modal
      visible={visible}
      transparent={true}
      animationType="fade"
      statusBarTranslucent={true}
      onRequestClose={onClose}
    >
      <View style={styles.overlay}>
        <TouchableOpacity style={StyleSheet.absoluteFill} activeOpacity={1} onPress={onClose} />
        <View style={styles.modalCard}>
          {/* Header */}
          <View style={styles.headerRow}>
            <View style={{ flexDirection: 'row', alignItems: 'center', flex: 1 }}>
              <View style={styles.iconBox}>
                <Sliders size={18} color="#3B82F6" strokeWidth={2.2} />
              </View>
              <View style={{ flex: 1, marginLeft: 10 }}>
                <Text style={styles.title}>
                  {getLabel('settings.advanced_features.user_preferences.title')}
                </Text>
                <Text style={styles.subtitle} numberOfLines={1}>
                  {getLabel('settings.advanced_features.user_preferences.subtitle')}
                </Text>
              </View>
            </View>
            <TouchableOpacity onPress={onClose} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
              <X size={18} color="#64748B" />
            </TouchableOpacity>
          </View>

          {/* Success Toast */}
          {savedToast && (
            <View style={styles.toast}>
              <CheckCircle2 size={15} color="#2563EB" style={{ marginRight: 6 }} />
              <Text style={styles.toastText}>
                {getLabel('settings.advanced_features.user_preferences.saved_toast')}
              </Text>
            </View>
          )}

          {/* 1. Sesli Görüşme */}
          <View style={[styles.itemRow, locks.voiceCall.locked && styles.itemRowLocked]}>
            <View style={styles.itemIcon}>
              <Phone size={16} color={locks.voiceCall.locked ? '#94A3B8' : '#3B82F6'} strokeWidth={2.2} />
            </View>
            <View style={{ flex: 1, marginLeft: 10 }}>
              <Text style={styles.itemTitle}>
                {getLabel('settings.advanced_features.user_preferences.voice_label')}
              </Text>
              <Text style={styles.itemDesc}>
                {getLabel('settings.advanced_features.user_preferences.voice_desc')}
              </Text>
            </View>
            {renderSwitch('voiceCallEnabled', locks.voiceCall)}
          </View>

          {/* 2. Bilet İçi Bas-Konuş */}
          <View style={[styles.itemRow, locks.ticketPtt.locked && styles.itemRowLocked]}>
            <View style={styles.itemIcon}>
              <Mic size={16} color={locks.ticketPtt.locked ? '#94A3B8' : '#3B82F6'} strokeWidth={2.2} />
            </View>
            <View style={{ flex: 1, marginLeft: 10 }}>
              <Text style={styles.itemTitle}>
                {getLabel('settings.advanced_features.user_preferences.ptt_label')}
              </Text>
              <Text style={styles.itemDesc}>
                {getLabel('settings.advanced_features.user_preferences.ptt_desc')}
              </Text>
            </View>
            {renderSwitch('pushToTalkEnabled', locks.ticketPtt)}
          </View>

          {/* 3. Telsiz Yayını */}
          <View style={[styles.itemRow, locks.radioBroadcast.locked && styles.itemRowLocked]}>
            <View style={[styles.itemIcon, { backgroundColor: locks.radioBroadcast.locked ? '#F1F5F9' : '#F0FDF4' }]}>
              <Radio size={16} color={locks.radioBroadcast.locked ? '#94A3B8' : '#16A34A'} strokeWidth={2.2} />
            </View>
            <View style={{ flex: 1, marginLeft: 10 }}>
              <Text style={styles.itemTitle}>
                {getLabel('settings.advanced_features.user_preferences.radio_label')}
              </Text>
              <Text style={styles.itemDesc}>
                {getLabel('settings.advanced_features.user_preferences.radio_desc')}
              </Text>
            </View>
            {renderSwitch('radioBroadcastEnabled', locks.radioBroadcast, '#86EFAC', '#16A34A')}
          </View>

          {/* 4. Uzak Masaüstü */}
          <View style={[styles.itemRow, locks.remoteDesktop.locked && styles.itemRowLocked]}>
            <View style={styles.itemIcon}>
              <Monitor size={16} color={locks.remoteDesktop.locked ? '#94A3B8' : '#3B82F6'} strokeWidth={2.2} />
            </View>
            <View style={{ flex: 1, marginLeft: 10 }}>
              <Text style={styles.itemTitle}>
                {getLabel('settings.advanced_features.user_preferences.rd_label')}
              </Text>
              <Text style={styles.itemDesc}>
                {getLabel('settings.advanced_features.user_preferences.rd_desc')}
              </Text>
            </View>
            {renderSwitch('remoteDesktopEnabled', locks.remoteDesktop)}
          </View>

          {/* 5. Makbuzu Otomatik İndir */}
          <View style={[styles.itemRow, locks.autoDownloadReceipt.locked && styles.itemRowLocked]}>
            <View style={styles.itemIcon}>
              <FileCheck2 size={16} color={locks.autoDownloadReceipt.locked ? '#94A3B8' : '#3B82F6'} strokeWidth={2.2} />
            </View>
            <View style={{ flex: 1, marginLeft: 10 }}>
              <Text style={styles.itemTitle}>
                {getLabel('settings.advanced_features.user_preferences.receipt_label')}
              </Text>
              <Text style={styles.itemDesc}>
                {getLabel('settings.advanced_features.user_preferences.receipt_desc')}
              </Text>
            </View>
            {renderSwitch('autoDownloadReceipt', locks.autoDownloadReceipt)}
          </View>

          {/* 6. Hassas Veri Maskeleme */}
          <View style={[styles.itemRow, { borderBottomWidth: 0 }, locks.piiRedaction.locked && styles.itemRowLocked]}>
            <View style={styles.itemIcon}>
              <ShieldCheck size={16} color={locks.piiRedaction.locked ? '#94A3B8' : '#3B82F6'} strokeWidth={2.2} />
            </View>
            <View style={{ flex: 1, marginLeft: 10 }}>
              <Text style={styles.itemTitle}>
                {getLabel('settings.advanced_features.user_preferences.pii_label')}
              </Text>
              <Text style={styles.itemDesc}>
                {getLabel('settings.advanced_features.user_preferences.pii_desc')}
              </Text>
            </View>
            {renderSwitch('piiRedactionEnabled', locks.piiRedaction)}
          </View>

          {/* Buttons */}
          <View style={styles.actionRow}>
            <TouchableOpacity
              style={styles.cancelBtn}
              onPress={onClose}
              activeOpacity={0.7}
            >
              <Text style={styles.cancelBtnText}>
                {getLabel('common.cancel')}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.saveBtn, saving && { opacity: 0.6 }]}
              onPress={handleSave}
              disabled={saving}
              activeOpacity={0.7}
            >
              {saving ? (
                <ActivityIndicator size="small" color="#FFFFFF" />
              ) : (
                <Text style={styles.saveBtnText}>
                  {getLabel('common.save')}
                </Text>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: CALM_THEME.backdrop,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  modalCard: {
    width: '100%',
    maxWidth: 420,
    backgroundColor: CALM_THEME.sheetBg,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: CALM_THEME.border,
    padding: 20,
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.14,
    shadowRadius: 20,
    elevation: 10,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 14,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: CALM_THEME.divider,
  },
  iconBox: {
    width: 42,
    height: 42,
    borderRadius: 14,
    backgroundColor: CALM_THEME.accentSoft,
    borderWidth: 1,
    borderColor: CALM_THEME.accentBorder,
    justifyContent: 'center',
    alignItems: 'center',
  },
  title: {
    fontSize: 17,
    fontWeight: '700',
    color: CALM_THEME.ink,
  },
  subtitle: {
    fontSize: 12,
    color: CALM_THEME.inkMuted,
    marginTop: 1,
  },
  toast: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: CALM_THEME.accentSoft,
    borderWidth: 1,
    borderColor: CALM_THEME.accentBorder,
    padding: 10,
    borderRadius: CALM_THEME.radiusPill,
    marginBottom: 12,
  },
  toastText: {
    fontSize: 12,
    fontWeight: '600',
    color: CALM_THEME.accent,
  },
  itemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: CALM_THEME.divider,
  },
  itemRowLocked: {
    opacity: 0.52,
  },
  itemIcon: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: CALM_THEME.accentSoft,
    borderWidth: 1,
    borderColor: CALM_THEME.accentBorder,
    justifyContent: 'center',
    alignItems: 'center',
  },
  itemTitle: {
    fontSize: 13.5,
    fontWeight: '600',
    color: CALM_THEME.ink,
  },
  itemDesc: {
    fontSize: 12,
    color: CALM_THEME.inkMuted,
    marginTop: 1,
  },
  actionRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 14,
  },
  cancelBtn: {
    flex: 1,
    paddingVertical: 11,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#F8FAFC',
  },
  cancelBtnText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#64748B',
  },
  saveBtn: {
    flex: 1,
    paddingVertical: 11,
    borderRadius: 12,
    backgroundColor: '#3B82F6',
    alignItems: 'center',
    justifyContent: 'center',
  },
  saveBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#FFFFFF',
  },
});
