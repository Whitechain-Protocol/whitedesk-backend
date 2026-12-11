import React from 'react';
import {
  StyleSheet,
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  Animated,
  Easing,
} from 'react-native';
import {
  Plus,
  ArrowUp,
  Search,
  X,
  MessageSquare,
  Building2,
  Users,
  Smartphone,
  Tag,
  Radio,
  UserCheck,
  MoreVertical,
  RefreshCw,
} from 'lucide-react-native';
import { HelpDeskTicket, TenantEntry, OrgEntry, AppCatEntry } from '../../../services/helpDeskService';
import { TicketFilterStatus } from '../types';
import { TicketCard } from './TicketCard';
import { FilterSlidersIcon } from '../icons/FilterSlidersIcon';
import { HeadphoneChatIcon } from '../icons/HeadphoneChatIcon';
import { buttonThemeService, ButtonTheme } from '../../../services/helpdesk/buttonThemeService';
import { BRAND } from '../../../config/brand';

interface TicketListViewProps {
  isAdmin: boolean;
  isFounder: boolean;
  isMasterAdmin?: boolean;
  currentEnterpriseName: string;
  customAlias: string | null;
  onNewTicketPress: () => void;
  onNewDiscussionPress?: () => void;
  ticketSearchQuery: string;
  setTicketSearchQuery: (q: string) => void;
  statusFilter: TicketFilterStatus;
  setStatusFilter: (s: TicketFilterStatus) => void;
  filteredTickets: HelpDeskTicket[];
  openTicketDetail: (ticket: HelpDeskTicket) => void;
  handleTicketLongPress: (ticket: HelpDeskTicket) => void;
  getLabel: (
    key: string,
    trOrParams?: string | Record<string, string | number>,
    en?: string,
    maybeParams?: Record<string, string | number>
  ) => string;
  formatWhiteId: (id: string) => string;
  formatAppId: (id?: string) => string;
  formatTicketDate: (ts: number, showTime?: boolean) => string;
  getCategoryLabel: (cat?: string) => string;
  language: string;
  isGlobalAdmin?: boolean;
  onAdminSupportTicketPress?: () => void;
  onTicketMenuPress?: (ticket: HelpDeskTicket, pageY?: number) => void;
  onFilterPress?: () => void;
  hasActiveFilters?: boolean;
  filterTenantBlindId?: string;
  setFilterTenantBlindId?: (id: string) => void;
  filterOrgId?: string;
  setFilterOrgId?: (id: string) => void;
  filterAppId?: string;
  setFilterAppId?: (id: string) => void;
  filterCategoryId?: string;
  setFilterCategoryId?: (id: string) => void;
  tenantsList?: TenantEntry[];
  orgsList?: OrgEntry[];
  appsList?: AppCatEntry[];
  onResetHierarchyFilters?: () => void;
  showRadioBroadcastBar?: boolean;
  onRadioBroadcastPress?: () => void;
  isSearchActive?: boolean;
  onSearchFocusChange?: (focused: boolean) => void;
  buttonTheme?: ButtonTheme;
  pendingApprovalsCount?: number;
  onOpenApprovals?: () => void;
  onOpenMenu?: () => void;
  searchBarExpanded?: boolean;
  onCloseSearchBar?: () => void;
  searchInputRef?: React.RefObject<TextInput | null>;
  onRefresh?: () => void;
  refreshing?: boolean;
}

