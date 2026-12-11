import { keystoreTicketVault } from '../keystoreTicketVault';
import { i18nService } from '../i18nService';
import { WhiteDeskCrypto } from '../../whitedesk-sdk';
import { helpDeskLicenseService } from './helpDeskLicenseService';
import { helpDeskTicketService } from './helpDeskTicketService';
import { getClosureTimes, resolveClosurePolicy } from './featurePolicyResolver';
import { getTicketOwnerBlindId } from './ticketLifecycleSync';

/** The phone of the ticket owner closes first; the phone of the admin only when the owner's phone stayed off. */
const ADMIN_PHONE_AFTER_MS = 60 * 60_000;

/**
 * Closes the tickets whose user did not react within the hours set by the enterprise.
 * A ticket the user wrote to last is never closed: its status is `open`.
 */
export async function closeExpiredTickets(ownWhiteId: string): Promise<number> {
  let closed = 0;
  try {
    if (!ownWhiteId || ownWhiteId === 'anonymous') return 0;
    const own = WhiteDeskCrypto.generateBlindId(ownWhiteId).toLowerCase();
    const now = Date.now();
    const configs = new Map<string, any>();
    for (const ticket of await keystoreTicketVault.getTickets()) {
      const isOwner = getTicketOwnerBlindId(ticket) === own;
      if (ticket.status !== 'answered' || ticket.is_discussion) continue;
      if (!isOwner && String(ticket.assigned_admin_blind_id || '').toLowerCase() !== own) continue;
      // The rule of TheWhite applies to its support tickets; only its admins can read it
      if (isOwner && ticket.category === 'root_support') continue;
      const ent = ticket.enterprise_blind_id || '';
      if (!configs.has(ent)) configs.set(ent, await helpDeskLicenseService.getAdvancedFeaturesConfig(ent || undefined, false));
      const { closeAt } = getClosureTimes(ticket, resolveClosurePolicy(configs.get(ent)));
      if (!closeAt || now < closeAt + (isOwner ? 0 : ADMIN_PHONE_AFTER_MS)) continue;
      if (await helpDeskTicketService.resolveTicketByUser(ticket.id, i18nService.t('helpdesk.auto_close_timeout_note'))) closed++;
    }
  } catch (e) {
    console.warn('[ticketClosureWork] closeExpiredTickets error:', e);
  }
  return closed;
}
