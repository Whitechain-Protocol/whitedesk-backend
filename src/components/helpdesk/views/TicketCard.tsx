import React from 'react';
import {
  StyleSheet,
  View,
  Text,
  TouchableOpacity,
  Pressable,
} from 'react-native';
import { HelpDeskTicket, TicketStatus, OrgEntry, helpDeskService } from '../../../services/helpDeskService';
import { piiSanitizer } from '../../../services/piiSanitizer';
import { AdminBadge, tierFromCategory } from '../AdminBadge';
import { MoreVertical, Leaf, Paperclip, ArrowRight, Cloud, Lock } from 'lucide-react-native';

interface TicketCardProps {
  ticket: HelpDeskTicket;
  onPress?: () => void;
  onLongPress?: () => void;
  onTicketPress?: (ticket: HelpDeskTicket) => void;
  onTicketLongPress?: (ticket: HelpDeskTicket, pageY?: number) => void;
  onMenuPress?: (ticket: HelpDeskTicket, pageY?: number) => void;
  getLabel: (
    key: string,
    trOrParams?: string | Record<string, string | number>,
    en?: string,
    maybeParams?: Record<string, string | number>
  ) => string;
  formatWhiteId?: (id: string) => string;
  formatAppId?: (id?: string) => string;
  formatTicketDate: (ts: number, showTime?: boolean) => string;
  getCategoryLabel: (cat?: string) => string;
  orgsList?: OrgEntry[];
  containerStyle?: any;
  primaryHex?: string;
  primaryTintHex?: string;
}

const TicketCardComponent: React.FC<TicketCardProps> = ({
  ticket,
  onPress,
  onLongPress,
  onTicketPress,
  onTicketLongPress,
  onMenuPress,
  getLabel,
  formatTicketDate,
  orgsList,
  containerStyle,
  primaryHex = '#1F6CE7',
  primaryTintHex = '#DBEAFE',
}) => {
  const effectiveOnPress = onPress ?? (onTicketPress ? () => onTicketPress(ticket) : undefined);
  const effectiveOnLongPress =
    onLongPress ?? (onTicketLongPress ? () => onTicketLongPress(ticket) : undefined);

  const renderStatusPill = (status: TicketStatus) => {
    if (status === 'answered') {
      return (
        <View style={styles.pillAnswered}>
          <Text style={styles.pillAnsweredText}>
            {getLabel('helpdesk.filterAnswered')}
          </Text>
        </View>
      );
    }
    if (status === 'closed') {
      return (
        <View style={styles.pillClosed}>
          <Text style={styles.pillClosedText}>
            {getLabel('helpdesk.filterClosed')}
          </Text>
        </View>
      );
    }
    return (
      <View style={[styles.pillOpen, { backgroundColor: primaryTintHex }]}>
        <Text style={[styles.pillOpenText, { color: primaryHex }]}>
          {getLabel('helpdesk.filterOpen')}
        </Text>
      </View>
    );
  };

  const effectiveCategory = ticket.is_discussion ? 'discussion' : ticket.category;
  const badgeTier = tierFromCategory(effectiveCategory);
  const selfDestructInfo = helpDeskService.getTicketSelfDestructInfo(ticket);
  const hasAnyAttachment = Boolean(
    ticket.has_attachments ||
      ticket.attachment_data ||
      (Array.isArray(ticket.attachments) && ticket.attachments.length > 0)
  );

  return (
    <Pressable
      onPress={effectiveOnPress}
      onLongPress={effectiveOnLongPress}
      disabled={!effectiveOnPress && !effectiveOnLongPress}
      style={({ pressed }) => [
        styles.fluidTicketCard,
        pressed && effectiveOnPress
          ? { backgroundColor: '#FFFFFF', borderColor: primaryHex }
          : null,
        containerStyle,
      ]}
    >
      {/* Row 1: ID · ORG (Birim / Departman) · Status */}
      <View style={styles.cardHeaderTopRow}>
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            flex: 1,
            marginRight: 8,
            flexWrap: 'nowrap',
          }}
        >
          <Text style={styles.ticketIdText}>{ticket.id}</Text>

          {(() => {
            const rawOrg = (ticket.unit_id || '').trim();
            if (!rawOrg || rawOrg.toLowerCase() === 'default' || rawOrg === 'all') {
              return null;
            }
            const matchedOrg = orgsList?.find(
              (o) => o.unit_id.toLowerCase() === rawOrg.toLowerCase()
            );
            const orgDisplay = matchedOrg?.name || rawOrg;
            return (
              <Text style={styles.metaSubUnitText} numberOfLines={1}>
                <Text style={styles.metaDotSeparator}>{' · '}</Text>
                {orgDisplay}
              </Text>
            );
          })()}

          {badgeTier !== null && (
            <View style={{ flexDirection: 'row', alignItems: 'center', marginLeft: 4 }}>
              <AdminBadge tier={badgeTier} size={13} />
              {ticket.category === 'root_support' && (
                <View style={styles.confidentialPill}>
                  <Lock size={9} color="#059669" style={{ marginRight: 2 }} />
                  <Text style={styles.confidentialPillText}>
                    {getLabel('helpdesk.top_secret')}
                  </Text>
                </View>
              )}
            </View>
          )}
        </View>

        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          {renderStatusPill(ticket.status)}
          {onMenuPress && (
            <TouchableOpacity
              style={{ marginLeft: 6, padding: 2 }}
              onPress={(e) => {
                e.stopPropagation?.();
                onMenuPress(ticket, e.nativeEvent?.pageY);
              }}
              hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
              activeOpacity={0.7}
            >
              <MoreVertical size={16} color="#64748B" strokeWidth={2.2} />
            </TouchableOpacity>
          )}
        </View>
      </View>

      {/* Row 2: Subject (Inter SemiBold) */}
      <Text style={styles.fluidTicketSubject} numberOfLines={2}>
        {piiSanitizer.display(ticket.subject)}
      </Text>

      {/* Row 3: Optional 2-Line Message Preview (PII-Sanitized) */}
      {Boolean(ticket.last_message_preview && ticket.last_message_preview.trim()) && (
        <Text style={styles.ticketMessagePreview} numberOfLines={2}>
          {piiSanitizer.display(ticket.last_message_preview || '')}
        </Text>
      )}

      {/* Row 4: Left-Aligned Creation Date + Right Subtle Status Icons */}
      <View style={styles.cardMetaRow}>
        <Text style={styles.ticketDateMutedText} numberOfLines={1}>
          {formatTicketDate(ticket.created_at, true)}
        </Text>

        <View style={styles.rightIconRail}>
          {hasAnyAttachment && <Paperclip size={12} color="#64748B" strokeWidth={2.2} />}

          <View
            style={[
              styles.cloudChip,
              { backgroundColor: primaryTintHex, borderColor: primaryTintHex },
            ]}
          >
            <Cloud size={11} color={primaryHex} strokeWidth={2.2} />
          </View>

          {selfDestructInfo.inDestruction ? (
            <View style={styles.leafChip}>
              <Leaf size={10} color="#059669" strokeWidth={2.4} />
              <Text style={styles.leafChipText}>
                {selfDestructInfo.remainingText ||
                  getLabel('helpdesk.remaining_days_short', {
                    days: selfDestructInfo.remainingDays ?? 0,
                  })}
              </Text>
            </View>
          ) : ticket.user_deletion_at ? (
            <View style={styles.leafChip}>
              <Leaf size={10} color="#059669" strokeWidth={2.4} />
            </View>
          ) : null}

          {ticket.transfer_status === 'pending' && (
            <ArrowRight size={13} color="#10B981" strokeWidth={2.5} />
          )}
          {ticket.transfer_status === 'accepted' &&
            (ticket.transferred_from_alias || ticket.transfer_sender_alias) && (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}>
                <Text style={{ fontSize: 10, fontFamily: 'Inter-Medium', color: '#64748B' }}>
                  {`@${ticket.transferred_from_alias || ticket.transfer_sender_alias}`}
                </Text>
                <ArrowRight size={12} color="#64748B" strokeWidth={2} />
              </View>
            )}
        </View>
      </View>
    </Pressable>
  );
};

