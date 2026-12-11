import type { AuthenticatedCaller } from './securityAuth';
import { resolveRelayScope } from './relayScope';

/**
 * Who may use a call, radio or direct room. A room name can be guessed, so knowing it gives no access:
 * - radio room: members of that enterprise,
 * - direct room of a person: only that person reads it; people who can reach this person may write to it,
 * - every other room (call, remote desktop): whoever can reach the person who opened it.
 */

const RADIO_ROOM = /^wd_ptt_t_(.+)_org_[a-z0-9_-]*$/;
const DIRECT_ROOM = /^whitedesk_user_signal_(.+)$/;

/** An open call asks several times a second; the answer is kept for this long. */
const REMEMBER_MS = 30_000;
const remembered = new Map<string, number>();

export const radioRoomEnterprise = (enterpriseId: string): string =>
  enterpriseId.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_');

export async function canUseSignalRoom(
  db: D1Database,
  caller: AuthenticatedCaller,
  room: string,
  access: 'read' | 'write',
  blindIdOf: (raw: string) => Promise<string>
): Promise<boolean> {
  const radio = RADIO_ROOM.exec(room);
  if (radio) {
    return [caller.adminEnterpriseBlindId, caller.userEnterpriseBlindId].some(
      (id) => Boolean(id) && radioRoomEnterprise(String(id)) === radio[1]
    );
  }

  const direct = DIRECT_ROOM.exec(room);
  let other: string | null = null;
  if (direct) {
    other = (await blindIdOf(direct[1])).toLowerCase();
    if (other === caller.blindId) return true;
    if (access === 'read') return false;
  }

  const now = Date.now();
  const key = `${caller.blindId}|${room}`;
  if ((remembered.get(key) || 0) > now) return true;
  if (!direct) {
    const row = await db
      .prepare('SELECT caller_blind_id FROM ephemeral_signals WHERE room_name = ?')
      .bind(room)
      .first<{ caller_blind_id: string | null }>();
    other = row?.caller_blind_id ? String(row.caller_blind_id).toLowerCase() : null;
    // Nobody is in the room yet: there is nothing to read and the first writer becomes its owner
    if (!other) return access === 'read' ? !row : Boolean(caller.adminEnterpriseBlindId || caller.userEnterpriseBlindId);
  }
  if (other !== caller.blindId && !(await resolveRelayScope(db, caller, { recipient: other })).ok) return false;
  if (remembered.size > 2000) remembered.clear();
  remembered.set(key, now + REMEMBER_MS);
  return true;
}
