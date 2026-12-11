import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  StyleSheet,
  View,
  Text,
  Modal,
  TouchableOpacity,
  TextInput,
  ScrollView,
  FlatList,
  ActivityIndicator,
} from 'react-native';
import { AppAlert } from '../../../../services/appAlert';
import { CALM_THEME } from '../../theme/calmTheme';
import {
  Search,
  Database,
  Server,
  HardDrive,
  Filter,
  CheckCircle2,
  Clock,
  User,
  Shield,
  Paperclip,
  MessageSquare,
  ChevronRight,
  ArrowLeft,
  RefreshCw,
  X,
  FileText,
  FileImage,
  FileSpreadsheet,
  FileAudio,
  FileVideo,
  FileArchive,
  Presentation,
  Activity,
  File as FileIcon,
  MoreHorizontal,
  Building,
  Lock,
} from 'lucide-react-native';
import { getFileCategory, FileCategory } from '../../utils/fileMimeUtils';
import {
  fdhQueryService,
  FDHUnifiedTicket,
  FDHUnifiedMessage,
  FDHBatchSummary,
  FDHFilterCriteria,
  FDHPostgresConfig,
} from '../../../../services/harvest/fdhQueryService';
import type { HarvestSummary } from '../../../../services/harvest/types';
import { i18nService, useTranslation } from '../../../../services/i18nService';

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

export interface FDHAuditModalProps {
  visible: boolean;
  onClose: () => void;
  language?: string;
}

