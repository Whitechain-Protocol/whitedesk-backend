import React from 'react';
import {
  StyleSheet,
  View,
  Text,
  TouchableOpacity,
  Modal,
} from 'react-native';
import {
  User,
  Users,
  Settings,
  Sliders,
  Layers,
  Sparkles,
  ShieldCheck,
  BookOpen,
  LogOut,
  Database,
  SearchCheck,
  CreditCard,
} from 'lucide-react-native';
import { useTranslation } from '../../../../services/i18nService';
import { CALM_THEME } from '../../theme/calmTheme';

export interface AdminNavigationMenuModalProps {
  visible: boolean;
  onClose: () => void;
  safeTop: number;
  isAdmin: boolean;
  isMasterAdmin: boolean;
  isFounder?: boolean;
  adminRole?: string;
  language?: string;
  onOpenProfile: () => void;
  onOpenProvisioning: () => void;
  onOpenLicense?: () => void;
  onOpenSettings: () => void;
  onOpenAdvancedFeatures: () => void;
  onOpenSdkIntegration: () => void;
  onOpenHarvestModal?: () => void;
  onOpenAuditModal?: () => void;
  onOpenAdminRatings: () => void;
  onOpenSecurityPrivacy: () => void;
  onOpenAdminGuide: () => void;
  onOpenUserGuide: () => void;
  onOpenUserPrefs: () => void;
  onSignOut: () => void;
}