const TicketListViewComponent: React.FC<TicketListViewProps> = ({
  isAdmin,
  isFounder,
  isMasterAdmin = false,
  isGlobalAdmin = false,
  currentEnterpriseName,
  customAlias,
  onNewTicketPress,
  onNewDiscussionPress,
  ticketSearchQuery,
  setTicketSearchQuery,
  statusFilter,
  setStatusFilter,
  filteredTickets,
  openTicketDetail,
  handleTicketLongPress,
  getLabel,
  formatWhiteId,
  formatAppId,
  formatTicketDate,
  getCategoryLabel,
  onTicketMenuPress,
  onFilterPress,
  hasActiveFilters = false,
  filterTenantBlindId = 'all',
  setFilterTenantBlindId,
  filterOrgId = 'all',
  setFilterOrgId,
  filterAppId = 'all',
  setFilterAppId,
  filterCategoryId = 'all',
  setFilterCategoryId,
  tenantsList = [],
  orgsList = [],
  appsList = [],
  onResetHierarchyFilters,
  showRadioBroadcastBar = false,
  onRadioBroadcastPress,
  isSearchActive = false,
  onSearchFocusChange,
  buttonTheme,
  pendingApprovalsCount = 0,
  onOpenApprovals,
  onOpenMenu,
  searchBarExpanded = false,
  onCloseSearchBar,
  searchInputRef,
  onRefresh,
  refreshing = false,
}) => {
  const theme = buttonTheme || buttonThemeService.getDefaultTheme();
  const primaryHex = theme.primaryHex || '#1F6CE7';
  const spinAnim = React.useRef(new Animated.Value(0)).current;

  React.useEffect(() => {
    if (refreshing) {
      spinAnim.setValue(0);
      const loop = Animated.loop(
        Animated.timing(spinAnim, {
          toValue: 1,
          duration: 750,
          easing: Easing.linear,
          useNativeDriver: true,
        })
      );
      loop.start();
      return () => loop.stop();
    } else {
      spinAnim.stopAnimation();
      spinAnim.setValue(0);
    }
  }, [refreshing, spinAnim]);

  const spinInterpolate = spinAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['0deg', '360deg'],
  });
  const primaryTintHex = theme.primaryTintHex || '#DBEAFE';

  const isTheWhite = Boolean(
    currentEnterpriseName &&
      (currentEnterpriseName.toLowerCase().includes('thewhite') ||
        currentEnterpriseName.toLowerCase().includes('the white'))
  );

  // Rol eki yalnızca yöneticilerde: WhiteDesk Kurucu / Küresel Yönetici / Yönetici; kullanıcıda yalnızca WhiteDesk
  const adminRoleSuffix = isFounder
    ? getLabel('profile.modal.role_founder')
    : isMasterAdmin
      ? getLabel('profile.modal.role_global_admin')
      : isAdmin
        ? getLabel('profile.modal.role_admin')
        : '';

  const showSearchRow = Boolean(searchBarExpanded || ticketSearchQuery.length > 0 || isSearchActive);

  return (
    <View style={styles.mainWhitePanel}>
      {/* KİMLİK SATIRI: Başta Butonsuz Net Kulaklık İkonu + WhiteDesk · Rol + (Varsa İsim) | Sağda [Varsa Mesajlı Profil] + [3 Nokta Menüsü] */}
      <View style={[styles.panelHeaderRow, isSearchActive && { display: 'none' }]}>
        <View style={styles.sectionTitleContainer}>
          <View style={styles.leadingIconSlot}>
            <HeadphoneChatIcon size={36} color={primaryHex} />
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <View style={styles.identityTopLine}>
              <Text style={styles.sectionTitleText} numberOfLines={1}>
                {adminRoleSuffix ? `${BRAND.whitedesk} ${adminRoleSuffix}` : BRAND.whitedesk}
              </Text>
            </View>

            {customAlias ? (
              <Text
                style={[styles.identityAliasText, { color: primaryHex }]}
                numberOfLines={1}
              >
                {customAlias}
              </Text>
            ) : null}
          </View>
        </View>

        {/* Sağ Üst: Yalnızca mesaj/onay olduğunda görünen Bildirimli Profil İkonu (3 noktanın solunda) + 3 Nokta Menüsü */}
        <View style={styles.panelRightActions}>
          {isAdmin && pendingApprovalsCount > 0 && onOpenApprovals && (
            <TouchableOpacity
              style={[
                styles.panelActionCircleBtn,
                { backgroundColor: primaryTintHex },
              ]}
              onPress={onOpenApprovals}
              activeOpacity={0.75}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <UserCheck size={16} color={primaryHex} strokeWidth={2.2} />
              <View style={styles.pendingCountBadge}>
                <Text style={styles.pendingCountBadgeText}>{pendingApprovalsCount}</Text>
              </View>
            </TouchableOpacity>
          )}

          {onOpenMenu && (
            <TouchableOpacity
              style={styles.panelMenuCircleBtn}
              onPress={onOpenMenu}
              activeOpacity={0.75}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <MoreVertical size={16} color="#475569" strokeWidth={2.2} />
            </TouchableOpacity>
          )}
        </View>
      </View>

      {/* SADELEŞTİRİLMİŞ CTA BUTONLARI (Yönetici: Tek "Bir etkileşim başlat" + Aktifse Telsiz | Kullanıcı: "Yeni bir bilet oluştur" + Aktifse Telsiz) */}
      <View style={[styles.ctaButtonsStack, isSearchActive && { display: 'none' }]}>
        {!(isAdmin || isFounder || isMasterAdmin || isTheWhite) ? (
          <TouchableOpacity
            style={[
              styles.fluidNewTicketBtn,
              {
                backgroundColor: theme.ticket.bg,
                borderColor:
                  theme.ticket.border !== 'transparent' ? theme.ticket.border : 'transparent',
                borderWidth: theme.ticket.border !== 'transparent' ? 1 : 0,
              },
            ]}
            onPress={onNewTicketPress}
            activeOpacity={0.85}
          >
            <Plus size={18} color={theme.ticket.text} strokeWidth={2.5} style={{ marginRight: 6 }} />
            <Text style={[styles.fluidNewTicketBtnText, { color: theme.ticket.text }]}>
              {getLabel('helpdesk.create_new_ticket_btn')}
            </Text>
            <ArrowUp
              size={16}
              color={theme.ticket.text}
              strokeWidth={2.5}
              style={{ marginLeft: 6 }}
            />
          </TouchableOpacity>
        ) : (
          <TouchableOpacity
            style={[
              styles.fluidNewTicketBtn,
              {
                backgroundColor: theme.ticket.bg,
                borderColor:
                  theme.ticket.border !== 'transparent' ? theme.ticket.border : 'transparent',
                borderWidth: theme.ticket.border !== 'transparent' ? 1 : 0,
              },
            ]}
            onPress={onNewDiscussionPress || onNewTicketPress}
            activeOpacity={0.85}
          >
            <Plus size={18} color={theme.ticket.text} strokeWidth={2.5} style={{ marginRight: 7 }} />
            <Text style={[styles.fluidNewTicketBtnText, { color: theme.ticket.text }]}>
              {getLabel('helpdesk.start_interaction_btn')}
            </Text>
          </TouchableOpacity>
        )}

        {/* Bir telsiz yayını başlat (Aktif olduğunda bağımsız sesli yayın butonu) */}
        {showRadioBroadcastBar && onRadioBroadcastPress && (
          <TouchableOpacity
            style={[
              styles.fluidNewTicketBtn,
              {
                backgroundColor: theme.radio.bg,
                borderColor:
                  theme.radio.border !== 'transparent' ? theme.radio.border : 'transparent',
                borderWidth: theme.radio.border !== 'transparent' ? 1 : 0,
              },
            ]}
            onPress={onRadioBroadcastPress}
            activeOpacity={0.85}
          >
            <Radio size={17} color={theme.radio.text} strokeWidth={2.2} style={{ marginRight: 7 }} />
            <Text style={[styles.fluidNewTicketBtnText, { color: theme.radio.text }]}>
              {getLabel('helpdesk.start_radio_broadcast_btn')}
            </Text>
          </TouchableOpacity>
        )}
      </View>

      <View style={{ flexDirection: isSearchActive ? 'column-reverse' : 'column' }}>
        <View style={isSearchActive ? { marginTop: 8 } : undefined}>
          {/* AÇILIR ARAMA VE YETKİ KODU ÇUBUĞU (Sağ Alt Arama FAB'ı ile Tetiklenir) */}
          {showSearchRow && (
            <View style={styles.fluidSearchBar}>
              <Search size={16} color="#94A3B8" strokeWidth={2.2} style={{ marginRight: 8 }} />
              <TextInput
                ref={searchInputRef}
                style={styles.fluidSearchInput}
                placeholder={getLabel('helpdesk.searchPlaceholder')}
                placeholderTextColor="#94A3B8"
                value={ticketSearchQuery}
                onChangeText={setTicketSearchQuery}
                onFocus={() => onSearchFocusChange?.(true)}
                onBlur={() => onSearchFocusChange?.(false)}
                returnKeyType="search"
              />
              <TouchableOpacity
                onPress={() => {
                  setTicketSearchQuery('');
                  onSearchFocusChange?.(false);
                  onCloseSearchBar?.();
                }}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <X size={16} color="#94A3B8" />
              </TouchableOpacity>
            </View>
          )}

          {/* DURUM FİLTRE HAPLARI + SAĞDA HİYERARŞİ FİLTRESİ */}
          <View style={[styles.filterBarRow, isSearchActive && { marginBottom: 4 }]}>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.fluidFilterRow}
            >
              {(['all', 'open', 'answered', 'closed'] as const).map((filterKey) => {
                const isSelected = statusFilter === filterKey;
                const label =
                  filterKey === 'all'
                    ? getLabel('helpdesk.filterAll')
                    : filterKey === 'open'
                      ? getLabel('helpdesk.filterOpen')
                      : filterKey === 'answered'
                        ? getLabel('helpdesk.filterAnswered')
                        : getLabel('helpdesk.filterClosed');

                return (
                  <TouchableOpacity
                    key={filterKey}
                    style={[
                      styles.fluidFilterPill,
                      isSelected && { backgroundColor: primaryTintHex },
                    ]}
                    onPress={() => setStatusFilter(filterKey)}
                    activeOpacity={0.75}
                  >
                    <Text
                      style={[
                        styles.fluidFilterPillText,
                        isSelected && { color: primaryHex, fontWeight: '700' },
                      ]}
                    >
                      {label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>

            <View style={styles.filterRightIconsGroup}>
              {onRefresh && (
                <TouchableOpacity
                  onPress={onRefresh}
                  disabled={refreshing}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 6 }}
                  style={styles.inlineGroundIconBtn}
                  activeOpacity={0.55}
                >
                  <Animated.View
                    style={refreshing ? { transform: [{ rotate: spinInterpolate }] } : undefined}
                  >
                    <RefreshCw
                      size={15}
                      color={refreshing ? primaryHex : '#64748B'}
                      strokeWidth={2.1}
                    />
                  </Animated.View>
                </TouchableOpacity>
              )}

              {onFilterPress && (
                <TouchableOpacity
                  onPress={onFilterPress}
                  hitSlop={{ top: 8, bottom: 8, left: 6, right: 8 }}
                  style={styles.hierarchyFilterRoundBtn}
                  activeOpacity={0.75}
                >
                  <FilterSlidersIcon
                    size={16}
                    color={hasActiveFilters ? '#16A34A' : '#64748B'}
                    strokeWidth={2.2}
                  />
                  {hasActiveFilters && <View style={styles.filterBadgeDot} />}
                </TouchableOpacity>
              )}
            </View>
          </View>

          {/* AKTİF HİYERARŞİ FİLTRE ÇİPLERİ */}
          {hasActiveFilters && (
            <View style={styles.activeFilterChipsContainer}>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.activeFilterChipsScroll}
              >
                {isFounder && filterTenantBlindId !== 'all' && setFilterTenantBlindId && (
                  <TouchableOpacity
                    style={styles.activeFilterChip}
                    onPress={() => setFilterTenantBlindId('all')}
                    activeOpacity={0.7}
                  >
                    <Building2 size={11} color="#0D9488" style={{ marginRight: 4 }} />
                    <Text style={styles.activeFilterChipText}>
                      {tenantsList.find((t) => t.enterprise_blind_id === filterTenantBlindId)
                        ?.name || filterTenantBlindId.slice(0, 8)}
                    </Text>
                    <X size={11} color="#166534" style={{ marginLeft: 4 }} />
                  </TouchableOpacity>
                )}

                {filterOrgId !== 'all' && setFilterOrgId && (
                  <TouchableOpacity
                    style={styles.activeFilterChip}
                    onPress={() => setFilterOrgId('all')}
                    activeOpacity={0.7}
                  >
                    <Users size={11} color="#059669" style={{ marginRight: 4 }} />
                    <Text style={styles.activeFilterChipText}>
                      {orgsList.find((o) => o.unit_id.toLowerCase() === filterOrgId.toLowerCase())
                        ?.name || filterOrgId}
                    </Text>
                    <X size={11} color="#166534" style={{ marginLeft: 4 }} />
                  </TouchableOpacity>
                )}

                {filterAppId !== 'all' && setFilterAppId && (
                  <TouchableOpacity
                    style={styles.activeFilterChip}
                    onPress={() => setFilterAppId('all')}
                    activeOpacity={0.7}
                  >
                    <Smartphone size={11} color="#0D9488" style={{ marginRight: 4 }} />
                    <Text style={styles.activeFilterChipText}>
                      {appsList.find((a) => a.app_id.toLowerCase() === filterAppId.toLowerCase())
                        ?.name || filterAppId}
                    </Text>
                    <X size={11} color="#166534" style={{ marginLeft: 4 }} />
                  </TouchableOpacity>
                )}

                {filterCategoryId !== 'all' && setFilterCategoryId && (
                  <TouchableOpacity
                    style={styles.activeFilterChip}
                    onPress={() => setFilterCategoryId('all')}
                    activeOpacity={0.7}
                  >
                    <Tag size={11} color="#059669" style={{ marginRight: 4 }} />
                    <Text style={styles.activeFilterChipText}>
                      {getCategoryLabel(filterCategoryId)}
                    </Text>
                    <X size={11} color="#166534" style={{ marginLeft: 4 }} />
                  </TouchableOpacity>
                )}

                {onResetHierarchyFilters && (
                  <TouchableOpacity
                    style={styles.clearAllFilterChip}
                    onPress={onResetHierarchyFilters}
                    activeOpacity={0.7}
                  >
                    <Text style={styles.clearAllFilterChipText}>
                      {getLabel('helpdesk.clear_filters')}
                    </Text>
                  </TouchableOpacity>
                )}
              </ScrollView>
            </View>
          )}
        </View>

        {/* BİLET KARTLARI LİSTESİ (gap: 10) */}
        {filteredTickets.length === 0 ? (
          <View style={styles.emptyContainerFluid}>
            <MessageSquare size={36} color="#CBD5E1" strokeWidth={1.5} style={{ marginBottom: 10 }} />
            <Text style={styles.emptyTextFluid}>
              {ticketSearchQuery.trim()
                ? getLabel('helpdesk.emptySearch')
                : statusFilter !== 'all'
                  ? getLabel('helpdesk.emptyFilter')
                  : getLabel('helpdesk.emptyTickets')}
            </Text>
          </View>
        ) : (
          <View style={styles.ticketsListWrapper}>
            {filteredTickets.map((ticket) => (
              <TicketCard
                key={ticket.id}
                ticket={ticket}
                onTicketPress={openTicketDetail}
                onMenuPress={onTicketMenuPress || handleTicketLongPress}
                getLabel={getLabel}
                formatWhiteId={formatWhiteId}
                formatAppId={formatAppId}
                formatTicketDate={formatTicketDate}
                getCategoryLabel={getCategoryLabel}
                orgsList={orgsList}
                primaryHex={primaryHex}
                primaryTintHex={primaryTintHex}
              />
            ))}
          </View>
        )}
      </View>
    </View>
  );
};