export const TicketCard = React.memo(TicketCardComponent);

const styles = StyleSheet.create({
  fluidTicketCard: {
    backgroundColor: '#F8FAFC',
    borderWidth: 1.5,
    borderColor: '#E2E8F0',
    borderRadius: 15,
    padding: 13,
    gap: 6,
  },
  cardHeaderTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  metaDotSeparator: {
    fontSize: 11.5,
    fontFamily: 'Inter-SemiBold',
    color: '#94A3B8',
  },
  metaSubUnitText: {
    fontSize: 11.5,
    fontFamily: 'Inter-Medium',
    color: '#475569',
  },
  ticketIdText: {
    fontSize: 11.5,
    fontFamily: 'Inter-SemiBold',
    color: '#475569',
    letterSpacing: -0.1,
  },
  fluidTicketSubject: {
    fontSize: 15,
    fontFamily: 'Inter-SemiBold',
    color: '#0F172A',
    lineHeight: 20.5,
    letterSpacing: -0.2,
  },
  ticketMessagePreview: {
    fontSize: 13,
    fontFamily: 'Inter-Regular',
    color: '#64748B',
    lineHeight: 18.5,
  },
  cardMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 2,
  },
  rightIconRail: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 0,
  },
  cloudChip: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#DBEAFE',
    borderWidth: 1,
    borderColor: '#DBEAFE',
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 6,
  },
  leafChip: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#ECFDF5',
    borderWidth: 1,
    borderColor: '#A7F3D0',
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 6,
  },
  leafChipText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#059669',
    marginLeft: 3,
  },
  ticketDateMutedText: {
    fontSize: 11.5,
    fontFamily: 'Inter-Regular',
    color: '#94A3B8',
  },
  pillOpen: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#DBEAFE',
    paddingHorizontal: 9,
    paddingVertical: 2.5,
    borderRadius: 99,
  },
  pillOpenText: {
    fontSize: 11,
    fontFamily: 'Inter-SemiBold',
    color: '#1F6CE7',
  },
  pillAnswered: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#DCFCE7',
    paddingHorizontal: 9,
    paddingVertical: 2.5,
    borderRadius: 99,
  },
  pillAnsweredText: {
    fontSize: 11,
    fontFamily: 'Inter-SemiBold',
    color: '#15803D',
  },
  pillClosed: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F1F5F9',
    paddingHorizontal: 9,
    paddingVertical: 2.5,
    borderRadius: 99,
  },
  pillClosedText: {
    fontSize: 11,
    fontFamily: 'Inter-SemiBold',
    color: '#64748B',
  },
  confidentialPill: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#ECFDF5',
    borderWidth: 1,
    borderColor: '#A7F3D0',
    borderRadius: 6,
    paddingHorizontal: 5,
    paddingVertical: 1.5,
    marginLeft: 6,
  },
  confidentialPillText: {
    fontSize: 9.5,
    fontWeight: '700',
    color: '#059669',
  },
});
