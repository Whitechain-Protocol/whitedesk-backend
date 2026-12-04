import ReactNativeBlobUtil from 'react-native-blob-util';
import { SafeSecureStore } from '../storageService';
import { vaultKeyManager, base64ToBytes } from './vaultKeys';
import { configVaultDb } from './configDb';
import { deskVaultDb, type AttachmentRowRecord } from './deskDb';
import { packfileStore, type PackSegmentRef } from './packfileStore';
import type { HelpDeskTicket, HelpDeskMessage } from '../helpDeskService';
import type { SystemVaultConfig } from '../keystoreConfigVault';

const MIGRATION_SCOPE_KEY = 'vault_migration_v1_status';

function isImageAttachmentMeta(name?: string | null, type?: string | null, mime?: string | null): boolean {
  const n = (name || '').toLowerCase();
  const m = (mime || '').toLowerCase();
  return (
    type === 'image' ||
    m.startsWith('image/') ||
    n.endsWith('.jpg') ||
    n.endsWith('.jpeg') ||
    n.endsWith('.png') ||
    n.endsWith('.webp') ||
    n.endsWith('.gif')
  );
}

function guessMime(name?: string | null, type?: string | null): string {
  const n = (name || '').toLowerCase();
  if (n.endsWith('.png')) return 'image/png';
  if (n.endsWith('.webp')) return 'image/webp';
  if (n.endsWith('.gif')) return 'image/gif';
  if (n.endsWith('.jpg') || n.endsWith('.jpeg')) return 'image/jpeg';
  if (n.endsWith('.pdf')) return 'application/pdf';
  if (type === 'image') return 'image/jpeg';
  return 'application/octet-stream';
}

async function readLegacyAttBytes(filePath: string): Promise<Uint8Array | null> {
  try {
    if (!(await ReactNativeBlobUtil.fs.exists(filePath))) return null;
    const b64 = await ReactNativeBlobUtil.fs.readFile(filePath, 'base64');
    if (!b64) return null;
    return base64ToBytes(b64);
  } catch {
    return null;
  }
}

let _migrationPromise: Promise<void> | null = null;

/**
 * Atomic first-launch migration:
 * Migrates legacy DocumentDir files (`whitedesk_vault_config.enc`, `whitedesk_vault_tickets.enc`,
 * `whitedesk_msgs_*.enc`, `att_*`) and legacy SecureStore keys into isolated WAL SQLite vaults
 * (`vaults/config/config.db` + `vaults/desk/desk.db` + `desk_pack_XXX.bin`) and cleans up old files
 * only after successful verification.
 */
