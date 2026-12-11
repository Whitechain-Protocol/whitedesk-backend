import { keystoreTicketVault } from '../keystoreTicketVault';
import { apiClient } from '../apiClient';
import { resolveEnterpriseAdminTargets } from '../relayClient';
import { WhiteDeskCrypto } from '../../whitedesk-sdk';
import { i18nService } from '../i18nService';
import { countersignReceipt, createReceipt, isSignedBy } from './ticketReceipt';
import type { HelpDeskMessage, HelpDeskTicket, TicketReceipt, TicketReceiptSignature, TicketStatus } from './types';

/**
 * Close / deletion-countdown notices between the two sides of a ticket.
 * Sending: always reaches the other side (never the sender), also when no admin is assigned yet.
 * Receiving: accepted only from the ticket owner or from an admin of the ticket's enterprise.
 */
export type TicketLifecyclePayload = {
  type:
    | 'ticket_status_update'
    | 'ticket_delete'
    | 'ticket_deletion_started'
    | 'ticket_deletion_canceled'
    | 'ticket_receipt_signed'
    | 'ticket_message_edited';
  ticket_id: string;
  [key: string]: unknown;
};

/** The response time is over and the ticket went to the next admin. */
export interface TicketMovedPayload {
  type: 'ticket_moved';
  ticket_id: string;
  from_admin: string;
  to_admin: string;
  to_alias?: string | null;
  stage: number;
  moved_at: number;
  audit_line?: string;
}

const toBlind = (id?: string | null): string => {
  const raw = String(id || '').trim().toLowerCase();
  return !raw || raw === 'unassigned' ? '' : WhiteDeskCrypto.generateBlindId(raw).toLowerCase();
};

export const getTicketOwnerBlindId = (t: HelpDeskTicket): string => toBlind(t.user_blind_id || t.user_white_id);

/** Enterprise whose admins answer the ticket. A support ticket never reaches the other admins of its own enterprise. */
export const ticketDeskEnterprise = (t: HelpDeskTicket): string =>
  t.category === 'root_support' ? t.support_enterprise_blind_id || 'blind_thewhite_root' : t.enterprise_blind_id || 'default';

/** The other side of a ticket. An admin who opened the ticket himself is its customer, not its answerer. */
export function ticketCounterpart(t: HelpDeskTicket, ownBlindId: string): { recipient: string; pooled: boolean } {
  const owner = getTicketOwnerBlindId(t);
  if (owner !== ownBlindId.toLowerCase()) return { recipient: owner || 'blind_unknown', pooled: false };
  const assigned = toBlind(t.assigned_admin_blind_id);
  return assigned ? { recipient: assigned, pooled: false } : { recipient: ticketDeskEnterprise(t), pooled: true };
}

/** Every status change goes through here, so a reopened ticket never keeps the marks of its last closing. */
export function setStatusFields(ticket: HelpDeskTicket, status: TicketStatus, at: number, resolvedAt?: number | null): void {
  ticket.status = status;
  ticket.resolved_at = status === 'answered' ? resolvedAt ?? null : null;
  if (status === 'closed') {
    ticket.closed_at = ticket.closed_at ? Math.min(ticket.closed_at, at) : at;
  } else {
    ticket.closed_at = null;
    ticket.receipt = null;
    ticket.rating_asked_at = null;
  }
}

/** Receipt of a ticket this phone is closing now. A failure never prevents the closing. */
export async function attachReceipt(ticket: HelpDeskTicket, enabled: boolean): Promise<void> {
  if (!enabled || ticket.is_discussion || ticket.receipt) return;
  try {
    ticket.receipt = await createReceipt(ticket, await keystoreTicketVault.getMessages(ticket.id), ticket.closed_at || Date.now());
  } catch (e) {
    console.warn('[ticketLifecycle] receipt could not be created:', e);
  }
}

async function applyReceipt(ticket: HelpDeskTicket, incoming: TicketReceipt, sender: string, own: string, ownWhiteId: string): Promise<void> {
  // Only the two sides of the ticket sign it
  if (own !== getTicketOwnerBlindId(ticket) && own !== toBlind(ticket.assigned_admin_blind_id)) return;
  const receipt = await countersignReceipt(ticket, await keystoreTicketVault.getMessages(ticket.id), incoming, sender);
  if (!receipt) return;
  ticket.receipt = receipt;
  ticket.closed_at = receipt.closed_at;
  void notifyTicketCounterparties(ticket, ownWhiteId, {
    type: 'ticket_receipt_signed',
    ticket_id: ticket.id,
    root: receipt.root,
    closed_at: receipt.closed_at,
    signature: receipt.state === 'verified' ? receipt.signatures[1] : null,
  }).catch((e) => console.warn('[ticketLifecycle] receipt answer not sent:', e));
}