export const AdminNavigationMenuModal: React.FC<AdminNavigationMenuModalProps> = ({
  visible,
  onClose,
  safeTop,
  isAdmin,
  isMasterAdmin,
  isFounder = false,
  adminRole = 'none',
  language = 'tr',
  onOpenProfile,
  onOpenProvisioning,
  onOpenLicense,
  onOpenSettings,
  onOpenAdvancedFeatures,
  onOpenSdkIntegration,
  onOpenHarvestModal,
  onOpenAuditModal,
  onOpenAdminRatings,
  onOpenSecurityPrivacy,
  onOpenAdminGuide,
  onOpenUserGuide,
  onOpenUserPrefs,
  onSignOut,
}) => {
  const { t } = useTranslation();
  return (
    <Modal
      visible={visible}
      transparent={true}
      animationType="fade"
      statusBarTranslucent={true}
      onRequestClose={onClose}
    >
      <View style={styles.overlay}>
        <TouchableOpacity
          style={StyleSheet.absoluteFillObject}
          activeOpacity={1}
          onPress={onClose}
        />
        <View style={[styles.popupContainer, { top: safeTop + 54 }]}>
          {/* 1. Profil (Kullanıcı & Yönetici Ortak İlk Sıra) */}
          <TouchableOpacity
            style={styles.menuItem}
            onPress={() => {
              onClose();
              onOpenProfile();
            }}
            activeOpacity={0.65}
          >
            <User size={16} color="#4A5568" strokeWidth={2} style={styles.menuIcon} />
            <Text style={styles.menuText}>{t('admin.nav_menu.profile')}</Text>
          </TouchableOpacity>

          {/* 1.2 Lisans & Abonelik (YALNIZCA GLOBAL ADMIN GÖRÜR - Kullanıcı ve normal adminlerde ASLA listelenmez) */}
          {(isMasterAdmin || isFounder || adminRole === 'global_admin' || adminRole === 'founder') && onOpenLicense && (
            <TouchableOpacity
              style={styles.menuItem}
              onPress={() => {
                onClose();
                onOpenLicense();
              }}
              activeOpacity={0.65}
            >
              <CreditCard size={16} color="#4A5568" strokeWidth={2} style={styles.menuIcon} />
              <Text style={styles.menuText}>
                {t('admin.nav_menu.license')}
              </Text>
            </TouchableOpacity>
          )}

          {/* Profil / Statü Ayracı */}
          <View style={styles.divider} />

          {isAdmin ? (
            <>
              {/* 2. Provizyon Konsolu: yetki veren yer, yalnızca Küresel Yönetici ve Kurucu görür */}
              {(isMasterAdmin || isFounder || adminRole === 'global_admin' || adminRole === 'founder') && (
                <TouchableOpacity
                  style={styles.menuItem}
                  onPress={() => {
                    onClose();
                    onOpenProvisioning();
                  }}
                  activeOpacity={0.65}
                >
                  <ShieldCheck size={16} color="#4A5568" strokeWidth={2} style={styles.menuIcon} />
                  <Text style={styles.menuText}>{t('admin.nav_menu.provisioning')}</Text>
                </TouchableOpacity>
              )}

              {/* 3. Kuruluş Ayarları */}
              <TouchableOpacity
                style={styles.menuItem}
                onPress={() => {
                  onClose();
                  onOpenSettings();
                }}
                activeOpacity={0.65}
              >
                <Settings size={16} color="#4A5568" strokeWidth={2} style={styles.menuIcon} />
                <Text style={styles.menuText}>{t('admin.nav_menu.org_settings')}</Text>
              </TouchableOpacity>

              {/* 4. Gelişmiş Özellikler */}
              <TouchableOpacity
                style={styles.menuItem}
                onPress={() => {
                  onClose();
                  onOpenAdvancedFeatures();
                }}
                activeOpacity={0.65}
              >
                <Sliders size={16} color="#4A5568" strokeWidth={2} style={styles.menuIcon} />
                <Text style={styles.menuText}>
                  {t('admin.nav_menu.advanced_features')}
                </Text>
              </TouchableOpacity>

              {/* 5. SDK Entegrasyonları */}
              <TouchableOpacity
                style={styles.menuItem}
                onPress={() => {
                  onClose();
                  onOpenSdkIntegration();
                }}
                activeOpacity={0.65}
              >
                <Layers size={16} color="#4A5568" strokeWidth={2} style={styles.menuIcon} />
                <Text style={styles.menuText}>{t('admin.nav_menu.sdk_integrations')}</Text>
              </TouchableOpacity>

              {/* 5.1 Federal Veri Hasadı (Global Admin & Kurucu) */}
              {(isMasterAdmin || isFounder || adminRole === 'global_admin' || adminRole === 'founder') && onOpenHarvestModal && (
                <TouchableOpacity
                  style={styles.menuItem}
                  onPress={() => {
                    onClose();
                    onOpenHarvestModal();
                  }}
                  activeOpacity={0.65}
                >
                  <Database size={16} color="#4A5568" strokeWidth={2} style={styles.menuIcon} />
                  <Text style={styles.menuText}>
                    {t('admin.nav_menu.federal_harvest')}
                  </Text>
                </TouchableOpacity>
              )}

              {/* 5.2 FDH Sorgulama (Global Admin & Kurucu) */}
              {(isMasterAdmin || isFounder || adminRole === 'global_admin' || adminRole === 'founder') && onOpenAuditModal && (
                <TouchableOpacity
                  style={styles.menuItem}
                  onPress={() => {
                    onClose();
                    onOpenAuditModal();
                  }}
                  activeOpacity={0.65}
                >
                  <SearchCheck size={16} color="#4A5568" strokeWidth={2} style={styles.menuIcon} />
                  <Text style={styles.menuText}>{t('admin.nav_menu.fdh_audit')}</Text>
                </TouchableOpacity>
              )}

              {/* 6. Yönetici Değerlendirmeleri */}
              {isMasterAdmin && (
                <TouchableOpacity
                  style={styles.menuItem}
                  onPress={() => {
                    onClose();
                    onOpenAdminRatings();
                  }}
                  activeOpacity={0.65}
                >
                  <Sparkles size={16} color="#4A5568" strokeWidth={2} style={styles.menuIcon} />
                  <Text style={styles.menuText}>{t('admin.nav_menu.admin_ratings')}</Text>
                </TouchableOpacity>
              )}


              {/* 7. Gizlilik & Güvenlik */}
              <TouchableOpacity
                style={styles.menuItem}
                onPress={() => {
                  onClose();
                  onOpenSecurityPrivacy();
                }}
                activeOpacity={0.65}
              >
                <ShieldCheck size={16} color="#4A5568" strokeWidth={2} style={styles.menuIcon} />
                <Text style={styles.menuText}>
                  {t('admin.nav_menu.security_privacy')}
                </Text>
              </TouchableOpacity>

              {/* 8. Yönetici Kılavuzu */}
              <TouchableOpacity
                style={styles.menuItem}
                onPress={() => {
                  onClose();
                  onOpenAdminGuide();
                }}
                activeOpacity={0.65}
              >
                <BookOpen size={16} color="#4A5568" strokeWidth={2} style={styles.menuIcon} />
                <Text style={styles.menuText}>
                  {t('admin.nav_menu.admin_guide')}
                </Text>
              </TouchableOpacity>

              {/* 9. Kullanım Kılavuzu */}
              <TouchableOpacity
                style={styles.menuItem}
                onPress={() => {
                  onClose();
                  onOpenUserGuide();
                }}
                activeOpacity={0.65}
              >
                <BookOpen size={16} color="#4A5568" strokeWidth={2} style={styles.menuIcon} />
                <Text style={styles.menuText}>
                  {t('admin.nav_menu.user_guide')}
                </Text>
              </TouchableOpacity>
            </>
          ) : (
            <>
              {/* 1. Gelişmiş Tercihler */}
              <TouchableOpacity
                style={styles.menuItem}
                onPress={() => {
                  onClose();
                  onOpenUserPrefs();
                }}
                activeOpacity={0.65}
              >
                <Sliders size={16} color="#4A5568" strokeWidth={2} style={styles.menuIcon} />
                <Text style={styles.menuText}>
                  {t('admin.nav_menu.user_prefs')}
                </Text>
              </TouchableOpacity>

              {/* 2. Gizlilik & Güvenlik */}
              <TouchableOpacity
                style={styles.menuItem}
                onPress={() => {
                  onClose();
                  onOpenSecurityPrivacy();
                }}
                activeOpacity={0.65}
              >
                <ShieldCheck size={16} color="#4A5568" strokeWidth={2} style={styles.menuIcon} />
                <Text style={styles.menuText}>
                  {t('admin.nav_menu.security_privacy')}
                </Text>
              </TouchableOpacity>

              {/* 4. Kullanım Kılavuzu */}
              <TouchableOpacity
                style={styles.menuItem}
                onPress={() => {
                  onClose();
                  onOpenUserGuide();
                }}
                activeOpacity={0.65}
              >
                <BookOpen size={16} color="#4A5568" strokeWidth={2} style={styles.menuIcon} />
                <Text style={styles.menuText}>
                  {t('admin.nav_menu.user_guide')}
                </Text>
              </TouchableOpacity>
            </>
          )}

          {/* Divider */}
          <View style={styles.divider} />

          {/* Sign Out */}
          <TouchableOpacity
            style={[styles.menuItem, styles.menuItemWipe]}
            onPress={() => {
              onClose();
              onSignOut();
            }}
            activeOpacity={0.65}
          >
            <LogOut size={16} color="#EF4444" strokeWidth={2} style={styles.menuIcon} />
            <Text style={[styles.menuText, styles.menuTextWipe]}>
              {t('admin.nav_menu.sign_out')}
            </Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.24)',
  },
  popupContainer: {
    position: 'absolute',
    right: 16,
    width: 260,
    backgroundColor: CALM_THEME.sheetBg,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: CALM_THEME.border,
    paddingVertical: 8,
    paddingHorizontal: 6,
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.14,
    shadowRadius: 24,
    elevation: 12,
  },
  menuItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 11,
    paddingHorizontal: 14,
    marginHorizontal: 4,
    marginVertical: 1.5,
    borderRadius: CALM_THEME.radiusControl,
  },
  menuIcon: {
    marginRight: 14,
  },
  menuText: {
    fontSize: 14.5,
    color: CALM_THEME.ink,
    fontWeight: '500',
    letterSpacing: -0.1,
  },
  divider: {
    height: 1,
    backgroundColor: CALM_THEME.divider,
    marginHorizontal: 12,
    marginVertical: 6,
  },
  menuItemWipe: {
    backgroundColor: CALM_THEME.dangerSoft,
    borderWidth: 1,
    borderColor: CALM_THEME.dangerBorder,
  },
  menuTextWipe: {
    color: CALM_THEME.danger,
    fontWeight: '600',
  },
});
