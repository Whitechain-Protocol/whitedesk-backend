import * as SQLite from 'expo-sqlite';
import ReactNativeBlobUtil from 'react-native-blob-util';
import { vaultKeyManager } from '../vaultEngine/vaultKeys';
import type { DecodedRecord, HarvestRecord } from './harvestPackage';
import type { HarvestCounts, HarvestRole, HarvestScope, HarvestSummary } from './types';

/**
 * One new SQLite database per harvest, in the private storage of the app.
 * Names, texts and files are encrypted with the vault key of this phone. `exportCopy` writes a readable copy that
 * opens in any SQLite program, only when the Global Admin asks for it.
 */
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS fdh_batches (
    batch_id TEXT PRIMARY KEY, harvested_at INTEGER NOT NULL, finished_at INTEGER, expires_at INTEGER,
    enterprise_blind_id TEXT NOT NULL, enterprise_name TEXT, target_roles TEXT, unit_id TEXT, app_id TEXT, person_alias TEXT
  );
  CREATE TABLE IF NOT EXISTS fdh_sources (
    blind_id TEXT PRIMARY KEY, role TEXT NOT NULL, tickets INTEGER, messages INTEGER, attachments INTEGER, collected_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS fdh_tickets (
    id TEXT PRIMARY KEY, enterprise_blind_id TEXT, unit_id TEXT, app_id TEXT, title TEXT, status TEXT, category TEXT,
    is_discussion INTEGER, creator_blind_id TEXT, creator_alias TEXT, assigned_admin_blind_id TEXT, assigned_admin_alias TEXT,
    created_at INTEGER, updated_at INTEGER, record_json TEXT, source_blind_id TEXT
  );
  CREATE TABLE IF NOT EXISTS fdh_messages (
    id TEXT PRIMARY KEY, ticket_id TEXT NOT NULL, sender_type TEXT, sender_blind_id TEXT, sender_alias TEXT,
    is_internal INTEGER, is_whisper INTEGER, content TEXT, created_at INTEGER, record_json TEXT
  );
  CREATE TABLE IF NOT EXISTS fdh_attachments (
    id TEXT PRIMARY KEY, ticket_id TEXT NOT NULL, message_id TEXT NOT NULL, file_name TEXT, mime_type TEXT,
    file_size INTEGER NOT NULL DEFAULT 0, created_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS fdh_attachment_parts (
    attachment_id TEXT NOT NULL, part_index INTEGER NOT NULL, content BLOB NOT NULL, PRIMARY KEY (attachment_id, part_index)
  );
  CREATE INDEX IF NOT EXISTS idx_fdh_tickets_updated ON fdh_tickets(updated_at);
  CREATE INDEX IF NOT EXISTS idx_fdh_messages_ticket ON fdh_messages(ticket_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_fdh_attachments_message ON fdh_attachments(message_id);
`;

/** Columns that are readable only with the vault key of this phone. */
const ENCRYPTED: Record<string, string[]> = {
  fdh_batches: ['enterprise_name', 'person_alias'],
  fdh_sources: [],
  fdh_tickets: ['title', 'creator_alias', 'assigned_admin_alias', 'record_json'],
  fdh_messages: ['sender_alias', 'content', 'record_json'],
  fdh_attachments: ['file_name'],
  fdh_attachment_parts: ['content'],
};

const FILE = /^(fdh_[a-z0-9_]+)\.db$/;
const harvestDir = () => `${ReactNativeBlobUtil.fs.dirs.DocumentDir}/vaults/harvest`;
const exportDir = () => `${ReactNativeBlobUtil.fs.dirs.CacheDir}/harvest_export`;

const seal = (v: unknown): string | null =>
  v === null || v === undefined || v === '' ? null : vaultKeyManager.encryptTextSync(String(v), 'whitedesk-desk');
const unseal = (v: unknown): string => (v ? vaultKeyManager.decryptTextSync(String(v), 'whitedesk-desk') || '' : '');

async function ensureDir(path: string): Promise<void> {
  if (!(await ReactNativeBlobUtil.fs.isDir(path))) await ReactNativeBlobUtil.fs.mkdir(path);
}

/** Opened attachments and exported copies are plain files: the previous ones are deleted before a new one. */
async function freshExportDir(): Promise<string> {
  if (await ReactNativeBlobUtil.fs.isDir(exportDir())) await ReactNativeBlobUtil.fs.unlink(exportDir());
  await ensureDir(exportDir());
  return exportDir();
}

export class HarvestDb {
  private static readonly opened = new Map<string, HarvestDb>();

  private constructor(
    readonly jobId: string,
    private readonly db: SQLite.SQLiteDatabase
  ) {}

  static async open(jobId: string): Promise<HarvestDb> {
    if (!FILE.test(`${jobId}.db`)) throw new Error('ERR_HARVEST_NAME');
    if (!HarvestDb.opened.has(jobId)) {
      await vaultKeyManager.ensureInitialized();
      await ensureDir(harvestDir());
    }
    let harvest = HarvestDb.opened.get(jobId);
    if (!harvest) {
      const db = SQLite.openDatabaseSync(`${jobId}.db`, undefined, harvestDir());
      db.execSync(SCHEMA);
      harvest = new HarvestDb(jobId, db);
      HarvestDb.opened.set(jobId, harvest);
    }
    return harvest;
  }

  /** Newest first. */
  static async listJobIds(): Promise<string[]> {
    if (!(await ReactNativeBlobUtil.fs.isDir(harvestDir()))) return [];
    const names = (await ReactNativeBlobUtil.fs.ls(harvestDir())) as string[];
    return names
      .map((n) => FILE.exec(n)?.[1])
      .filter((x): x is string => Boolean(x))
      .sort()
      .reverse();
  }

  begin(scope: HarvestScope, personAlias: string | null, expiresAt: number): void {
    this.db.runSync(
      `INSERT OR REPLACE INTO fdh_batches
         (batch_id, harvested_at, finished_at, expires_at, enterprise_blind_id, enterprise_name, target_roles, unit_id, app_id, person_alias)
       VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)`,
      [
        this.jobId,
        Date.now(),
        expiresAt,
        scope.enterpriseId,
        seal(scope.enterpriseName),
        scope.roles.join(','),
        scope.unitId,
        scope.appId,
        seal(personAlias),
      ]
    );
  }

  finish(): void {
    this.db.runSync('UPDATE fdh_batches SET finished_at = ? WHERE batch_id = ? AND finished_at IS NULL', [Date.now(), this.jobId]);
  }

  /** Phones may still deliver. */
  isOpen(): boolean {
    const row = this.db.getFirstSync<{ finished_at: number | null; expires_at: number }>(
      'SELECT finished_at, expires_at FROM fdh_batches LIMIT 1'
    );
    return Boolean(row && !row.finished_at && row.expires_at > Date.now());
  }

  /**
   * Stores the records of one part in one transaction. The same ticket can come from several phones:
   * the newest state of the ticket wins, messages and files are kept once. Storing a part twice changes nothing.
   */
  store(records: DecodedRecord[], source: string): void {
    this.db.withTransactionSync(() => {
      for (const { record, body } of records) {
        if (record.k === 'ticket') this.storeTicket(record.data, source);
        else if (record.k === 'message') this.storeMessage(record.data);
        else if (record.k === 'file') this.storeFile(record, body);
      }
    });
  }

  private storeTicket(t: any, source: string): void {
    this.db.runSync(
      `INSERT INTO fdh_tickets VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         enterprise_blind_id = excluded.enterprise_blind_id, unit_id = excluded.unit_id, app_id = excluded.app_id,
         title = excluded.title, status = excluded.status, category = excluded.category,
         creator_alias = COALESCE(excluded.creator_alias, fdh_tickets.creator_alias),
         assigned_admin_blind_id = excluded.assigned_admin_blind_id,
         assigned_admin_alias = COALESCE(excluded.assigned_admin_alias, fdh_tickets.assigned_admin_alias),
         updated_at = excluded.updated_at, record_json = excluded.record_json, source_blind_id = excluded.source_blind_id
       WHERE excluded.updated_at > fdh_tickets.updated_at`,
      [
        String(t.id),
        t.enterprise_blind_id || null,
        t.unit_id || null,
        t.app_id || null,
        seal(t.subject),
        t.status || 'open',
        t.category || null,
        t.is_discussion ? 1 : 0,
        t.user_blind_id || t.user_white_id || null,
        seal(t.user_alias || t.user_name),
        t.assigned_admin_blind_id || null,
        seal(t.assigned_admin_alias || t.assigned_admin_name),
        Number(t.created_at) || 0,
        Number(t.updated_at) || Number(t.created_at) || 0,
        seal(JSON.stringify(t)),
        source,
      ]
    );
  }

  private storeMessage(m: any): void {
    this.db.runSync('INSERT OR IGNORE INTO fdh_messages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [
      String(m.id),
      String(m.ticket_id),
      m.is_admin ? 'admin' : 'user',
      m.sender_blind_id || m.sender_white_id || null,
      seal(m.sender_alias),
      m.is_internal || m.visibility_level === 'internal' ? 1 : 0,
      m.is_whisper || m.visibility_level === 'whisper' ? 1 : 0,
      seal(m.message),
      Number(m.created_at) || 0,
      seal(JSON.stringify(m)),
    ]);
  }

  private storeFile(f: Extract<HarvestRecord, { k: 'file' }>, body: Uint8Array): void {
    // Another phone may know only the name of a file: the size and the bytes of the real copy stay
    this.db.runSync(
      `INSERT INTO fdh_attachments VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET file_size = MAX(fdh_attachments.file_size, excluded.file_size)`,
      [f.id, f.ticketId, f.messageId, seal(f.name), f.mime || null, f.size, Number(f.at) || 0]
    );
    if (body.length === 0) return;
    this.db.runSync('INSERT OR IGNORE INTO fdh_attachment_parts VALUES (?, ?, ?)', [
      f.id,
      f.index,
      vaultKeyManager.encryptDeskBytesSync(body),
    ]);
  }

  markSource(blindId: string, role: HarvestRole, c: HarvestCounts): void {
    this.db.runSync('INSERT OR REPLACE INTO fdh_sources VALUES (?, ?, ?, ?, ?, ?)', [
      blindId,
      role,
      c.tickets,
      c.messages,
      c.attachments,
      Date.now(),
    ]);
  }

  totals(): HarvestCounts {
    const row = this.db.getFirstSync<HarvestCounts>(
      `SELECT (SELECT COUNT(*) FROM fdh_tickets) AS tickets, (SELECT COUNT(*) FROM fdh_messages) AS messages,
              (SELECT COUNT(*) FROM fdh_attachments) AS attachments,
              (SELECT COALESCE(SUM(file_size), 0) FROM fdh_attachments) AS bytes`
    );
    return {
      tickets: row?.tickets || 0,
      messages: row?.messages || 0,
      attachments: row?.attachments || 0,
      bytes: row?.bytes || 0,
    };
  }

  summary(): HarvestSummary | null {
    const b = this.db.getFirstSync<any>('SELECT * FROM fdh_batches LIMIT 1');
    if (!b) return null;
    return {
      jobId: this.jobId,
      harvestedAt: b.harvested_at,
      enterpriseName: unseal(b.enterprise_name),
      finishedAt: b.finished_at || null,
      personAlias: unseal(b.person_alias) || null,
      totals: this.totals(),
    };
  }

  readTickets(): any[] {
    return this.db.getAllSync<any>('SELECT * FROM fdh_tickets ORDER BY updated_at DESC').map((t) => ({
      ...t,
      title: unseal(t.title),
      creator_alias: unseal(t.creator_alias),
      assigned_admin_alias: unseal(t.assigned_admin_alias),
      record_json: undefined,
    }));
  }

  readMessages(): any[] {
    return this.db.getAllSync<any>('SELECT * FROM fdh_messages ORDER BY ticket_id, created_at').map((m) => ({
      ...m,
      sender_alias: unseal(m.sender_alias),
      content: unseal(m.content),
      record_json: undefined,
    }));
  }

  readAttachments(): { id: string; ticket_id: string; message_id: string; file_name: string; mime_type: string | null; file_size: number }[] {
    return this.db
      .getAllSync<any>('SELECT * FROM fdh_attachments ORDER BY created_at, id')
      .map((a) => ({ ...a, file_name: unseal(a.file_name) }));
  }

  /** Writes one attachment as a plain file for opening it; returns null when no phone had a copy. */
  async writeAttachment(attachmentId: string, toBase64: (b: Uint8Array) => string): Promise<string | null> {
    const row = this.db.getFirstSync<any>('SELECT file_name FROM fdh_attachments WHERE id = ?', [attachmentId]);
    const parts = this.db.getAllSync<{ part_index: number }>(
      'SELECT part_index FROM fdh_attachment_parts WHERE attachment_id = ? ORDER BY part_index',
      [attachmentId]
    );
    if (!row || parts.length === 0) return null;
    const name = unseal(row.file_name).replace(/[^\p{L}\p{N}._ -]/gu, '_').replace(/^\.+/, '') || 'file.bin';
    const path = `${await freshExportDir()}/${name}`;
    for (let i = 0; i < parts.length; i++) {
      const part = this.db.getFirstSync<{ content: Uint8Array }>(
        'SELECT content FROM fdh_attachment_parts WHERE attachment_id = ? AND part_index = ?',
        [attachmentId, parts[i].part_index]
      );
      const b64 = toBase64(vaultKeyManager.decryptDeskBytesSync(new Uint8Array(part!.content)));
      if (i === 0) await ReactNativeBlobUtil.fs.writeFile(path, b64, 'base64');
      else await ReactNativeBlobUtil.fs.appendFile(path, b64, 'base64');
    }
    return path;
  }

  /** Writes a readable SQLite file and returns its path. */
  async exportCopy(): Promise<string> {
    const stamp = new Date(this.summary()?.harvestedAt || Date.now()).toISOString().slice(0, 16);
    const name = `WhiteDesk_${stamp.replace(/[-:]/g, '').replace('T', '_')}.sqlite`;
    const dir = await freshExportDir();
    const copy = SQLite.openDatabaseSync(name, undefined, dir);
    try {
      copy.execSync(SCHEMA);
      for (const [table, encrypted] of Object.entries(ENCRYPTED)) {
        const cols = copy.getAllSync<{ name: string }>(`PRAGMA table_info(${table})`).map((c) => c.name);
        const insert = `INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`;
        // Row by row: the files together can be larger than the memory of the phone
        for (const { rid } of this.db.getAllSync<{ rid: number }>(`SELECT rowid AS rid FROM ${table}`)) {
          const row = this.db.getFirstSync<any>(`SELECT * FROM ${table} WHERE rowid = ?`, [rid]);
          copy.runSync(
            insert,
            cols.map((c) => {
              if (!encrypted.includes(c) || row[c] === null) return row[c];
              return table === 'fdh_attachment_parts' ? vaultKeyManager.decryptDeskBytesSync(new Uint8Array(row[c])) : unseal(row[c]);
            })
          );
        }
        await new Promise((r) => setTimeout(r, 0));
      }
    } finally {
      copy.closeSync();
    }
    return `${dir}/${name}`;
  }
}