/** Sends one notice to everybody else who holds this ticket. */
export async function notifyTicketCounterparties(
  ticket: HelpDeskTicket,
  ownWhiteId: string,
  payload: TicketLifecyclePayload,
  slaEvent?: 'answered' | 'taken_over'
): Promise<boolean> {
  const own = toBlind(ownWhiteId);
  const owner = getTicketOwnerBlindId(ticket);
  const assigned = toBlind(ticket.assigned_admin_blind_id);
  const ent = ticketDeskEnterprise(ticket);
  const base = {
    ticket_id: ticket.id,
    sender_blind_id: own,
    enterprise_blind_id: ent,
    encrypted_payload: JSON.stringify(payload),
    ...(slaEvent ? { sla_event: slaEvent } : {}),
  };

  const direct = new Set<string>();
  if (owner && owner !== own) direct.add(owner);
  if (!ticket.is_discussion && assigned && assigned !== own) direct.add(assigned);

  let ok = true;
  for (const recipient of direct) {
    const res = await apiClient.sendRelayMessage({ ...base, recipient_blind_id: recipient });
    ok = ok && res.success;
  }

  // Discussion, or a ticket still waiting in the pool: one row, every admin confirms for himself
  if (ticket.is_discussion || (owner === own && !assigned)) {
    const targets = (await resolveEnterpriseAdminTargets(ent)).filter((t) => t.blindId !== own && !direct.has(t.blindId));
    if (targets.length > 0) {
      const res = await apiClient.sendRelayMessage({
        ...base,
        recipient_blind_id: ent,
        recipient_targets: targets,
        pending_admins: targets.map((t) => t.blindId),
      });
      ok = ok && res.success;
    } else if (direct.size === 0) {
      ok = false;
    }
  }
  return ok;
}

/** 'retry' keeps the notice on the server: the admin list could not be read right now. */
export async function applyTicketLifecycleNotice(
  payload: TicketLifecyclePayload,
  senderBlindId: string,
  ownWhiteId: string
): Promise<'changed' | 'ignored' | 'retry'> {
  // Older app versions still send it; nobody can erase the copy of the other side
  if (payload.type === 'ticket_delete') return 'ignored';
  const ticket = (await keystoreTicketVault.getTickets()).find((t) => t.id === payload.ticket_id);
  if (!ticket) return 'ignored';

  const sender = toBlind(senderBlindId);
  const own = toBlind(ownWhiteId);
  const owner = getTicketOwnerBlindId(ticket);
  const fromOwner = Boolean(sender) && sender === owner;
  let fromAdmin = Boolean(sender) && sender === toBlind(ticket.assigned_admin_blind_id);
  if (!fromOwner && !fromAdmin) {
    const admins = await resolveEnterpriseAdminTargets(ticketDeskEnterprise(ticket));
    if (admins.length === 0) return 'retry';
    fromAdmin = admins.some((a) => a.blindId === sender);
  }
  if (!fromOwner && !fromAdmin) return 'ignored';

  if (payload.type === 'ticket_deletion_started' || payload.type === 'ticket_deletion_canceled') {
    if (!fromOwner || owner === own) return 'ignored';
    if (payload.type === 'ticket_deletion_started') {
      ticket.user_deletion_at = Number(payload.delete_at) || Date.now();
      if (ticket.status !== 'closed') setStatusFields(ticket, 'closed', Math.min(Number(payload.closed_at) || Date.now(), Date.now()));
      if (payload.receipt) await applyReceipt(ticket, payload.receipt as TicketReceipt, sender, own, ownWhiteId);
    } else {
      ticket.user_deletion_at = null;
      ticket.auto_delete_at = null;
    }
    ticket.updated_at = Date.now();
    await keystoreTicketVault.upsertTicket(ticket);
    return 'changed';
  }

  if (payload.type === 'ticket_receipt_signed') {
    const receipt = ticket.receipt;
    if (!receipt || receipt.state === 'verified' || receipt.root !== payload.root || receipt.closed_at !== payload.closed_at) return 'ignored';
    const signature = payload.signature as TicketReceiptSignature | null;
    if (signature && !isSignedBy(receipt, signature, sender)) return 'ignored';
    ticket.receipt = signature
      ? { ...receipt, signatures: [...receipt.signatures, signature], state: 'verified' }
      : { ...receipt, state: 'mismatch' };
    await keystoreTicketVault.upsertTicket(ticket);
    return 'changed';
  }

  if (payload.type === 'ticket_message_edited') {
    const messages = await keystoreTicketVault.getMessages(ticket.id);
    const message = messages.find((m) => m.id === payload.message_id);
    // Nobody changes the words of somebody else
    if (!message || toBlind(message.sender_blind_id || message.sender_white_id) !== sender) return 'ignored';
    message.message = String(payload.message || '');
    await keystoreTicketVault.saveMessages(ticket.id, messages);
    return 'changed';
  }

  const now = Date.now();
  const nextStatus = (payload.status as TicketStatus) || ticket.status;
  setStatusFields(
    ticket,
    nextStatus,
    Math.min(Number(payload.closed_at) || now, now),
    fromAdmin && nextStatus === 'answered' ? Number(payload.resolved_at) || null : null
  );
  if (nextStatus === 'closed' && payload.receipt) await applyReceipt(ticket, payload.receipt as TicketReceipt, sender, own, ownWhiteId);
  if (payload.resolution_note) ticket.resolution_note = String(payload.resolution_note);
  // The admin who took the ticket over announces himself, so later notices go straight to him
  if (fromAdmin && owner === own && payload.assigned_admin_blind_id && toBlind(String(payload.assigned_admin_blind_id)) === sender) {
    if (toBlind(ticket.assigned_admin_blind_id) !== sender) ticket.assigned_at = Date.now();
    ticket.assigned_admin_blind_id = sender;
  }
  ticket.updated_at = Date.now();
  await keystoreTicketVault.upsertTicket(ticket);
  return 'changed';
}

