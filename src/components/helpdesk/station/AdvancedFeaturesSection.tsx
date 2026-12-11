import React, { useState, useEffect } from 'react';
import {
  StyleSheet,
  View,
  Text,
  TouchableOpacity,
  ActivityIndicator,
} from 'react-native';
import {
  AlertCircle,
  CheckCircle2,
  ShieldCheck,
} from 'lucide-react-native';
import { AdvancedFeaturesConfig } from '../types';
import { useTranslation } from '../../../services/i18nService';
import {
  VoiceCallPolicy,
  TicketPttPolicy,
  OrgRadioPolicy,
  RemoteDesktopPolicy,
  DestructionPolicy,
  SlaPolicy,
  ResolutionProofPolicy,
  TicketClosurePolicy,
  AdminRatingPolicy,
  PiiPolicy,
} from './advanced';

interface AdvancedFeaturesSectionProps {
  config: AdvancedFeaturesConfig;
  onSave: (newConfig: AdvancedFeaturesConfig) => Promise<'saved' | 'forbidden' | 'failed'>;
  saving: boolean;
  language: string;
  getLabel?: (key: string, tr?: string, en?: string) => string;
  availableOrgs?: Array<{ unit_id: string; name: string }>;
  hasLiveLicense?: boolean;
  onRequireLiveLicense?: () => void;
}

