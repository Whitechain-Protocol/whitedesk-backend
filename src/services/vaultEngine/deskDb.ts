import * as SQLite from 'expo-sqlite';
import ReactNativeBlobUtil from 'react-native-blob-util';
import { vaultKeyManager, bytesToBase64 } from './vaultKeys';
import {
  packfileStore,
  COMPACTION_DEAD_RATIO_THRESHOLD,
  buildPackUri,
  parsePackUri,
  type CompactLiveBlock,
  type PackSegmentRef,
} from './packfileStore';
import type { HelpDeskTicket, HelpDeskMessage } from '../helpDeskService';
import { normalizeLegacyUnitFields } from '../helpdesk/legacyUnitNaming';

function getDeskVaultDir(): string {
  return `${ReactNativeBlobUtil.fs.dirs.DocumentDir}/vaults/desk`;
}

export interface AttachmentRowRecord {
  id: string;
  msg_id: string;
  ticket_id: string;
  pack_id: string;
  byte_offset: number;
  byte_length: number;
  mime_type?: string | null;
  file_name?: string | null;
  is_deleted?: number;
}

export interface AttachmentSegmentRowRecord {
  id: string;
  att_id: string;
  segment_index: number;
  pack_id: string;
  byte_offset: number;
  byte_length: number;
  is_deleted?: number;
}

