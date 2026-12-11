import { DeviceEventEmitter } from 'react-native';
import { keystoreTicketVault } from '../keystoreTicketVault';
import { apiClient } from '../apiClient';
import { WhiteDeskCrypto } from '../../whitedesk-sdk';
import { helpDeskAuthService } from './helpDeskAuthService';
import { helpDeskLicenseService } from './helpDeskLicenseService';
import { i18nService } from '../i18nService';
import { applyTicketMove, getTicketOwnerBlindId, TicketMovedPayload } from './ticketLifecycleSync';
import { packTicketHistory } from './ticketHistoryPackage';
import type { HelpDeskMessage, HelpDeskTicket } from './types';

type SlaListener = (ticketId: string, subject: string) => void;

const MAX_SLA_STAGE = 3;
/** A refused or failed attempt is not repeated at every push */
const RETRY_MS = 2 * 60_000;
const MAX_TIMER_MS = 24 * 3600_000;

/** A real answer of an admin to the person who opened the ticket. Notes, whispers and system lines do not count. */
export function hasAdminAnswered(ticket: HelpDeskTicket, messages: HelpDeskMessage[]): boolean {
  const owner = getTicketOwnerBlindId(ticket);
  return messages.some(
    (m) =>
      m.is_admin &&
      !m.is_internal &&
      !m.is_whisper &&
      m.visibility_level !== 'internal' &&
      m.visibility_level !== 'whisper' &&
      m.sender_white_id !== 'system' &&
      m.sender_blind_id !== 'blind_system' &&
      String(m.sender_blind_id || m.sender_white_id || '').toLowerCase() !== owner
  );
}

class SlaEscalationService {
  private listeners: Set<SlaListener> = new Set();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<{ escalatedCount: number; ticketIds: string[] }> | null = null;
  private notBefore = new Map<string, number>();