export const TicketListView = React.memo(TicketListViewComponent);

const styles = StyleSheet.create({
  mainWhitePanel: {
    flex: 1,
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 26,
    borderTopRightRadius: 26,
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 92,
  },
  panelHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 14,
  },
  sectionTitleContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    minWidth: 0,
    marginRight: 10,
  },
  leadingIconSlot: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 10,
  },
  identityTopLine: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 6,
  },
  sectionTitleText: {
    fontSize: 16,
    fontWeight: '800',
    color: '#0F172A',
    letterSpacing: -0.2,
  },
  identityAliasText: {
    fontSize: 13,
    fontWeight: '600',
    marginTop: 1,
  },
  panelRightActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  panelActionCircleBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pendingCountBadge: {
    position: 'absolute',
    top: -4,
    right: -4,
    minWidth: 16,
    height: 16,
    paddingHorizontal: 3,
    borderRadius: 8,
    backgroundColor: '#EF4444',
    borderWidth: 1.5,
    borderColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  pendingCountBadgeText: {
    color: '#FFFFFF',
    fontSize: 9.5,
    fontWeight: '800',
  },
  panelMenuCircleBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  ctaButtonsStack: {
    gap: 8,
    marginBottom: 12,
  },
  fluidNewTicketBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 14,
    paddingVertical: 12.5,
    paddingHorizontal: 16,
    elevation: 0,
    shadowOpacity: 0,
  },
  fluidNewTicketBtnText: {
    fontSize: 13.5,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  fluidSearchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F8FAFC',
    borderRadius: 13,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginBottom: 10,
  },
  fluidSearchInput: {
    flex: 1,
    fontSize: 13,
    color: '#0F172A',
    padding: 0,
  },
  filterBarRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
    gap: 6,
  },
  fluidFilterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  fluidFilterPill: {
    paddingHorizontal: 12,
    paddingVertical: 6.5,
    borderRadius: 999,
    backgroundColor: 'transparent',
  },
  fluidFilterPillText: {
    fontSize: 12.5,
    fontWeight: '600',
    color: '#475569',
  },
  filterRightIconsGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    flexShrink: 0,
  },
  inlineGroundIconBtn: {
    width: 28,
    height: 30,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'transparent',
  },
  hierarchyFilterRoundBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  filterBadgeDot: {
    position: 'absolute',
    top: 4,
    right: 4,
    width: 7,
    height: 7,
    borderRadius: 3.5,
    backgroundColor: '#16A34A',
  },
  activeFilterChipsContainer: {
    marginBottom: 12,
  },
  activeFilterChipsScroll: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  activeFilterChip: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F0FDF4',
    borderWidth: 1,
    borderColor: '#BBF7D0',
    paddingHorizontal: 9,
    paddingVertical: 4.5,
    borderRadius: 999,
  },
  activeFilterChipText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#166534',
  },
  clearAllFilterChip: {
    backgroundColor: '#F1F5F9',
    paddingHorizontal: 9,
    paddingVertical: 4.5,
    borderRadius: 999,
  },
  clearAllFilterChipText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#475569',
  },
  emptyContainerFluid: {
    paddingVertical: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyTextFluid: {
    fontSize: 13,
    color: '#94A3B8',
    textAlign: 'center',
  },
  ticketsListWrapper: {
    width: '100%',
    gap: 10,
  },
});
