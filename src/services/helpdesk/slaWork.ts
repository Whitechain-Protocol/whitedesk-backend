import { SafeSecureStore } from '../storageService';
import { helpDeskAuthService } from './helpDeskAuthService';
import { helpDeskLicenseService } from './helpDeskLicenseService';
import { helpDeskRelayService } from './helpDeskRelayService';
import { slaEscalationService } from './slaEscalationService';
import { closeExpiredTickets } from './ticketClosureWork';

/**
 * For the task without a screen, started when the response time of a ticket is over:
 * first fetches what is waiting (an answer may already be there), then hands over the tickets that are late.
 */
export async function runSlaWork(): Promise<void> {
  const own = await helpDeskAuthService.getOwnWhiteId();
  if (!own || own === 'anonymous') return;
  const stored = await SafeSecureStore.getItemAsync('inwhite_helpdesk_admin_role');
  const role = stored === 'founder' || stored === 'global_admin' || stored === 'admin' ? stored : 'none';
  await helpDeskRelayService.syncRelayInbox(own, null, role, helpDeskAuthService);
  await helpDeskLicenseService.getAdvancedFeaturesConfig();
  await slaEscalationService.checkAndEscalateTickets({ ownWhiteId: own });
  await closeExpiredTickets(own);
}
