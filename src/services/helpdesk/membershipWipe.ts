import { SafeSecureStore } from '../storageService';
import { keystoreTicketVault } from '../keystoreTicketVault';
import { getTicketOwnerBlindId } from './ticketLifecycleSync';
import { STORAGE_KEYS } from './types';

/**
 * Erases an enterprise from this phone after the server confirmed that it deleted the user.
 * Tickets go first: if the app is closed halfway, the stored enterprise id makes the next check finish the job.
 * Returns false when this phone does not belong to that enterprise.
 */
export async function wipeRemovedMembership(removedEnterpriseId: string, ownBlindId: string): Promise<boolean> {
  const stored = await SafeSecureStore.getItemAsync(STORAGE_KEYS.USER_ORG_BLIND_ID);
  if (!removedEnterpriseId || stored !== removedEnterpriseId) return false;

  for (const t of await keystoreTicketVault.getTickets()) {
    const ent = t.enterprise_blind_id || 'default';
    const unaddressedButMine = ent === 'default' && getTicketOwnerBlindId(t) === ownBlindId;
    if (ent === removedEnterpriseId || unaddressedButMine) await keystoreTicketVault.deleteTicket(t.id);
  }

  if ((await SafeSecureStore.getItemAsync(STORAGE_KEYS.ACTIVE_TENANT_BLIND_ID)) === removedEnterpriseId) {
    await SafeSecureStore.deleteItemAsync(STORAGE_KEYS.ACTIVE_TENANT_BLIND_ID);
  }
  for (const key of [
    STORAGE_KEYS.ENTERPRISE_DESCRIPTION,
    `enterprise_desc_${removedEnterpriseId}`,
    `custom_fields_${removedEnterpriseId}`,
    `catalog_${removedEnterpriseId}`,
    `advanced_config_${removedEnterpriseId}`,
    STORAGE_KEYS.USER_ORG_PUB,
    STORAGE_KEYS.USER_ENTERPRISE_NAME,
    STORAGE_KEYS.USER_ORG_ID,
    STORAGE_KEYS.USER_ORG_BLIND_ID,
  ]) {
    await SafeSecureStore.deleteItemAsync(key);
  }
  return true;
}
