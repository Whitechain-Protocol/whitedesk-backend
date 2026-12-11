/**
 * Ends a user's membership. The row stays as `removed`, so the phone cannot register itself again
 * (`/api/users/sync-binding`); only a new code or an approval lets the user in.
 */
export async function removeUserFromEnterprise(
  db: D1Database,
  userBlindId: string,
  enterpriseId: string
): Promise<'is_admin' | 'other_enterprise' | { attachmentKeys: string[] }> {
  const admin = await db
    .prepare('SELECT 1 AS x FROM whitedesk_admins WHERE (white_id = ? OR blind_id = ?) AND enterprise_blind_id = ? LIMIT 1')
    .bind(userBlindId, userBlindId, enterpriseId)
    .first<{ x: number }>();
  if (admin) return 'is_admin';
  const binding = await db
    .prepare('SELECT enterprise_blind_id FROM whitedesk_user_bindings WHERE user_blind_id = ? LIMIT 1')
    .bind(userBlindId)
    .first<{ enterprise_blind_id: string }>();
  if (binding && binding.enterprise_blind_id !== enterpriseId) return 'other_enterprise';

  const { results } = await db
    .prepare(
      `SELECT DISTINCT attachment_r2_key AS k FROM transient_messages
       WHERE recipient_blind_id = ? AND enterprise_blind_id = ? AND attachment_r2_key IS NOT NULL`
    )
    .bind(userBlindId, enterpriseId)
    .all<{ k: string }>();
  await db.batch([
    db
      .prepare(
        `INSERT INTO whitedesk_user_bindings (user_blind_id, enterprise_blind_id, status, created_at)
         VALUES (?, ?, 'removed', ?)
         ON CONFLICT(user_blind_id) DO UPDATE SET status = 'removed'
         WHERE whitedesk_user_bindings.enterprise_blind_id = excluded.enterprise_blind_id`
      )
      .bind(userBlindId, enterpriseId, Date.now()),
    // Only what still waits for this user; messages the user sent stay for the admins
    db
      .prepare('DELETE FROM transient_messages WHERE recipient_blind_id = ? AND enterprise_blind_id = ?')
      .bind(userBlindId, enterpriseId),
    db
      .prepare('DELETE FROM whitedesk_recovery_hashes WHERE target_blind_id = ? AND enterprise_blind_id = ?')
      .bind(userBlindId, enterpriseId),
  ]);
  return { attachmentKeys: (results || []).map((r) => String(r.k)) };
}

/** Global Admins of the enterprise who are about to be replaced. */
export async function listGlobalAdminIds(db: D1Database, enterpriseId: string, exceptBlindId: string): Promise<string[]> {
  const { results } = await db
    .prepare(
      `SELECT COALESCE(blind_id, white_id) AS bid FROM whitedesk_admins
       WHERE enterprise_blind_id = ? AND role = 'global_admin'`
    )
    .bind(enterpriseId)
    .all<{ bid: string }>();
  return (results || []).map((r) => String(r.bid).toLowerCase()).filter((id) => id !== exceptBlindId);
}

/** People whose waiting messages must be sealed again for the new admin. */
export async function listReencryptSenders(db: D1Database, oldAdminIds: string[], newAdminId: string): Promise<string[]> {
  if (oldAdminIds.length === 0) return [];
  const { results } = await db
    .prepare(
      `SELECT DISTINCT sender_blind_id AS bid FROM transient_messages
       WHERE recipient_blind_id IN (${oldAdminIds.map(() => '?').join(',')}) AND needs_reencrypt_for = ? LIMIT 40`
    )
    .bind(...oldAdminIds, newAdminId)
    .all<{ bid: string }>();
  return (results || []).map((r) => String(r.bid));
}
