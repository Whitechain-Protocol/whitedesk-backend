import { sendFcmPushNotification } from './fcm';

/**
 * Silent "ask the server again" signal after a role or membership change.
 * It carries no authority: the device always re-reads its own state from `GET /api/auth/me`.
 */
export interface AuthorityChange {
  enterpriseId: string;
  /** People whose role, unit or membership changed */
  people: string[];
  /** Senders whose waiting messages must be sealed again for a replaced admin */
  reencryptSenders?: string[];
}

interface NoticeEnv {
  AUTH_RELAY?: DurableObjectNamespace;
  FIREBASE_SERVICE_ACCOUNT?: string;
}

const MAX_PUSH_TARGETS = 40;
/** A phone that is switched off still gets the signal when it comes back (28 days is the FCM maximum). */
const PUSH_TTL = '2419200s';

const clean = (ids: string[]) => Array.from(new Set(ids.map((id) => String(id || '').trim().toLowerCase()).filter((id) => /^blind_[0-9a-f]{32}$/.test(id))));

export async function notifyAuthorityChange(env: NoticeEnv, change: AuthorityChange): Promise<void> {
  const people = clean(change.people);
  const everyone = clean([...people, ...(change.reencryptSenders || [])]).slice(0, MAX_PUSH_TARGETS);

  const live = people.map(async (targetWhiteId) => {
    if (!env.AUTH_RELAY) return;
    const stub = env.AUTH_RELAY.get(env.AUTH_RELAY.idFromName(change.enterpriseId || 'whitedesk_global_cluster'));
    await stub.fetch('https://auth-relay/dispatch-action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'REFRESH',
        refreshRequired: true,
        targetWhiteId,
        tenantBlindId: change.enterpriseId,
        timestamp: Date.now(),
      }),
    });
  });
  // `helpdesk_message` from oneself is dropped without a sound by app versions that do not know `silent`
  const push = everyone.map((id) =>
    sendFcmPushNotification(env.FIREBASE_SERVICE_ACCOUNT, [`topic:${id}`], {
      priority: 'normal',
      ttl: PUSH_TTL,
      data: { type: 'helpdesk_message', silent: 'authority_refresh', callerWhiteId: id },
    })
  );
  await Promise.allSettled([...live, ...push]);
}