function buildFtsMatchQuery(rawQuery: string): string | null {
  const cleaned = (rawQuery || '')
    .replace(/["'*^():\-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return null;
  const tokens = cleaned
    .split(' ')
    .map((t) => t.trim())
    .filter((t) => t.length > 0)
    .slice(0, 8);
  if (tokens.length === 0) return null;
  return tokens.map((t) => `"${t}"*`).join(' AND ');
}

class DeskVaultDb {
  private db: SQLite.SQLiteDatabase | null = null;
  private openPromise: Promise<SQLite.SQLiteDatabase> | null = null;
  private ftsHydrated: boolean = false;
  private ftsSupported: boolean = true;
  private isCompacting: boolean = false;

  async ensureOpen(): Promise<SQLite.SQLiteDatabase> {
    if (this.db) return this.db;
    if (this.openPromise) return this.openPromise;

    this.openPromise = (async () => {
      await vaultKeyManager.ensureInitialized();
      const dir = getDeskVaultDir();
      if (!(await ReactNativeBlobUtil.fs.isDir(dir))) {
        await ReactNativeBlobUtil.fs.mkdir(dir);
      }
      const database = SQLite.openDatabaseSync('desk.db', undefined, dir);
      database.execSync('PRAGMA journal_mode = WAL;');
      database.execSync('PRAGMA synchronous = NORMAL;');
      database.execSync('PRAGMA temp_store = MEMORY;');

      const verRow = database.getFirstSync<{ user_version: number }>('PRAGMA user_version;');
      const currentVersion = Number(verRow?.user_version || 0);

      // Naming integrity: a sub-division of an enterprise is a `unit` (never `org`). Idempotent, runs before CREATE.
      try {
        const ticketCols = database.getAllSync<{ name: string }>('PRAGMA table_info(tickets);').map(c => c.name);
        if (ticketCols.includes('org_id') && !ticketCols.includes('unit_id')) {
          database.execSync('ALTER TABLE tickets RENAME COLUMN org_id TO unit_id;');
        }
        database.execSync('DROP INDEX IF EXISTS idx_tickets_enterprise_org;');
      } catch (e) {
        console.warn('[deskDb] unit naming migration failed:', e);
      }

      database.execSync(`
        CREATE TABLE IF NOT EXISTS tickets (
          id TEXT PRIMARY KEY NOT NULL,
          enterprise_blind_id TEXT,
          unit_id TEXT,
          app_id TEXT,
          user_blind_id TEXT,
          assigned_admin_blind_id TEXT,
          subject_enc TEXT NOT NULL,
          category TEXT,
          status TEXT NOT NULL,
          is_discussion INTEGER DEFAULT 0,
          sla_limit_minutes INTEGER,
          escalation_stage INTEGER DEFAULT 0,
          auto_delete_at INTEGER,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          meta_enc TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_tickets_updated ON tickets(updated_at DESC);
        CREATE INDEX IF NOT EXISTS idx_tickets_updated_created ON tickets(updated_at DESC, created_at DESC);
        DROP INDEX IF EXISTS idx_tickets_tenant_org;
        CREATE INDEX IF NOT EXISTS idx_tickets_enterprise_unit ON tickets(enterprise_blind_id, unit_id, status);
        CREATE INDEX IF NOT EXISTS idx_tickets_user_updated ON tickets(user_blind_id, updated_at DESC);
        CREATE INDEX IF NOT EXISTS idx_tickets_assigned_updated ON tickets(assigned_admin_blind_id, updated_at DESC);
        CREATE INDEX IF NOT EXISTS idx_tickets_status_updated ON tickets(status, updated_at DESC);

        CREATE TABLE IF NOT EXISTS messages (
          id TEXT PRIMARY KEY NOT NULL,
          ticket_id TEXT NOT NULL,
          app_id TEXT,
          sender_blind_id TEXT,
          sender_alias TEXT,
          is_admin INTEGER DEFAULT 0,
          sender_role TEXT,
          visibility_level TEXT DEFAULT 'customer',
          message_enc TEXT NOT NULL,
          attachments_meta_enc TEXT,
          thumb_blob BLOB,
          created_at INTEGER NOT NULL,
          fts_indexed INTEGER DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_messages_ticket_created ON messages(ticket_id, created_at ASC);
        CREATE INDEX IF NOT EXISTS idx_messages_unindexed ON messages(fts_indexed) WHERE fts_indexed = 0;

        CREATE TABLE IF NOT EXISTS attachments (
          id TEXT PRIMARY KEY NOT NULL,
          msg_id TEXT NOT NULL,
          ticket_id TEXT NOT NULL,
          pack_id TEXT NOT NULL,
          byte_offset INTEGER NOT NULL,
          byte_length INTEGER NOT NULL,
          mime_type TEXT,
          file_name TEXT,
          is_deleted INTEGER DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_attachments_msg ON attachments(msg_id);
        CREATE INDEX IF NOT EXISTS idx_attachments_ticket ON attachments(ticket_id);
        CREATE INDEX IF NOT EXISTS idx_attachments_pack ON attachments(pack_id, is_deleted);

        CREATE TABLE IF NOT EXISTS attachment_segments (
          id TEXT PRIMARY KEY NOT NULL,
          att_id TEXT NOT NULL,
          segment_index INTEGER NOT NULL,
          pack_id TEXT NOT NULL,
          byte_offset INTEGER NOT NULL,
          byte_length INTEGER NOT NULL,
          is_deleted INTEGER DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_att_segments_att ON attachment_segments(att_id, segment_index ASC);
        CREATE INDEX IF NOT EXISTS idx_att_segments_pack ON attachment_segments(pack_id, is_deleted);
      `);

      if (currentVersion < 2) {
        database.execSync('PRAGMA user_version = 2;');
      }

      // Zero-Knowledge TEMP FTS5: Lives strictly in RAM (PRAGMA temp_store = MEMORY), zero plaintext on disk.
      try {
        database.execSync(`
          CREATE VIRTUAL TABLE IF NOT EXISTS temp.messages_fts USING fts5(
            ticket_id UNINDEXED,
            msg_id UNINDEXED,
            subject_text,
            body_text,
            meta_text,
            tokenize='unicode61 remove_diacritics 2'
          );
        `);
        this.ftsSupported = true;
      } catch (ftsErr) {
        console.warn('[DeskVaultDb] TEMP FTS5 initialization unavailable:', ftsErr);
        this.ftsSupported = false;
      }

      this.db = database;
      // Defer RAM-only TEMP FTS5 hydration until after initial ticket list renders (0ms boot)
      setTimeout(() => {
        if (this.db && !this.ftsHydrated) {
          this.hydrateTempFtsSync(this.db);
        }
      }, 150);
      return database;
    })();

    try {
      return await this.openPromise;
    } finally {
      this.openPromise = null;
    }
  }

  /**
   * Populates the RAM-only temp.messages_fts virtual table from decrypted tickets & messages.
   */
  private hydrateTempFtsSync(db: SQLite.SQLiteDatabase): void {
    if (!this.ftsSupported || this.ftsHydrated) return;
    try {
      db.withTransactionSync(() => {
        db.runSync(`DELETE FROM temp.messages_fts`);

        const ticketRows = db.getAllSync<{
          id: string;
          app_id: string | null;
          user_blind_id: string | null;
          subject_enc: string;
        }>(`SELECT id, app_id, user_blind_id, subject_enc FROM tickets`);

        for (const t of ticketRows) {
          try {
            const subject = vaultKeyManager.decryptTextSync(t.subject_enc, 'whitedesk-desk') || '';
            const meta = `${t.id} ${t.app_id || ''} ${t.user_blind_id || ''}`;
            db.runSync(
              `INSERT INTO temp.messages_fts (ticket_id, msg_id, subject_text, body_text, meta_text) VALUES (?, ?, ?, ?, ?)`,
              [t.id, '__ticket__', subject, '', meta]
            );
          } catch {}
        }

        const msgRows = db.getAllSync<{
          id: string;
          ticket_id: string;
          sender_alias: string | null;
          message_enc: string;
        }>(`SELECT id, ticket_id, sender_alias, message_enc FROM messages`);

        for (const m of msgRows) {
          try {
            const body = vaultKeyManager.decryptTextSync(m.message_enc, 'whitedesk-desk') || '';
            if (!body && !m.sender_alias) continue;
            db.runSync(
              `INSERT INTO temp.messages_fts (ticket_id, msg_id, subject_text, body_text, meta_text) VALUES (?, ?, ?, ?, ?)`,
              [m.ticket_id, m.id, '', body, m.sender_alias || '']
            );
          } catch {}
        }
        db.runSync(`UPDATE messages SET fts_indexed = 1 WHERE fts_indexed = 0`);
      });
      this.ftsHydrated = true;
    } catch (e) {
      console.warn('[DeskVaultDb] hydrateTempFtsSync failed:', e);
    }
  }

  /**
   * Indexes any messages inserted by native background service (fts_indexed = 0) into RAM temp.messages_fts.
   */
  syncBackgroundUnindexedFtsSync(): void {
    if (!this.db || !this.ftsSupported) return;
    try {
      const rows = this.db.getAllSync<{
        id: string;
        ticket_id: string;
        sender_alias: string | null;
        message_enc: string;
      }>(`SELECT id, ticket_id, sender_alias, message_enc FROM messages WHERE fts_indexed = 0`);
      if (rows.length === 0) return;

      this.db.withTransactionSync(() => {
        for (const m of rows) {
          const body = vaultKeyManager.decryptTextSync(m.message_enc, 'whitedesk-desk') || '';
          this.db!.runSync(`DELETE FROM temp.messages_fts WHERE msg_id = ?`, [m.id]);
          this.db!.runSync(
            `INSERT INTO temp.messages_fts (ticket_id, msg_id, subject_text, body_text, meta_text) VALUES (?, ?, ?, ?, ?)`,
            [m.ticket_id, m.id, '', body, m.sender_alias || '']
          );
          this.db!.runSync(`UPDATE messages SET fts_indexed = 1 WHERE id = ?`, [m.id]);
        }
      });
    } catch {}
  }

  private indexTicketInTempFtsSync(db: SQLite.SQLiteDatabase, ticket: HelpDeskTicket): void {
    if (!this.ftsSupported) return;
    try {
      db.runSync(`DELETE FROM temp.messages_fts WHERE ticket_id = ? AND msg_id = '__ticket__'`, [ticket.id]);
      const meta = `${ticket.id} ${ticket.app_id || ''} ${ticket.user_white_id || ''} ${ticket.user_name || ''}`;
      db.runSync(
        `INSERT INTO temp.messages_fts (ticket_id, msg_id, subject_text, body_text, meta_text) VALUES (?, ?, ?, ?, ?)`,
        [ticket.id, '__ticket__', ticket.subject || '', '', meta]
      );
    } catch {}
  }

  private indexMessageInTempFtsSync(db: SQLite.SQLiteDatabase, ticketId: string, msg: HelpDeskMessage): void {
    if (!this.ftsSupported) return;
    try {
      db.runSync(`DELETE FROM temp.messages_fts WHERE msg_id = ?`, [msg.id]);
      db.runSync(
        `INSERT INTO temp.messages_fts (ticket_id, msg_id, subject_text, body_text, meta_text) VALUES (?, ?, ?, ?, ?)`,
        [ticketId, msg.id, '', msg.message || '', msg.sender_alias || '']
      );
    } catch {}
  }

  /**
   * Synchronous < 3ms JSI FTS5 search over RAM-only temp.messages_fts (covers both ticket subjects & 5,000+ message bodies).
   * Returns null if DB or FTS5 is not yet ready so caller can gracefully fall back.
   */
  searchTicketIdsFtsSync(query: string): Set<string> | null {
    if (!this.db || !this.ftsSupported) return null;
    const matchExpr = buildFtsMatchQuery(query);
    if (!matchExpr) return null;
    try {
      if (!this.ftsHydrated) {
        this.hydrateTempFtsSync(this.db);
      }
      this.syncBackgroundUnindexedFtsSync();
      const rows = this.db.getAllSync<{ ticket_id: string }>(
        `SELECT DISTINCT ticket_id FROM temp.messages_fts WHERE temp.messages_fts MATCH ? LIMIT 500`,
        [matchExpr]
      );
      const set = new Set<string>();
      for (const r of rows) {
        if (r.ticket_id) set.add(r.ticket_id);
      }
      return set;
    } catch {
      return null;
    }
  }

  private deserializeTicketRow(row: {
    id: string;
    enterprise_blind_id: string | null;
    unit_id: string | null;
    app_id: string | null;
    user_blind_id: string | null;
    assigned_admin_blind_id: string | null;
    subject_enc: string;
    category: string | null;
    status: string;
    is_discussion: number | null;
    sla_limit_minutes: number | null;
    escalation_stage: number | null;
    auto_delete_at: number | null;
    created_at: number;
    updated_at: number;
    meta_enc: string;
    last_message_enc?: string | null;
  }): HelpDeskTicket {
    let metaObj: Record<string, any> = {};
    try {
      const metaJson = vaultKeyManager.decryptTextSync(row.meta_enc, 'whitedesk-desk');
      if (metaJson) metaObj = normalizeLegacyUnitFields(JSON.parse(metaJson));
    } catch {}
    const subject = vaultKeyManager.decryptTextSync(row.subject_enc, 'whitedesk-desk') || metaObj.subject || '';

    let lastMessagePreview: string | null = metaObj.last_message_preview ?? null;
    if (row.last_message_enc) {
      try {
        const plainMsg = vaultKeyManager.decryptTextSync(row.last_message_enc, 'whitedesk-desk');
        if (plainMsg) {
          const stripped = plainMsg.split('--- 📋')[0].replace(/\s+/g, ' ').trim();
          if (stripped) {
            lastMessagePreview = stripped.slice(0, 180);
          }
        }
      } catch {}
    }

    return {
      ...metaObj,
      id: row.id,
      enterprise_blind_id: row.enterprise_blind_id ?? metaObj.enterprise_blind_id,
      unit_id: row.unit_id ?? metaObj.unit_id,
      app_id: row.app_id ?? metaObj.app_id ?? '',
      user_white_id: row.user_blind_id ?? metaObj.user_white_id ?? '',
      assigned_admin_id: row.assigned_admin_blind_id ?? metaObj.assigned_admin_id,
      subject,
      last_message_preview: lastMessagePreview,
      category: row.category ?? metaObj.category ?? 'general',
      status: (row.status || metaObj.status || 'open') as HelpDeskTicket['status'],
      is_discussion: Boolean(row.is_discussion ?? metaObj.is_discussion),
      sla_limit_minutes: row.sla_limit_minutes ?? metaObj.sla_limit_minutes,
      escalation_stage: row.escalation_stage ?? metaObj.escalation_stage ?? 0,
      auto_delete_at: row.auto_delete_at ?? metaObj.auto_delete_at,
      created_at: row.created_at || metaObj.created_at || Date.now(),
      updated_at: row.updated_at || metaObj.updated_at || row.created_at || Date.now(),
    } as HelpDeskTicket;
  }

  async getAllTickets(): Promise<HelpDeskTicket[]> {
    const db = await this.ensureOpen();
    this.syncBackgroundUnindexedFtsSync();
    const rows = db.getAllSync<any>(
      `SELECT t.*, (
         SELECT m.message_enc
         FROM messages m
         WHERE m.ticket_id = t.id
           AND (m.visibility_level IS NULL OR m.visibility_level = 'public')
         ORDER BY m.created_at DESC
         LIMIT 1
       ) AS last_message_enc
       FROM tickets t
       ORDER BY t.updated_at DESC, t.created_at DESC`
    );
    const out: HelpDeskTicket[] = [];
    for (const r of rows) {
      try {
        if (!r || !r.id) continue;
        const decryptedSubject = vaultKeyManager.decryptTextSync(
          r.subject_enc,
          'whitedesk-desk'
        );
        const decryptedMeta = vaultKeyManager.decryptTextSync(r.meta_enc, 'whitedesk-desk');
        if (decryptedSubject === null && decryptedMeta === null) {
          // Corrupted encrypted row isolated cleanly without crashing the ticket list
          continue;
        }
        out.push(this.deserializeTicketRow(r));
      } catch (rowErr) {
        console.warn('[DeskVaultDb] Isolated corrupted ticket row:', r?.id, rowErr);
      }
    }
    return out;
  }

  async upsertTicket(ticket: HelpDeskTicket): Promise<void> {
    const db = await this.ensureOpen();
    const subjectEnc = vaultKeyManager.encryptTextSync(ticket.subject || '', 'whitedesk-desk');
    const metaEnc = vaultKeyManager.encryptTextSync(JSON.stringify(ticket), 'whitedesk-desk');
    const createdAt = Number(ticket.created_at || Date.now());
    const updatedAt = Math.max(createdAt, Number(ticket.updated_at || Date.now()));

    db.withTransactionSync(() => {
      db.runSync(
        `INSERT OR REPLACE INTO tickets (
          id, enterprise_blind_id, unit_id, app_id, user_blind_id, assigned_admin_blind_id,
          subject_enc, category, status, is_discussion, sla_limit_minutes, escalation_stage,
          auto_delete_at, created_at, updated_at, meta_enc
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          ticket.id,
          ticket.enterprise_blind_id ?? null,
          ticket.unit_id ?? null,
          ticket.app_id ?? null,
          ticket.user_white_id ?? null,
          (ticket as any).assigned_admin_id ?? (ticket as any).assigned_admin_blind_id ?? null,
          subjectEnc,
          ticket.category ?? null,
          ticket.status || 'open',
          (ticket as any).is_discussion ? 1 : 0,
          (ticket as any).sla_limit_minutes ?? null,
          Number((ticket as any).escalation_stage || 0),
          (ticket as any).auto_delete_at ?? null,
          createdAt,
          updatedAt,
          metaEnc,
        ]
      );
      this.indexTicketInTempFtsSync(db, ticket);
    });
  }

  async saveTicketsBatch(tickets: HelpDeskTicket[]): Promise<void> {
    const db = await this.ensureOpen();
    db.withTransactionSync(() => {
      for (const ticket of tickets) {
        const subjectEnc = vaultKeyManager.encryptTextSync(ticket.subject || '', 'whitedesk-desk');
        const metaEnc = vaultKeyManager.encryptTextSync(JSON.stringify(ticket), 'whitedesk-desk');
        const createdAt = Number(ticket.created_at || Date.now());
        const updatedAt = Math.max(createdAt, Number(ticket.updated_at || Date.now()));
        db.runSync(
          `INSERT OR REPLACE INTO tickets (
            id, enterprise_blind_id, unit_id, app_id, user_blind_id, assigned_admin_blind_id,
            subject_enc, category, status, is_discussion, sla_limit_minutes, escalation_stage,
            auto_delete_at, created_at, updated_at, meta_enc
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            ticket.id,
            ticket.enterprise_blind_id ?? null,
            ticket.unit_id ?? null,
            ticket.app_id ?? null,
            ticket.user_white_id ?? null,
            (ticket as any).assigned_admin_id ?? (ticket as any).assigned_admin_blind_id ?? null,
            subjectEnc,
            ticket.category ?? null,
            ticket.status || 'open',
            (ticket as any).is_discussion ? 1 : 0,
            (ticket as any).sla_limit_minutes ?? null,
            Number((ticket as any).escalation_stage || 0),
            (ticket as any).auto_delete_at ?? null,
            createdAt,
            updatedAt,
            metaEnc,
          ]
        );
        this.indexTicketInTempFtsSync(db, ticket);
      }
    });
  }

  async deleteTicket(ticketId: string): Promise<void> {
    const db = await this.ensureOpen();
    const cleanId = String(ticketId).trim();
    db.withTransactionSync(() => {
      db.runSync(`DELETE FROM tickets WHERE id = ?`, [cleanId]);
      db.runSync(`DELETE FROM messages WHERE ticket_id = ?`, [cleanId]);
      db.runSync(
        `UPDATE attachment_segments SET is_deleted = 1 WHERE att_id IN (SELECT id FROM attachments WHERE ticket_id = ?)`,
        [cleanId]
      );
      db.runSync(`UPDATE attachments SET is_deleted = 1 WHERE ticket_id = ?`, [cleanId]);
      if (this.ftsSupported) {
        try {
          db.runSync(`DELETE FROM temp.messages_fts WHERE ticket_id = ?`, [cleanId]);
        } catch {}
      }
    });
    // Trigger background packfile compaction check if dead bytes exceed 40%
    void this.compactPacksIfNeeded();
  }

  private deserializeMessageRow(row: {
    id: string;
    ticket_id: string;
    app_id: string | null;
    sender_blind_id: string | null;
    sender_alias: string | null;
    is_admin: number | null;
    sender_role: string | null;
    visibility_level: string | null;
    message_enc: string;
    attachments_meta_enc: string | null;
    thumb_blob: Uint8Array | null;
    created_at: number;
  }): HelpDeskMessage {
    const messageText = vaultKeyManager.decryptTextSync(row.message_enc, 'whitedesk-desk') || '';
    let meta: Record<string, any> = {};
    if (row.attachments_meta_enc) {
      try {
        const plainMeta = vaultKeyManager.decryptTextSync(row.attachments_meta_enc, 'whitedesk-desk');
        if (plainMeta) meta = JSON.parse(plainMeta);
      } catch {}
    }

    const msg: any = {
      ...meta,
      id: row.id,
      ticket_id: row.ticket_id,
      app_id: row.app_id ?? meta.app_id,
      sender_white_id: row.sender_blind_id ?? meta.sender_white_id ?? '',
      sender_alias: row.sender_alias ?? meta.sender_alias,
      is_admin: Boolean(row.is_admin ?? meta.is_admin),
      sender_role: row.sender_role ?? meta.sender_role,
      visibility_level: row.visibility_level ?? meta.visibility_level ?? 'customer',
      message: messageText,
      created_at: row.created_at || meta.created_at || Date.now(),
    };

    if (row.thumb_blob && row.thumb_blob.length > 0) {
      msg.thumb_data_uri = `data:image/jpeg;base64,${bytesToBase64(row.thumb_blob)}`;
    }
    return msg as HelpDeskMessage;
  }

  async getMessagesForTicket(ticketId: string, limit?: number, beforeCreatedAt?: number): Promise<HelpDeskMessage[]> {
    const db = await this.ensureOpen();
    const cleanId = String(ticketId).trim();
    let rows: any[];
    if (typeof limit === 'number' && limit > 0) {
      if (typeof beforeCreatedAt === 'number' && beforeCreatedAt > 0) {
        rows = db.getAllSync<any>(
          `SELECT * FROM messages WHERE ticket_id = ? AND created_at < ? ORDER BY created_at DESC LIMIT ?`,
          [cleanId, beforeCreatedAt, limit]
        );
      } else {
        rows = db.getAllSync<any>(
          `SELECT * FROM messages WHERE ticket_id = ? ORDER BY created_at DESC LIMIT ?`,
          [cleanId, limit]
        );
      }
      rows.reverse();
    } else {
      rows = db.getAllSync<any>(
        `SELECT * FROM messages WHERE ticket_id = ? ORDER BY created_at ASC`,
        [cleanId]
      );
    }
    const out: HelpDeskMessage[] = [];
    for (const r of rows) {
      try {
        if (!r || !r.id) continue;
        const plainMsg = vaultKeyManager.decryptTextSync(r.message_enc, 'whitedesk-desk');
        if (plainMsg === null && !r.attachments_meta_enc) {
          continue;
        }
        out.push(this.deserializeMessageRow(r));
      } catch (rowErr) {
        console.warn('[DeskVaultDb] Isolated corrupted message row:', r?.id, rowErr);
      }
    }
    return out;
  }

  async upsertMessages(
    ticketId: string,
    messages: HelpDeskMessage[],
    thumbBlobsByMsgId?: Map<string, Uint8Array>,
    newAttachments?: AttachmentRowRecord[],
    newSegments?: PackSegmentRef[]
  ): Promise<void> {
    const db = await this.ensureOpen();
    const cleanId = String(ticketId).trim();

    db.withTransactionSync(() => {
      for (const msg of messages) {
        const messageEnc = vaultKeyManager.encryptTextSync(msg.message || '', 'whitedesk-desk');
        const metaCopy: Record<string, any> = { ...msg };
        delete metaCopy.message;
        delete metaCopy.thumb_data_uri;
        const metaEnc = vaultKeyManager.encryptTextSync(JSON.stringify(metaCopy), 'whitedesk-desk');

        const thumbBlob = thumbBlobsByMsgId?.get(msg.id) ?? null;
        if (thumbBlob) {
          db.runSync(
            `INSERT OR REPLACE INTO messages (
              id, ticket_id, app_id, sender_blind_id, sender_alias, is_admin, sender_role,
              visibility_level, message_enc, attachments_meta_enc, thumb_blob, created_at, fts_indexed
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
            [
              msg.id,
              cleanId,
              (msg as any).app_id ?? null,
              msg.sender_white_id ?? null,
              msg.sender_alias ?? null,
              msg.is_admin ? 1 : 0,
              (msg as any).sender_role ?? null,
              (msg as any).visibility_level ?? 'customer',
              messageEnc,
              metaEnc,
              thumbBlob,
              Number(msg.created_at || Date.now()),
            ]
          );
        } else {
          // Preserve existing thumb_blob if updating an already-stored message without regenerating thumb
          const existing = db.getFirstSync<{ thumb_blob: Uint8Array | null }>(
            `SELECT thumb_blob FROM messages WHERE id = ?`,
            [msg.id]
          );
          db.runSync(
            `INSERT OR REPLACE INTO messages (
              id, ticket_id, app_id, sender_blind_id, sender_alias, is_admin, sender_role,
              visibility_level, message_enc, attachments_meta_enc, thumb_blob, created_at, fts_indexed
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
            [
              msg.id,
              cleanId,
              (msg as any).app_id ?? null,
              msg.sender_white_id ?? null,
              msg.sender_alias ?? null,
              msg.is_admin ? 1 : 0,
              (msg as any).sender_role ?? null,
              (msg as any).visibility_level ?? 'customer',
              messageEnc,
              metaEnc,
              existing?.thumb_blob ?? null,
              Number(msg.created_at || Date.now()),
            ]
          );
        }
        this.indexMessageInTempFtsSync(db, cleanId, msg);
      }

      if (newAttachments && newAttachments.length > 0) {
        for (const att of newAttachments) {
          db.runSync(
            `INSERT OR REPLACE INTO attachments (
              id, msg_id, ticket_id, pack_id, byte_offset, byte_length, mime_type, file_name, is_deleted
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`,
            [
              att.id,
              att.msg_id,
              att.ticket_id,
              att.pack_id,
              att.byte_offset,
              att.byte_length,
              att.mime_type ?? null,
              att.file_name ?? null,
            ]
          );
        }
      }

      if (newSegments && newSegments.length > 0) {
        for (const seg of newSegments) {
          db.runSync(
            `INSERT OR REPLACE INTO attachment_segments (
              id, att_id, segment_index, pack_id, byte_offset, byte_length, is_deleted
            ) VALUES (?, ?, ?, ?, ?, ?, 0)`,
            [seg.id, seg.attId, seg.segmentIndex, seg.packId, seg.byteOffset, seg.byteLength]
          );
        }
      }
    });
  }

  async getAttachmentSegments(attId: string): Promise<AttachmentSegmentRowRecord[]> {
    const db = await this.ensureOpen();
    return db.getAllSync<AttachmentSegmentRowRecord>(
      `SELECT * FROM attachment_segments WHERE att_id = ? AND is_deleted = 0 ORDER BY segment_index ASC`,
      [attId]
    );
  }

  async getAttachmentById(attId: string): Promise<AttachmentRowRecord | null> {
    const db = await this.ensureOpen();
    return db.getFirstSync<AttachmentRowRecord>(
      `SELECT * FROM attachments WHERE id = ? AND is_deleted = 0`,
      [attId]
    );
  }

  /**
   * Background packfile compaction:
   * Inspects both `attachments` (single-block) and `attachment_segments` (multi-segment) per pack_id.
   * When dead bytes exceed 40% of total bytes in a packfile, rewrites live blocks contiguously via
   * VaultPackModule.compactPack and atomically remaps offsets in SQLite + message metadata URIs.
   */
  async compactPacksIfNeeded(): Promise<void> {
    if (this.isCompacting) return;
    this.isCompacting = true;
    try {
      const db = await this.ensureOpen();
      const packStats = db.getAllSync<{
        pack_id: string;
        total_bytes: number;
        dead_bytes: number;
      }>(`
        SELECT pack_id,
               SUM(byte_length) AS total_bytes,
               SUM(CASE WHEN is_deleted = 1 THEN byte_length ELSE 0 END) AS dead_bytes
        FROM (
          SELECT pack_id, byte_length, is_deleted FROM attachments
            WHERE id NOT IN (SELECT DISTINCT att_id FROM attachment_segments)
          UNION ALL
          SELECT pack_id, byte_length, is_deleted FROM attachment_segments
        )
        GROUP BY pack_id
      `);

      for (const stat of packStats) {
        if (!stat.pack_id || stat.total_bytes <= 0) continue;
        const deadRatio = stat.dead_bytes / stat.total_bytes;
        if (deadRatio <= COMPACTION_DEAD_RATIO_THRESHOLD) continue;

        const liveAttachments = db.getAllSync<{
          id: string;
          msg_id: string;
          byte_offset: number;
          byte_length: number;
          file_name: string | null;
        }>(
          `SELECT id, msg_id, byte_offset, byte_length, file_name FROM attachments
           WHERE pack_id = ? AND is_deleted = 0
             AND id NOT IN (SELECT DISTINCT att_id FROM attachment_segments)`,
          [stat.pack_id]
        );

        const liveSegments = db.getAllSync<{
          id: string;
          byte_offset: number;
          byte_length: number;
        }>(
          `SELECT id, byte_offset, byte_length FROM attachment_segments
           WHERE pack_id = ? AND is_deleted = 0`,
          [stat.pack_id]
        );

        const liveBlocks: CompactLiveBlock[] = [
          ...liveAttachments.map((a) => ({
            id: a.id,
            kind: 'attachment' as const,
            byteOffset: a.byte_offset,
            byteLength: a.byte_length,
          })),
          ...liveSegments.map((s) => ({
            id: s.id,
            kind: 'segment' as const,
            byteOffset: s.byte_offset,
            byteLength: s.byte_length,
          })),
        ];

        const remapped = await packfileStore.compactSinglePack(stat.pack_id, liveBlocks);
        if (!remapped) continue;

        const attMap = new Map(liveAttachments.map((a) => [a.id, a]));
        const affectedMsgIds = new Set<string>();
        const newOffsetByAttId = new Map<string, { newOffset: number; byteLength: number }>();

        db.withTransactionSync(() => {
          for (const item of remapped) {
            if (item.kind === 'segment') {
              db.runSync(`UPDATE attachment_segments SET byte_offset = ? WHERE id = ?`, [
                item.newOffset,
                item.id,
              ]);
            } else {
              db.runSync(`UPDATE attachments SET byte_offset = ? WHERE id = ?`, [
                item.newOffset,
                item.id,
              ]);
              const orig = attMap.get(item.id);
              if (orig) {
                affectedMsgIds.add(orig.msg_id);
                newOffsetByAttId.set(item.id, { newOffset: item.newOffset, byteLength: item.byteLength });
              }
            }
          }

          // Update embedded file://__wdpack__/ URIs inside affected messages.attachments_meta_enc
          for (const msgId of affectedMsgIds) {
            const mRow = db.getFirstSync<{ attachments_meta_enc: string | null }>(
              `SELECT attachments_meta_enc FROM messages WHERE id = ?`,
              [msgId]
            );
            if (!mRow?.attachments_meta_enc) continue;
            try {
              const plain = vaultKeyManager.decryptTextSync(mRow.attachments_meta_enc, 'whitedesk-desk');
              if (!plain) continue;
              const metaObj = JSON.parse(plain);
              const rewriteUri = (raw: string | undefined | null): string | undefined | null => {
                if (!raw) return raw;
                const parsed = parsePackUri(raw);
                if (!parsed || !parsed.attId || parsed.packId !== stat.pack_id) return raw;
                const upd = newOffsetByAttId.get(parsed.attId);
                if (!upd) return raw;
                const ext = raw.split('.').pop() || 'bin';
                return buildPackUri(stat.pack_id, upd.newOffset, upd.byteLength, parsed.attId, ext);
              };
              if (typeof metaObj.attachment_data === 'string') {
                metaObj.attachment_data = rewriteUri(metaObj.attachment_data);
              }
              if (Array.isArray(metaObj.attachments)) {
                metaObj.attachments = metaObj.attachments.map((a: any) => ({
                  ...a,
                  data: typeof a?.data === 'string' ? rewriteUri(a.data) : a?.data,
                }));
              }
              const reEnc = vaultKeyManager.encryptTextSync(JSON.stringify(metaObj), 'whitedesk-desk');
              db.runSync(`UPDATE messages SET attachments_meta_enc = ? WHERE id = ?`, [reEnc, msgId]);
            } catch {}
          }

          // Remove tombstoned rows for this packfile
          db.runSync(`DELETE FROM attachment_segments WHERE pack_id = ? AND is_deleted = 1`, [stat.pack_id]);
          db.runSync(`DELETE FROM attachments WHERE pack_id = ? AND is_deleted = 1`, [stat.pack_id]);
        });
      }
    } catch (err) {
      console.warn('[DeskVaultDb] compactPacksIfNeeded failed:', err);
    } finally {
      this.isCompacting = false;
    }
  }
}

export const deskVaultDb = new DeskVaultDb();