  /** Subscribes to SLA escalation notifications (e.g., UI banner/toast). */
  onSlaEscalated(listener: SlaListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(ticketId: string, subject: string) {
    this.listeners.forEach((cb) => {
      try {
        cb(ticketId, subject);
      } catch (err) {
        console.warn('[SlaEscalationService] listener error:', err);
      }
    });
  }

  /** While the app is open the next check happens exactly when the next response time ends. */
  private scheduleNext(at: number | null, now: number): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!at) return;
    this.timer = setTimeout(
      () => {
        this.timer = null;
        // The screen first fetches new messages, then checks again: an answer on its way counts
        DeviceEventEmitter.emit('onHelpDeskPushReceived', {});
      },
      Math.min(MAX_TIMER_MS, Math.max(5_000, at - now + 1_000))
    );
  }

  /** Minutes an admin has for the first answer; 0 = the response time is not watched for this ticket. */
  private async getLimitMinutes(ticket: HelpDeskTicket, configs: Map<string, any>): Promise<number> {
    const fixed = Number(ticket.sla_limit_minutes || 0);
    if (fixed <= 0) return 0;
    // Support tickets to TheWhite follow the rule of TheWhite, which the server fixed when the ticket was opened
    if (ticket.category === 'root_support') return fixed;
    const ent = ticket.enterprise_blind_id || '';
    if (!configs.has(ent)) configs.set(ent, await helpDeskLicenseService.getAdvancedFeaturesConfig(ent || undefined, false));
    return configs.get(ent)?.escalation?.enabled ? fixed : 0;
  }

  /**
   * Looks for tickets whose admin did not answer in time and hands them to the next admin.
   * Runs on the phone of the ticket owner or of the late admin; the server lets only one of them do it.
   */
  checkAndEscalateTickets(params?: { ownWhiteId?: string }): Promise<{ escalatedCount: number; ticketIds: string[] }> {
    if (!this.running) {
      this.running = this.check(params?.ownWhiteId).finally(() => {
        this.running = null;
      });
    }
    return this.running;
  }

  private async check(ownId?: string): Promise<{ escalatedCount: number; ticketIds: string[] }> {
    const moved: string[] = [];
    try {
      const ownWhiteId = ownId || (await helpDeskAuthService.getOwnWhiteId());
      if (!ownWhiteId || ownWhiteId === 'anonymous') return { escalatedCount: 0, ticketIds: [] };
      const own = WhiteDeskCrypto.generateBlindId(ownWhiteId).toLowerCase();
      const now = Date.now();
      const configs = new Map<string, any>();
      const upcoming: number[] = [];

      for (const ticket of await keystoreTicketVault.getTickets()) {
        const admin = String(ticket.assigned_admin_blind_id || '').toLowerCase();
        if (ticket.status !== 'open' || ticket.is_discussion || !admin || admin === 'unassigned') continue;
        if (getTicketOwnerBlindId(ticket) !== own && admin !== own) continue;
        if ((ticket.escalation_stage || 0) >= MAX_SLA_STAGE || ticket.user_deletion_at || ticket.auto_delete_at) continue;
        try {
          const minutes = await this.getLimitMinutes(ticket, configs);
          if (!minutes || hasAdminAnswered(ticket, await keystoreTicketVault.getMessages(ticket.id))) continue;
          const period = minutes * 60_000;
          const at = Math.max(Number(ticket.assigned_at || ticket.created_at || now) + period, this.notBefore.get(ticket.id) || 0);
          if (at > now) {
            upcoming.push(at);
            continue;
          }
          const result = await this.moveToNextAdmin(ticket, own, admin, now);
          if (result === 'moved') {
            this.notBefore.delete(ticket.id);
            moved.push(ticket.id);
            this.notify(ticket.id, ticket.subject);
            upcoming.push(now + period);
          } else {
            // 'nobody': looked at again after one more period, as on the server
            const wait = now + (result === 'nobody' ? period : RETRY_MS);
            this.notBefore.set(ticket.id, wait);
            upcoming.push(wait);
          }
        } catch (ticketErr) {
          console.warn(`[SlaEscalationService] Error processing ticket ${ticket.id}:`, ticketErr);
        }
      }
      this.scheduleNext(upcoming.length > 0 ? Math.min(...upcoming) : null, now);
    } catch (e) {
      console.warn('[SlaEscalationService] checkAndEscalateTickets error:', e);
    }
    return { escalatedCount: moved.length, ticketIds: moved };
  }

  /** Nothing changes on this phone before the server has confirmed the hand-over. */
  private async moveToNextAdmin(
    ticket: HelpDeskTicket,
    own: string,
    late: string,
    now: number
  ): Promise<'moved' | 'nobody' | 'retry'> {
    const isRootSupport = ticket.category === 'root_support';
    const owner = getTicketOwnerBlindId(ticket);
    const alloc = await apiClient.allocateTicketAdmin({
      enterprise_blind_id: isRootSupport ? 'blind_thewhite_root' : ticket.enterprise_blind_id || 'default',
      category: ticket.category,
      unit_id: isRootSupport ? undefined : ticket.unit_id,
      root_support: isRootSupport || undefined,
      ticket_id: ticket.id,
      reassign_from: late,
    });
    if (!alloc?.success) return 'retry';
    const next = String(alloc.assigned_admin_blind_id || '').toLowerCase();
    if (!next || next === 'unassigned' || next === late) return 'nobody';

    const history = await packTicketHistory(ticket.id);
    let r2Key: string | null = null;
    let keys: Record<string, string> | undefined;
    if (history.files) {
      const up = await apiClient.uploadRelayAttachmentBase64(history.files, 'application/octet-stream', undefined, {
        ticketId: ticket.id,
        tenantBlindId: ticket.enterprise_blind_id || 'default',
        attachmentCount: 1,
      });
      if (up.success && up.r2_key && up.fileKeyHex) {
        r2Key = up.r2_key;
        keys = { [up.r2_key]: up.fileKeyHex };
      } else if (!String(up.error || '').includes('LIMIT_EXCEEDED')) {
        return 'retry';
      }
    }

    const stage = (ticket.escalation_stage || 0) + 1;
    const line = i18nService.t('sla_service.audit_timeout_transfer', {
      timestamp: new Date(now).toISOString(),
      oldAdmin: late,
      newAdmin: next,
      stage,
    });
    const notice: TicketMovedPayload = {
      type: 'ticket_moved',
      ticket_id: ticket.id,
      from_admin: late,
      to_admin: next,
      to_alias: alloc.name || null,
      stage,
      moved_at: now,
      audit_line: line,
    };
    const forNext: HelpDeskTicket = {
      ...ticket,
      status: 'open',
      assigned_admin_blind_id: next,
      assigned_admin_name: alloc.name || undefined,
      assigned_admin_alias: alloc.name || undefined,
      reassigned_from: late,
      escalation_stage: stage,
      audit_trail: ticket.audit_trail ? `${ticket.audit_trail}\n${line}` : line,
      assigned_at: now,
      updated_at: now,
      attachment_data: null,
    };
    const res = await apiClient.reissueTwinTickets({
      ticket_id: ticket.id,
      old_admin_blind_id: late,
      enterprise_blind_id: alloc.target_enterprise_blind_id || ticket.enterprise_blind_id,
      to_new_admin: {
        recipient_blind_id: next,
        recipient_pub_key: alloc.assigned_admin_pub_key,
        body: JSON.stringify({ type: 'ticket_header', ticket: forNext, messages: history.messages }),
        attachment_r2_key: r2Key,
        attachment_keys: keys,
      },
      notice: { recipient_blind_id: own === owner ? late : owner, body: JSON.stringify(notice) },
    });
    if (!res.success) return 'retry';

    await applyTicketMove(ticket, notice, own);
    void apiClient
      .sendHelpDeskPushNotification(next, own, {
        titleTr: i18nService.t('ticket_service.push_support_title'),
        titleEn: i18nService.t('ticket_service.push_support_title_en'),
        bodyTr: i18nService.t('ticket_service.push_new_ticket_title'),
        bodyEn: i18nService.t('ticket_service.push_new_ticket_title_en'),
        ticketId: ticket.id,
        eventType: 'NEW_TICKET',
      })
      .catch(() => {});
    return 'moved';
  }
}

export const slaEscalationService = new SlaEscalationService();