export const AdvancedFeaturesSection: React.FC<AdvancedFeaturesSectionProps> = ({
  config: initialConfig,
  onSave,
  saving,
  language = 'tr',
  availableOrgs = [],
  hasLiveLicense = true,
  onRequireLiveLicense,
}) => {
  const { t } = useTranslation();
  const [config, setConfig] = useState<AdvancedFeaturesConfig>(initialConfig);
  const [result, setResult] = useState<'saved' | 'forbidden' | 'failed' | null>(null);

  useEffect(() => {
    setConfig(initialConfig);
  }, [initialConfig]);

  const orgList = availableOrgs.length > 0 ? availableOrgs : [
    { unit_id: 'default', name: t('settings.advanced_features.default_orgs.general') },
    { unit_id: 'support', name: t('settings.advanced_features.default_orgs.support') },
    { unit_id: 'field', name: t('settings.advanced_features.default_orgs.field') },
    { unit_id: 'logistics', name: t('settings.advanced_features.default_orgs.logistics') },
    { unit_id: 'it', name: t('settings.advanced_features.default_orgs.it') },
  ];

  const handleSavePress = async () => {
    setResult(null);
    const next = await onSave(config);
    setResult(next);
    if (next === 'saved') setTimeout(() => setResult(null), 3500);
  };

  return (
    <View style={styles.container}>
      {/* SAYFA AÇIKLAMASI */}
      <Text style={styles.pageDescription}>
        {t('settings.advanced_features.page_description')}
      </Text>

      {/* ───────────────────────────────────────────────────────────── */}
      {/* BÖLÜM 1: GERÇEK ZAMANLI İLETİŞİM KANALLARI                   */}
      {/* ───────────────────────────────────────────────────────────── */}
      <View style={styles.sectionHeaderRow}>
        <Text style={styles.sectionTitle}>
          {t('settings.advanced_features.section_communication')}
        </Text>
      </View>

      {/* 1.1 BİLET İÇİ CANLI SESLİ ARAMA */}
      <VoiceCallPolicy
        config={config}
        onChange={setConfig}
        language={language}
        hasLiveLicense={hasLiveLicense}
        onRequireLiveLicense={onRequireLiveLicense}
      />

      {/* 1.2 BİLET İÇİ BAS-KONUŞ (PTT) */}
      <TicketPttPolicy
        config={config}
        onChange={setConfig}
        language={language}
        hasLiveLicense={hasLiveLicense}
        onRequireLiveLicense={onRequireLiveLicense}
      />

      {/* 1.3 KURUMSAL TELSİZ YAYINI & SAHA KANALLARI */}
      <OrgRadioPolicy
        config={config}
        onChange={setConfig}
        orgList={orgList}
        language={language}
        hasLiveLicense={hasLiveLicense}
        onRequireLiveLicense={onRequireLiveLicense}
      />

      {/* 1.4 BİLET İÇİ UZAK MASAÜSTÜ VE LAZER İŞARETÇİ */}
      <RemoteDesktopPolicy
        config={config}
        onChange={setConfig}
        language={language}
        hasLiveLicense={hasLiveLicense}
        onRequireLiveLicense={onRequireLiveLicense}
      />

      {/* ───────────────────────────────────────────────────────────── */}
      {/* BÖLÜM 2: TALEP GÜVENLİĞİ VE YAŞAM DÖNGÜSÜ                    */}
      {/* ───────────────────────────────────────────────────────────── */}
      <View style={[styles.sectionHeaderRow, { marginTop: 16 }]}>
        <Text style={styles.sectionTitle}>
          {t('settings.advanced_features.section_lifecycle')}
        </Text>
      </View>

      {/* 2.1 BİLET KAPAMA & ÇÖZÜM TEYİT POLİTİKASI */}
      <TicketClosurePolicy
        config={config}
        onChange={setConfig}
        language={language}
      />

      {/* 2.2 KENDİNİ İMHA VE BUHARLAŞMA POLİTİKASI */}
      <DestructionPolicy
        config={config}
        onChange={setConfig}
        language={language}
      />

      {/* 2.3 OPERATÖR DEĞERLENDİRME & YILDIZ PUANLAMA */}
      <AdminRatingPolicy
        config={config}
        onChange={setConfig}
        language={language}
      />

      {/* 2.4 TIRMANAN TALEPLER / SLA POLİTİKASI */}
      <SlaPolicy
        config={config}
        onChange={setConfig}
        language={language}
      />

      {/* 2.5 DEĞİŞMEZLİK İSPATI (KRİPTOGRAFİK KAPANIS MAKBUZU) */}
      <ResolutionProofPolicy
        config={config}
        onChange={setConfig}
        language={language}
      />

      {/* 2.6 CİHAZDA OTOMATİK VERİ MASKELEME (PII REDACTION) */}
      <PiiPolicy
        config={config}
        onChange={setConfig}
        language={language}
      />

      {/* KAYIT SONUCU: düğmenin hemen üstünde, sayfa aşağıdayken de görünür */}
      {result && (
        <View style={[styles.resultBanner, result !== 'saved' && styles.resultBannerError]}>
          {result === 'saved' ? (
            <CheckCircle2 size={16} color="#3B82F6" style={{ marginRight: 8 }} />
          ) : (
            <AlertCircle size={16} color="#DC2626" style={{ marginRight: 8 }} />
          )}
          <Text style={[styles.resultBannerText, result !== 'saved' && { color: '#B91C1C' }]}>
            {result === 'saved'
              ? t('settings.advanced_features.actions.saved_success')
              : result === 'forbidden'
                ? t('settings.advanced_features.actions.save_forbidden')
                : t('helpdesk.action_failed')}
          </Text>
        </View>
      )}

      {/* KAYDET BUTONU */}
      <TouchableOpacity
        style={[styles.saveButton, saving && styles.saveButtonDisabled]}
        onPress={handleSavePress}
        disabled={saving}
        activeOpacity={0.8}
      >
        {saving ? (
          <ActivityIndicator size="small" color="#FFFFFF" />
        ) : (
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            <ShieldCheck size={18} color="#FFFFFF" style={{ marginRight: 8 }} />
            <Text style={styles.saveButtonText}>
              {t('settings.advanced_features.actions.save')}
            </Text>
          </View>
        )}
      </TouchableOpacity>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    paddingVertical: 4,
  },
  pageDescription: {
    fontSize: 12.5,
    color: '#64748B',
    marginBottom: 16,
    lineHeight: 18,
  },
  resultBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#EFF6FF',
    borderWidth: 1,
    borderColor: '#BFDBFE',
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginBottom: 12,
  },
  resultBannerError: {
    backgroundColor: '#FEF2F2',
    borderColor: '#FECACA',
  },
  resultBannerText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#1E40AF',
    flex: 1,
  },
  sectionHeaderRow: {
    marginBottom: 10,
  },
  sectionTitle: {
    fontSize: 13,
    fontWeight: '800',
    color: '#334155',
    textTransform: 'uppercase',
    letterSpacing: 0.6,
  },
  saveButton: {
    backgroundColor: '#3B82F6',
    borderRadius: 14,
    paddingVertical: 13,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 10,
    marginBottom: 20,
    shadowColor: '#3B82F6',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.2,
    shadowRadius: 8,
    elevation: 3,
  },
  saveButtonDisabled: {
    opacity: 0.6,
  },
  saveButtonText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#FFFFFF',
  },
});