export const FDHAuditModal: React.FC<FDHAuditModalProps> = ({
  visible,
  onClose,
  language = 'tr',
}) => {
  const { t } = useTranslation();
  const attScrollRefs = useRef<Record<string, ScrollView | null>>({});
  const [attMetrics, setAttMetrics] = useState<Record<string, { cw: number; sw: number; sx: number }>>({});
  // Source Selection
  const [sourceType, setSourceType] = useState<'sqlite' | 'postgres'>('sqlite');

  // Harvests on this phone; each one is its own SQLite database
  const [harvests, setHarvests] = useState<HarvestSummary[]>([]);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);

  // PostgreSQL configuration
  const [pgEndpoint, setPgEndpoint] = useState('https://pg.whitex.one/api/v1');
  const [pgApiKey, setPgApiKey] = useState('');
  const [pgDbName, setPgDbName] = useState('whitedesk_fdh');

  // Query & Data state
  const [isLoading, setIsLoading] = useState(false);
  const [batchInfo, setBatchInfo] = useState<FDHBatchSummary | null>(null);
  const [rawTickets, setRawTickets] = useState<FDHUnifiedTicket[]>([]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedRole, setSelectedRole] = useState<'all' | 'admin' | 'user'>('all');
  const [selectedStatus, setSelectedStatus] = useState<'all' | 'open' | 'pending' | 'resolved' | 'closed'>('all');
  const [onlyWithAttachments, setOnlyWithAttachments] = useState(false);

  // Active inspected ticket
  const [inspectedTicket, setInspectedTicket] = useState<FDHUnifiedTicket | null>(null);

  // Open the newest harvest
  useEffect(() => {
    if (visible) {
      setErrorMessage(null);
      setInspectedTicket(null);
      setSearchQuery('');
      setSelectedRole('all');
      setSelectedStatus('all');
      setOnlyWithAttachments(false);
      setBatchInfo(null);
      setRawTickets([]);
      fdhQueryService
        .listHarvests()
        .then((list) => {
          setHarvests(list);
          if (list[0]) void handleLoadLocal(list[0].jobId);
        })
        .catch((err) => {
          console.warn('[FDHAuditModal] Harvest list error:', err);
          setErrorMessage(t('fdh.audit.local_load_error'));
        });
    }
  }, [visible]);

  const handleLoadLocal = async (jobId: string | null) => {
    if (!jobId) return;
    setActiveJobId(jobId);
    setIsLoading(true);
    setErrorMessage(null);
    setInspectedTicket(null);
    try {
      const res = await fdhQueryService.loadLocalHarvest(jobId);
      setBatchInfo(res.batch);
      setRawTickets(res.tickets);
    } catch (err: any) {
      console.warn('[FDHAuditModal] Local load error:', err);
      setErrorMessage(t('fdh.audit.local_load_error'));
      setRawTickets([]);
      setBatchInfo(null);
    } finally {
      setIsLoading(false);
    }
  };

  const handleOpenAttachment = async (attachmentId?: string) => {
    if (!activeJobId || !attachmentId) return;
    try {
      if (!(await fdhQueryService.openAttachment(activeJobId, attachmentId))) {
        AppAlert.alert(t('common.info'), t('fdh.audit.file_not_available'));
      }
    } catch (err) {
      console.warn('[FDHAuditModal] Attachment error:', err);
      AppAlert.alert(t('common.error'), t('fdh.audit.local_load_error'));
    }
  };

  // Load from PostgreSQL
  const handleLoadPostgres = async () => {
    if (!pgEndpoint.trim()) {
      AppAlert.alert(t('fdh.audit.missing_info_title'), t('fdh.audit.missing_pg_url_desc'));
      return;
    }
    setIsLoading(true);
    setErrorMessage(null);
    setInspectedTicket(null);
    try {
      const config: FDHPostgresConfig = {
        endpointUrl: pgEndpoint.trim(),
        apiKey: pgApiKey.trim() || undefined,
        databaseName: pgDbName.trim() || undefined,
      };
      const res = await fdhQueryService.queryPostgresHarvest(config);
      setBatchInfo(res.batch);
      setRawTickets(res.tickets);
    } catch (err: any) {
      console.warn('[FDHAuditModal] Postgres query error:', err);
      setErrorMessage(
        err?.message || t('fdh.audit.pg_connect_error')
      );
      setRawTickets([]);
      setBatchInfo(null);
    } finally {
      setIsLoading(false);
    }
  };

  // Filtered tickets
  const filteredTickets = useMemo(() => {
    const criteria: FDHFilterCriteria = {
      searchQuery,
      targetRole: selectedRole,
      status: selectedStatus,
      hasAttachments: onlyWithAttachments,
    };
    return fdhQueryService.filterTickets(rawTickets, criteria);
  }, [rawTickets, searchQuery, selectedRole, selectedStatus, onlyWithAttachments]);

  const formatDate = (ts: number) => {
    if (!ts) return '-';
    const d = new Date(ts);
    const locale = i18nService.getCurrentLanguage() || language;
    return `${d.toLocaleDateString(locale)} ${d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}`;
  };

  const getStatusBadge = (status: string) => {
    const s = (status || '').toLowerCase();
    switch (s) {
      case 'open':
        return { label: t('fdh.audit.status_open'), bg: '#DCFCE7', text: '#15803D' };
      case 'pending':
        return { label: t('fdh.audit.status_pending'), bg: '#FEF3C7', text: '#B45309' };
      case 'resolved':
      case 'closed':
        return { label: t('fdh.audit.status_resolved'), bg: '#F1F5F9', text: '#475569' };
      default:
        return { label: status, bg: '#E2E8F0', text: '#334155' };
    }
  };

  return (
    <Modal visible={visible} transparent={true} animationType="slide" onRequestClose={onClose}>
      <View style={styles.overlay}>
        <View style={styles.container}>
          {/* Header */}
          <View style={styles.header}>
            <View style={styles.headerLeft}>
              <View style={styles.iconCircle}>
                <Database size={20} color="#2563EB" />
              </View>
              <View>
                <Text style={styles.title}>{t('fdh.audit.title')}</Text>
                <Text style={styles.subtitle}>{t('fdh.audit.subtitle')}</Text>
              </View>
            </View>
            <TouchableOpacity style={styles.closeBtn} onPress={onClose} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
              <X size={20} color="#64748B" />
            </TouchableOpacity>
          </View>

          {/* MAIN VIEW OR TICKET INSPECTION VIEW */}
          {inspectedTicket ? (
            /* TICKET DETAIL VIEW */
            <View style={styles.detailContainer}>
              {/* Detail Subheader */}
              <View style={styles.detailHeader}>
                <TouchableOpacity
                  style={styles.backBtn}
                  onPress={() => setInspectedTicket(null)}
                  activeOpacity={0.7}
                >
                  <ArrowLeft size={18} color="#1E293B" />
                  <Text style={styles.backBtnText}>{t('fdh.audit.back_to_list')}</Text>
                </TouchableOpacity>

                <View
                  style={[
                    styles.statusBadge,
                    { backgroundColor: getStatusBadge(inspectedTicket.status).bg },
                  ]}
                >
                  <Text
                    style={[
                      styles.statusBadgeText,
                      { color: getStatusBadge(inspectedTicket.status).text },
                    ]}
                  >
                    {getStatusBadge(inspectedTicket.status).label}
                  </Text>
                </View>
              </View>

              {/* Ticket Meta Info Card */}
              <View style={styles.ticketMetaCard}>
                <View style={styles.ticketMetaTop}>
                  <Text style={styles.metaTicketNumber}>#{inspectedTicket.ticketNumber}</Text>
                  <Text style={styles.metaDate}>{formatDate(inspectedTicket.createdAt)}</Text>
                </View>
                <Text style={styles.metaTitle}>{inspectedTicket.title}</Text>

                <View style={styles.metaPillsRow}>
                  <View style={styles.metaPill}>
                    <Building size={12} color="#64748B" />
                    <Text style={styles.metaPillText}>{inspectedTicket.tenantName}</Text>
                  </View>
                  <View style={styles.metaPill}>
                    <Text style={styles.metaPillText}>{inspectedTicket.organizationId}</Text>
                  </View>
                  <View style={styles.metaPill}>
                    <Text style={styles.metaPillText}>{inspectedTicket.applicationId}</Text>
                  </View>
                </View>

                <View style={styles.metaPartiesRow}>
                  <View style={styles.partyItem}>
                    <Text style={styles.partyLabel}>{t('fdh.audit.creator_label')}</Text>
                    <View style={styles.partyBadge}>
                      <User size={12} color="#1E293B" />
                      <Text style={styles.partyName}>
                        {inspectedTicket.creatorAlias || inspectedTicket.creatorBlindId.substring(0, 10)}
                      </Text>
                    </View>
                  </View>

                  {inspectedTicket.assignedAdminAlias ? (
                    <View style={styles.partyItem}>
                      <Text style={styles.partyLabel}>{t('fdh.audit.assigned_admin_label')}</Text>
                      <View style={styles.partyBadge}>
                        <Shield size={12} color="#2563EB" />
                        <Text style={[styles.partyName, { color: '#2563EB' }]}>
                          {inspectedTicket.assignedAdminAlias}
                        </Text>
                      </View>
                    </View>
                  ) : null}
                </View>
              </View>

              {/* Messages Timeline */}
              <Text style={styles.timelineHeading}>
                {t('fdh.audit.messages_timeline_heading', { count: inspectedTicket.messages?.length || 0 })}
              </Text>

              <ScrollView style={styles.messagesScroll} contentContainerStyle={{ paddingBottom: 24 }}>
                {inspectedTicket.messages && inspectedTicket.messages.length > 0 ? (
                  inspectedTicket.messages.map((msg, index) => {
                    const isAdmin = msg.senderType === 'admin';
                    return (
                      <View
                        key={msg.id || index}
                        style={[
                          styles.msgBubble,
                          isAdmin ? styles.msgBubbleAdmin : styles.msgBubbleUser,
                          msg.isInternal ? styles.msgBubbleInternal : null,
                        ]}
                      >
                        <View style={styles.msgHeader}>
                          <View style={styles.msgSenderRow}>
                            {isAdmin ? (
                              <Shield size={12} color="#1E293B" />
                            ) : (
                              <User size={12} color="#64748B" />
                            )}
                            <Text style={styles.msgSenderName}>{msg.senderAlias || (isAdmin ? t('fdh.audit.role_admin') : t('fdh.audit.role_user'))}</Text>
                            {msg.isInternal ? (
                              <View style={styles.internalBadge}>
                                <Lock size={10} color="#B45309" />
                                <Text style={styles.internalBadgeText}>{t('fdh.audit.internal_note')}</Text>
                              </View>
                            ) : null}
                          </View>
                          <Text style={styles.msgTime}>{formatDate(msg.createdAt)}</Text>
                        </View>

                        <Text style={styles.msgContent}>{msg.content}</Text>

                        {/* M3 MIME Tinted Ek Kutuları (Okuma Modu · Tek Satır + ... Kaydırma) */}
                        {(() => {
                          const rawAtts: Array<{ id?: string; name: string; mimeType?: string; type?: string }> = [];
                          const anyMsg = msg as any;
                          if (Array.isArray(anyMsg.attachments) && anyMsg.attachments.length > 0) {
                            anyMsg.attachments.forEach((a: any) => {
                              if (a?.name) rawAtts.push({ id: a.id, name: a.name, mimeType: a.mimeType, type: a.type });
                            });
                          } else if (msg.attachmentName) {
                            rawAtts.push({ name: msg.attachmentName });
                          }
                          if (rawAtts.length === 0) return null;
                          const msgKey = String(msg.id || index);
                          const mMetrics = attMetrics[msgKey];
                          const chipW = mimeChipWidth(mMetrics?.cw || 0);
                          const hasMoreRight = Boolean(
                            mMetrics &&
                            mMetrics.sw > mMetrics.cw + 4 &&
                            mMetrics.sx + mMetrics.cw < mMetrics.sw - 4
                          );
                          return (
                            <View style={styles.mimeStripRow}>
                              <ScrollView
                                ref={(r) => {
                                  attScrollRefs.current[msgKey] = r;
                                }}
                                horizontal={true}
                                nestedScrollEnabled={true}
                                showsHorizontalScrollIndicator={false}
                                style={{ flex: 1 }}
                                contentContainerStyle={styles.mimeStripContent}
                                onLayout={(e) => {
                                  const cw = e.nativeEvent.layout.width;
                                  setAttMetrics((prev) => ({
                                    ...prev,
                                    [msgKey]: { cw, sw: prev[msgKey]?.sw || 0, sx: prev[msgKey]?.sx || 0 },
                                  }));
                                }}
                                onContentSizeChange={(sw) => {
                                  setAttMetrics((prev) => ({
                                    ...prev,
                                    [msgKey]: { cw: prev[msgKey]?.cw || 0, sw, sx: prev[msgKey]?.sx || 0 },
                                  }));
                                }}
                                onScroll={(e) => {
                                  const sx = e.nativeEvent.contentOffset.x;
                                  setAttMetrics((prev) => ({
                                    ...prev,
                                    [msgKey]: { cw: prev[msgKey]?.cw || 0, sw: prev[msgKey]?.sw || 0, sx },
                                  }));
                                }}
                                scrollEventThrottle={16}
                              >
                                {rawAtts.map((att, attIdx) => {
                                  const cat = getFileCategory(att.name, att.mimeType, undefined, att.type);
                                  const tint = getMimeTint(cat);
                                  const TintIcon = tint.Icon;
                                  return (
                                    <TouchableOpacity
                                      key={`fdh_att_${msgKey}_${attIdx}`}
                                      style={[
                                        styles.mimeChip,
                                        {
                                          width: chipW,
                                          backgroundColor: `rgba(${tint.rgb}, 0.030)`,
                                          borderColor: `rgba(${tint.rgb}, 0.095)`,
                                        },
                                      ]}
                                      onPress={() => void handleOpenAttachment(att.id)}
                                      activeOpacity={0.72}
                                    >
                                      <TintIcon size={14} color={tint.color} strokeWidth={2} />
                                      <Text style={styles.mimeChipName} numberOfLines={1} ellipsizeMode="tail">
                                        {att.name}
                                      </Text>
                                    </TouchableOpacity>
                                  );
                                })}
                              </ScrollView>
                              {hasMoreRight && (
                                <TouchableOpacity
                                  style={styles.mimeMoreBtn}
                                  onPress={() => {
                                    const m = attMetrics[msgKey];
                                    const nextX = (m?.sx || 0) + (m?.cw || 200) * 0.75;
                                    attScrollRefs.current[msgKey]?.scrollTo({ x: nextX, animated: true });
                                  }}
                                  activeOpacity={0.75}
                                >
                                  <MoreHorizontal size={13} color="#64748B" strokeWidth={2.4} />
                                </TouchableOpacity>
                              )}
                            </View>
                          );
                        })()}
                      </View>
                    );
                  })
                ) : (
                  <View style={styles.emptyMessages}>
                    <Text style={styles.emptyMessagesText}>{t('fdh.audit.empty_messages')}</Text>
                  </View>
                )}
              </ScrollView>
            </View>
          ) : (
            /* MAIN LIST & FILTER VIEW */
            <>
              {/* Source Switcher (Yerel SQLite vs PostgreSQL) */}
              <View style={styles.sourceSwitcher}>
                <TouchableOpacity
                  style={[styles.sourceTab, sourceType === 'sqlite' && styles.sourceTabActive]}
                  onPress={() => {
                    setSourceType('sqlite');
                    void handleLoadLocal(activeJobId);
                  }}
                  activeOpacity={0.8}
                >
                  <HardDrive size={16} color={sourceType === 'sqlite' ? '#2563EB' : '#64748B'} />
                  <Text style={[styles.sourceTabText, sourceType === 'sqlite' && styles.sourceTabTextActive]}>
                    {t('fdh.audit.source_sqlite')}
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.sourceTab, sourceType === 'postgres' && styles.sourceTabActive]}
                  onPress={() => setSourceType('postgres')}
                  activeOpacity={0.8}
                >
                  <Server size={16} color={sourceType === 'postgres' ? '#2563EB' : '#64748B'} />
                  <Text style={[styles.sourceTabText, sourceType === 'postgres' && styles.sourceTabTextActive]}>
                    {t('fdh.audit.source_postgres')}
                  </Text>
                </TouchableOpacity>
              </View>

              {/* Source Connection Bar */}
              <View style={styles.configBar}>
                {sourceType === 'sqlite' ? (
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipsScroll}>
                    {harvests.map((h) => {
                      const isSel = h.jobId === activeJobId;
                      return (
                        <TouchableOpacity
                          key={h.jobId}
                          style={[styles.chip, isSel && styles.chipActive]}
                          onPress={() => void handleLoadLocal(h.jobId)}
                          disabled={isLoading}
                        >
                          <Text style={[styles.chipText, isSel && styles.chipTextActive]}>
                            {[formatDate(h.harvestedAt), h.personAlias].filter(Boolean).join(' · ')}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </ScrollView>
                ) : (
                  <View style={styles.pgConfigBox}>
                    <View style={styles.pgRow}>
                      <TextInput
                        style={[styles.pathInput, { flex: 2 }]}
                        value={pgEndpoint}
                        onChangeText={setPgEndpoint}
                        placeholder={t('fdh.audit.pg_url_placeholder')}
                        placeholderTextColor="#94A3B8"
                      />
                      <TextInput
                        style={[styles.pathInput, { flex: 1, marginLeft: 8 }]}
                        value={pgApiKey}
                        onChangeText={setPgApiKey}
                        placeholder={t('fdh.audit.pg_apikey_placeholder')}
                        placeholderTextColor="#94A3B8"
                        secureTextEntry
                      />
                      <TouchableOpacity
                        style={[styles.refreshBtn, { marginLeft: 8 }]}
                        onPress={handleLoadPostgres}
                        disabled={isLoading}
                      >
                        <RefreshCw size={14} color="#FFFFFF" />
                        <Text style={styles.refreshBtnText}>{t('fdh.audit.btn_connect')}</Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                )}
              </View>

              {/* Batch Summary Bar */}
              {batchInfo && (
                <View style={styles.summaryBar}>
                  <View style={styles.summaryItem}>
                    <Text style={styles.summaryLabel}>{t('fdh.audit.summary_source')}</Text>
                    <Text style={styles.summaryValue}>
                      {batchInfo.sourceType === 'sqlite' ? t('fdh.audit.source_sqlite') : t('fdh.audit.source_postgres')}
                    </Text>
                  </View>
                  <View style={styles.summaryDivider} />
                  <View style={styles.summaryItem}>
                    <Text style={styles.summaryLabel}>{t('fdh.audit.summary_tickets')}</Text>
                    <Text style={styles.summaryValue}>{filteredTickets.length} / {batchInfo.totalTickets}</Text>
                  </View>
                  <View style={styles.summaryDivider} />
                  <View style={styles.summaryItem}>
                    <Text style={styles.summaryLabel}>{t('fdh.audit.summary_messages')}</Text>
                    <Text style={styles.summaryValue}>{batchInfo.totalMessages}</Text>
                  </View>
                  <View style={styles.summaryDivider} />
                  <View style={styles.summaryItem}>
                    <Text style={styles.summaryLabel}>{t('fdh.audit.summary_attachments')}</Text>
                    <Text style={styles.summaryValue}>{batchInfo.totalAttachments}</Text>
                  </View>
                </View>
              )}

              {/* Error Alert */}
              {errorMessage && (
                <View style={styles.errorBox}>
                  <Text style={styles.errorText}>{errorMessage}</Text>
                </View>
              )}

              {/* Search & Filters */}
              <View style={styles.filterSection}>
                <View style={styles.searchBox}>
                  <Search size={16} color="#64748B" style={{ marginRight: 8 }} />
                  <TextInput
                    style={styles.searchInput}
                    value={searchQuery}
                    onChangeText={setSearchQuery}
                    placeholder={t('fdh.audit.search_placeholder')}
                    placeholderTextColor="#94A3B8"
                  />
                  {searchQuery.length > 0 && (
                    <TouchableOpacity onPress={() => setSearchQuery('')}>
                      <X size={16} color="#64748B" />
                    </TouchableOpacity>
                  )}
                </View>

                {/* Filter Chips */}
                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipsScroll}>
                  {/* Role filter */}
                  <TouchableOpacity
                    style={[styles.chip, selectedRole === 'all' && styles.chipActive]}
                    onPress={() => setSelectedRole('all')}
                  >
                    <Text style={[styles.chipText, selectedRole === 'all' && styles.chipTextActive]}>
                      {t('fdh.audit.filter_all_roles')}
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={[styles.chip, selectedRole === 'admin' && styles.chipActive]}
                    onPress={() => setSelectedRole('admin')}
                  >
                    <Shield size={12} color={selectedRole === 'admin' ? '#2563EB' : '#64748B'} style={{ marginRight: 4 }} />
                    <Text style={[styles.chipText, selectedRole === 'admin' && styles.chipTextActive]}>
                      {t('fdh.audit.filter_admins')}
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={[styles.chip, selectedRole === 'user' && styles.chipActive]}
                    onPress={() => setSelectedRole('user')}
                  >
                    <User size={12} color={selectedRole === 'user' ? '#2563EB' : '#64748B'} style={{ marginRight: 4 }} />
                    <Text style={[styles.chipText, selectedRole === 'user' && styles.chipTextActive]}>
                      {t('fdh.audit.filter_users')}
                    </Text>
                  </TouchableOpacity>

                  {/* Status filter */}
                  <TouchableOpacity
                    style={[styles.chip, selectedStatus === 'open' && styles.chipActive]}
                    onPress={() => setSelectedStatus(selectedStatus === 'open' ? 'all' : 'open')}
                  >
                    <Text style={[styles.chipText, selectedStatus === 'open' && styles.chipTextActive]}>
                      {t('fdh.audit.filter_open_tickets')}
                    </Text>
                  </TouchableOpacity>

                  {/* Attachment toggle */}
                  <TouchableOpacity
                    style={[styles.chip, onlyWithAttachments && styles.chipActive]}
                    onPress={() => setOnlyWithAttachments(!onlyWithAttachments)}
                  >
                    <Paperclip size={12} color={onlyWithAttachments ? '#2563EB' : '#64748B'} style={{ marginRight: 4 }} />
                    <Text style={[styles.chipText, onlyWithAttachments && styles.chipTextActive]}>
                      {t('fdh.audit.filter_with_attachments')}
                    </Text>
                  </TouchableOpacity>
                </ScrollView>
              </View>

              {/* Tickets List */}
              {isLoading ? (
                <View style={styles.centerContainer}>
                  <ActivityIndicator size="large" color="#2563EB" />
                  <Text style={styles.loadingText}>{t('fdh.audit.loading')}</Text>
                </View>
              ) : (
                <FlatList
                  data={filteredTickets}
                  keyExtractor={item => item.id}
                  contentContainerStyle={styles.listContent}
                  ListEmptyComponent={
                    <View style={styles.emptyContainer}>
                      <FileText size={36} color="#CBD5E1" />
                      <Text style={styles.emptyTitle}>{t('fdh.audit.empty_title')}</Text>
                      <Text style={styles.emptySubtitle}>
                        {t('fdh.audit.empty_subtitle')}
                      </Text>
                    </View>
                  }
                  renderItem={({ item }) => {
                    const statusBadge = getStatusBadge(item.status);
                    const isAdminCreator = item.creatorType === 'admin';

                    return (
                      <TouchableOpacity
                        style={styles.ticketCard}
                        onPress={() => setInspectedTicket(item)}
                        activeOpacity={0.7}
                      >
                        <View style={styles.ticketCardHeader}>
                          <View style={styles.ticketCardNumberRow}>
                            <Text style={styles.cardTicketNumber}>#{item.ticketNumber}</Text>
                            <View style={[styles.statusBadge, { backgroundColor: statusBadge.bg }]}>
                              <Text style={[styles.statusBadgeText, { color: statusBadge.text }]}>
                                {statusBadge.label}
                              </Text>
                            </View>
                          </View>
                          <Text style={styles.cardDate}>{formatDate(item.createdAt)}</Text>
                        </View>

                        <Text style={styles.cardTitle} numberOfLines={2}>
                          {item.title}
                        </Text>

                        <View style={styles.cardMetaRow}>
                          <View style={styles.creatorTag}>
                            {isAdminCreator ? (
                              <Shield size={12} color="#1E293B" />
                            ) : (
                              <User size={12} color="#64748B" />
                            )}
                            <Text style={styles.creatorTagText} numberOfLines={1}>
                              {item.creatorAlias || item.creatorBlindId.substring(0, 8)}
                            </Text>
                          </View>

                          <View style={styles.cardOrgTag}>
                            <Text style={styles.cardOrgText}>{item.organizationId}</Text>
                          </View>

                          <View style={styles.countsRow}>
                            <View style={styles.countItem}>
                              <MessageSquare size={12} color="#64748B" />
                              <Text style={styles.countText}>{item.messageCount}</Text>
                            </View>
                            {item.attachmentCount > 0 && (
                              <View style={[styles.countItem, { marginLeft: 8 }]}>
                                <Paperclip size={12} color="#2563EB" />
                                <Text style={[styles.countText, { color: '#2563EB' }]}>
                                  {item.attachmentCount}
                                </Text>
                              </View>
                            )}
                          </View>

                          <ChevronRight size={16} color="#94A3B8" />
                        </View>
                      </TouchableOpacity>
                    );
                  }}
                />
              )}
            </>
          )}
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
  container: {
    backgroundColor: CALM_THEME.sheetBg,
    borderTopLeftRadius: CALM_THEME.radiusSheet,
    borderTopRightRadius: CALM_THEME.radiusSheet,
    height: '92%',
    display: 'flex',
    flexDirection: 'column',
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
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  iconCircle: {
    width: 42,
    height: 42,
    borderRadius: 14,
    backgroundColor: CALM_THEME.accentSoft,
    borderWidth: 1,
    borderColor: CALM_THEME.accentBorder,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 12,
  },
  title: {
    fontSize: 17,
    fontWeight: '700',
    color: CALM_THEME.ink,
  },
  subtitle: {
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
  sourceSwitcher: {
    flexDirection: 'row',
    paddingHorizontal: 16,
    paddingVertical: 10,
    backgroundColor: CALM_THEME.surface,
    borderBottomWidth: 1,
    borderBottomColor: CALM_THEME.divider,
    gap: 8,
  },
  sourceTab: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 9,
    borderRadius: CALM_THEME.radiusPill,
    backgroundColor: CALM_THEME.sheetBg,
    borderWidth: 1,
    borderColor: CALM_THEME.border,
    gap: 6,
  },
  sourceTabActive: {
    borderColor: CALM_THEME.accent,
    backgroundColor: CALM_THEME.accentSoft,
  },
  sourceTabText: {
    fontSize: 13,
    fontWeight: '600',
    color: CALM_THEME.inkMuted,
  },
  sourceTabTextActive: {
    color: CALM_THEME.accent,
  },
  configBar: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    backgroundColor: '#FFFFFF',
  },
  pathInput: {
    flex: 1,
    height: 38,
    backgroundColor: '#F8FAFC',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    paddingHorizontal: 10,
    fontSize: 12,
    color: '#0F172A',
  },
  refreshBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#2563EB',
    paddingHorizontal: 14,
    height: 38,
    borderRadius: 8,
    marginLeft: 8,
    gap: 6,
  },
  refreshBtnText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '600',
  },
  pgConfigBox: {
    gap: 6,
  },
  pgRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  summaryBar: {
    flexDirection: 'row',
    backgroundColor: '#F1F5F9',
    marginHorizontal: 16,
    marginTop: 6,
    marginBottom: 8,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  summaryItem: {
    alignItems: 'center',
    flex: 1,
  },
  summaryLabel: {
    fontSize: 10,
    color: '#64748B',
    fontWeight: '500',
  },
  summaryValue: {
    fontSize: 12,
    fontWeight: '700',
    color: '#1E293B',
    marginTop: 1,
  },
  summaryDivider: {
    width: 1,
    height: 18,
    backgroundColor: '#CBD5E1',
  },
  errorBox: {
    marginHorizontal: 16,
    marginBottom: 8,
    padding: 10,
    backgroundColor: '#FEF2F2',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#FECACA',
  },
  errorText: {
    fontSize: 12,
    color: '#DC2626',
  },
  filterSection: {
    paddingHorizontal: 16,
    marginBottom: 8,
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 8,
    paddingHorizontal: 12,
    height: 40,
    marginBottom: 8,
  },
  searchInput: {
    flex: 1,
    fontSize: 13,
    color: '#0F172A',
  },
  chipsScroll: {
    flexDirection: 'row',
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 6,
    backgroundColor: '#F1F5F9',
    borderRadius: 16,
    marginRight: 8,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  chipActive: {
    backgroundColor: '#EFF6FF',
    borderColor: '#2563EB',
  },
  chipText: {
    fontSize: 12,
    color: '#64748B',
    fontWeight: '500',
  },
  chipTextActive: {
    color: '#2563EB',
    fontWeight: '600',
  },
  listContent: {
    paddingHorizontal: 16,
    paddingBottom: 24,
  },
  ticketCard: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 12,
    padding: 14,
    marginBottom: 10,
    shadowColor: '#000',
    shadowOpacity: 0.03,
    shadowRadius: 3,
    shadowOffset: { width: 0, height: 1 },
    elevation: 1,
  },
  ticketCardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 6,
  },
  ticketCardNumberRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  cardTicketNumber: {
    fontSize: 13,
    fontWeight: '700',
    color: '#1E293B',
  },
  cardDate: {
    fontSize: 11,
    color: '#94A3B8',
  },
  cardTitle: {
    fontSize: 14,
    fontWeight: '600',
    color: '#0F172A',
    marginBottom: 10,
    lineHeight: 19,
  },
  cardMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderTopWidth: 1,
    borderTopColor: '#F1F5F9',
    paddingTop: 8,
  },
  creatorTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    maxWidth: 120,
  },
  creatorTagText: {
    fontSize: 12,
    color: '#475569',
    fontWeight: '500',
  },
  cardOrgTag: {
    backgroundColor: '#F1F5F9',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  cardOrgText: {
    fontSize: 11,
    color: '#64748B',
  },
  countsRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  countItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  countText: {
    fontSize: 11,
    color: '#64748B',
    fontWeight: '600',
  },
  statusBadge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
  },
  statusBadgeText: {
    fontSize: 11,
    fontWeight: '600',
  },
  centerContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingTop: 40,
  },
  loadingText: {
    marginTop: 10,
    fontSize: 13,
    color: '#64748B',
  },
  emptyContainer: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 50,
  },
  emptyTitle: {
    fontSize: 15,
    fontWeight: '600',
    color: '#475569',
    marginTop: 12,
  },
  emptySubtitle: {
    fontSize: 12,
    color: '#94A3B8',
    textAlign: 'center',
    marginTop: 4,
    paddingHorizontal: 30,
  },

  /* DETAIL VIEW STYLES */
  detailContainer: {
    flex: 1,
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 16,
    paddingTop: 12,
  },
  detailHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
  },
  backBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 6,
    paddingHorizontal: 8,
    borderRadius: 6,
    backgroundColor: '#F1F5F9',
  },
  backBtnText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#1E293B',
  },
  ticketMetaCard: {
    backgroundColor: '#F8FAFC',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    padding: 14,
    marginBottom: 14,
  },
  ticketMetaTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 6,
  },
  metaTicketNumber: {
    fontSize: 15,
    fontWeight: '700',
    color: '#0F172A',
  },
  metaDate: {
    fontSize: 11,
    color: '#94A3B8',
  },
  metaTitle: {
    fontSize: 14,
    fontWeight: '600',
    color: '#1E293B',
    marginBottom: 10,
  },
  metaPillsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginBottom: 10,
  },
  metaPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  metaPillText: {
    fontSize: 11,
    color: '#475569',
  },
  metaPartiesRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    borderTopWidth: 1,
    borderTopColor: '#E2E8F0',
    paddingTop: 8,
  },
  partyItem: {
    gap: 2,
  },
  partyLabel: {
    fontSize: 10,
    color: '#64748B',
  },
  partyBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  partyName: {
    fontSize: 12,
    fontWeight: '600',
    color: '#0F172A',
  },
  timelineHeading: {
    fontSize: 13,
    fontWeight: '700',
    color: '#475569',
    marginBottom: 10,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  messagesScroll: {
    flex: 1,
  },
  msgBubble: {
    borderRadius: 10,
    padding: 12,
    marginBottom: 10,
    maxWidth: '90%',
  },
  msgBubbleUser: {
    alignSelf: 'flex-start',
    backgroundColor: '#F1F5F9',
    borderBottomLeftRadius: 2,
  },
  msgBubbleAdmin: {
    alignSelf: 'flex-end',
    backgroundColor: '#EFF6FF',
    borderBottomRightRadius: 2,
    borderWidth: 1,
    borderColor: '#BFDBFE',
  },
  msgBubbleInternal: {
    backgroundColor: '#FEF3C7',
    borderColor: '#FDE68A',
    borderWidth: 1,
  },
  msgHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 4,
    gap: 8,
  },
  msgSenderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  msgSenderName: {
    fontSize: 11,
    fontWeight: '600',
    color: '#1E293B',
  },
  internalBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    backgroundColor: '#FDE68A',
    paddingHorizontal: 4,
    paddingVertical: 1,
    borderRadius: 4,
    marginLeft: 4,
  },
  internalBadgeText: {
    fontSize: 9,
    fontWeight: '700',
    color: '#92400E',
  },
  msgTime: {
    fontSize: 10,
    color: '#94A3B8',
  },
  msgContent: {
    fontSize: 13,
    color: '#0F172A',
    lineHeight: 18,
  },
  mimeStripRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    width: '100%',
    marginTop: 5,
  },
  mimeStripContent: {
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
  mimeMoreBtn: {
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
  emptyMessages: {
    alignItems: 'center',
    paddingVertical: 30,
  },
  emptyMessagesText: {
    fontSize: 12,
    color: '#94A3B8',
  },
});
