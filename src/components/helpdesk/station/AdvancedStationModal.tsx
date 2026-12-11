import React from 'react';
import {
  StyleSheet,
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  Modal,
} from 'react-native';
import { Sliders, X } from 'lucide-react-native';
import { AdvancedFeaturesSection } from './AdvancedFeaturesSection';
import { AdvancedFeaturesConfig } from '../types';
import { OrgEntry } from '../../../services/helpDeskService';
import { useTranslation } from '../../../services/i18nService';
import { CALM_THEME } from '../theme/calmTheme';
import { BRAND } from '../../../config/brand';

export interface AdvancedStationModalProps {
  visible: boolean;
  onClose: () => void;
  adminModalHeight: number;
  currentEnterpriseName: string;
  language?: string;
  config: AdvancedFeaturesConfig;
  onSave: (cfg: AdvancedFeaturesConfig) => Promise<'saved' | 'forbidden' | 'failed'>;
  saving: boolean;
  getLabel?: (key: string, tr?: string, en?: string) => string;
  availableOrgs: OrgEntry[];
  hasLiveLicense?: boolean;
  onRequireLiveLicense?: () => void;
}

export const AdvancedStationModal: React.FC<AdvancedStationModalProps> = ({
  visible,
  onClose,
  adminModalHeight,
  currentEnterpriseName,
  language = 'tr',
  config,
  onSave,
  saving,
  getLabel,
  availableOrgs,
  hasLiveLicense = true,
  onRequireLiveLicense,
}) => {
  const { t } = useTranslation();
  const displayEnterpriseName =
    currentEnterpriseName &&
    !currentEnterpriseName.toLowerCase().includes('thewhite') &&
    !currentEnterpriseName.startsWith('blind_')
      ? currentEnterpriseName
      : BRAND.whitechain;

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
          <View style={styles.header}>
            <View style={{ flexDirection: 'row', alignItems: 'center', flex: 1 }}>
              <View style={styles.iconBox}>
                <Sliders size={20} color="#3B82F6" strokeWidth={2.2} />
              </View>
              <View style={{ flex: 1, marginLeft: 10 }}>
                <Text style={styles.titleText}>
                  {t('settings.advanced_features.menu_title')}
                </Text>
                <Text style={styles.subtitleText} numberOfLines={1}>
                  {displayEnterpriseName} • {t('settings.advanced_features.menu_subtitle')}
                </Text>
              </View>
            </View>
            <TouchableOpacity
              style={styles.closeBtn}
              onPress={onClose}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <X size={18} color="#64748B" />
            </TouchableOpacity>
          </View>

          <ScrollView
            style={{ flex: 1, width: '100%' }}
            showsVerticalScrollIndicator={false}
            nestedScrollEnabled={true}
            keyboardShouldPersistTaps="handled"
            overScrollMode="always"
            contentContainerStyle={{ paddingBottom: 240 }}
          >
            <AdvancedFeaturesSection
              config={config}
              onSave={onSave}
              saving={saving}
              language={language}
              getLabel={getLabel}
              availableOrgs={availableOrgs}
              hasLiveLicense={hasLiveLicense}
              onRequireLiveLicense={onRequireLiveLicense}
            />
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
    paddingHorizontal: 20,
    paddingTop: 18,
    paddingBottom: 24,
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: -8 },
    shadowOpacity: 0.14,
    shadowRadius: 20,
    elevation: 20,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingBottom: 14,
    borderBottomWidth: 1,
    borderBottomColor: CALM_THEME.divider,
    marginBottom: 14,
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
  titleText: {
    fontSize: 17,
    fontWeight: '700',
    color: CALM_THEME.ink,
  },
  subtitleText: {
    fontSize: 12.5,
    color: CALM_THEME.inkMuted,
    marginTop: 1,
  },
  closeBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: CALM_THEME.surfaceStrong,
    borderWidth: 1,
    borderColor: CALM_THEME.divider,
    justifyContent: 'center',
    alignItems: 'center',
  },
});