/** Writes a confirmed hand-over: the owner follows the new admin, the copy of the late admin becomes read-only. */
export async function applyTicketMove(ticket: HelpDeskTicket, move: TicketMovedPayload, ownBlindId: string): Promise<void> {
  const isOwner = getTicketOwnerBlindId(ticket) === ownBlindId.toLowerCase();
  const now = Date.now();
  await keystoreTicketVault.upsertTicket({
    ...ticket,
    ...(isOwner
      ? {
          assigned_admin_blind_id: move.to_admin,
          assigned_admin_name: move.to_alias || undefined,
          assigned_admin_alias: move.to_alias || undefined,
          reassigned_from: move.from_admin,
          assigned_at: Number(move.moved_at) || now,
        }
      : { status: 'revoked' as const, reassigned_to: move.to_admin, revocation_reason: 'sla_timeout' }),
    escalation_stage: Number(move.stage) || 1,
    audit_trail: [ticket.audit_trail, move.audit_line].filter(Boolean).join('\n') || undefined,
    updated_at: now,
  } as HelpDeskTicket);
  if (!isOwner) return;
  const line: HelpDeskMessage = {
    id: `msg_sla_${move.stage}_${ticket.id}`,
    ticket_id: ticket.id,
    app_id: ticket.app_id || 'whitedesk',
    sender_white_id: 'system',
    sender_alias: i18nService.t('sla_service.system_sender_alias'),
    sender_blind_id: 'blind_system',
    is_admin: true,
    is_internal: false,
    visibility_level: 'customer',
    message: i18nService.t('sla_service.escalation_notice_message', { stage: move.stage }),
    created_at: now,
  };
  await keystoreTicketVault.appendMessage(ticket.id, line);
}

/** Accepted only from the owner of the ticket, or on the owner's phone from the admin who had it. */
export async function applyTicketMovedNotice(
  move: TicketMovedPayload,
  senderBlindId: string,
  ownWhiteId: string
): Promise<'changed' | 'ignored'> {
  const ticket = (await keystoreTicketVault.getTickets()).find((t) => t.id === move.ticket_id);
  if (!ticket || ticket.is_discussion) return 'ignored';
  const sender = toBlind(senderBlindId);
  const own = toBlind(ownWhiteId);
  const owner = getTicketOwnerBlindId(ticket);
  const from = toBlind(move.from_admin);
  const allowed =
    owner === own ? sender === from && from === toBlind(ticket.assigned_admin_blind_id) : sender === owner && from === own;
  if (!allowed || !toBlind(move.to_admin) || Number(move.stage) <= Number(ticket.escalation_stage || 0)) return 'ignored';
  await applyTicketMove(ticket, move, own);
  return 'changed';
}

/** Removes the owner's tickets whose explicitly started countdown has ended. Copies held by an admin always stay. */
export async function purgeExpiredTickets(tickets: HelpDeskTicket[], ownBlindId: string, now = Date.now()): Promise<HelpDeskTicket[]> {
  const kept: HelpDeskTicket[] = [];
  for (const t of tickets) {
    const at = Number(t.auto_delete_at || 0);
    if (at > 0 && at <= now && getTicketOwnerBlindId(t) === ownBlindId.toLowerCase()) await keystoreTicketVault.deleteTicket(t.id);
    else kept.push(t);
  }
  return kept;
}
