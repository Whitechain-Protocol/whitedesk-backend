import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  StyleSheet,
  View,
  Text,
  Modal,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
} from 'react-native';
import { AppAlert } from '../../../../services/appAlert';
import {
  Database,
  X,
  Check,
  Layers,
  Building,
  Briefcase,
  Users,
  HardDrive,
  Share2,
  CheckCircle2,
  AlertCircle,
  Clock,
  Radio,
} from 'lucide-react-native';
import { federalHarvestService } from '../../../../services/harvest/federalHarvestService';
import { fdhQueryService } from '../../../../services/harvest/fdhQueryService';
import type { HarvestProgress, HarvestRole } from '../../../../services/harvest/types';
import { useTranslation } from '../../../../services/i18nService';
import { CALM_THEME } from '../../theme/calmTheme';

export interface FederalHarvestModalProps {
  visible: boolean;
  onClose: () => void;
  currentEnterpriseName: string;
  orgsList: any[];
  appsList: any[];
  onOpenAuditModal?: () => void;
}

const POLL_MS = 10_000;

export const FederalHarvestModal: React.FC<FederalHarvestModalProps> = ({
  visible,
  onClose,
  currentEnterpriseName,
  orgsList,
  appsList,
  onOpenAuditModal,
}) => {
  const { t } = useTranslation();
  const [targetAdmins, setTargetAdmins] = useState(true);
  const [targetUsers, setTargetUsers] = useState(true);
  const [selectedOrgId, setSelectedOrgId] = useState('all');
  const [selectedAppId, setSelectedAppId] = useState('all');

  const [isHarvesting, setIsHarvesting] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const [progress, setProgress] = useState<HarvestProgress | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const isCollecting = useRef(false);

  const describeError = useCallback(
    (e: any) => (e?.message === 'ERR_OFFLINE' ? t('fdh.harvest.error_offline') : t('fdh.harvest.error_default')),
    [t]
  );

  const collect = useCallback(
    async (id: string) => {
      if (isCollecting.current) return;
      isCollecting.current = true;
      try {
        await federalHarvestService.collect(id, setProgress);
        setErrorMessage(null);
      } catch (e) {
        console.warn('[FederalHarvestModal] collect:', e);
        setErrorMessage(describeError(e));
      } finally {
        isCollecting.current = false;
      }
    },
    [describeError]
  );

  // A harvest that still waits for phones is shown again when the screen opens
  useEffect(() => {
    if (!visible) return;
    let closed = false;
    setErrorMessage(null);
    setProgress(null);
    setJobId(null);
    federalHarvestService
      .findOpenHarvest()
      .then((id) => {
        if (id && !closed) setJobId((current) => current || id);
      })
      .catch((e) => console.warn('[FederalHarvestModal] open harvest:', e));
    return () => {
      closed = true;
    };
  }, [visible]);

  const isComplete = Boolean(progress && progress.waiting + progress.delivered === 0);

  useEffect(() => {
    if (!visible || !jobId || isHarvesting || isComplete) return;
    void collect(jobId);
    const timer = setInterval(() => void collect(jobId), POLL_MS);
    return () => clearInterval(timer);
  }, [visible, jobId, isHarvesting, isComplete, collect]);

  const handleStartHarvest = async () => {
    if (!targetAdmins && !targetUsers) {
      AppAlert.alert(t('fdh.harvest.missing_selection_title'), t('fdh.harvest.missing_selection_desc'));
      return;
    }
    const roles: HarvestRole[] = [];
    if (targetAdmins) roles.push('admin');
    if (targetUsers) roles.push('user');

    setIsHarvesting(true);
    setErrorMessage(null);
    setProgress(null);
    try {
      const { jobId: id } = await federalHarvestService.startHarvest({
        roles,
        unitId: selectedOrgId === 'all' ? null : selectedOrgId,
        appId: selectedAppId === 'all' ? null : selectedAppId,
      });
      setJobId(id);
    } catch (e) {
      console.warn('[FederalHarvestModal] start:', e);
      setErrorMessage(describeError(e));
    } finally {
      setIsHarvesting(false);
    }
  };

  const handleSignalAgain = async () => {
    if (!jobId) return;
    await federalHarvestService.signalAgain(jobId);
    await collect(jobId);
  };

  const handleShareDatabase = () => {
    if (!jobId) return;
    AppAlert.alert(t('fdh.harvest.btn_share_database'), t('fdh.harvest.share_database_note'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('common.share'),
        onPress: () => {
          fdhQueryService.shareDatabase(jobId).catch((e: any) => {
            AppAlert.alert(t('common.error'), t('fdh.harvest.share_error', { error: e?.message || '' }));
          });
        },
      },
    ]);
  };

  const total = progress ? progress.waiting + progress.delivered + progress.collected : 0;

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
          onPress={() => {
            if (!isHarvesting) onClose();
          }}
        />

        <View style={styles.cardContainer}>
          {/* HEADER */}
          <View style={styles.header}>
            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
              <View style={styles.iconCircle}>
                <Database size={18} color="#2563EB" strokeWidth={2.2} />
              </View>
              <View>
                <Text style={styles.headerTitle}>
                  {t('fdh.harvest.title')}
                </Text>
                <Text style={styles.headerSub}>
                  {t('fdh.harvest.subtitle')}
                </Text>
              </View>
            </View>
            <TouchableOpacity
              onPress={onClose}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              disabled={isHarvesting}
              style={styles.closeBtn}
            >
              <X size={18} color="#64748B" />
            </TouchableOpacity>
          </View>

          <ScrollView style={styles.body} showsVerticalScrollIndicator={false}>
            {!jobId && (
              <>
            {/* 2. HASAT HEDEFİ */}
            <View style={styles.fieldSection}>
              <View style={styles.fieldLabelRow}>
                <Users size={14} color="#475569" style={{ marginRight: 6 }} />
                <Text style={styles.fieldLabel}>
                  {t('fdh.harvest.target_label')}
                </Text>
              </View>
              <View style={styles.checkboxRow}>
                <TouchableOpacity
                  style={[styles.checkboxCard, targetAdmins && styles.checkboxCardActive]}
                  onPress={() => !isHarvesting && setTargetAdmins(!targetAdmins)}
                  activeOpacity={0.7}
                >
                  <View style={[styles.checkboxIndicator, targetAdmins && styles.checkboxIndicatorActive]}>
                    {targetAdmins && <Check size={12} color="#FFFFFF" strokeWidth={3} />}
                  </View>
                  <Text style={[styles.checkboxText, targetAdmins && styles.checkboxTextActive]}>
                    {t('fdh.harvest.target_admins')}
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.checkboxCard, targetUsers && styles.checkboxCardActive]}
                  onPress={() => !isHarvesting && setTargetUsers(!targetUsers)}
                  activeOpacity={0.7}
                >
                  <View style={[styles.checkboxIndicator, targetUsers && styles.checkboxIndicatorActive]}>
                    {targetUsers && <Check size={12} color="#FFFFFF" strokeWidth={3} />}
                  </View>
                  <Text style={[styles.checkboxText, targetUsers && styles.checkboxTextActive]}>
                    {t('fdh.harvest.target_users')}
                  </Text>
                </TouchableOpacity>
              </View>
            </View>

            {/* 3. FİRMA SEÇİMİ */}
            <View style={styles.fieldSection}>
              <View style={styles.fieldLabelRow}>
                <Building size={14} color="#475569" style={{ marginRight: 6 }} />
                <Text style={styles.fieldLabel}>{t('fdh.harvest.enterprise_label')}</Text>
              </View>
              <View style={styles.lockedTenantRow}>
                <Text style={styles.lockedTenantText}>{currentEnterpriseName || t('fdh.harvest.default_org')}</Text>
              </View>
            </View>

            {/* 4. BİRİM SEÇİMİ */}
            <View style={styles.fieldSection}>
              <View style={styles.fieldLabelRow}>
                <Briefcase size={14} color="#475569" style={{ marginRight: 6 }} />
                <Text style={styles.fieldLabel}>{t('fdh.harvest.org_label')}</Text>
              </View>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.pillsScroll}>
                <TouchableOpacity
                  style={[styles.pill, selectedOrgId === 'all' && styles.pillActive]}
                  onPress={() => !isHarvesting && setSelectedOrgId('all')}
                >
                  <Text style={[styles.pillText, selectedOrgId === 'all' && styles.pillTextActive]}>
                    {t('fdh.harvest.all_orgs')}
                  </Text>
                </TouchableOpacity>
                {orgsList.map((org: any) => {
                  const orgKey = org.unit_id || org.id;
                  const isSel = selectedOrgId === orgKey;
                  return (
                    <TouchableOpacity
                      key={orgKey}
                      style={[styles.pill, isSel && styles.pillActive]}
                      onPress={() => !isHarvesting && setSelectedOrgId(orgKey)}
                    >
                      <Text style={[styles.pillText, isSel && styles.pillTextActive]}>{org.name}</Text>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>
            </View>

            {/* 5. UYGULAMA SEÇİMİ */}
            <View style={styles.fieldSection}>
              <View style={styles.fieldLabelRow}>
                <Layers size={14} color="#475569" style={{ marginRight: 6 }} />
                <Text style={styles.fieldLabel}>{t('fdh.harvest.app_label')}</Text>
              </View>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.pillsScroll}>
                <TouchableOpacity
                  style={[styles.pill, selectedAppId === 'all' && styles.pillActive]}
                  onPress={() => !isHarvesting && setSelectedAppId('all')}
                >
                  <Text style={[styles.pillText, selectedAppId === 'all' && styles.pillTextActive]}>
                    {t('fdh.harvest.all_apps')}
                  </Text>
                </TouchableOpacity>
                {appsList.map((app: any) => {
                  const appKey = app.app_id || app.id;
                  const isSel = selectedAppId === appKey;
                  return (
                    <TouchableOpacity
                      key={appKey}
                      style={[styles.pill, isSel && styles.pillActive]}
                      onPress={() => !isHarvesting && setSelectedAppId(appKey)}
                    >
                      <Text style={[styles.pillText, isSel && styles.pillTextActive]}>{app.name || appKey}</Text>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>
            </View>

            {/* 6. VERİTABANI MOTORU BİLGİSİ */}
            <View style={styles.engineCard}>
              <HardDrive size={16} color="#475569" style={{ marginRight: 8 }} />
              <View style={{ flex: 1 }}>
                <Text style={styles.engineTitle}>{t('fdh.harvest.engine_title')}</Text>
                <Text style={styles.engineSub}>
                  {t('fdh.harvest.engine_subtitle')}
                </Text>
              </View>
            </View>

              </>
            )}

            {/* PROGRESS & RESULTS */}
            {(isHarvesting || (jobId && !progress && !errorMessage)) && (
              <View style={styles.progressContainer}>
                <ActivityIndicator size="small" color="#2563EB" style={{ marginBottom: 8 }} />
                <Text style={styles.progressText}>{t('fdh.harvest.stage_starting')}</Text>
              </View>
            )}

            {jobId && progress && (
              <>
                <View style={[styles.resultCard, !isComplete && styles.resultCardWaiting]}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 6 }}>
                    {isComplete ? (
                      <CheckCircle2 size={18} color="#16A34A" style={{ marginRight: 6 }} />
                    ) : (
                      <Clock size={18} color="#1D4ED8" style={{ marginRight: 6 }} />
                    )}
                    <Text style={[styles.resultTitle, !isComplete && { color: '#1E40AF' }]}>
                      {isComplete ? t('fdh.harvest.result_success_title') : t('fdh.harvest.waiting_title')}
                    </Text>
                  </View>
                  <View style={styles.progressBarTrack}>
                    <View style={[styles.progressBarFill, { width: `${total ? Math.round((progress.collected / total) * 100) : 100}%` }]} />
                  </View>
                  <Text style={styles.deliveredText}>
                    {t('fdh.harvest.delivered_count', { done: progress.collected, total })}
                  </Text>
                  <View style={styles.statGrid}>
                    <View style={styles.statBox}>
                      <Text style={styles.statVal}>{progress.totals.tickets}</Text>
                      <Text style={styles.statLbl}>{t('fdh.harvest.stat_tickets')}</Text>
                    </View>
                    <View style={styles.statBox}>
                      <Text style={styles.statVal}>{progress.totals.messages}</Text>
                      <Text style={styles.statLbl}>{t('fdh.harvest.stat_messages')}</Text>
                    </View>
                    <View style={styles.statBox}>
                      <Text style={styles.statVal}>{progress.totals.attachments}</Text>
                      <Text style={styles.statLbl}>{t('fdh.harvest.stat_attachments')}</Text>
                    </View>
                  </View>
                  {!isComplete && <Text style={styles.fieldHint}>{t('fdh.harvest.waiting_hint')}</Text>}
                </View>

                {progress.devices.map((d) => (
                  <View key={d.blind_id} style={styles.deviceRow}>
                    <Text style={styles.deviceName} numberOfLines={1}>
                      {d.alias || d.blind_id.substring(0, 12)}
                    </Text>
                    <Text style={styles.deviceRole}>
                      {d.role === 'admin' ? t('fdh.audit.role_admin') : t('fdh.audit.role_user')}
                    </Text>
                    {d.status === 'collected' ? (
                      <CheckCircle2 size={16} color="#16A34A" />
                    ) : (
                      <Clock size={16} color="#94A3B8" />
                    )}
                  </View>
                ))}
              </>
            )}

            {errorMessage && (
              <View style={styles.errorCard}>
                <AlertCircle size={16} color="#DC2626" style={{ marginRight: 6 }} />
                <Text style={styles.errorText}>{errorMessage}</Text>
              </View>
            )}
          </ScrollView>

          {/* ACTIONS FOOTER */}
          <View style={styles.footer}>
            {jobId && !isHarvesting ? (
              <View style={styles.footerBtnCol}>
                {onOpenAuditModal && progress && progress.totals.tickets > 0 && (
                  <TouchableOpacity
                    style={styles.inspectBtn}
                    onPress={() => {
                      onClose();
                      onOpenAuditModal();
                    }}
                    activeOpacity={0.8}
                  >
                    <Database size={15} color="#FFFFFF" style={{ marginRight: 6 }} />
                    <Text style={styles.inspectBtnText}>{t('fdh.harvest.btn_open_audit')}</Text>
                  </TouchableOpacity>
                )}
                {progress && progress.waiting > 0 && (
                  <TouchableOpacity style={[styles.shareBtn, styles.centerBtn]} onPress={handleSignalAgain} activeOpacity={0.7}>
                    <Radio size={15} color="#475569" style={{ marginRight: 6 }} />
                    <Text style={styles.shareBtnText}>{t('fdh.harvest.btn_signal_again')}</Text>
                  </TouchableOpacity>
                )}
                {progress && progress.totals.tickets > 0 && (
                  <TouchableOpacity style={[styles.shareBtn, styles.centerBtn]} onPress={handleShareDatabase} activeOpacity={0.7}>
                    <Share2 size={15} color="#475569" style={{ marginRight: 6 }} />
                    <Text style={styles.shareBtnText}>{t('fdh.harvest.btn_share_database')}</Text>
                  </TouchableOpacity>
                )}
                <View style={styles.footerBtnRow}>
                  <TouchableOpacity
                    style={styles.shareBtn}
                    onPress={() => {
                      setJobId(null);
                      setProgress(null);
                      setErrorMessage(null);
                    }}
                    activeOpacity={0.7}
                  >
                    <Text style={styles.shareBtnText}>{t('fdh.harvest.btn_new_harvest')}</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.confirmBtn}
                    onPress={onClose}
                    activeOpacity={0.7}
                  >
                    <Text style={styles.confirmBtnText}>{t('common.close')}</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ) : (
              <View style={styles.footerBtnRow}>
                <TouchableOpacity
                  style={styles.cancelBtn}
                  onPress={onClose}
                  disabled={isHarvesting}
                  activeOpacity={0.7}
                >
                  <Text style={styles.cancelBtnText}>{t('common.cancel')}</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.confirmBtn, isHarvesting && { opacity: 0.6 }]}
                  onPress={handleStartHarvest}
                  disabled={isHarvesting}
                  activeOpacity={0.7}
                >
                  <Database size={15} color="#FFFFFF" style={{ marginRight: 6 }} />
                  <Text style={styles.confirmBtnText}>
                    {isHarvesting ? t('fdh.harvest.btn_harvesting') : t('fdh.harvest.btn_start_harvest')}
                  </Text>
                </TouchableOpacity>
              </View>
            )}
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
    justifyContent: 'flex-end',
  },
  cardContainer: {
    backgroundColor: CALM_THEME.sheetBg,
    borderTopLeftRadius: CALM_THEME.radiusSheet,
    borderTopRightRadius: CALM_THEME.radiusSheet,
    height: '88%',
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingTop: 18,
    paddingBottom: 14,
    borderBottomWidth: 1,
    borderBottomColor: CALM_THEME.divider,
  },
  iconCircle: {
    width: 42,
    height: 42,
    borderRadius: 14,
    backgroundColor: CALM_THEME.accentSoft,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 12,
    borderWidth: 1,
    borderColor: CALM_THEME.accentBorder,
  },
  headerTitle: {
    fontSize: 17,
    fontWeight: '700',
    color: CALM_THEME.ink,
  },
  headerSub: {
    fontSize: 12.5,
    color: CALM_THEME.inkMuted,
    marginTop: 2,
  },
  closeBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: CALM_THEME.surfaceStrong,
    borderWidth: 1,
    borderColor: CALM_THEME.divider,
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: {
    paddingHorizontal: 20,
    paddingVertical: 14,
  },
  fieldSection: {
    marginBottom: 16,
  },
  fieldLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 6,
  },
  fieldLabel: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#1E293B',
  },
  fieldHint: {
    fontSize: 11,
    color: '#94A3B8',
    marginTop: 4,
  },
  checkboxRow: {
    flexDirection: 'row',
    gap: 10,
  },
  checkboxCard: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: CALM_THEME.surface,
    borderColor: CALM_THEME.border,
    borderWidth: 1,
    borderRadius: CALM_THEME.radiusControl,
    paddingVertical: 12,
    paddingHorizontal: 12,
  },
  checkboxCardActive: {
    backgroundColor: CALM_THEME.accentSoft,
    borderColor: CALM_THEME.accent,
  },
  checkboxIndicator: {
    width: 20,
    height: 20,
    borderRadius: 6,
    borderWidth: 1.5,
    borderColor: '#CBD5E1',
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 10,
    backgroundColor: '#FFFFFF',
  },
  checkboxIndicatorActive: {
    backgroundColor: '#2563EB',
    borderColor: '#2563EB',
  },
  checkboxText: {
    fontSize: 12.5,
    fontWeight: '600',
    color: '#64748B',
  },
  checkboxTextActive: {
    color: '#2563EB',
    fontWeight: '700',
  },
  pillsScroll: {
    flexDirection: 'row',
  },
  pill: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: CALM_THEME.radiusPill,
    backgroundColor: CALM_THEME.sheetBg,
    borderColor: CALM_THEME.border,
    borderWidth: 1,
    marginRight: 8,
  },
  pillActive: {
    backgroundColor: CALM_THEME.accentSoft,
    borderColor: CALM_THEME.accent,
  },
  pillText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#64748B',
  },
  pillTextActive: {
    color: '#2563EB',
    fontWeight: '700',
  },
  lockedTenantRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  lockedTenantText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#0F172A',
  },
  engineCard: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    backgroundColor: '#EFF6FF',
    borderColor: '#DBEAFE',
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
    marginBottom: 12,
  },
  engineTitle: {
    fontSize: 12,
    fontWeight: '700',
    color: '#1E40AF',
  },
  engineSub: {
    fontSize: 11,
    color: '#3B82F6',
    marginTop: 2,
    lineHeight: 15,
  },
  progressContainer: {
    backgroundColor: '#F8FAFC',
    borderColor: '#E2E8F0',
    borderWidth: 1,
    borderRadius: 10,
    padding: 14,
    alignItems: 'center',
    marginBottom: 12,
  },
  progressText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#1E293B',
    marginBottom: 10,
  },
  progressBarTrack: {
    width: '100%',
    height: 6,
    backgroundColor: '#E2E8F0',
    borderRadius: 3,
    overflow: 'hidden',
  },
  progressBarFill: {
    height: '100%',
    backgroundColor: '#2563EB',
  },
  resultCard: {
    backgroundColor: '#F0FDF4',
    borderColor: '#BBF7D0',
    borderWidth: 1,
    borderRadius: 10,
    padding: 14,
    marginBottom: 12,
  },
  resultTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: '#166534',
  },
  statGrid: {
    flexDirection: 'row',
    gap: 8,
    marginVertical: 10,
  },
  statBox: {
    flex: 1,
    backgroundColor: '#FFFFFF',
    borderColor: '#DCFCE7',
    borderWidth: 1,
    borderRadius: 8,
    paddingVertical: 8,
    alignItems: 'center',
  },
  statVal: {
    fontSize: 15,
    fontWeight: '800',
    color: '#166534',
  },
  statLbl: {
    fontSize: 10.5,
    color: '#64748B',
    marginTop: 2,
  },
  resultCardWaiting: {
    backgroundColor: '#EFF6FF',
    borderColor: '#DBEAFE',
  },
  deliveredText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#1E293B',
    marginTop: 8,
  },
  deviceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 9,
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  deviceName: {
    flex: 1,
    fontSize: 12.5,
    fontWeight: '600',
    color: '#1E293B',
  },
  deviceRole: {
    fontSize: 11,
    color: '#64748B',
  },
  centerBtn: {
    justifyContent: 'center',
  },
  errorCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FEF2F2',
    borderColor: '#FECACA',
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
    marginBottom: 12,
  },
  errorText: {
    fontSize: 12,
    color: '#B91C1C',
    flex: 1,
  },
  footer: {
    paddingHorizontal: 20,
    paddingVertical: 14,
    borderTopWidth: 1,
    borderTopColor: '#E2E8F0',
    backgroundColor: '#FFFFFF',
  },
  footerBtnRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 10,
  },
  footerBtnCol: {
    gap: 10,
  },
  inspectBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
    borderRadius: 8,
    backgroundColor: '#2563EB',
  },
  inspectBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  cancelBtn: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: '#F1F5F9',
  },
  cancelBtnText: {
    fontSize: 12.5,
    fontWeight: '600',
    color: '#475569',
  },
  confirmBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: '#2563EB',
  },
  confirmBtnText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  shareBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: '#F8FAFC',
    borderColor: '#CBD5E1',
    borderWidth: 1,
  },
  shareBtnText: {
    fontSize: 12.5,
    fontWeight: '600',
    color: '#475569',
  },
});