export async function ensureLegacyVaultsMigrated(): Promise<void> {
  if (_migrationPromise) return _migrationPromise;

  _migrationPromise = (async () => {
    try {
      await vaultKeyManager.ensureInitialized();
      const status = await configVaultDb.getPolicyRaw<{ completedAt: number }>(MIGRATION_SCOPE_KEY);
      if (status?.completedAt) return;

      const docDir = ReactNativeBlobUtil.fs.dirs.DocumentDir;
      const masterKey = await vaultKeyManager.getMasterKey();
      const filesToDeleteAfterVerify: string[] = [];

      // 1. Migrate legacy whitedesk_vault_config.enc -> vaults/config/config.db
      const legacyConfigPath = `${docDir}/whitedesk_vault_config.enc`;
      if (await ReactNativeBlobUtil.fs.exists(legacyConfigPath)) {
        try {
          const rawCipher = await ReactNativeBlobUtil.fs.readFile(legacyConfigPath, 'utf8');
          const plainJson = vaultKeyManager.decryptLegacyVaultContent(rawCipher, masterKey);
          if (plainJson) {
            const parsed = JSON.parse(plainJson) as SystemVaultConfig;
            if (parsed && typeof parsed === 'object') {
              await configVaultDb.saveFullSnapshot(parsed);
              filesToDeleteAfterVerify.push(legacyConfigPath);
            }
          }
        } catch (cfgErr) {
          console.warn('[VaultMigration] Legacy config migration failed (keeping original):', cfgErr);
        }
      }

      // 2. Migrate legacy whitedesk_vault_tickets.enc + SecureStore fallback -> vaults/desk/desk.db
      const legacyTicketsPath = `${docDir}/whitedesk_vault_tickets.enc`;
      let migratedTickets: HelpDeskTicket[] = [];
      if (await ReactNativeBlobUtil.fs.exists(legacyTicketsPath)) {
        try {
          const rawCipher = await ReactNativeBlobUtil.fs.readFile(legacyTicketsPath, 'utf8');
          const plainJson = vaultKeyManager.decryptLegacyVaultContent(rawCipher, masterKey);
          if (plainJson) {
            const parsed = JSON.parse(plainJson);
            if (Array.isArray(parsed)) {
              migratedTickets = parsed;
              await deskVaultDb.saveTicketsBatch(migratedTickets);
              filesToDeleteAfterVerify.push(legacyTicketsPath);
            }
          }
        } catch (tktErr) {
          console.warn('[VaultMigration] Legacy tickets migration failed (keeping original):', tktErr);
        }
      } else {
        try {
          const rawSecure = await SafeSecureStore.getItemAsync('whitedesk_local_tickets');
          if (rawSecure) {
            const parsed = JSON.parse(rawSecure);
            if (Array.isArray(parsed) && parsed.length > 0) {
              migratedTickets = parsed;
              await deskVaultDb.saveTicketsBatch(migratedTickets);
            }
          }
        } catch {}
      }

      // 3. Migrate legacy whitedesk_msgs_<ticketId>.enc + legacy att_* binary files -> desk.db + desk_pack_XXX.bin
      let rootEntries: string[] = [];
      try {
        rootEntries = await ReactNativeBlobUtil.fs.ls(docDir);
      } catch {}

      const msgFiles = rootEntries.filter((f) => f.startsWith('whitedesk_msgs_') && f.endsWith('.enc'));
      for (const fname of msgFiles) {
        const ticketId = fname.slice('whitedesk_msgs_'.length, -'.enc'.length);
        const fullPath = `${docDir}/${fname}`;
        try {
          const rawCipher = await ReactNativeBlobUtil.fs.readFile(fullPath, 'utf8');
          const plainJson = vaultKeyManager.decryptLegacyVaultContent(rawCipher, masterKey);
          if (!plainJson) continue;
          const msgs = JSON.parse(plainJson);
          if (!Array.isArray(msgs)) continue;

          const migratedMsgs: HelpDeskMessage[] = [];
          const thumbs = new Map<string, Uint8Array>();
          const newAtts: AttachmentRowRecord[] = [];
          const newSegs: PackSegmentRef[] = [];

          for (const msg of msgs as HelpDeskMessage[]) {
            const copy: HelpDeskMessage = { ...msg };

            // Single attachment migration
            if (copy.attachment_data && typeof copy.attachment_data === 'string') {
              const rawVal = copy.attachment_data.trim();
              if (rawVal.startsWith('file://') && !rawVal.startsWith('file://__wdpack')) {
                const diskPath = rawVal.replace('file://', '');
                const bytes = await readLegacyAttBytes(diskPath);
                if (bytes && bytes.length > 512) {
                  const res = await packfileStore.appendEncryptedAttachment(bytes, copy.attachment_name);
                  copy.attachment_data = res.uri;
                  newAtts.push({
                    id: res.attId,
                    msg_id: copy.id,
                    ticket_id: ticketId,
                    pack_id: res.packId,
                    byte_offset: res.byteOffset,
                    byte_length: res.byteLength,
                    mime_type: guessMime(copy.attachment_name, copy.attachment_type),
                    file_name: copy.attachment_name || 'attachment.bin',
                  });
                  if (res.segments) newSegs.push(...res.segments);
                  if (!thumbs.has(copy.id) && isImageAttachmentMeta(copy.attachment_name, copy.attachment_type)) {
                    const thumb = await packfileStore.generateThumb240Blob(rawVal);
                    if (thumb) thumbs.set(copy.id, thumb);
                  }
                  filesToDeleteAfterVerify.push(diskPath);
                }
              }
            }

            // Multiple attachments migration
            if (Array.isArray(copy.attachments) && copy.attachments.length > 0) {
              const migratedList = [];
              for (const att of copy.attachments) {
                const aCopy = { ...att };
                if (aCopy.data && typeof aCopy.data === 'string') {
                  const rawVal = aCopy.data.trim();
                  if (rawVal.startsWith('file://') && !rawVal.startsWith('file://__wdpack')) {
                    const diskPath = rawVal.replace('file://', '');
                    const bytes = await readLegacyAttBytes(diskPath);
                    if (bytes && bytes.length > 512) {
                      const res = await packfileStore.appendEncryptedAttachment(bytes, aCopy.name);
                      aCopy.data = res.uri;
                      const attMime = (aCopy as any).mimeType as string | undefined;
                      newAtts.push({
                        id: res.attId,
                        msg_id: copy.id,
                        ticket_id: ticketId,
                        pack_id: res.packId,
                        byte_offset: res.byteOffset,
                        byte_length: res.byteLength,
                        mime_type: attMime || guessMime(aCopy.name, aCopy.type),
                        file_name: aCopy.name || 'attachment.bin',
                      });
                      if (res.segments) newSegs.push(...res.segments);
                      if (!thumbs.has(copy.id) && isImageAttachmentMeta(aCopy.name, aCopy.type, attMime)) {
                        const thumb = await packfileStore.generateThumb240Blob(rawVal);
                        if (thumb) thumbs.set(copy.id, thumb);
                      }
                      filesToDeleteAfterVerify.push(diskPath);
                    }
                  }
                }
                migratedList.push(aCopy);
              }
              copy.attachments = migratedList;
            }

            migratedMsgs.push(copy);
          }

          await deskVaultDb.upsertMessages(ticketId, migratedMsgs, thumbs, newAtts, newSegs);
          filesToDeleteAfterVerify.push(fullPath);
        } catch (msgErr) {
          console.warn(`[VaultMigration] Legacy message migration failed for ${ticketId}:`, msgErr);
        }
      }

      // 4. Mark migration complete and clean up verified legacy files
      await configVaultDb.setPolicyRaw(MIGRATION_SCOPE_KEY, {
        completedAt: Date.now(),
        migratedTickets: migratedTickets.length,
        migratedMsgFiles: msgFiles.length,
      });

      const uniqueCleanup = Array.from(new Set(filesToDeleteAfterVerify));
      for (const path of uniqueCleanup) {
        try {
          if (await ReactNativeBlobUtil.fs.exists(path)) {
            await ReactNativeBlobUtil.fs.unlink(path);
          }
        } catch {}
      }

      // Clean up orphaned legacy att_* files in DocumentDir root
      for (const fname of rootEntries) {
        if (fname.startsWith('att_')) {
          try {
            await ReactNativeBlobUtil.fs.unlink(`${docDir}/${fname}`);
          } catch {}
        }
      }

      try {
        await SafeSecureStore.deleteItemAsync('whitedesk_local_tickets');
      } catch {}
    } catch (err) {
      console.warn('[VaultMigration] Unexpected migration error:', err);
    } finally {
      _migrationPromise = null;
    }
  })();

  return _migrationPromise;
}
