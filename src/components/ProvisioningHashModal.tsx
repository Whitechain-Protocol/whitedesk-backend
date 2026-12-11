import React, { useState, useEffect } from 'react';
import {
  StyleSheet,
  View,
  Text,
  Modal,
  TouchableOpacity,
  ScrollView,
  Share,
  ActivityIndicator,
  Dimensions,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import {
  X,
  Crown,
  Users,
  User,
  Building2,
  Layers,
  Grid,
  Check,
  Copy,
  Share2,
  ShieldCheck,
  Tag,
} from 'lucide-react-native';
import { helpDeskService } from '../services/helpDeskService';
import { useTranslation } from '../services/i18nService';
import QRCode from 'react-native-qrcode-svg';
import { ALL_APPS_SENTINEL as ALL_APPS, generateProvisionCode } from '../services/helpdesk/provisioningRequest';

export type ProvisionRoleType = 'global_admin' | 'admin' | 'user';

export interface ProvisioningHashModalProps {
  visible: boolean;
  onClose: () => void;
  isFounder: boolean;
  enterpriseBlindId: string;
  enterpriseName: string;
  ownWhiteId?: string;
  currentAdminAlias?: string;
  initialRole?: ProvisionRoleType;
  tenants?: Array<{ enterprise_blind_id: string; name: string }>;
  orgs?: Array<{ unit_id: string; name: string }>;
  apps?: Array<{ app_id: string; name: string; unit_id?: string }>;
  availableCategories?: Array<{ id: string; labelTr?: string; labelEn?: string; unit_id?: string }>;
  onHashCreated?: (role: ProvisionRoleType, hash: string) => void;
}

export function ProvisioningHashModal({
  visible,
  onClose,
  isFounder,
  enterpriseBlindId,
  enterpriseName,
  ownWhiteId = '',
  currentAdminAlias = '',
  initialRole = 'admin',
  tenants = [],
  orgs = [],
  apps = [],
  availableCategories = [],
  onHashCreated,
}: ProvisioningHashModalProps) {
  const { t, language } = useTranslation();
  const [selectedRole, setSelectedRole] = useState<ProvisionRoleType>(initialRole);
  const [selectedTenantBlindId, setSelectedTenantBlindId] = useState<string>(enterpriseBlindId);
  const [selectedOrgId, setSelectedOrgId] = useState<string>('default');
  const [selectedAppId, setSelectedAppId] = useState<string>(ALL_APPS);
  const [selectedCategoryIds, setSelectedCategoryIds] = useState<string[]>([]);

  const [availableTenants, setAvailableTenants] = useState<Array<{ enterprise_blind_id: string; name: string }>>(tenants);
  const [availableOrgs, setAvailableOrgs] = useState<Array<{ unit_id: string; name: string }>>(orgs);
  const [availableApps, setAvailableApps] = useState<Array<{ app_id: string; name: string }>>(apps);
  const [catList, setCatList] = useState<Array<{ id: string; labelTr?: string; labelEn?: string; unit_id?: string }>>(availableCategories);

  const [generatedHash, setGeneratedHash] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);
  const [genError, setGenError] = useState<string>('');

  // Sync inputs on open
  useEffect(() => {
    if (visible) {
      setSelectedRole(initialRole);
      setSelectedTenantBlindId(enterpriseBlindId);
      setSelectedOrgId('default');
      setSelectedAppId(ALL_APPS);
      setSelectedCategoryIds([]);
      setGeneratedHash('');
      setGenError('');
      setCopied(false);

      void loadContextData();
    }
  }, [visible, enterpriseBlindId, initialRole]);

  const loadContextData = async () => {
    try {
      if (isFounder && (!tenants || tenants.length === 0)) {
        const fetchedTenants = await helpDeskService.getAllTenants();
        if (fetchedTenants && fetchedTenants.length > 0) {
          setAvailableTenants(fetchedTenants.map((t: any) => ({
            enterprise_blind_id: t.enterprise_blind_id,
            name: t.name,
          })));
        }
      } else if (tenants && tenants.length > 0) {
        setAvailableTenants(tenants);
      }

      if (orgs && orgs.length > 0) {
        setAvailableOrgs(orgs);
      } else if (enterpriseBlindId) {
        const fetchedOrgs = await helpDeskService.getOrgsList(enterpriseBlindId);
        if (fetchedOrgs) {
          setAvailableOrgs(fetchedOrgs.map((o: any) => ({ unit_id: o.unit_id, name: o.name })));
        }
      }

      if (apps && apps.length > 0) {
        setAvailableApps(apps);
      } else if (enterpriseBlindId) {
        const fetchedApps = await helpDeskService.getAppCatList(enterpriseBlindId);
        if (fetchedApps) {
          setAvailableApps(fetchedApps.map((a: any) => ({ app_id: a.app_id, name: a.name || a.app_id })));
        }
      }

      if (availableCategories && availableCategories.length > 0) {
        setCatList(availableCategories);
      } else if (enterpriseBlindId) {
        const fetchedCats = await helpDeskService.getCategories({ enterpriseBlindId });
        if (fetchedCats) {
          setCatList(fetchedCats.map((c: any) => ({ id: c.id, labelTr: c.labelTr, labelEn: c.labelEn, unit_id: c.unit_id })));
        }
      }
    } catch (e) {
      console.warn('[ProvisioningHashModal] loadContextData error:', e);
    }
  };

  // Seçim değişince eski kod gizlenir: ekranda yalnızca mevcut seçimle sunucuda üretilmiş kod görünür.
  // Kod yalnızca "Kod Oluştur" ile üretilir (seçim değişikliğinde gereksiz geçerli kod oluşmaz).
  useEffect(() => {
    setGeneratedHash('');
    setGenError('');
    setCopied(false);
  }, [selectedRole, selectedTenantBlindId, selectedOrgId, selectedAppId, selectedCategoryIds]);

  const handleToggleCategory = (catId: string) => {
    setSelectedCategoryIds(prev => 
      prev.includes(catId) ? prev.filter(id => id !== catId) : [...prev, catId]
    );
  };

  const handleGenerateHashForRole = async (role: ProvisionRoleType) => {
    const targetTenant = (selectedTenantBlindId || enterpriseBlindId || '').trim();
    if (!targetTenant || targetTenant === 'default') {
      setGenError(t('license_service.hash_generation_failed'));
      return;
    }
    setLoading(true);
    setCopied(false);
    setGenError('');
    setGeneratedHash('');
    try {
      // Same code path is exercised by the build gate (tests/codes-parity.test.ts).
      const res = await generateProvisionCode(helpDeskService, role, targetTenant, {
        unitId: selectedOrgId,
        appId: selectedAppId,
        categoryIds: selectedCategoryIds,
      });

      // The service only returns a code the Worker issued with the expected role prefix.
      if (res.success && res.hash) {
        setGeneratedHash(res.hash);
        if (onHashCreated) onHashCreated(role, res.hash);
      } else {
        setGenError(
          role === 'global_admin'
            ? t('license_service.global_admin_hash_failed')
            : t('license_service.hash_generation_failed')
        );
      }
    } catch (e) {
      console.warn('[ProvisioningHashModal] Hash generation failed:', e);
      setGenError(t('license_service.hash_generation_failed'));
    } finally {
      setLoading(false);
    }
  };

  const getTargetTenantName = () => {
    const tenantItem = availableTenants.find(item => item.enterprise_blind_id === selectedTenantBlindId);
    return tenantItem?.name || enterpriseName || t('provisioning.default_company');
  };

  const modalTitle = selectedRole === 'user'
    ? t('provisioning.station.add_user_modal_title')
    : t('provisioning.modal_title');

  const modalSubtitle = selectedRole === 'user'
    ? t('provisioning.station.add_user_modal_sub')
    : t('provisioning.modal_subtitle');

  const handleCopy = async () => {
    if (!generatedHash) return;
    await Clipboard.setStringAsync(generatedHash);
    setCopied(true);
    setTimeout(() => setCopied(false), 2200);
  };

  const handleShare = async () => {
    if (!generatedHash) return;

    const tenantNameStr = getTargetTenantName();
    let roleLabel = t('provisioning.role_label_admin');
    let instruction = t('provisioning.instruction_admin', { hash: generatedHash });

    if (selectedRole === 'global_admin') {
      roleLabel = t('provisioning.role_label_global_admin');
      instruction = t('provisioning.instruction_global_admin', { hash: generatedHash });
    } else if (selectedRole === 'user') {
      roleLabel = t('provisioning.role_label_user');
      instruction = t('provisioning.instruction_user', { hash: generatedHash });
    }

    const orgNameStr = selectedOrgId !== 'default'
      ? (availableOrgs.find(o => o.unit_id === selectedOrgId)?.name || selectedOrgId)
      : t('provisioning.all_units');

    const appNameStr = selectedAppId !== ALL_APPS
      ? (availableApps.find(a => a.app_id === selectedAppId)?.name || selectedAppId)
      : t('provisioning.all_apps');

    const message = [
      '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━',
      t('provisioning.share_header'),
      '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━',
      `${t('provisioning.share_field_company')} : ${tenantNameStr}`,
      `${t('provisioning.share_field_role')} : ${roleLabel}`,
      selectedRole === 'admin' || selectedRole === 'user' ? `${t('provisioning.share_field_org')} : ${orgNameStr}` : null,
      selectedRole === 'admin' || selectedRole === 'user' ? `${t('provisioning.share_field_app')} : ${appNameStr}` : null,
      `${t('provisioning.share_field_date')} : ${new Date().toLocaleString(language)}`,
      '',
      t('provisioning.share_license_key_label'),
      generatedHash,
      '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━',
      t('provisioning.share_instruction_label'),
      instruction,
      '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━',
    ].filter(Boolean).join('\n');

    try {
      await Share.share({
        title: t('provisioning.share_title', { company: tenantNameStr }),
        message,
      });
    } catch (e) {
      console.warn('[ProvisioningHashModal] Share error:', e);
    }
  };

  const { height: windowHeight } = Dimensions.get('window');
  const modalHeight = Math.min(windowHeight * 0.90, 840);

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <View style={styles.overlay}>
        <View style={[styles.container, { height: modalHeight }]}>
          {/* Sürükleme Tutamağı */}
          <View style={styles.dragHandleBox}>
            <View style={styles.dragHandle} />
          </View>

          {/* Modal Başlık Çubuğu: Standart Yeni [Başlık] Ekle -> Açıklama -> Firma Adı */}
          <View style={styles.headerRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.titleText}>{modalTitle}</Text>
              <Text style={styles.subtitleText}>{modalSubtitle}</Text>
              <Text style={styles.companySubText}>{getTargetTenantName()}</Text>
            </View>
            <TouchableOpacity style={styles.closeBtn} onPress={onClose} activeOpacity={0.7}>
              <X size={18} color="#475569" strokeWidth={2.4} />
            </TouchableOpacity>
          </View>

          <ScrollView
            style={styles.contentScroll}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{ paddingBottom: 60, paddingTop: 10 }}
          >
            {/* 1. KİRACI SEÇİMİ (YALNIZCA THEWHITE FOUNDER İÇİN) */}
            {isFounder && (
              <View style={styles.sectionContainer}>
                <View style={styles.sectionHeaderRow}>
                  <Building2 size={15} color="#3B82F6" style={{ marginRight: 6 }} />
                  <Text style={styles.sectionLabel}>{t('provisioning.section_tenant')}</Text>
                </View>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipsRow}>
                  {availableTenants.map(tenantItem => {
                    const isSelected = selectedTenantBlindId === tenantItem.enterprise_blind_id;
                    return (
                      <TouchableOpacity
                        key={`tenant_opt_${tenantItem.enterprise_blind_id}`}
                        style={[styles.chipPill, isSelected && styles.chipPillActive]}
                        onPress={() => setSelectedTenantBlindId(tenantItem.enterprise_blind_id)}
                        activeOpacity={0.7}
                      >
                        <Text style={[styles.chipPillText, isSelected && styles.chipPillTextActive]}>
                          {tenantItem.name}
                        </Text>
                        {isSelected && <Check size={13} color="#FFFFFF" style={{ marginLeft: 5 }} />}
                      </TouchableOpacity>
                    );
                  })}
                </ScrollView>
              </View>
            )}

            {/* 2. ROL SEÇENEKLERİ (Yalnızca Yönetici Modunda Kurucu ise Genel Yönetici opsiyonu) */}
            {initialRole === 'admin' && isFounder && (
              <View style={styles.sectionContainer}>
                <View style={styles.sectionHeaderRow}>
                  <ShieldCheck size={15} color="#3B82F6" style={{ marginRight: 6 }} />
                  <Text style={styles.sectionLabel}>{t('provisioning.section_roles')}</Text>
                </View>
                <View style={styles.roleToggleContainer}>
                  <TouchableOpacity
                    style={[styles.roleToggleTab, selectedRole === 'global_admin' && styles.roleToggleTabActive]}
                    onPress={() => setSelectedRole('global_admin')}
                    activeOpacity={0.8}
                  >
                    <Crown size={14} color={selectedRole === 'global_admin' ? '#FFFFFF' : '#D97706'} style={{ marginRight: 5 }} />
                    <Text style={[styles.roleToggleTabText, selectedRole === 'global_admin' && styles.roleToggleTabTextActive]}>
                      {t('provisioning.role_global_admin')}
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={[styles.roleToggleTab, selectedRole === 'admin' && styles.roleToggleTabActive]}
                    onPress={() => setSelectedRole('admin')}
                    activeOpacity={0.8}
                  >
                    <Users size={14} color={selectedRole === 'admin' ? '#FFFFFF' : '#16A34A'} style={{ marginRight: 5 }} />
                    <Text style={[styles.roleToggleTabText, selectedRole === 'admin' && styles.roleToggleTabTextActive]}>
                      {t('provisioning.role_admin')}
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}

            {/* 3. ORGANİZASYON & UYGULAMA SEÇİMİ */}
            {(selectedRole === 'admin' || selectedRole === 'user') && (
              <View style={styles.subOptionsCard}>
                {/* Organizasyon */}
                <View style={{ marginBottom: 14 }}>
                  <View style={styles.subOptionHeaderRow}>
                    <Layers size={14} color="#64748B" style={{ marginRight: 6 }} />
                    <Text style={styles.subOptionLabel}>{t('provisioning.section_organization')}</Text>
                  </View>
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipsRow}>
                    <TouchableOpacity
                      style={[styles.subChipPill, selectedOrgId === 'default' && styles.subChipPillActive]}
                      onPress={() => setSelectedOrgId('default')}
                      activeOpacity={0.7}
                    >
                      <Text style={[styles.subChipPillText, selectedOrgId === 'default' && styles.subChipPillTextActive]}>
                        {t('provisioning.all_units')}
                      </Text>
                    </TouchableOpacity>
                    {availableOrgs.map(org => {
                      const isSel = selectedOrgId === org.unit_id;
                      return (
                        <TouchableOpacity
                          key={`org_pick_${org.unit_id}`}
                          style={[styles.subChipPill, isSel && styles.subChipPillActive]}
                          onPress={() => setSelectedOrgId(org.unit_id)}
                          activeOpacity={0.7}
                        >
                          <Text style={[styles.subChipPillText, isSel && styles.subChipPillTextActive]}>
                            {org.name}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </ScrollView>
                </View>

                {/* Uygulama */}
                <View>
                  <View style={styles.subOptionHeaderRow}>
                    <Grid size={14} color="#64748B" style={{ marginRight: 6 }} />
                    <Text style={styles.subOptionLabel}>{t('provisioning.section_application')}</Text>
                  </View>
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipsRow}>
                    <TouchableOpacity
                      style={[styles.subChipPill, selectedAppId === ALL_APPS && styles.subChipPillActive]}
                      onPress={() => setSelectedAppId(ALL_APPS)}
                      activeOpacity={0.7}
                    >
                      <Text style={[styles.subChipPillText, selectedAppId === ALL_APPS && styles.subChipPillTextActive]}>
                        {t('provisioning.all_apps')}
                      </Text>
                    </TouchableOpacity>
                    {availableApps.map(ap => {
                      const isSel = selectedAppId === ap.app_id;
                      return (
                        <TouchableOpacity
                          key={`app_pick_${ap.app_id}`}
                          style={[styles.subChipPill, isSel && styles.subChipPillActive]}
                          onPress={() => setSelectedAppId(ap.app_id)}
                          activeOpacity={0.7}
                        >
                          <Text style={[styles.subChipPillText, isSel && styles.subChipPillTextActive]}>
                            {ap.name}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </ScrollView>
                </View>

                {/* Kategori Seçimi (Yalnızca Yönetici İçin Sıfır-Dropdown Doğrudan Hap Listesi) */}
                {selectedRole === 'admin' && catList.length > 0 && (
                  <View style={{ marginTop: 14 }}>
                    <View style={styles.subOptionHeaderRow}>
                      <Tag size={14} color="#64748B" style={{ marginRight: 6 }} />
                      <Text style={styles.subOptionLabel}>{t('provisioning.station.admin_categories_title')}</Text>
                    </View>
                    <ScrollView 
                      style={styles.categoryScrollArea} 
                      nestedScrollEnabled={true}
                      showsVerticalScrollIndicator={true}
                    >
                      <View style={styles.categoryChipsWrap}>
                        {catList
                          .filter(c => !selectedOrgId || selectedOrgId === 'default' || !c.unit_id || c.unit_id === 'all' || c.unit_id === selectedOrgId)
                          .map(cat => {
                            const isCatSel = selectedCategoryIds.includes(cat.id);
                            return (
                              <TouchableOpacity
                                key={`cat_toggle_${cat.id}`}
                                style={[styles.catChipItem, isCatSel && styles.catChipItemActive]}
                                onPress={() => handleToggleCategory(cat.id)}
                                activeOpacity={0.75}
                              >
                                <Tag size={12} color={isCatSel ? '#FFFFFF' : '#3B82F6'} style={{ marginRight: 4 }} />
                                <Text style={[styles.catChipItemText, isCatSel && styles.catChipItemTextActive]}>
                                  {cat.labelTr || cat.id}
                                </Text>
                                {isCatSel ? (
                                  <View style={styles.catChipCheckCircle}>
                                    <X size={10} color="#FFFFFF" strokeWidth={2.5} />
                                  </View>
                                ) : null}
                              </TouchableOpacity>
                            );
                          })}
                      </View>
                    </ScrollView>
                  </View>
                )}
              </View>
            )}

            {/* 4. ÜRETİLEN YETKİ ANAHTARI */}
            <View style={styles.resultCard}>
              <View style={styles.resultCardHeader}>
                <Text style={styles.resultCardLabel}>{t('provisioning.generated_key_label')}</Text>
                {loading && <ActivityIndicator size="small" color="#3B82F6" />}
              </View>

              {/* QR Kod Görünümü */}
              {generatedHash ? (
                <View style={styles.qrContainer}>
                  <View style={styles.qrInnerBox}>
                    <QRCode
                      value={generatedHash}
                      size={140}
                      color="#0F172A"
                      backgroundColor="#FFFFFF"
                    />
                  </View>
                </View>
              ) : null}

              <View style={styles.hashBox}>
                <Text style={styles.hashText} numberOfLines={2} selectable>
                  {generatedHash || (loading ? t('provisioning.deriving_key') : t('provisioning.key_not_ready'))}
                </Text>
              </View>

              {genError ? <Text style={styles.genErrorText}>{genError}</Text> : null}

              {!generatedHash && (
                <TouchableOpacity
                  style={[styles.generateButton, loading && { opacity: 0.6 }]}
                  onPress={() => void handleGenerateHashForRole(selectedRole)}
                  activeOpacity={0.8}
                  disabled={loading}
                >
                  <Text style={styles.generateButtonText}>{t('provisioning.generate_btn')}</Text>
                </TouchableOpacity>
              )}

              {/* Çift Buton Bandı */}
              <View style={styles.actionRow}>
                {/* Kopyala Butonu */}
                <TouchableOpacity
                  style={[styles.copyButton, copied && styles.copyButtonSuccess]}
                  onPress={handleCopy}
                  activeOpacity={0.8}
                  disabled={!generatedHash || loading}
                >
                  {copied ? (
                    <Check size={16} color="#16A34A" strokeWidth={2.4} style={{ marginRight: 6 }} />
                  ) : (
                    <Copy size={16} color="#334155" strokeWidth={2} style={{ marginRight: 6 }} />
                  )}
                  <Text style={[styles.copyButtonText, copied && { color: '#16A34A', fontWeight: '800' }]}>
                    {copied ? t('common.copied') : t('common.copy')}
                  </Text>
                </TouchableOpacity>

                {/* Paylaş Butonu */}
                <TouchableOpacity
                  style={styles.shareButton}
                  onPress={handleShare}
                  activeOpacity={0.8}
                  disabled={!generatedHash || loading}
                >
                  <Share2 size={16} color="#FFFFFF" strokeWidth={2.3} style={{ marginRight: 7 }} />
                  <Text style={styles.shareButtonText}>{t('common.share')}</Text>
                </TouchableOpacity>
              </View>
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  genErrorText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#DC2626',
    marginBottom: 10,
    textAlign: 'center',
  },
  generateButton: {
    height: 46,
    borderRadius: 12,
    backgroundColor: '#2563EB',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
  },
  generateButtonText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.55)',
    justifyContent: 'flex-end',
  },
  container: {
    backgroundColor: '#F8FAFC',
    borderTopLeftRadius: 32,
    borderTopRightRadius: 32,
    paddingTop: 10,
    overflow: 'hidden',
  },
  dragHandleBox: {
    alignItems: 'center',
    paddingVertical: 6,
  },
  dragHandle: {
    width: 38,
    height: 4.5,
    borderRadius: 999,
    backgroundColor: '#CBD5E1',
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    paddingHorizontal: 22,
    paddingTop: 6,
    paddingBottom: 14,
    borderBottomWidth: 1,
    borderBottomColor: '#EEF2F6',
    backgroundColor: '#FFFFFF',
  },
  titleText: {
    fontSize: 18.5,
    fontWeight: '800',
    color: '#0F172A',
    letterSpacing: -0.3,
  },
  subtitleText: {
    fontSize: 13,
    fontWeight: '500',
    color: '#64748B',
    marginTop: 2,
    lineHeight: 18,
  },
  companySubText: {
    fontSize: 11.5,
    fontWeight: '600',
    color: '#94A3B8',
    marginTop: 2,
  },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: '#F1F5F9',
    justifyContent: 'center',
    alignItems: 'center',
    marginLeft: 10,
  },
  contentScroll: {
    flex: 1,
    paddingHorizontal: 18,
    paddingTop: 16,
  },
  sectionContainer: {
    marginBottom: 18,
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 8,
  },
  sectionLabel: {
    fontSize: 12,
    fontWeight: '800',
    color: '#334155',
    letterSpacing: 0.4,
    marginBottom: 8,
  },
  chipsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 2,
  },
  chipPill: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 7,
    marginRight: 8,
  },
  chipPillActive: {
    backgroundColor: '#3B82F6',
    borderColor: '#3B82F6',
  },
  chipPillText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#334155',
  },
  chipPillTextActive: {
    color: '#FFFFFF',
  },
  roleToggleContainer: {
    flexDirection: 'row',
    backgroundColor: '#F1F5F9',
    borderRadius: 14,
    padding: 4,
    gap: 4,
  },
  roleToggleTab: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    paddingHorizontal: 6,
    borderRadius: 10,
  },
  roleToggleTabActive: {
    backgroundColor: '#3B82F6',
    shadowColor: '#3B82F6',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 4,
    elevation: 2,
  },
  roleToggleTabText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#475569',
  },
  roleToggleTabTextActive: {
    color: '#FFFFFF',
    fontWeight: '800',
  },
  subOptionsCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 20,
    padding: 16,
    marginBottom: 18,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  subOptionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 8,
  },
  subOptionLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: '#334155',
  },
  subOptionHint: {
    fontSize: 11,
    color: '#94A3B8',
    marginLeft: 8,
  },
  categoryScrollArea: {
    maxHeight: 120,
    marginTop: 4,
  },
  categoryChipsWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 7,
    paddingVertical: 2,
  },
  catChipItem: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 16,
    paddingHorizontal: 10,
    paddingVertical: 5.5,
  },
  catChipItemActive: {
    backgroundColor: '#3B82F6',
    borderColor: '#2563EB',
  },
  catChipItemText: {
    fontSize: 12,
    color: '#334155',
    fontWeight: '600',
  },
  catChipItemTextActive: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
  catChipCheckCircle: {
    marginLeft: 5,
    width: 14,
    height: 14,
    borderRadius: 7,
    backgroundColor: 'rgba(255, 255, 255, 0.3)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  subChipPill: {
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 6,
    marginRight: 8,
  },
  subChipPillActive: {
    backgroundColor: '#EFF6FF',
    borderColor: '#BFDBFE',
  },
  subChipPillText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#475569',
  },
  subChipPillTextActive: {
    color: '#3B82F6',
  },
  resultCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 22,
    padding: 16,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.04,
    shadowRadius: 5,
    elevation: 2,
  },
  resultCardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  resultCardLabel: {
    fontSize: 12,
    fontWeight: '800',
    color: '#334155',
    letterSpacing: 0.4,
  },
  qrContainer: {
    alignItems: 'center',
    marginVertical: 14,
  },
  qrInnerBox: {
    padding: 12,
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 6,
    elevation: 2,
  },
  hashBox: {
    backgroundColor: '#F1F5F9',
    borderRadius: 14,
    padding: 14,
    marginBottom: 14,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  hashText: {
    fontFamily: 'monospace',
    fontSize: 13,
    fontWeight: '700',
    color: '#0F172A',
    letterSpacing: 0.5,
  },
  actionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  copyButton: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    height: 48,
    borderRadius: 999,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#CBD5E1',
  },
  copyButtonSuccess: {
    backgroundColor: '#F0FDF4',
    borderColor: '#BBF7D0',
  },
  copyButtonText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#334155',
  },
  shareButton: {
    flex: 1.3,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    height: 48,
    borderRadius: 999,
    backgroundColor: '#3B82F6',
    shadowColor: '#3B82F6',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.25,
    shadowRadius: 6,
    elevation: 3,
  },
  shareButtonText: {
    fontSize: 14,
    fontWeight: '800',
    color: '#FFFFFF',
    letterSpacing: 0.2,
  },
});
