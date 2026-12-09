/**
 * WhiteDesk Sovereign Unified Edge Gateway (https://api.whitedesk.one)
 * Powered 100% by Cloudflare Workers, Durable Objects, D1 SQLite & R2 Object Storage
 *
 * Characteristics:
 * - Single Edge Origin: All REST, WebSocket, Push, Buharlaşma Havuzu, D1 Sovereign DB & Calls under one roof.
 * - Zero External DB Dependency: Neon PostgreSQL & separate admin_roster table completely decommissioned.
 * - Unified `whitedesk_admins` table handles both RBAC identity and fair load-balancing (counter, open_tickets, snooze_until, date_time).
 */

import { sendFcmPushNotification } from './fcm';
import {
  authenticateSignedRequest,
  canCallerAccessTenant,
  canCallerManageTenant,
  isWd1TextEnvelope,
  purgeExpiredCodesAndPreregs,
  WDRUN_DEFAULT_CODE_WRAP_PUBKEY,
} from './securityAuth';
import { handleAuthorityAndStationRoutes } from './authorityApi';

const WORKER_LOCALES: Record<string, Record<string, Record<string, string>>> = {
  tr: {
    push_notifications: {
      default_support_title: 'WhiteDesk Destek',
      default_operator_alias: 'Operatör',
      default_field_officer: 'Saha Görevlisi',
      default_corp_radio: 'Kurumsal Telsiz',
      default_field_radio: 'Kurumsal Saha Telsizi',
      default_user_alias: 'Kullanıcı',
      default_admin_alias: 'Yönetici',
      remote_desktop_title_with_alias: 'Uzak Masaüstü İsteği: {alias}',
      remote_desktop_title: 'Uzak Masaüstü İsteği',
      remote_desktop_body: '{alias} cihaz ekranınıza bağlanmak için onayınızı bekliyor.',
      ptt_title_with_alias: 'Bas-Konuş İsteği: {alias}',
      ptt_title: 'Gelen Bas-Konuş Çağrısı',
      ptt_body: '{alias} bas-konuş çağrısı başlattı.',
      ptt_body_connect: '{alias} bas-konuş telsiz bağlantısı kurmak istiyor.',
      voice_call_title_with_alias: 'Gelen Çağrı: {alias}',
      voice_call_title: 'Gelen Sesli Görüşme',
      voice_call_body: '{alias} arıyor...',
      voice_call_body_you: '{alias} sizi arıyor...',
      org_radio_title: 'Telsiz Anonsu: {groupName}',
      org_radio_body: '{alias} canlı telsiz yayını başlattı. Dinlemek için dokunun.',
      new_support_message_body: 'Yeni destek mesajınız var.',
      claim_root_granted: 'TheWhite Kök Erişimi Verildi',
      claim_admin_restored: 'Yönetici oturumu geri yüklendi',
      claim_user_restored: 'Kiracı için kullanıcı oturumu geri yüklendi',
      claim_code_not_recognized: 'Kod tanınmadı. Lütfen yöneticinizden geçerli bir hash isteyin.',
    },
    helpdesk: {
      admin_role_short: 'Admin',
    },
  },
  en: {
    push_notifications: {
      default_support_title: 'WhiteDesk Support',
      default_operator_alias: 'Operator',
      default_field_officer: 'Field Officer',
      default_corp_radio: 'Corporate Radio',
      default_field_radio: 'Corporate Field Radio',
      default_user_alias: 'User',
      default_admin_alias: 'Admin',
      remote_desktop_title_with_alias: 'Remote Desktop Request: {alias}',
      remote_desktop_title: 'Remote Desktop Request',
      remote_desktop_body: '{alias} is waiting for your approval to connect to your screen.',
      ptt_title_with_alias: 'Push-to-Talk Request: {alias}',
      ptt_title: 'Incoming Push-to-Talk Call',
      ptt_body: '{alias} started a push-to-talk call.',
      ptt_body_connect: '{alias} wants to establish a push-to-talk radio connection.',
      voice_call_title_with_alias: 'Incoming Call: {alias}',
      voice_call_title: 'Incoming Voice Call',
      voice_call_body: '{alias} is calling...',
      voice_call_body_you: '{alias} is calling you...',
      org_radio_title: 'Radio Broadcast: {groupName}',
      org_radio_body: '{alias} started a live radio broadcast. Tap to listen.',
      new_support_message_body: 'You have a new support message.',
      claim_root_granted: 'TheWhite Root Access Granted',
      claim_admin_restored: 'Admin session restored',
      claim_user_restored: 'User session restored for tenant',
      claim_code_not_recognized: 'Code not recognized. Please ask your administrator for a valid hash.',
    },
    helpdesk: {
      admin_role_short: 'Admin',
    },
  },
};

function workerI18n(key: string, params?: Record<string, string | number>, lang: string = 'tr'): string {
  const normalizedLang = lang && WORKER_LOCALES[lang] ? lang : 'tr';
  const [section, subKey] = key.split('.');
  const template =
    WORKER_LOCALES[normalizedLang]?.[section]?.[subKey] ??
    WORKER_LOCALES.tr?.[section]?.[subKey] ??
    key;
  if (!params) return template;
  return Object.entries(params).reduce(
    (acc, [k, v]) => acc.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v ?? '')),
    template
  );
}

export interface Env {
  AUTH_RELAY: DurableObjectNamespace;
  DB?: D1Database;
  BUCKET?: R2Bucket;
  FOUNDER_CLAIM_HASH?: string;
  CLOUDFLARE_CALLS_APP_ID?: string;
  CLOUDFLARE_CALLS_APP_SECRET?: string;
  FIREBASE_SERVICE_ACCOUNT?: string;
  CLOUDFLARE_CALLS_TURN_KEY_ID?: string;
  CLOUDFLARE_CALLS_TURN_KEY_SECRET?: string;
  METERED_APP_NAME?: string;
  METERED_API_KEY?: string;
  WDRUN_ADMIN_SECRET?: string;
  WDRUN_CODE_PUBKEY?: string;
}

export type AuthActionType = 'PROMOTE' | 'REVOKE';

export interface AuthActionPayload {
  action: AuthActionType;
  targetWhiteId: string;
  targetRole?: 'admin' | 'global_admin' | 'none';
  tenantBlindId: string;
  enterpriseName?: string;
  initiatorWhiteId: string;
  initiatorRole: 'founder' | 'global_admin' | 'admin';
  signature?: string;
  timestamp: number;
}

export interface ClientSessionInfo {
  whiteId: string;
  role: string;
  tenantBlindId: string;
  connectedAt: number;
}

/**
 * Transient Message Model for D1 Relay Havuzu
 */
export interface TransientMessageRecord {
  id: string;
  ticket_id: string;
  ticket_type?: 'ticket' | 'discussion';
  thread_id?: string | null;
  recipient_blind_id: string;
  sender_blind_id: string;
  encrypted_payload: string;
  key_envelopes?: string | null;
  pending_admins?: string | null;
  attachment_r2_key?: string | null;
  created_at: number;
  expires_at: number;
}

/**
 * Durable Object: WhiteDeskAuthDO
 * Manages tenant-specific or global ephemeral signaling and real-time revocations.
 */
export class WhiteDeskAuthDO {
  private state: DurableObjectState;
  private sessions = new Map<WebSocket, ClientSessionInfo>();
  private pendingActions = new Map<string, Array<{ payload: AuthActionPayload; expiry: number }>>();

  constructor(state: DurableObjectState, env: Env) {
    this.state = state;
    setInterval(() => this.purgeExpiredActions(), 60_000);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    // 1. WebSocket Upgrade for Client Listening
    if (request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
      const whiteId = (url.searchParams.get('whiteId') || '').trim().toLowerCase();
      const tenantBlindId = (url.searchParams.get('tenant') || 'default').trim();
      const role = (url.searchParams.get('role') || 'user').trim();

      if (!whiteId) {
        return new Response('Missing whiteId parameter', { status: 400 });
      }

      const pair = new WebSocketPair();
      const [client, server] = [pair[0], pair[1]];

      if (typeof (this.state as any).acceptWebSocket === 'function') {
        (this.state as any).acceptWebSocket(server, [whiteId]);
      } else {
        server.accept();
      }

      const sessionInfo: ClientSessionInfo = {
        whiteId,
        role,
        tenantBlindId,
        connectedAt: Date.now(),
      };
      this.sessions.set(server, sessionInfo);

      server.addEventListener('message', (event) => {
        try {
          const data = JSON.parse(event.data as string);
          if (data?.type === 'PING') {
            server.send(JSON.stringify({ type: 'PONG', timestamp: Date.now() }));
          }
        } catch {}
      });

      server.addEventListener('close', () => {
        this.sessions.delete(server);
      });

      server.addEventListener('error', () => {
        this.sessions.delete(server);
      });

      this.flushPendingForClient(server, whiteId);
      return new Response(null, { status: 101, webSocket: client });
    }

    // 2. Dispatch Action (PROMOTE / REVOKE)
    if (request.method === 'POST' && url.pathname === '/dispatch-action') {
      try {
        const payload = (await request.json()) as AuthActionPayload;
        if (!payload || !payload.action || !payload.targetWhiteId) {
          return new Response(JSON.stringify({ error: 'Invalid payload' }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' },
          });
        }

        const targetId = payload.targetWhiteId.trim().toLowerCase();
        let deliveredOnline = false;

        for (const [ws, info] of this.sessions.entries()) {
          if (info.whiteId === targetId) {
            try {
              ws.send(JSON.stringify({ type: 'AUTH_ACTION', payload }));
              deliveredOnline = true;
            } catch {
              this.sessions.delete(ws);
            }
          }
        }

        if (!deliveredOnline) {
          const list = this.pendingActions.get(targetId) || [];
          list.push({ payload, expiry: Date.now() + 24 * 3600 * 1000 });
          this.pendingActions.set(targetId, list);
        }

        return new Response(
          JSON.stringify({ success: true, deliveredOnline, queuedInMemory: !deliveredOnline }),
          { headers: { 'Content-Type': 'application/json' } }
        );
      } catch (err: any) {
        return new Response(JSON.stringify({ error: err.message }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        });
      }
    }

    // 3. Status Check
    if (url.pathname === '/status') {
      const whiteId = (url.searchParams.get('whiteId') || '').trim().toLowerCase();
      let isOnline = false;
      for (const [, info] of this.sessions.entries()) {
        if (info.whiteId === whiteId) {
          isOnline = true;
          break;
        }
      }
      const pendingCount = this.pendingActions.get(whiteId)?.length || 0;

      return new Response(
        JSON.stringify({
          whiteId,
          isOnline,
          pendingActionsCount: pendingCount,
          activeTotalConnections: this.sessions.size,
        }),
        { headers: { 'Content-Type': 'application/json' } }
      );
    }

    return new Response('Not Found', { status: 404 });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    try {
      const str = typeof message === 'string' ? message : new TextDecoder().decode(message);
      const data = JSON.parse(str);
      if (data?.type === 'PING') {
        ws.send(JSON.stringify({ type: 'PONG', timestamp: Date.now() }));
      }
    } catch {}
  }

  async webSocketClose(ws: WebSocket) {
    this.sessions.delete(ws);
  }

  private flushPendingForClient(ws: WebSocket, whiteId: string) {
    const list = this.pendingActions.get(whiteId);
    if (!list || list.length === 0) return;

    for (const item of list) {
      if (item.expiry > Date.now()) {
        try {
          ws.send(JSON.stringify({ type: 'AUTH_ACTION', payload: item.payload }));
        } catch {
          return;
        }
      }
    }
    this.pendingActions.delete(whiteId);
  }

  private purgeExpiredActions() {
    const now = Date.now();
    for (const [id, list] of this.pendingActions.entries()) {
      const valid = list.filter((i) => i.expiry > now);
      if (valid.length === 0) {
        this.pendingActions.delete(id);
      } else {
        this.pendingActions.set(id, valid);
      }
    }
  }
}

/**
 * Ensures D1 core tables exist (Automatic Self-Healing Schema)
 */
let schemaVerifiedInIsolate = false;
async function ensureD1Schema(db: D1Database): Promise<void> {
  if (schemaVerifiedInIsolate) return;
  try {
    await db.prepare(`
      CREATE TABLE IF NOT EXISTS transient_messages (
        id TEXT PRIMARY KEY,
        ticket_id TEXT NOT NULL,
        ticket_type TEXT DEFAULT 'ticket',
        thread_id TEXT,
        recipient_blind_id TEXT NOT NULL,
        sender_blind_id TEXT NOT NULL,
        encrypted_payload TEXT NOT NULL,
        key_envelopes TEXT,
        pending_admins TEXT,
        attachment_r2_key TEXT,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      )
    `).run();

    // Kolon ekleme geçişi (var olan tablolara eklemek için güvenli ALTER TABLE)
    try { await db.prepare(`ALTER TABLE transient_messages ADD COLUMN ticket_type TEXT DEFAULT 'ticket'`).run(); } catch {}
    try { await db.prepare(`ALTER TABLE transient_messages ADD COLUMN thread_id TEXT`).run(); } catch {}
    try { await db.prepare(`ALTER TABLE transient_messages ADD COLUMN enterprise_blind_id TEXT`).run(); } catch {}
    try { await db.prepare(`ALTER TABLE transient_messages ADD COLUMN org_id TEXT`).run(); } catch {}
    try { await db.prepare(`ALTER TABLE transient_messages ADD COLUMN app_id TEXT`).run(); } catch {}
    try { await db.prepare(`ALTER TABLE transient_messages ADD COLUMN category TEXT`).run(); } catch {}
    try { await db.prepare(`ALTER TABLE transient_messages ADD COLUMN is_unassigned INTEGER DEFAULT 0`).run(); } catch {}
    try { await db.prepare(`ALTER TABLE transient_messages ADD COLUMN needs_reencrypt_for TEXT`).run(); } catch {}
    try { await db.prepare(`ALTER TABLE transient_messages ADD COLUMN sender_pub_key TEXT`).run(); } catch {}
    try { await db.prepare(`ALTER TABLE transient_messages ADD COLUMN key_envelopes TEXT`).run(); } catch {}
    try { await db.prepare(`ALTER TABLE transient_messages ADD COLUMN pending_admins TEXT`).run(); } catch {}

    try {
      await db.prepare(`
        CREATE TABLE IF NOT EXISTS whitedesk_public_keys (
          blind_id TEXT PRIMARY KEY,
          pub_key TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        )
      `).run();
      await db.prepare(`
        CREATE TABLE IF NOT EXISTS whitedesk_request_nonces (
          nonce TEXT PRIMARY KEY,
          blind_id TEXT NOT NULL,
          created_at INTEGER NOT NULL
        )
      `).run();
      await db.prepare(`CREATE INDEX IF NOT EXISTS idx_whitedesk_nonces_created ON whitedesk_request_nonces(created_at)`).run();
      await db.prepare(`
        CREATE TABLE IF NOT EXISTS whitedesk_admin_preregistrations (
          pre_reg_id TEXT PRIMARY KEY,
          enterprise_blind_id TEXT NOT NULL,
          alias TEXT NOT NULL,
          org_id TEXT DEFAULT 'default',
          app_id TEXT DEFAULT 'all',
          categories TEXT DEFAULT '["all"]',
          expires_at INTEGER NOT NULL,
          created_by TEXT,
          created_at INTEGER NOT NULL
        )
      `).run();
      try { await db.prepare(`ALTER TABLE whitedesk_admins ADD COLUMN authority_sig TEXT`).run(); } catch {}
      try { await db.prepare(`ALTER TABLE whitedesk_admins ADD COLUMN signed_by_blind_id TEXT`).run(); } catch {}
      try { await db.prepare(`ALTER TABLE whitedesk_admins ADD COLUMN signed_by_pub_key TEXT`).run(); } catch {}
      try { await db.prepare(`ALTER TABLE whitedesk_admins ADD COLUMN signed_at INTEGER`).run(); } catch {}
      try { await db.prepare(`ALTER TABLE whitedesk_user_bindings ADD COLUMN pub_key TEXT`).run(); } catch {}
      try { await db.prepare(`ALTER TABLE whitedesk_approvals ADD COLUMN candidate_pub_key TEXT`).run(); } catch {}
      try { await db.prepare(`ALTER TABLE whitedesk_recovery_hashes ADD COLUMN code_prefix TEXT`).run(); } catch {}
      try { await db.prepare(`ALTER TABLE whitedesk_recovery_hashes ADD COLUMN invited_alias TEXT`).run(); } catch {}
      try { await db.prepare(`ALTER TABLE whitedesk_recovery_hashes ADD COLUMN pre_reg_id TEXT`).run(); } catch {}
      try { await db.prepare(`ALTER TABLE whitedesk_recovery_hashes ADD COLUMN wdrun_sealed_code TEXT`).run(); } catch {}
      try { await db.prepare(`ALTER TABLE whitedesk_recovery_hashes ADD COLUMN target_blind_id TEXT`).run(); } catch {}
      try { await db.prepare(`ALTER TABLE whitedesk_recovery_hashes ADD COLUMN claim_tx_id TEXT`).run(); } catch {}
      try { await db.prepare(`ALTER TABLE whitedesk_recovery_hashes ADD COLUMN created_by_blind_id TEXT`).run(); } catch {}
      try { await db.prepare(`ALTER TABLE ephemeral_signals ADD COLUMN caller_blind_id TEXT`).run(); } catch {}
      try { await db.prepare(`ALTER TABLE ephemeral_signals ADD COLUMN callee_blind_id TEXT`).run(); } catch {}
    } catch {}

    await db.prepare(`
      CREATE TABLE IF NOT EXISTS ephemeral_signals (
        room_name TEXT PRIMARY KEY,
        offer_sdp TEXT,
        answer_sdp TEXT,
        signal_type TEXT,
        target_mode TEXT,
        caller_candidates TEXT DEFAULT '[]',
        callee_candidates TEXT DEFAULT '[]',
        updated_at INTEGER NOT NULL
      )
    `).run();

    // Auto-clean decommissioned tables and redundant columns on whitedesk_enterprises
    try { await db.prepare(`DROP VIEW IF EXISTS whitedesk_tenant_licenses`).run(); } catch {}
    try { await db.prepare(`DROP TABLE IF EXISTS whitedesk_tenant_licenses`).run(); } catch {}
    try { await db.prepare(`DROP TABLE IF EXISTS whitedesk_config`).run(); } catch {}
    try { await db.prepare(`DROP TABLE IF EXISTS whitedesk_system_config`).run(); } catch {}
    try { await db.prepare(`DROP TABLE IF EXISTS whitedesk_user_preferences`).run(); } catch {}
    try { await db.prepare(`DROP TABLE IF EXISTS whitedesk_user_devices`).run(); } catch {}
    try { await db.prepare(`DROP TABLE IF EXISTS whitedesk_desktop_sessions`).run(); } catch {}
    try { await db.prepare(`DROP TABLE IF EXISTS tenant_configs`).run(); } catch {}
    try { await db.prepare(`DROP TABLE IF EXISTS whitedesk_genesis_vault`).run(); } catch {}
    try { await db.prepare(`DROP TABLE IF EXISTS transient_rtc_signals`).run(); } catch {}
    try { await db.prepare(`ALTER TABLE whitedesk_enterprises DROP COLUMN grace_period_days`).run(); } catch {}
    try { await db.prepare(`ALTER TABLE whitedesk_enterprises DROP COLUMN warning_intervals`).run(); } catch {}
    try { await db.prepare(`ALTER TABLE whitedesk_enterprises DROP COLUMN grace_ends_at`).run(); } catch {}
    try { await db.prepare(`ALTER TABLE whitedesk_enterprises DROP COLUMN license_status`).run(); } catch {}
    try { await db.prepare(`ALTER TABLE whitedesk_enterprises DROP COLUMN trial_start_at`).run(); } catch {}
    try { await db.prepare(`ALTER TABLE whitedesk_enterprises DROP COLUMN trial_end_at`).run(); } catch {}
    try { await db.prepare(`ALTER TABLE whitedesk_enterprises DROP COLUMN license_hash`).run(); } catch {}
    try {
      await db.prepare(`
        CREATE TABLE IF NOT EXISTS whitedesk_license_plans (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          tier_level INTEGER NOT NULL DEFAULT 0,
          monthly_price REAL DEFAULT 0,
          annual_price REAL DEFAULT 0,
          features TEXT DEFAULT '[]',
          grace_period TEXT DEFAULT '3',
          grace_period_warning_interval TEXT DEFAULT '12',
          file_transfer_limit INTEGER NOT NULL DEFAULT 25,
          no_attachment_limit INTEGER NOT NULL DEFAULT 2,
          is_active INTEGER DEFAULT 1,
          created_at TEXT DEFAULT (datetime('now'))
        )
      `).run();
      try { await db.prepare(`ALTER TABLE whitedesk_license_plans ADD COLUMN file_transfer_limit INTEGER NOT NULL DEFAULT 25`).run(); } catch {}
      try { await db.prepare(`ALTER TABLE whitedesk_license_plans ADD COLUMN no_attachment_limit INTEGER NOT NULL DEFAULT 2`).run(); } catch {}
      try { await db.prepare(`UPDATE whitedesk_license_plans SET file_transfer_limit = 25, no_attachment_limit = 2 WHERE id IN ('trial', 'free') AND (file_transfer_limit IS NULL OR file_transfer_limit <= 0)`).run(); } catch {}
      try { await db.prepare(`UPDATE whitedesk_license_plans SET file_transfer_limit = 60, no_attachment_limit = 5 WHERE id = 'core' AND (file_transfer_limit IS NULL OR file_transfer_limit <= 25)`).run(); } catch {}
      try { await db.prepare(`UPDATE whitedesk_license_plans SET file_transfer_limit = 120, no_attachment_limit = 10 WHERE id = 'live' AND (file_transfer_limit IS NULL OR file_transfer_limit <= 25)`).run(); } catch {}
    } catch {}

    try {
      await db.prepare(`
        CREATE TABLE IF NOT EXISTS whitedesk_system_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          module TEXT NOT NULL,
          event_code TEXT NOT NULL,
          severity TEXT DEFAULT 'info',
          platform TEXT DEFAULT 'worker',
          actor_blind_id TEXT,
          actor_role TEXT,
          description TEXT,
          meta_json TEXT,
          created_at INTEGER NOT NULL
        )
      `).run();
      try { await db.prepare(`CREATE INDEX IF NOT EXISTS idx_whitedesk_syslogs_created ON whitedesk_system_logs(created_at DESC)`).run(); } catch {}
      try { await db.prepare(`CREATE INDEX IF NOT EXISTS idx_whitedesk_syslogs_module ON whitedesk_system_logs(module, created_at DESC)`).run(); } catch {}
    } catch {}

    schemaVerifiedInIsolate = true;
  } catch {}
}

const MAX_R2_CHUNK_BYTES = 25_165_824; // 24 MB exact
const DEFAULT_LIMIT_MB = 25;
const DEFAULT_MAX_ATTACHMENTS = 2;

const _sysLogRateBucket = new Map<string, { count: number; resetAt: number }>();

const FORBIDDEN_LOG_META_KEYS = new Set([
  'filename',
  'file_name',
  'subject',
  'body',
  'message',
  'mnemonic',
  'privatekey',
  'private_key',
  'secret',
  'token',
]);

function sanitizeSystemLogMeta(value: any, depth: number = 0): any {
  if (depth > 6 || value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeSystemLogMeta(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value)) {
      const normKey = k.toLowerCase();
      if (FORBIDDEN_LOG_META_KEYS.has(normKey)) continue;
      out[k] = sanitizeSystemLogMeta(v, depth + 1);
    }
    return out;
  }
  return value;
}

const ALLOWED_LOG_MODULES = new Set([
  'whitedesk.ticket',
  'whitedesk.discussion',
  'whitedesk.attachment',
  'license',
  'admin',
  'system',
  'vault',
  'sync',
  'auth',
]);

/**
 * Constant-time HMAC-SHA256 comparison for X-Admin-Secret (fail-closed, zero hardcoded default).
 */
async function isAdminSecretAuthorized(request: Request, env: Env): Promise<boolean> {
  const configuredSecret = (env.WDRUN_ADMIN_SECRET || '').trim();
  if (!configuredSecret) return false;
  const provided = (request.headers.get('X-Admin-Secret') || request.headers.get('x-admin-secret') || '').trim();
  if (!provided) return false;

  try {
    const enc = new TextEncoder();
    const hmacKey = await crypto.subtle.importKey(
      'raw',
      enc.encode('WhiteDesk_Admin_Secret_Compare_Key_2026'),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const [sigA, sigB] = await Promise.all([
      crypto.subtle.sign('HMAC', hmacKey, enc.encode(configuredSecret)),
      crypto.subtle.sign('HMAC', hmacKey, enc.encode(provided)),
    ]);
    const bytesA = new Uint8Array(sigA);
    const bytesB = new Uint8Array(sigB);
    if (bytesA.length !== bytesB.length) return false;
    let diff = 0;
    for (let i = 0; i < bytesA.length; i++) {
      diff |= bytesA[i] ^ bytesB[i];
    }
    return diff === 0;
  } catch {
    return false;
  }
}

function defaultLimitsForPlan(planId: string): { file_transfer_limit: number; no_attachment_limit: number } {
  const p = (planId || 'trial').toLowerCase();
  if (p === 'live') return { file_transfer_limit: 120, no_attachment_limit: 10 };
  if (p === 'core') return { file_transfer_limit: 60, no_attachment_limit: 5 };
  return { file_transfer_limit: DEFAULT_LIMIT_MB, no_attachment_limit: DEFAULT_MAX_ATTACHMENTS };
}

async function resolveTenantAttachmentLimits(
  db: D1Database | undefined,
  tenantBlindId?: string | null
): Promise<{ planId: string; file_transfer_limit: number; no_attachment_limit: number; maxBytes: number }> {
  const fallback = {
    planId: 'trial',
    file_transfer_limit: DEFAULT_LIMIT_MB,
    no_attachment_limit: DEFAULT_MAX_ATTACHMENTS,
    maxBytes: DEFAULT_LIMIT_MB * 1024 * 1024,
  };
  if (!db) return fallback;
  const cleanId = (tenantBlindId || '').trim();
  if (!cleanId || cleanId === 'default' || cleanId === 'all') return fallback;
  try {
    const row = await db.prepare(`
      SELECT COALESCE(e.plan_id, 'trial') AS plan_id,
             p.file_transfer_limit,
             p.no_attachment_limit
      FROM whitedesk_enterprises e
      LEFT JOIN whitedesk_license_plans p ON COALESCE(e.plan_id, 'trial') = p.id
      WHERE e.enterprise_blind_id = ?
      LIMIT 1
    `).bind(cleanId).first<{
      plan_id?: string | null;
      file_transfer_limit?: number | null;
      no_attachment_limit?: number | null;
    }>();
    if (!row) return fallback;
    const planId = String(row.plan_id || 'trial').toLowerCase();
    const defaults = defaultLimitsForPlan(planId);
    const limitMb = Number(row.file_transfer_limit || 0) > 0 ? Number(row.file_transfer_limit) : defaults.file_transfer_limit;
    const maxCount = Number(row.no_attachment_limit || 0) > 0 ? Number(row.no_attachment_limit) : defaults.no_attachment_limit;
    return {
      planId,
      file_transfer_limit: limitMb,
      no_attachment_limit: maxCount,
      maxBytes: limitMb * 1024 * 1024,
    };
  } catch {
    return fallback;
  }
}

async function insertSystemLog(
  db: D1Database | undefined,
  entry: {
    module: string;
    event_code: string;
    severity?: 'info' | 'warn' | 'error';
    platform?: 'desktop' | 'mobile' | 'web' | 'worker';
    actor_blind_id?: string | null;
    actor_role?: string | null;
    description?: string | null;
    meta?: Record<string, any> | null;
  },
  enforceGlobalD1RateLimit: boolean = false
): Promise<{ saved: boolean; rateLimited?: boolean }> {
  if (!db) return { saved: false };
  const now = Date.now();
  const actorKey = entry.actor_blind_id ? String(entry.actor_blind_id).slice(0, 80) : 'anon';
  const bucketKey = `${actorKey}:${entry.event_code}`;
  const bucket = _sysLogRateBucket.get(bucketKey);
  if (bucket && now < bucket.resetAt) {
    if (bucket.count >= 30) return { saved: false, rateLimited: true };
    bucket.count += 1;
  } else {
    _sysLogRateBucket.set(bucketKey, { count: 1, resetAt: now + 60_000 });
  }

  // Global cross-isolate D1 rate limit (last 60 seconds: > 30 requests -> HTTP 429)
  if (enforceGlobalD1RateLimit) {
    try {
      const windowStart = now - 60_000;
      const row = await db.prepare(
        `SELECT COUNT(*) AS cnt FROM whitedesk_system_logs WHERE created_at >= ? AND COALESCE(actor_blind_id, 'anon') = ?`
      ).bind(windowStart, actorKey).first<{ cnt: number }>();
      if (Number(row?.cnt || 0) >= 30) {
        return { saved: false, rateLimited: true };
      }
    } catch {}
  }

  const sanitizedMeta = entry.meta ? sanitizeSystemLogMeta(entry.meta) : null;
  try {
    await db.prepare(`
      INSERT INTO whitedesk_system_logs (
        module, event_code, severity, platform, actor_blind_id, actor_role, description, meta_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      String(entry.module || 'system').slice(0, 64),
      String(entry.event_code || 'SYSTEM_EVENT').slice(0, 64),
      entry.severity || 'info',
      entry.platform || 'worker',
      entry.actor_blind_id ? String(entry.actor_blind_id).slice(0, 80) : null,
      entry.actor_role ? String(entry.actor_role).slice(0, 32) : null,
      entry.description ? String(entry.description).slice(0, 500) : null,
      sanitizedMeta ? JSON.stringify(sanitizedMeta).slice(0, 1500) : null,
      now
    ).run();
    return { saved: true };
  } catch {
    return { saved: false };
  }
}

async function writeSystemLog(
  db: D1Database | undefined,
  entry: Parameters<typeof insertSystemLog>[1]
): Promise<boolean> {
  const res = await insertSystemLog(db, entry, false);
  return res.saved;
}

function parseR2KeyList(rawKey?: string | null, extraKeys?: string[] | null): string[] {
  const keys = new Set<string>();
  const addRaw = (val?: string | null) => {
    if (!val) return;
    const trimmed = val.trim();
    if (!trimmed || trimmed === 'null') return;
    if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed);
        const arr = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.chunks) ? parsed.chunks : null);
        if (arr) {
          for (const k of arr) {
            if (typeof k === 'string' && k.trim()) keys.add(k.trim());
          }
          return;
        }
      } catch {}
    }
    keys.add(trimmed);
  };
  addRaw(rawKey);
  if (Array.isArray(extraKeys)) {
    for (const k of extraKeys) addRaw(k);
  }
  return Array.from(keys);
}

/**
 * Known boolean and JSON columns for transparent PostgreSQL <-> D1 row normalization
 */
const BOOLEAN_COLUMNS = new Set([
  'is_active',
  'is_founder_tenant',
  'used',
  'claimed',
  'is_custom_alias',
  'is_recommended',
  'has_remote_desktop',
  'has_audit_logs',
  'is_discussion',
  'is_admin',
]);

const JSON_COLUMNS = new Set([
  'categories',
  'target_categories',
  'custom_fields',
  'catalog',
  'advanced_features_config',
  'features',
  'prefs',
  'value',
]);

function normalizeD1Row(row: Record<string, any>): Record<string, any> {
  if (!row || typeof row !== 'object') return row;
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(row)) {
    if (BOOLEAN_COLUMNS.has(k) && (v === 0 || v === 1)) {
      out[k] = v === 1;
    } else if (JSON_COLUMNS.has(k) && typeof v === 'string') {
      const trimmed = v.trim();
      if ((trimmed.startsWith('[') && trimmed.endsWith(']')) || (trimmed.startsWith('{') && trimmed.endsWith('}'))) {
        try {
          out[k] = JSON.parse(trimmed);
        } catch {
          out[k] = v;
        }
      } else {
        out[k] = v;
      }
    } else {
      out[k] = v;
    }
  }
  return out;
}

/**
 * Translates PostgreSQL-flavored SQL into SQLite/D1 SQL and executes it on `env.DB`
 */
async function executeNormalizedD1Sql(db: D1Database, rawQuery: string): Promise<any[]> {
  const trimmed = (rawQuery || '').trim();
  if (!trimmed) return [];

  // Fast-path for legacy station initialization probe
  if (/to_regclass/i.test(trimmed)) {
    return [{ tbl: 'whitedesk_enterprises' }];
  }

  // Ignore legacy ALTER TABLE DROP/ADD COLUMN IF NOT EXISTS from old Postgres init
  if (/^ALTER\s+TABLE\s+/i.test(trimmed)) {
    return [];
  }

  let sql = trimmed
    // Remove Postgres type casts
    .replace(/::jsonb/gi, '')
    .replace(/::text/gi, '')
    .replace(/::varchar(\(\d+\))?/gi, '')
    .replace(/::bigint/gi, '')
    .replace(/::integer/gi, '')
    .replace(/::boolean/gi, '')
    // Replace ILIKE with LIKE
    .replace(/\bILIKE\b/gi, 'LIKE')
    // Replace NOW() with datetime('now')
    .replace(/\bNOW\s*\(\s*\)/gi, "datetime('now')")
    // Replace TO_TIMESTAMP(sec) with datetime(sec, 'unixepoch')
    .replace(/\bTO_TIMESTAMP\s*\(\s*([^)]+)\s*\)/gi, "datetime($1, 'unixepoch')")
    // Replace EXTRACT(EPOCH FROM created_at)*1000 with created_at
    .replace(/EXTRACT\s*\(\s*EPOCH\s+FROM\s+([a-zA-Z0-9_.]+)\s*\)\s*\*\s*1000/gi, '$1')
    // Replace SERIAL PRIMARY KEY
    .replace(/\bSERIAL\s+PRIMARY\s+KEY\b/gi, 'INTEGER PRIMARY KEY AUTOINCREMENT')
    // Replace CREATE OR REPLACE VIEW
    .replace(/\bCREATE\s+OR\s+REPLACE\s+VIEW\b/gi, 'CREATE VIEW IF NOT EXISTS');

  const isSelectOrReturning = /^\s*(SELECT|PRAGMA|WITH)\b/i.test(sql) || /\bRETURNING\b/i.test(sql);

  if (isSelectOrReturning) {
    const { results } = await db.prepare(sql).all<Record<string, any>>();
    return (results || []).map(normalizeD1Row);
  } else {
    await db.prepare(sql).run();
    return [];
  }
}

/**
 * Compute Sovereign Blind ID using Edge Web Crypto HMAC-SHA256 (100% identical to WhiteDeskCrypto.generateBlindId)
 */
const SYSTEM_SALT = 'WhiteDesk_ZeroKnowledge_Salt_2026_Secure';
async function computeBlindId(id: string): Promise<string> {
  if (!id) return '';
  const trimmed = id.toLowerCase().trim();
  if (trimmed.startsWith('blind_') || trimmed.startsWith('ent_')) return trimmed;
  if (/^[0-9a-f]{60}$/.test(trimmed)) return 'blind_' + trimmed.slice(0, 32);

  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(SYSTEM_SALT),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(trimmed));
  const hex = Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return 'blind_' + hex.slice(0, 32);
}

async function computeLegacyDoubleBlindId(id: string): Promise<string> {
  if (!id) return '';
  const trimmed = id.toLowerCase().trim();
  if (!/^[0-9a-f]{60}$/.test(trimmed)) return '';
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(SYSTEM_SALT),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(trimmed));
  const hex = Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return 'blind_' + hex.slice(0, 32);
}

/**
 * Main Worker Entry Point
 */
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const corsHeaders = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers':
        'Content-Type, Authorization, X-Blind-ID, x-white-id, X-Admin-Secret, X-WD-Blind-Id, X-WD-Public-Key, X-WD-Timestamp, X-WD-Nonce, X-WD-Signature, X-Chunk-Key, X-Tenant-Blind-Id, X-Total-Bytes, X-Attachment-Count, X-Actor-Blind-Id, X-Actor-Role, X-Client-Platform',
    };

    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders });
    }

    const url = new URL(request.url);

    // =========================================================================
    // 0. HEALTH CHECK & PING
    // =========================================================================
    if (url.pathname === '/api/health' || url.pathname === '/health' || url.pathname === '/ping') {
      return new Response(
        JSON.stringify({
          status: 'ok',
          service: 'whitedesk-edge-gateway',
          domain: url.hostname,
          db_engine: 'cloudflare-d1-sqlite',
          edge_region: (request as any).cf?.colo || 'EDGE',
          timestamp: Date.now(),
        }),
        { headers: { 'Content-Type': 'application/json', ...corsHeaders } }
      );
    }

    // =========================================================================
    // 0.2 AUTHORITY, PROVISIONING & UNIFIED CODE ENDPOINTS (Phase 1 & 2)
    // =========================================================================
    if (env.DB) {
      const isAdminSecretValid = await isAdminSecretAuthorized(request, env);
      if (
        url.pathname.startsWith('/api/auth/') ||
        url.pathname.startsWith('/api/codes/') ||
        url.pathname.startsWith('/api/enterprises/') ||
        url.pathname.startsWith('/api/station/') ||
        url.pathname.startsWith('/api/license/') ||
        url.pathname.startsWith('/api/keys/') ||
        url.pathname.startsWith('/api/tickets/ratings')
      ) {
        await ensureD1Schema(env.DB);
        const authRes = await handleAuthorityAndStationRoutes({
          request,
          url,
          db: env.DB,
          corsHeaders,
          isAdminSecretValid,
          wdrunWrapPubKeyHex: env.WDRUN_CODE_PUBKEY || WDRUN_DEFAULT_CODE_WRAP_PUBKEY,
        });
        if (authRes) return authRes;
      }
    }

    // =========================================================================
    // 0.5 SOVEREIGN D1 SQL GATEWAY (/api/sql, /sql — X-Admin-Secret ONLY) + AUDIT LOGS
    //     NOTE: /api/d1/query is permanently removed (K1 / B7).
    // =========================================================================
    if (request.method === 'GET' && (url.pathname === '/audit/logs' || url.pathname === '/api/audit/logs')) {
      if (!(await isAdminSecretAuthorized(request, env))) {
        return new Response(JSON.stringify({ error: 'Unauthorized: X-Admin-Secret required' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      }
      try {
        if (!env.DB) return new Response(JSON.stringify({ logs: [] }), { headers: { 'Content-Type': 'application/json', ...corsHeaders } });
        await ensureD1Schema(env.DB);
        const modFilter = (url.searchParams.get('module') || '').trim();
        if (modFilter && !ALLOWED_LOG_MODULES.has(modFilter)) {
          return new Response(JSON.stringify({ error: 'Invalid module filter' }), {
            status: 400,
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }
        const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit') || 100)));
        const stmt = modFilter
          ? env.DB.prepare(`SELECT * FROM whitedesk_system_logs WHERE module = ? ORDER BY created_at DESC LIMIT ?`).bind(modFilter, limit)
          : env.DB.prepare(`SELECT * FROM whitedesk_system_logs ORDER BY created_at DESC LIMIT ?`).bind(limit);
        const { results } = await stmt.all();
        return new Response(JSON.stringify({ success: true, logs: results || [] }), {
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      } catch (err: any) {
        return new Response(JSON.stringify({ error: err.message, logs: [] }), {
          status: 500,
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      }
    }

    if (request.method === 'POST' && (url.pathname === '/audit/log' || url.pathname === '/api/audit/log' || url.pathname === '/api/system/log')) {
      try {
        if (!env.DB) return new Response(JSON.stringify({ success: false }), { headers: { 'Content-Type': 'application/json', ...corsHeaders } });
        await ensureD1Schema(env.DB);
        const isAdminSecret = await isAdminSecretAuthorized(request, env);
        let authenticatedBlindId: string | null = null;
        let rawJsonText = '';
        if (!isAdminSecret) {
          const auth = await authenticateSignedRequest(request, env.DB);
          if (!auth.ok) {
            return new Response(JSON.stringify({ success: false, error: auth.error }), {
              status: auth.status,
              headers: { 'Content-Type': 'application/json', ...corsHeaders },
            });
          }
          if (auth.caller.rawBodyBytes.byteLength > 65_536) {
            return new Response(JSON.stringify({ success: false, error: 'Payload too large' }), {
              status: 413,
              headers: { 'Content-Type': 'application/json', ...corsHeaders },
            });
          }
          authenticatedBlindId = auth.caller.blindId;
          rawJsonText = auth.caller.rawBodyText;
        } else {
          rawJsonText = await request.text();
        }
        const body = JSON.parse(rawJsonText || '{}') as {
          module?: string;
          event_code?: string;
          severity?: 'info' | 'warn' | 'error';
          platform?: 'desktop' | 'mobile' | 'web' | 'worker';
          actor_blind_id?: string;
          actor_role?: string;
          description?: string;
          meta?: Record<string, any>;
        };
        const modName = String(body.module || '').trim();
        if (!modName || !ALLOWED_LOG_MODULES.has(modName)) {
          return new Response(JSON.stringify({ success: false, error: 'Invalid or disallowed log module' }), {
            status: 400,
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }
        const result = await insertSystemLog(
          env.DB,
          {
            module: modName,
            event_code: body.event_code || 'CLIENT_EVENT',
            severity: body.severity || 'warn',
            platform: body.platform || 'mobile',
            actor_blind_id: authenticatedBlindId || body.actor_blind_id || null,
            actor_role: body.actor_role || null,
            description: body.description || null,
            meta: body.meta || null,
          },
          true
        );
        if (result.rateLimited) {
          return new Response(JSON.stringify({ success: false, error: 'Too Many Requests' }), {
            status: 429,
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }
        return new Response(JSON.stringify({ success: result.saved }), {
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      } catch {
        return new Response(JSON.stringify({ success: false }), {
          status: 400,
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      }
    }

    if (request.method === 'GET' && url.pathname === '/api/tenant/limits') {
      try {
        await ensureD1Schema(env.DB!);
        const isAdminSecret = await isAdminSecretAuthorized(request, env);
        const tenantId = url.searchParams.get('tenant_blind_id') || url.searchParams.get('enterprise_blind_id');
        if (!isAdminSecret) {
          const auth = await authenticateSignedRequest(request, env.DB!);
          if (!auth.ok) {
            return new Response(JSON.stringify({ success: false, error: auth.error }), {
              status: auth.status,
              headers: { 'Content-Type': 'application/json', ...corsHeaders },
            });
          }
          if (tenantId && !canCallerAccessTenant(auth.caller, tenantId, false)) {
            return new Response(JSON.stringify({ success: false, error: 'Forbidden: cross-tenant limits access denied' }), {
              status: 403,
              headers: { 'Content-Type': 'application/json', ...corsHeaders },
            });
          }
        }
        const limits = await resolveTenantAttachmentLimits(env.DB, tenantId);
        return new Response(JSON.stringify({ success: true, ...limits }), {
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      } catch (err: any) {
        return new Response(JSON.stringify({ success: false, file_transfer_limit: DEFAULT_LIMIT_MB, no_attachment_limit: DEFAULT_MAX_ATTACHMENTS }), {
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      }
    }

    // K1 / B7: /api/d1/query permanently removed — return 404
    if (url.pathname === '/api/d1/query') {
      return new Response(JSON.stringify({ error: 'Not Found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json', ...corsHeaders },
      });
    }

    if (request.method === 'POST' && (url.pathname === '/api/sql' || url.pathname === '/sql')) {
      if (!(await isAdminSecretAuthorized(request, env))) {
        return new Response(JSON.stringify({ error: 'Unauthorized: X-Admin-Secret required' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      }
      try {
        if (!env.DB) {
          return new Response(JSON.stringify({ error: 'D1 database binding (DB) is unavailable' }), {
            status: 500,
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }
        await ensureD1Schema(env.DB);
        const body = (await request.json()) as { query?: string };
        if (!body || typeof body.query !== 'string') {
          return new Response(JSON.stringify({ error: 'SQL query string is required' }), {
            status: 400,
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }

        const rows = await executeNormalizedD1Sql(env.DB, body.query);
        return new Response(JSON.stringify({ success: true, rows }), {
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      } catch (err: any) {
        return new Response(JSON.stringify({ error: err.message, rows: [] }), {
          status: 400,
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      }
    }

    // =========================================================================
    // 2. CLOUDFLARE CALLS SFU WEBRTC SESSIONS (/api/calls — Signed Auth Required, O3)
    // =========================================================================
    if (request.method === 'POST' && url.pathname === '/api/calls') {
      try {
        if (!env.DB) {
          return new Response(JSON.stringify({ error: 'DB unavailable' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }
        await ensureD1Schema(env.DB);
        const auth = await authenticateSignedRequest(request, env.DB);
        if (!auth.ok) {
          return new Response(JSON.stringify({ error: auth.error }), {
            status: auth.status,
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }
        const appId = (env.CLOUDFLARE_CALLS_APP_ID || '').trim();
        const appSecret = (env.CLOUDFLARE_CALLS_APP_SECRET || '').trim();
        if (!appId || !appSecret) {
          return new Response(JSON.stringify({ error: 'Cloudflare Calls credentials are not configured' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }
        const apiBase = 'https://rtc.live.cloudflare.com/v1';

        const body = JSON.parse(auth.caller.rawBodyText || '{}') as any;
        const { action, sessionId, sessionDescription, tracks } = body || {};

        if (action === 'new-session') {
          const payload: any = { sessionDescription };
          if (tracks) payload.tracks = tracks;

          const cfRes = await fetch(`${apiBase}/apps/${appId}/sessions/new`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${appSecret}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
          const cfData = await cfRes.json();
          return new Response(JSON.stringify(cfData), {
            status: cfRes.status,
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }

        if (action === 'new-track' || action === 'new-tracks') {
          const cfRes = await fetch(`${apiBase}/apps/${appId}/sessions/${sessionId}/tracks/new`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${appSecret}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ sessionDescription, tracks }),
          });
          const cfData = await cfRes.json();
          return new Response(JSON.stringify(cfData), {
            status: cfRes.status,
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }

        if (action === 'renegotiate') {
          const cfRes = await fetch(`${apiBase}/apps/${appId}/sessions/${sessionId}/renegotiate`, {
            method: 'PUT',
            headers: { Authorization: `Bearer ${appSecret}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ sessionDescription }),
          });
          const cfData = await cfRes.json();
          return new Response(JSON.stringify(cfData), {
            status: cfRes.status,
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }

        if (action === 'close-track' || action === 'close-tracks') {
          const cfRes = await fetch(`${apiBase}/apps/${appId}/sessions/${sessionId}/tracks/close`, {
            method: 'PUT',
            headers: { Authorization: `Bearer ${appSecret}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ tracks }),
          });
          const cfData = await cfRes.json();
          return new Response(JSON.stringify(cfData), {
            status: cfRes.status,
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }

        return new Response(JSON.stringify({ error: 'Unknown action' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      } catch (err: any) {
        return new Response(JSON.stringify({ error: err.message }), {
          status: 500,
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      }
    }

    // =========================================================================
    // 3. TURN CREDENTIALS API (/api/get-turn-credentials — Signed Auth Required)
    // =========================================================================
    if (url.pathname === '/api/get-turn-credentials') {
      if (env.DB) {
        await ensureD1Schema(env.DB);
        const auth = await authenticateSignedRequest(request, env.DB);
        if (!auth.ok) {
          return new Response(JSON.stringify({ error: auth.error }), {
            status: auth.status,
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }
      }
      const iceServers: any[] = [
        { urls: 'stun:stun.cloudflare.com:3478' },
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
      ];

      const cfTurnKey = env.CLOUDFLARE_CALLS_TURN_KEY_ID;
      const cfTurnSecret = env.CLOUDFLARE_CALLS_TURN_KEY_SECRET;

      if (cfTurnKey && cfTurnSecret) {
        try {
          const cfRes = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${cfTurnKey}/credentials/generate-ice-servers`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${cfTurnSecret}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ ttl: 86400 }),
          });
          if (cfRes.ok) {
            const data: any = await cfRes.json();
            if (data?.iceServers) {
              const incoming = Array.isArray(data.iceServers) ? data.iceServers : [data.iceServers];
              iceServers.push(...incoming);
              return new Response(JSON.stringify({ provider: 'cloudflare_calls_turn', iceServers }), {
                headers: { 'Content-Type': 'application/json', ...corsHeaders },
              });
            }
          }
        } catch {}
      }

      return new Response(JSON.stringify({ provider: 'p2p_stun', iceServers }), {
        headers: { 'Content-Type': 'application/json', ...corsHeaders },
      });
    }

    // =========================================================================
    // 4. PUSH NOTIFICATIONS & DEVICE REGISTRATION (Signed Auth Required — O4)
    // =========================================================================
    if (url.pathname === '/api/register-push' || url.pathname === '/api/push' || url.pathname === '/api/push-notify') {
      try {
        if (!env.DB) throw new Error('D1 DB binding unavailable');
        await ensureD1Schema(env.DB);
        const auth = await authenticateSignedRequest(request, env.DB);
        if (!auth.ok) {
          return new Response(JSON.stringify({ error: auth.error }), {
            status: auth.status,
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }

        const body = JSON.parse(auth.caller.rawBodyText || '{}') as any;
        const action = body?.action;
        const now = Date.now();
        // Force caller identity from verified P-256 signature (prevents spoofing)
        if (body && typeof body === 'object') {
          body.callerWhiteId = auth.caller.blindId;
          body.senderWhiteId = auth.caller.blindId;
        }

        // 4.1 Cihaz Bildirim Kaydı (action: 'register' or /api/register-push) — Sıfır Tablo / FCM Topic Mimarisi
        if (action === 'register' || url.pathname === '/api/register-push') {
          const whiteId = body?.whiteId;
          if (!whiteId) {
            return new Response(JSON.stringify({ error: 'whiteId required' }), {
              status: 400,
              headers: { 'Content-Type': 'application/json', ...corsHeaders },
            });
          }

          const blindId = await computeBlindId(String(whiteId));
          return new Response(JSON.stringify({ success: true, mode: 'fcm_topic', blindId }), {
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }

        // 4.2 1-e-1 Sesli Çağrı / Bas-Konuş / Uzak Masaüstü Push Bildirimi (FCM Topic: blind_id)
        if (action === 'send_call' || action === 'send_call_push') {
          const { targetWhiteId, ticketId, callerWhiteId, callerAlias, callType = 'audio', type: bodyType, tenantId } = body;
          const cleanTarget = (targetWhiteId || '').toLowerCase().trim();
          const cleanCaller = (callerWhiteId || '').toLowerCase().trim();
          const callerBlind = await computeBlindId(cleanCaller);
          const targetBlind = await computeBlindId(cleanTarget);

          const targetTopicSet = new Set<string>();
          if (
            targetBlind &&
            targetBlind !== callerBlind &&
            targetBlind !== 'unassigned' &&
            targetBlind !== 'default' &&
            !targetBlind.startsWith('ent_')
          ) {
            targetTopicSet.add(`topic:${targetBlind}`);
          }

          // Havuzda / atanmamış hedefte aktif operatörlere yönlendir
          if (targetTopicSet.size === 0) {
            try {
              const cleanTenant = (tenantId || '').toLowerCase().trim();
              const { results: onlineAdmins } = await env.DB.prepare(`
                SELECT COALESCE(blind_id, white_id) as bid, enterprise_blind_id
                FROM whitedesk_admins
                WHERE is_active = 1
              `).all<any>();

              for (const adm of onlineAdmins || []) {
                const admEnt = String(adm.enterprise_blind_id || '').toLowerCase().trim();
                if (cleanTenant && cleanTenant !== 'default' && admEnt && admEnt !== cleanTenant && admEnt !== 'default') {
                  continue;
                }
                const admBlind = await computeBlindId(String(adm.bid || ''));
                if (admBlind && admBlind !== callerBlind) {
                  targetTopicSet.add(`topic:${admBlind}`);
                }
              }
            } catch (adminErr) {
              console.warn('[PUSH] Error finding online admin fallback:', adminErr);
            }
          }

          const targetTopics = Array.from(targetTopicSet);
          if (targetTopics.length === 0) {
            return new Response(JSON.stringify({ success: true, sentCount: 0, message: 'No target topic' }), {
              headers: { 'Content-Type': 'application/json', ...corsHeaders },
            });
          }

          const isRemoteDesktop = callType === 'remote_desktop' || bodyType === 'remote_desktop_offer';
          const isPtt = !isRemoteDesktop && (callType === 'ptt' || bodyType === 'direct_ptt');
          const alias = callerAlias || workerI18n('push_notifications.default_support_title');
          const resolvedType = bodyType || (isRemoteDesktop ? 'remote_desktop_offer' : (isPtt ? 'direct_ptt' : 'incoming_call'));
          const resolvedCallType = isRemoteDesktop ? 'remote_desktop' : (isPtt ? 'ptt' : 'call');

          const pushTitle = isRemoteDesktop
            ? workerI18n('push_notifications.remote_desktop_title_with_alias', { alias })
            : (isPtt
                ? workerI18n('push_notifications.ptt_title_with_alias', { alias })
                : workerI18n('push_notifications.voice_call_title_with_alias', { alias }));
          const pushBody = isRemoteDesktop
            ? workerI18n('push_notifications.remote_desktop_body', { alias })
            : (isPtt
                ? workerI18n('push_notifications.ptt_body', { alias })
                : workerI18n('push_notifications.voice_call_body', { alias }));

          const result = await sendFcmPushNotification(env.FIREBASE_SERVICE_ACCOUNT, targetTopics, {
            title: pushTitle,
            body: pushBody,
            priority: 'high',
            ttl: '30s',
            isCall: true,
            data: {
              type: resolvedType,
              ticketId: ticketId ? String(ticketId) : '',
              callerWhiteId: callerBlind,
              callerAlias: alias,
              callType: resolvedCallType,
              tenantId: tenantId || '',
            },
          });

          return new Response(JSON.stringify({ success: result.success, sentCount: result.sentCount }), {
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }

        // 4.3 Çağrı İptal Bildirimi (action: 'cancel_call' / 'cancel_call_push')
        if (action === 'cancel_call' || action === 'cancel_call_push') {
          const { targetWhiteId, ticketId, callerWhiteId } = body;
          const cleanTarget = (targetWhiteId || '').toLowerCase().trim();
          const targetBlind = await computeBlindId(cleanTarget);
          const callerBlind = await computeBlindId((callerWhiteId || '').toLowerCase().trim());

          if (targetBlind && targetBlind !== callerBlind && !targetBlind.startsWith('ent_')) {
            await sendFcmPushNotification(env.FIREBASE_SERVICE_ACCOUNT, [`topic:${targetBlind}`], {
              priority: 'high',
              ttl: '30s',
              data: {
                type: 'cancel_call',
                ticketId: ticketId ? String(ticketId) : '',
                callerWhiteId: callerBlind,
              },
            });
          }

          return new Response(JSON.stringify({ success: true, cancelled: true }), {
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }

        // 4.4 Kurumsal Saha / Birim Grubu Telsiz Yayını (action: 'broadcast_org')
        if (action === 'broadcast_org') {
          const { callerWhiteId, callerAlias, orgName, orgId, ticketId, tenantId, targetMembers } = body;
          const cleanCaller = (callerWhiteId || '').toLowerCase().trim();
          const callerBlind = await computeBlindId(cleanCaller);
          const cleanTenant = (tenantId || '').toLowerCase().trim();
          const canonicalTenant = (!cleanTenant || cleanTenant === 'default' || cleanTenant === 'unassigned' || cleanTenant.startsWith('ent_1fc4c76b722c'))
            ? 'ent_1fc4c76b722c'
            : cleanTenant.replace(/[^a-z0-9_-]/g, '_');
          const isSpecificOrg = orgId && orgId !== 'all' && orgId !== '*' && orgId !== 'global';
          const cleanOrg = isSpecificOrg ? String(orgId).trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_') : 'all';
          const pttRoomName = `wd_ptt_t_${canonicalTenant}_org_${cleanOrg}`;

          const connectedPeerIds = new Set<string>();
          try {
            const roomRow = await env.DB.prepare('SELECT offer_sdp, updated_at FROM ephemeral_signals WHERE room_name = ?').bind(pttRoomName).first<any>();
            if (roomRow && roomRow.offer_sdp && typeof roomRow.offer_sdp === 'string' && roomRow.offer_sdp.trim().startsWith('{')) {
              const parsedOffer = JSON.parse(roomRow.offer_sdp);
              const peers = Array.isArray(parsedOffer.activePeers) ? parsedOffer.activePeers : [];
              const nowTs = Date.now();
              for (const p of peers) {
                const pid = String(p?.whiteId || '').toLowerCase().trim();
                const pts = Number(p?.ts || roomRow.updated_at || 0);
                if (pid && nowTs - pts < 600_000) {
                  connectedPeerIds.add(await computeBlindId(pid));
                }
              }
            }
          } catch {}

          const excludedIds = new Set<string>([cleanCaller, callerBlind, ...Array.from(connectedPeerIds)].filter(Boolean));
          const targetIdSet = new Set<string>();

          if (Array.isArray(targetMembers) && targetMembers.length > 0) {
            for (const m of targetMembers) {
              const rawM = String(m || '').toLowerCase().trim();
              if (rawM) {
                const bid = await computeBlindId(rawM);
                if (bid) targetIdSet.add(bid);
              }
            }
          }

          const { results: tenantAdminsRaw } = await env.DB.prepare(`
            SELECT white_id, blind_id, org_id FROM whitedesk_admins
            WHERE is_active = 1 AND (LOWER(enterprise_blind_id) = ? OR LOWER(enterprise_blind_id) = ? OR ? = '' OR ? = 'default')
          `).bind(cleanTenant, canonicalTenant, cleanTenant, cleanTenant).all<any>();

          let tenantAdmins = tenantAdminsRaw || [];
          if (isSpecificOrg) {
            tenantAdmins = tenantAdmins.filter((a: any) => !a.org_id || a.org_id === 'all' || a.org_id === 'default' || String(a.org_id).toLowerCase() === cleanOrg);
          }

          for (const a of tenantAdmins) {
            const rawAdminId = String(a.blind_id || a.white_id || '').toLowerCase().trim();
            if (rawAdminId) {
              const bid = await computeBlindId(rawAdminId);
              if (bid) targetIdSet.add(bid);
            }
          }

          for (const exId of excludedIds) {
            targetIdSet.delete(exId);
          }

          const topicsToSend = Array.from(targetIdSet)
            .filter((id) => id && id.startsWith('blind_'))
            .map((id) => `topic:${id}`);
          const otherConnectedCount = Array.from(connectedPeerIds).filter((id) => id !== cleanCaller && id !== callerBlind).length;

          if (topicsToSend.length === 0) {
            return new Response(JSON.stringify({
              success: true,
              sentCount: 0,
              activePeerCount: otherConnectedCount,
              reason: otherConnectedCount > 0 ? 'All target devices already connected in pool' : 'No target members',
            }), {
              headers: { 'Content-Type': 'application/json', ...corsHeaders },
            });
          }

          const groupName = orgName || workerI18n('push_notifications.default_corp_radio');
          const alias = callerAlias || workerI18n('push_notifications.default_field_officer');

          const result = await sendFcmPushNotification(env.FIREBASE_SERVICE_ACCOUNT, topicsToSend, {
            title: workerI18n('push_notifications.org_radio_title', { groupName }),
            body: workerI18n('push_notifications.org_radio_body', { alias }),
            priority: 'high',
            ttl: '30s',
            isCall: true,
            data: {
              type: 'org_ptt',
              orgId: orgId || '',
              orgName: groupName,
              callerAlias: alias,
              callerWhiteId: callerBlind,
              ticketId: ticketId ? String(ticketId) : '',
              tenantId: canonicalTenant,
              callType: 'ptt',
            },
          });

          return new Response(JSON.stringify({
            success: result.success,
            sentCount: result.sentCount,
            total: topicsToSend.length,
            activePeerCount: otherConnectedCount,
          }), {
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }

        // 4.4b Telsiz Yayını Bildirim Susturma (action: 'cancel_broadcast_org')
        if (action === 'cancel_broadcast_org') {
          const { callerWhiteId, orgId, ticketId, tenantId, targetMembers } = body;
          const cleanCaller = (callerWhiteId || '').toLowerCase().trim();
          const callerBlind = await computeBlindId(cleanCaller);
          const cleanTenant = (tenantId || '').toLowerCase().trim();
          const canonicalTenant = (!cleanTenant || cleanTenant === 'default' || cleanTenant === 'unassigned' || cleanTenant.startsWith('ent_1fc4c76b722c'))
            ? 'ent_1fc4c76b722c'
            : cleanTenant.replace(/[^a-z0-9_-]/g, '_');
          const isSpecificOrg = orgId && orgId !== 'all' && orgId !== '*' && orgId !== 'global';
          const cleanOrg = isSpecificOrg ? String(orgId).trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_') : 'all';
          const pttRoomName = `wd_ptt_t_${canonicalTenant}_org_${cleanOrg}`;

          const connectedPeerIds = new Set<string>();
          try {
            const roomRow = await env.DB.prepare('SELECT offer_sdp, updated_at FROM ephemeral_signals WHERE room_name = ?').bind(pttRoomName).first<any>();
            if (roomRow && roomRow.offer_sdp && typeof roomRow.offer_sdp === 'string' && roomRow.offer_sdp.trim().startsWith('{')) {
              const parsedOffer = JSON.parse(roomRow.offer_sdp);
              const peers = Array.isArray(parsedOffer.activePeers) ? parsedOffer.activePeers : [];
              const nowTs = Date.now();
              for (const p of peers) {
                const pid = String(p?.whiteId || '').toLowerCase().trim();
                const pts = Number(p?.ts || roomRow.updated_at || 0);
                if (pid && nowTs - pts < 600_000) {
                  connectedPeerIds.add(await computeBlindId(pid));
                }
              }
            }
          } catch {}

          const excludedIds = new Set<string>([cleanCaller, callerBlind, ...Array.from(connectedPeerIds)].filter(Boolean));
          const targetIdSet = new Set<string>();

          if (Array.isArray(targetMembers) && targetMembers.length > 0) {
            for (const m of targetMembers) {
              const rawM = String(m || '').toLowerCase().trim();
              if (rawM) {
                const bid = await computeBlindId(rawM);
                if (bid) targetIdSet.add(bid);
              }
            }
          }

          const { results: tenantAdminsRaw } = await env.DB.prepare(`
            SELECT white_id, blind_id, org_id FROM whitedesk_admins
            WHERE is_active = 1 AND (LOWER(enterprise_blind_id) = ? OR LOWER(enterprise_blind_id) = ? OR ? = '' OR ? = 'default')
          `).bind(cleanTenant, canonicalTenant, cleanTenant, cleanTenant).all<any>();

          let tenantAdmins = tenantAdminsRaw || [];
          if (isSpecificOrg) {
            tenantAdmins = tenantAdmins.filter((a: any) => !a.org_id || a.org_id === 'all' || a.org_id === 'default' || String(a.org_id).toLowerCase() === cleanOrg);
          }

          for (const a of tenantAdmins) {
            const rawAdminId = String(a.blind_id || a.white_id || '').toLowerCase().trim();
            if (rawAdminId) {
              const bid = await computeBlindId(rawAdminId);
              if (bid) targetIdSet.add(bid);
            }
          }

          for (const exId of excludedIds) {
            targetIdSet.delete(exId);
          }

          const topicsToCancel = Array.from(targetIdSet)
            .filter((id) => id && id.startsWith('blind_'))
            .map((id) => `topic:${id}`);

          if (topicsToCancel.length > 0) {
            await sendFcmPushNotification(env.FIREBASE_SERVICE_ACCOUNT, topicsToCancel, {
              priority: 'high',
              ttl: '30s',
              data: {
                type: 'cancel_call',
                ticketId: ticketId ? String(ticketId) : '',
                orgId: orgId || '',
                callerWhiteId: callerBlind,
              },
            });
          }

          return new Response(JSON.stringify({ success: true, cancelledCount: topicsToCancel.length }), {
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }

        // 4.5 Genel Bildirim Gönderimi (Yeni Bilet & Bilet Yanıtı Push — FCM Topic: blind_id)
        const {
          targetWhiteId,
          targetBlindId,
          senderWhiteId,
          title,
          title_tr,
          body: rawBody,
          bodyText,
          body_tr,
          messageText,
          message,
          ticketId,
          event_type,
        } = body;
        const rawTargetSet = new Set<string>();
        if (targetWhiteId) rawTargetSet.add(String(targetWhiteId).toLowerCase().trim());
        if (targetBlindId) rawTargetSet.add(String(targetBlindId).toLowerCase().trim());

        const cleanSender = senderWhiteId ? String(senderWhiteId).toLowerCase().trim() : '';
        const senderBlind = cleanSender ? await computeBlindId(cleanSender) : '';

        const finalBlindTargets = new Set<string>();
        for (const tid of Array.from(rawTargetSet)) {
          if (!tid) continue;
          if (tid.startsWith('ent_') || tid === 'blind_thewhite_root' || tid === 'default' || tid === 'unassigned') {
            const { results: entAdmins } = await env.DB.prepare(`
              SELECT white_id, blind_id FROM whitedesk_admins
              WHERE is_active = 1 AND (LOWER(enterprise_blind_id) = ? OR ? = 'unassigned' OR role = 'founder')
            `).bind(tid, tid).all<any>();
            for (const adm of entAdmins || []) {
              const rawAdm = String(adm.blind_id || adm.white_id || '').toLowerCase().trim();
              if (rawAdm) {
                const bid = await computeBlindId(rawAdm);
                if (bid) finalBlindTargets.add(bid);
              }
            }
          } else {
            const bid = await computeBlindId(tid);
            if (bid) finalBlindTargets.add(bid);
          }
        }

        if (senderBlind) finalBlindTargets.delete(senderBlind);

        const topics = Array.from(finalBlindTargets)
          .filter((id) => id && id.startsWith('blind_'))
          .map((id) => `topic:${id}`);

        const resolvedTitle = title || title_tr || workerI18n('push_notifications.default_support_title');
        const resolvedBody = rawBody || bodyText || body_tr || messageText || message || workerI18n('push_notifications.new_support_message_body');

        const res = await sendFcmPushNotification(env.FIREBASE_SERVICE_ACCOUNT, topics, {
          title: resolvedTitle,
          body: resolvedBody,
          priority: 'high',
          ttl: '86400s',
          isCall: false,
          data: {
            ...(body.data || {}),
            type: 'helpdesk_message',
            isHelpDesk: 'true',
            event_type: event_type ? String(event_type) : '',
            ticketId: ticketId ? String(ticketId) : '',
            callerWhiteId: senderBlind,
            title: String(resolvedTitle),
            body: String(resolvedBody),
          },
        });

        return new Response(JSON.stringify({ success: res.success, sentCount: res.sentCount }), {
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      } catch (err: any) {
        return new Response(JSON.stringify({ error: err.message }), {
          status: 500,
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      }
    }

    // =========================================================================
    // 5. WEBRTC FAST REST SIGNALING (/api/signal — Signed Auth Required, K4)
    // =========================================================================
    if (url.pathname === '/api/signal') {
      try {
        if (!env.DB) throw new Error('D1 DB binding unavailable');
        await ensureD1Schema(env.DB);

        const quickRoom = (url.searchParams.get('roomName') || '').toLowerCase().trim();
        if (request.method === 'GET' && quickRoom === 'net_ping') {
          return new Response(JSON.stringify({ found: false, ping: 'ok' }), {
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }

        const auth = await authenticateSignedRequest(request, env.DB);
        if (!auth.ok) {
          return new Response(JSON.stringify({ error: auth.error }), {
            status: auth.status,
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }

        let body: any = null;
        if (request.method === 'POST') {
          try {
            body = JSON.parse(auth.caller.rawBodyText || '{}');
          } catch {}
        }

        let roomName = (body?.roomName || url.searchParams.get('roomName') || '').toLowerCase().trim();
        if (!roomName) {
          return new Response(JSON.stringify({ error: 'roomName parameter is required' }), {
            status: 400,
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }

        if (roomName.startsWith('wd_ptt_t_default_')) {
          roomName = roomName.replace('wd_ptt_t_default_', 'wd_ptt_t_ent_1fc4c76b722c_');
        } else if (roomName.startsWith('wd_ptt_t_unassigned_')) {
          roomName = roomName.replace('wd_ptt_t_unassigned_', 'wd_ptt_t_ent_1fc4c76b722c_');
        }

        if (roomName === 'net_ping') {
          return new Response(JSON.stringify({ found: false, ping: 'ok' }), {
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }

        const now = Date.now();

        // 5.1 DELETE: Oda Sinyalini Temizle
        if (request.method === 'DELETE') {
          await env.DB.prepare('DELETE FROM ephemeral_signals WHERE room_name = ?').bind(roomName).run();
          return new Response(JSON.stringify({ success: true, message: 'Room cleared' }), {
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }

        // 5.2 GET: Sinyal Durumunu Çek
        if (request.method === 'GET') {
          const role = (url.searchParams.get('role') || 'callee').trim();
          const record = await env.DB.prepare('SELECT * FROM ephemeral_signals WHERE room_name = ?').bind(roomName).first<any>();

          if (!record) {
            return new Response(JSON.stringify({ found: false, activePeers: [] }), {
              headers: { 'Content-Type': 'application/json', ...corsHeaders },
            });
          }

          let callerCandidates: string[] = [];
          let calleeCandidates: string[] = [];
          try {
            callerCandidates = JSON.parse(record.caller_candidates || '[]');
          } catch {}
          try {
            calleeCandidates = JSON.parse(record.callee_candidates || '[]');
          } catch {}

          let activePeers: Array<{ whiteId: string; alias: string; ts: number }> = [];
          if (record.offer_sdp && typeof record.offer_sdp === 'string' && record.offer_sdp.trim().startsWith('{')) {
            try {
              const parsedOffer = JSON.parse(record.offer_sdp);
              if (Array.isArray(parsedOffer.activePeers)) {
                activePeers = parsedOffer.activePeers.filter((p: any) => p?.whiteId && now - Number(p.ts || record.updated_at || 0) < 600_000);
              }
            } catch {}
          }

          const candidates = role === 'caller' ? calleeCandidates : callerCandidates;

          return new Response(
            JSON.stringify({
              found: true,
              offerSdp: record.offer_sdp || undefined,
              answerSdp: record.answer_sdp || undefined,
              signalType: record.signal_type || undefined,
              targetMode: record.target_mode || undefined,
              candidates,
              activePeers,
              updatedAt: Number(record.updated_at),
            }),
            { headers: { 'Content-Type': 'application/json', ...corsHeaders } }
          );
        }

        // 5.3 POST: Sinyal Gönder / Güncelle
        if (request.method === 'POST') {
          const { role, signalType, sdp, targetMode, candidate } = body || {};

          if (signalType === 'offer') {
            await env.DB.prepare('DELETE FROM ephemeral_signals WHERE updated_at < ?').bind(now - 600_000).run();
          }

          if (candidate) {
            const candStr = typeof candidate === 'string' ? candidate : JSON.stringify(candidate);
            const initCaller = role === 'caller' ? JSON.stringify([candStr]) : '[]';
            const initCallee = role === 'callee' ? JSON.stringify([candStr]) : '[]';

            await env.DB.prepare(`
              INSERT INTO ephemeral_signals (room_name, caller_candidates, callee_candidates, updated_at)
              VALUES (?, ?, ?, ?)
              ON CONFLICT(room_name) DO UPDATE SET
                caller_candidates = CASE
                  WHEN ? = 'caller' THEN json_insert(
                    CASE WHEN json_valid(ephemeral_signals.caller_candidates) THEN ephemeral_signals.caller_candidates ELSE '[]' END,
                    '$[#]',
                    ?
                  )
                  ELSE ephemeral_signals.caller_candidates
                END,
                callee_candidates = CASE
                  WHEN ? = 'callee' THEN json_insert(
                    CASE WHEN json_valid(ephemeral_signals.callee_candidates) THEN ephemeral_signals.callee_candidates ELSE '[]' END,
                    '$[#]',
                    ?
                  )
                  ELSE ephemeral_signals.callee_candidates
                END,
                updated_at = excluded.updated_at
            `).bind(roomName, initCaller, initCallee, now, role, candStr, role, candStr).run();

            return new Response(JSON.stringify({ success: true, iceAdded: true }), {
              headers: { 'Content-Type': 'application/json', ...corsHeaders },
            });
          }

          const isCaller = role === 'caller';
          const isCallee = role === 'callee';
          const isRdSubSignal = targetMode === 'rd_p2p_answer' || targetMode === 'rd_input';

          const isRealOfferSdp = isCaller && !isRdSubSignal && (signalType === 'offer' || (typeof sdp === 'string' && (sdp.includes('v=') || sdp.includes('org_ptt_broadcast') || sdp.includes('pttMode'))));
          const isRealAnswerSdp = isCallee && (signalType === 'answer' || (typeof sdp === 'string' && sdp.includes('v=') && sdp.includes('m=')));

          const existing = await env.DB.prepare('SELECT * FROM ephemeral_signals WHERE room_name = ?').bind(roomName).first<any>();

          // Mevcut aktif havuz katılımcılarını oku
          let activePeers: Array<{ whiteId: string; alias: string; ts: number }> = [];
          if (existing?.offer_sdp && typeof existing.offer_sdp === 'string' && existing.offer_sdp.trim().startsWith('{')) {
            try {
              const parsedExisting = JSON.parse(existing.offer_sdp);
              if (Array.isArray(parsedExisting.activePeers)) {
                activePeers = parsedExisting.activePeers.filter((p: any) => p?.whiteId && now - Number(p.ts || existing.updated_at || 0) < 600_000);
              }
            } catch {}
          }

          const upsertPeer = async (rawId?: string, alias?: string) => {
            if (!rawId) return;
            const blind = await computeBlindId(String(rawId).toLowerCase().trim());
            if (!blind) return;
            const idx = activePeers.findIndex((p) => p.whiteId.toLowerCase() === blind.toLowerCase());
            if (idx >= 0) {
              activePeers[idx] = { whiteId: blind, alias: alias || activePeers[idx].alias || workerI18n('push_notifications.default_user_alias'), ts: now };
            } else {
              activePeers.push({ whiteId: blind, alias: alias || workerI18n('push_notifications.default_user_alias'), ts: now });
            }
          };

          const removePeer = async (rawId?: string) => {
            if (!rawId) return;
            const clean = String(rawId).toLowerCase().trim();
            const blind = await computeBlindId(clean);
            activePeers = activePeers.filter(
              (p) => p.whiteId.toLowerCase() !== clean && p.whiteId.toLowerCase() !== blind.toLowerCase()
            );
          };

          // Yeni offer_sdp JSON ise arayanı activePeers içine ekle ve mevcut bağlıları koru
          let finalOfferSdp = sdp;
          if (isRealOfferSdp && typeof sdp === 'string' && sdp.trim().startsWith('{')) {
            try {
              const offerObj = JSON.parse(sdp);
              if (offerObj.callerWhiteId) {
                await upsertPeer(offerObj.callerWhiteId, offerObj.callerAlias || workerI18n('push_notifications.default_admin_alias'));
              }
              offerObj.activePeers = activePeers;
              finalOfferSdp = JSON.stringify(offerObj);
            } catch {}
          }

          if (existing) {
            let updateQuery = 'UPDATE ephemeral_signals SET updated_at = ?';
            const params: any[] = [now];

            if (isRealOfferSdp && finalOfferSdp) {
              const hadPreviousOffer = Boolean(existing.offer_sdp && String(existing.offer_sdp).trim().length > 0);
              if (hadPreviousOffer) {
                updateQuery += ', offer_sdp = ?, answer_sdp = NULL, caller_candidates = \'[]\', callee_candidates = \'[]\'';
              } else {
                // Satır bu çağrının erken gelen ICE adayları tarafından oluşturulmuşsa caller_candidates korunur
                updateQuery += ', offer_sdp = ?, answer_sdp = NULL';
              }
              params.push(finalOfferSdp);
            } else if (signalType === 'mode-switch' && typeof sdp === 'string' && sdp.trim().startsWith('{')) {
              if (existing.offer_sdp && existing.offer_sdp.trim().startsWith('{')) {
                try {
                  const currentJson = JSON.parse(existing.offer_sdp);
                  const patchJson = JSON.parse(sdp);

                  if (targetMode === 'peer_join' || patchJson.action === 'joined') {
                    await upsertPeer(patchJson.whiteId, patchJson.alias);
                    currentJson.lastPeerEvent = { action: 'joined', alias: patchJson.alias, whiteId: patchJson.whiteId, ts: now };
                  } else if (targetMode === 'peer_leave' || patchJson.action === 'left') {
                    await removePeer(patchJson.whiteId);
                    currentJson.lastPeerEvent = { action: 'left', alias: patchJson.alias, whiteId: patchJson.whiteId, ts: now };
                    if (roomName.startsWith('wd_ptt_t_') && activePeers.length === 0) {
                      await env.DB.prepare('DELETE FROM ephemeral_signals WHERE room_name = ?').bind(roomName).run();
                      return new Response(JSON.stringify({ success: true, roomCleared: true, activePeers: [] }), {
                        headers: { 'Content-Type': 'application/json', ...corsHeaders },
                      });
                    }
                  } else if (targetMode === 'speaker_start' || targetMode === 'speaker_stop') {
                    if (patchJson.whiteId) {
                      await upsertPeer(patchJson.whiteId, patchJson.alias);
                    }
                    currentJson.isSpeaking = patchJson.isSpeaking;
                    currentJson.activeSpeakerAlias = patchJson.isSpeaking ? patchJson.alias : '';
                    currentJson.activeSpeakerWhiteId = patchJson.isSpeaking ? patchJson.whiteId : '';
                  }

                  const merged = JSON.stringify({
                    ...currentJson,
                    ...patchJson,
                    // Ana WebRTC Offer SDP ve oda kimliği kesinlikle ezilmez!
                    sdp: currentJson.sdp,
                    type: currentJson.type,
                    tenantId: currentJson.tenantId,
                    orgId: currentJson.orgId,
                    orgName: currentJson.orgName,
                    callerWhiteId: currentJson.callerWhiteId,
                    callerAlias: currentJson.callerAlias,
                    ts: currentJson.ts,
                    activePeers,
                  });
                  updateQuery += ', offer_sdp = ?';
                  params.push(merged);
                  // KRİTİK: existing.answer_sdp gerçek bir WebRTC SDP içeriyorsa ASLA mode-switch ile ezilmez!
                  const hasExistingRealAnswer = typeof existing.answer_sdp === 'string' && existing.answer_sdp.includes('v=');
                  if (!hasExistingRealAnswer) {
                    updateQuery += ', answer_sdp = ?';
                    params.push(sdp);
                  }
                } catch {
                  const hasExistingRealAnswer = typeof existing.answer_sdp === 'string' && existing.answer_sdp.includes('v=');
                  if (!hasExistingRealAnswer) {
                    updateQuery += ', answer_sdp = ?';
                    params.push(sdp);
                  }
                }
              } else {
                const hasExistingRealAnswer = typeof existing.answer_sdp === 'string' && existing.answer_sdp.includes('v=');
                if (!hasExistingRealAnswer) {
                  updateQuery += ', answer_sdp = ?';
                  params.push(sdp);
                }
              }
            }
            if (isCaller && isRdSubSignal && sdp) {
              updateQuery += ', offer_sdp = ?';
              params.push(sdp);
            }
            if (isRealAnswerSdp && sdp) {
              updateQuery += ', answer_sdp = ?';
              params.push(sdp);
            }
            if (signalType) {
              updateQuery += ', signal_type = ?';
              params.push(signalType);
            }
            if (targetMode) {
              updateQuery += ', target_mode = ?';
              params.push(targetMode);
            }

            updateQuery += ' WHERE room_name = ?';
            params.push(roomName);

            await env.DB.prepare(updateQuery).bind(...params).run();
          } else {
            await env.DB.prepare(`
              INSERT INTO ephemeral_signals (room_name, offer_sdp, answer_sdp, signal_type, target_mode, caller_candidates, callee_candidates, updated_at)
              VALUES (?, ?, ?, ?, ?, '[]', '[]', ?)
              ON CONFLICT(room_name) DO UPDATE SET
                offer_sdp = COALESCE(excluded.offer_sdp, ephemeral_signals.offer_sdp),
                answer_sdp = COALESCE(excluded.answer_sdp, ephemeral_signals.answer_sdp),
                signal_type = COALESCE(excluded.signal_type, ephemeral_signals.signal_type),
                target_mode = COALESCE(excluded.target_mode, ephemeral_signals.target_mode),
                updated_at = excluded.updated_at
            `).bind(
              roomName,
              (isRealOfferSdp || (isCaller && isRdSubSignal) || signalType === 'mode-switch') ? (finalOfferSdp || null) : null,
              isRealAnswerSdp ? (sdp || null) : null,
              signalType || null,
              targetMode || null,
              now
            ).run();
          }

          return new Response(JSON.stringify({ success: true, updated: true, activePeers }), {
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }
      } catch (err: any) {
        return new Response(JSON.stringify({ error: err.message }), {
          status: 500,
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      }
    }

    // =========================================================================
    // 6. SOVEREIGN CLOUDFLARE D1 + R2 RELAY API (Signed Auth + WD1 Envelope Enforced)
    // =========================================================================
    if (request.method === 'POST' && url.pathname === '/api/relay/send') {
      try {
        if (!env.DB) throw new Error('D1 binding unavailable');
        await ensureD1Schema(env.DB);
        const auth = await authenticateSignedRequest(request, env.DB);
        if (!auth.ok) {
          return new Response(JSON.stringify({ error: auth.error }), {
            status: auth.status,
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }
        const caller = auth.caller;

        const body = JSON.parse(caller.rawBodyText || '{}') as Partial<TransientMessageRecord> & {
          tenant_blind_id?: string | null;
          enterprise_blind_id?: string | null;
          org_id?: string | null;
          app_id?: string | null;
          category?: string | null;
          is_unassigned?: boolean | number;
          replaces_message_id?: string | null;
          attachment_count?: number;
          attachment_total_bytes?: number;
          attachment_r2_chunks?: string[] | null;
          client_platform?: 'desktop' | 'mobile' | 'web' | 'worker';
          actor_role?: string;
        };
        if (!body.ticket_id || !body.recipient_blind_id || !body.encrypted_payload) {
          return new Response(JSON.stringify({ error: 'Missing required transient fields' }), {
            status: 400,
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }

        // A6: Strictly reject plaintext payloads — ONLY valid WD1: or WD1M: envelopes allowed!
        if (!isWd1TextEnvelope(body.encrypted_payload)) {
          return new Response(
            JSON.stringify({ error: 'ERR_PLAINTEXT_FORBIDDEN: Payload must be a valid WD1/WD1M envelope' }),
            {
              status: 400,
              headers: { 'Content-Type': 'application/json', ...corsHeaders },
            }
          );
        }

        // Y4 / A8: Sender identity is ALWAYS taken from the verified P-256 signature
        const verifiedSenderBlindId = caller.blindId;
        if (
          body.sender_blind_id &&
          body.sender_blind_id.trim().toLowerCase() !== verifiedSenderBlindId
        ) {
          return new Response(JSON.stringify({ error: 'Forbidden: sender_blind_id mismatch' }), {
            status: 403,
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }

        const effectiveEnterpriseId =
          String(body.enterprise_blind_id || body.tenant_blind_id || caller.effectiveEnterpriseBlindId || 'default').trim();

        // Dispatch-layer attachment limit verification
        const allR2Keys = parseR2KeyList(body.attachment_r2_key, body.attachment_r2_chunks);
        const reportedCount = Number(body.attachment_count || 0);
        const reportedBytes = Number(body.attachment_total_bytes || 0);
        const hasAttachmentSignal = allR2Keys.length > 0 || reportedCount > 0 || reportedBytes > 0;
        if (hasAttachmentSignal) {
          const limits = await resolveTenantAttachmentLimits(env.DB, effectiveEnterpriseId);
          const effectiveCount = Math.max(reportedCount, allR2Keys.length > 0 ? 1 : 0);
          if (effectiveCount > limits.no_attachment_limit || reportedBytes > limits.maxBytes) {
            await writeSystemLog(env.DB, {
              module: body.ticket_type === 'discussion' ? 'whitedesk.discussion' : 'whitedesk.ticket',
              event_code: 'DISPATCH_LIMIT_REJECTED',
              severity: 'warn',
              platform: body.client_platform || 'worker',
              actor_blind_id: verifiedSenderBlindId,
              actor_role: caller.role,
              description: 'Message dispatch rejected: attachment count or total size exceeded tenant limit.',
              meta: {
                plan_id: limits.planId,
                limit_mb: limits.file_transfer_limit,
                max_count: limits.no_attachment_limit,
                reported_count: effectiveCount,
                reported_bytes: reportedBytes,
              },
            });
            return new Response(
              JSON.stringify({
                error: 'ERR_WORKER_ATTACHMENT_LIMIT_EXCEEDED',
                limit_mb: limits.file_transfer_limit,
                max_count: limits.no_attachment_limit,
              }),
              {
                status: 413,
                headers: { 'Content-Type': 'application/json', ...corsHeaders },
              }
            );
          }
        }

        const storedR2Key =
          allR2Keys.length > 1
            ? JSON.stringify(allR2Keys)
            : (allR2Keys[0] || body.attachment_r2_key || null);

        const id = body.id || 'msg_' + crypto.randomUUID().replace(/-/g, '').substring(0, 16);
        const now = Date.now();
        const ttlHours = 72;
        const expiresAt = body.expires_at || (now + ttlHours * 3600 * 1000);
        const ticketType = body.ticket_type || 'ticket';
        const threadId = body.thread_id || null;
        const isUnassigned = body.is_unassigned ? 1 : 0;
        const keyEnvelopes = typeof body.key_envelopes === 'object' ? JSON.stringify(body.key_envelopes) : (body.key_envelopes || null);
        const pendingAdmins = typeof body.pending_admins === 'object' ? JSON.stringify(body.pending_admins) : (body.pending_admins || null);

        try {
          const stmts: D1PreparedStatement[] = [
            env.DB.prepare(`
              INSERT INTO transient_messages (
                id, ticket_id, ticket_type, thread_id, enterprise_blind_id, org_id, app_id, category,
                is_unassigned, needs_reencrypt_for, recipient_blind_id, sender_blind_id, sender_pub_key,
                encrypted_payload, key_envelopes, pending_admins, attachment_r2_key, created_at, expires_at
              )
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).bind(
              id,
              body.ticket_id,
              ticketType,
              threadId,
              effectiveEnterpriseId,
              body.org_id || caller.orgId || 'default',
              body.app_id || caller.appId || 'whitedesk',
              body.category || null,
              isUnassigned,
              body.recipient_blind_id.trim().toLowerCase(),
              verifiedSenderBlindId,
              caller.publicKeyHex,
              body.encrypted_payload,
              keyEnvelopes,
              pendingAdmins,
              storedR2Key,
              now,
              expiresAt
            ),
          ];

          // If this dispatch is a re-encryption replacement for a rotated admin, delete the old row ONLY now! (Section 7.4)
          if (body.replaces_message_id) {
            stmts.push(
              env.DB.prepare(
                'DELETE FROM transient_messages WHERE id = ? AND sender_blind_id = ? AND needs_reencrypt_for IS NOT NULL'
              ).bind(String(body.replaces_message_id), verifiedSenderBlindId)
            );
          }

          await env.DB.batch(stmts);
        } catch (dbErr) {
          if (allR2Keys.length > 0 && env.BUCKET) {
            for (const rk of allR2Keys) {
              try { await env.BUCKET.delete(rk); } catch {}
            }
          }
          throw dbErr;
        }

        return new Response(JSON.stringify({ success: true, id, expiresAt }), {
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      } catch (err: any) {
        return new Response(JSON.stringify({ error: err.message }), {
          status: 500,
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      }
    }

    if (request.method === 'GET' && url.pathname === '/api/relay/inbox') {
      try {
        if (!env.DB) return new Response(JSON.stringify({ messages: [] }), { headers: corsHeaders });
        await ensureD1Schema(env.DB);

        // K3 / B2: Strictly require signed P-256 authentication; ignore ?all=true and ?is_founder=true query spoofing!
        const auth = await authenticateSignedRequest(request, env.DB);
        if (!auth.ok) {
          return new Response(JSON.stringify({ error: auth.error, messages: [] }), {
            status: auth.status,
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }
        const caller = auth.caller;
        const ticketId = url.searchParams.get('ticket_id');

        const allowedRecipientIds = new Set<string>([caller.blindId]);
        if (caller.isActiveAdmin && caller.adminEnterpriseBlindId) {
          allowedRecipientIds.add(caller.adminEnterpriseBlindId.toLowerCase());
        }
        if (caller.isActiveAdmin && caller.role === 'founder') {
          allowedRecipientIds.add('blind_thewhite_root');
        }

        const idList = Array.from(allowedRecipientIds);
        const placeholders = idList.map(() => '?').join(',');
        const pendingPattern = `%"${caller.blindId}"%`;

        let query = '';
        const params: any[] = [];

        if (caller.isActiveAdmin && caller.role === 'founder') {
          // Verified Founder (from D1, never from URL query) can see own messages + root_support + pool
          if (ticketId) {
            query = `SELECT * FROM transient_messages
                     WHERE ticket_id = ?
                       AND (recipient_blind_id IN (${placeholders}) OR pending_admins LIKE ? OR is_unassigned = 1)
                     ORDER BY created_at ASC LIMIT 100;`;
            params.push(ticketId, ...idList, pendingPattern);
          } else {
            query = `SELECT * FROM transient_messages
                     WHERE (recipient_blind_id IN (${placeholders}) OR pending_admins LIKE ? OR is_unassigned = 1)
                     ORDER BY created_at ASC LIMIT 100;`;
            params.push(...idList, pendingPattern);
          }
        } else if (caller.isActiveAdmin && caller.adminEnterpriseBlindId) {
          // Verified enterprise admin sees messages addressed to self, own enterprise pool, or discussions where self is pending
          if (ticketId) {
            query = `SELECT * FROM transient_messages
                     WHERE ticket_id = ?
                       AND (
                         recipient_blind_id = ?
                         OR (enterprise_blind_id = ? AND is_unassigned = 1)
                         OR (recipient_blind_id = ? AND is_unassigned = 1)
                         OR (enterprise_blind_id = ? AND pending_admins LIKE ?)
                       )
                     ORDER BY created_at ASC LIMIT 100;`;
            params.push(
              ticketId,
              caller.blindId,
              caller.adminEnterpriseBlindId,
              caller.adminEnterpriseBlindId,
              caller.adminEnterpriseBlindId,
              pendingPattern
            );
          } else {
            query = `SELECT * FROM transient_messages
                     WHERE (
                       recipient_blind_id = ?
                       OR (enterprise_blind_id = ? AND is_unassigned = 1)
                       OR (recipient_blind_id = ? AND is_unassigned = 1)
                       OR (enterprise_blind_id = ? AND pending_admins LIKE ?)
                     )
                     ORDER BY created_at ASC LIMIT 100;`;
            params.push(
              caller.blindId,
              caller.adminEnterpriseBlindId,
              caller.adminEnterpriseBlindId,
              caller.adminEnterpriseBlindId,
              pendingPattern
            );
          }
        } else {
          // Normal user: ONLY messages explicitly addressed to their own verified blind_id!
          if (ticketId) {
            query = `SELECT * FROM transient_messages WHERE recipient_blind_id = ? AND ticket_id = ? ORDER BY created_at ASC LIMIT 100;`;
            params.push(caller.blindId, ticketId);
          } else {
            query = `SELECT * FROM transient_messages WHERE recipient_blind_id = ? ORDER BY created_at ASC LIMIT 100;`;
            params.push(caller.blindId);
          }
        }

        const { results } = await env.DB.prepare(query).bind(...params).all();
        return new Response(JSON.stringify({ success: true, messages: results || [] }), {
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      } catch (err: any) {
        return new Response(JSON.stringify({ error: err.message, messages: [] }), {
          status: 500,
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      }
    }

    if (request.method === 'POST' && url.pathname === '/api/relay/ack') {
      try {
        if (!env.DB) return new Response(JSON.stringify({ success: true }), { headers: corsHeaders });
        await ensureD1Schema(env.DB);
        const auth = await authenticateSignedRequest(request, env.DB);
        if (!auth.ok) {
          return new Response(JSON.stringify({ error: auth.error }), {
            status: auth.status,
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }
        const caller = auth.caller;

        const { id, r2_key, r2_keys } = JSON.parse(caller.rawBodyText || '{}') as {
          id?: string;
          r2_key?: string;
          r2_keys?: string[];
        };
        if (!id) {
          return new Response(JSON.stringify({ error: 'Message id required' }), {
            status: 400,
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }

        const row = await env.DB.prepare(
          'SELECT recipient_blind_id, sender_blind_id, enterprise_blind_id, is_unassigned, pending_admins, attachment_r2_key FROM transient_messages WHERE id = ?'
        ).bind(id).first<any>();

        if (!row) {
          return new Response(JSON.stringify({ success: true, vaporized: true, id }), {
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }

        // B6 / Y4: Only the intended recipient, a pending discussion admin, or an enterprise admin claiming a pool ticket may ACK!
        const recBlind = String(row.recipient_blind_id || '').toLowerCase();
        const isDirectRecipient = recBlind === caller.blindId;
        const isPoolAdmin =
          Boolean(row.is_unassigned) &&
          caller.isActiveAdmin &&
          (caller.role === 'founder' || caller.adminEnterpriseBlindId === row.enterprise_blind_id);
        let isPendingAdmin = false;
        let pendingList: string[] = [];
        if (row.pending_admins) {
          try {
            pendingList = JSON.parse(row.pending_admins);
            isPendingAdmin = Array.isArray(pendingList) && pendingList.some((a) => String(a).toLowerCase() === caller.blindId);
          } catch {}
        }

        if (!isDirectRecipient && !isPoolAdmin && !isPendingAdmin) {
          return new Response(JSON.stringify({ error: 'Forbidden: caller is not an authorized recipient of this message' }), {
            status: 403,
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }

        const resolvedR2Key: string | null = row.attachment_r2_key || r2_key || null;

        if (row.pending_admins && isPendingAdmin) {
          const remaining = pendingList.filter((a) => String(a).toLowerCase() !== caller.blindId);
          if (remaining.length === 0) {
            await env.DB.prepare('DELETE FROM transient_messages WHERE id = ?').bind(id).run();
          } else {
            await env.DB.prepare('UPDATE transient_messages SET pending_admins = ? WHERE id = ?')
              .bind(JSON.stringify(remaining), id)
              .run();
            return new Response(JSON.stringify({ success: true, vaporized: false, id, remaining: remaining.length }), {
              headers: { 'Content-Type': 'application/json', ...corsHeaders },
            });
          }
        } else {
          await env.DB.prepare('DELETE FROM transient_messages WHERE id = ?').bind(id).run();
        }

        const keysToBurn = parseR2KeyList(resolvedR2Key, r2_keys);
        if (keysToBurn.length > 0 && env.BUCKET) {
          try {
            let canBurn = true;
            if (resolvedR2Key) {
              const refCheck = await env.DB.prepare(
                'SELECT COUNT(*) AS cnt FROM transient_messages WHERE attachment_r2_key = ?'
              ).bind(resolvedR2Key).first<{ cnt: number }>();
              if (refCheck && Number(refCheck.cnt || 0) > 0) {
                canBurn = false;
              }
            }
            if (canBurn) {
              for (const k of keysToBurn) {
                try { await env.BUCKET.delete(k); } catch {}
              }
            }
          } catch {}
        }

        return new Response(JSON.stringify({ success: true, vaporized: true, id, burned_keys: keysToBurn.length }), {
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      } catch (err: any) {
        return new Response(JSON.stringify({ error: err.message }), {
          status: 500,
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      }
    }

    // 24 MB Multi-Part Binary Chunk Upload (/api/relay/upload-chunk & /api/attachment/chunk — Signed Auth)
    if (request.method === 'POST' && (url.pathname === '/api/relay/upload-chunk' || url.pathname === '/api/attachment/chunk')) {
      try {
        if (!env.BUCKET) throw new Error('R2 Bucket binding unavailable');
        if (!env.DB) throw new Error('D1 DB binding unavailable');
        await ensureD1Schema(env.DB);

        const arrayBuffer = await request.arrayBuffer();
        const auth = await authenticateSignedRequest(request, env.DB, {
          preReadBodyBytes: new Uint8Array(arrayBuffer),
        });
        if (!auth.ok) {
          return new Response(JSON.stringify({ error: auth.error }), {
            status: auth.status,
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }
        const caller = auth.caller;

        const tenantBlindId = request.headers.get('x-tenant-blind-id') || caller.effectiveEnterpriseBlindId || '';
        const actorBlindId = caller.blindId;
        const actorRole = caller.role;
        const clientPlatform = (request.headers.get('x-client-platform') || 'mobile') as 'desktop' | 'mobile' | 'web' | 'worker';
        const totalBytes = Number(request.headers.get('x-total-bytes') || 0);
        const attachmentCount = Number(request.headers.get('x-attachment-count') || 1);
        const contentLength = arrayBuffer.byteLength;

        if (contentLength > MAX_R2_CHUNK_BYTES + 1024) {
          await writeSystemLog(env.DB, {
            module: 'whitedesk.attachment',
            event_code: 'CHUNK_UPLOAD_REJECTED',
            severity: 'warn',
            platform: clientPlatform,
            actor_blind_id: actorBlindId,
            actor_role: actorRole,
            description: 'Chunk upload exceeded 24 MB binary chunk boundary.',
            meta: { content_length: contentLength, max_chunk_bytes: MAX_R2_CHUNK_BYTES },
          });
          return new Response(
            JSON.stringify({ error: 'ERR_WORKER_ATTACHMENT_LIMIT_EXCEEDED', max_chunk_bytes: MAX_R2_CHUNK_BYTES }),
            { status: 413, headers: { 'Content-Type': 'application/json', ...corsHeaders } }
          );
        }

        const limits = await resolveTenantAttachmentLimits(env.DB, tenantBlindId);
        if (attachmentCount > limits.no_attachment_limit || totalBytes > limits.maxBytes || contentLength > limits.maxBytes + 1024) {
          await writeSystemLog(env.DB, {
            module: 'whitedesk.attachment',
            event_code: 'CHUNK_UPLOAD_REJECTED',
            severity: 'warn',
            platform: clientPlatform,
            actor_blind_id: actorBlindId,
            actor_role: actorRole,
            description: 'Chunk upload rejected: attachment count or total size exceeded tenant limit.',
            meta: {
              plan_id: limits.planId,
              limit_mb: limits.file_transfer_limit,
              max_count: limits.no_attachment_limit,
              total_bytes: totalBytes,
              attachment_count: attachmentCount,
            },
          });
          return new Response(
            JSON.stringify({
              error: 'ERR_WORKER_ATTACHMENT_LIMIT_EXCEEDED',
              limit_mb: limits.file_transfer_limit,
              max_count: limits.no_attachment_limit,
            }),
            { status: 413, headers: { 'Content-Type': 'application/json', ...corsHeaders } }
          );
        }

        const requestedKey = (request.headers.get('x-chunk-key') || '').trim().replace(/^\/+/, '');
        const safeKey =
          requestedKey && /^tickets\/[a-zA-Z0-9._\-\/]+\.enc$/.test(requestedKey) && !requestedKey.includes('..')
            ? requestedKey
            : `tickets/misc/att_${crypto.randomUUID().replace(/-/g, '')}_p000.enc`;

        await env.BUCKET.put(safeKey, arrayBuffer, {
          httpMetadata: { contentType: 'application/octet-stream' },
          customMetadata: { uploader: caller.blindId },
        });
        return new Response(JSON.stringify({ success: true, r2_key: safeKey, byte_length: arrayBuffer.byteLength }), {
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      } catch (err: any) {
        return new Response(JSON.stringify({ error: err.message }), {
          status: 500,
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      }
    }

    // Abort cleanup for failed multi-part R2 chunk uploads (Signed Auth + uploader ownership check)
    if (request.method === 'POST' && url.pathname === '/api/relay/cleanup-chunks') {
      try {
        if (!env.BUCKET || !env.DB) return new Response(JSON.stringify({ success: true }), { headers: { 'Content-Type': 'application/json', ...corsHeaders } });
        await ensureD1Schema(env.DB);
        const auth = await authenticateSignedRequest(request, env.DB);
        if (!auth.ok) {
          return new Response(JSON.stringify({ error: auth.error }), {
            status: auth.status,
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }
        const body = JSON.parse(auth.caller.rawBodyText || '{}') as { r2_keys?: string[] };
        const keys = parseR2KeyList(null, body.r2_keys);
        let deleted = 0;
        for (const k of keys) {
          try {
            const head = await env.BUCKET.head(k);
            if (head && head.customMetadata?.uploader === auth.caller.blindId) {
              await env.BUCKET.delete(k);
              deleted++;
            }
          } catch {}
        }
        return new Response(JSON.stringify({ success: true, deleted }), {
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      } catch (err: any) {
        return new Response(JSON.stringify({ error: err.message }), {
          status: 500,
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      }
    }

    if (request.method === 'POST' && url.pathname === '/api/relay/upload-attachment') {
      try {
        if (!env.BUCKET || !env.DB) throw new Error('R2/D1 binding unavailable');
        await ensureD1Schema(env.DB);
        const rawBuf = await request.arrayBuffer();
        const auth = await authenticateSignedRequest(request, env.DB, {
          preReadBodyBytes: new Uint8Array(rawBuf),
        });
        if (!auth.ok) {
          return new Response(JSON.stringify({ error: auth.error }), {
            status: auth.status,
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }
        const key = 'att_' + crypto.randomUUID().replace(/-/g, '') + '.bin';
        const contentTypeHeader = request.headers.get('content-type') || 'application/octet-stream';

        if (contentTypeHeader.includes('application/json')) {
          const jsonBody = JSON.parse(auth.caller.rawBodyText || '{}') as { base64?: string; data?: string; content_type?: string };
          const base64Data = (jsonBody.base64 || jsonBody.data || '').trim();
          const targetMime = jsonBody.content_type || 'application/octet-stream';

          let bytes: Uint8Array;
          if (targetMime === 'application/json' || base64Data.startsWith('[') || base64Data.startsWith('{')) {
            bytes = new TextEncoder().encode(base64Data);
          } else {
            try {
              const clean = base64Data.replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
              const binaryStr = atob(clean);
              bytes = new Uint8Array(binaryStr.length);
              for (let i = 0; i < binaryStr.length; i++) {
                bytes[i] = binaryStr.charCodeAt(i);
              }
            } catch {
              bytes = new TextEncoder().encode(base64Data);
            }
          }

          await env.BUCKET.put(key, bytes, {
            httpMetadata: { contentType: targetMime },
            customMetadata: { uploader: auth.caller.blindId },
          });
        } else {
          await env.BUCKET.put(key, rawBuf, {
            httpMetadata: { contentType: contentTypeHeader },
            customMetadata: { uploader: auth.caller.blindId },
          });
        }

        return new Response(JSON.stringify({ success: true, r2_key: key }), {
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      } catch (err: any) {
        return new Response(JSON.stringify({ error: err.message }), {
          status: 500,
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      }
    }

    if (request.method === 'GET' && url.pathname.startsWith('/api/relay/attachment/')) {
      try {
        if (!env.BUCKET || !env.DB) return new Response('R2/D1 unavailable', { status: 503, headers: corsHeaders });
        await ensureD1Schema(env.DB);
        const auth = await authenticateSignedRequest(request, env.DB);
        if (!auth.ok) {
          return new Response(JSON.stringify({ error: auth.error }), {
            status: auth.status,
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }
        const key = decodeURIComponent(url.pathname.replace('/api/relay/attachment/', ''));
        const object = await env.BUCKET.get(key);
        if (!object) {
          return new Response('Attachment already vaporized or not found', { status: 404, headers: corsHeaders });
        }

        const format = url.searchParams.get('format');
        const accept = request.headers.get('accept') || '';

        if (format === 'base64' || accept.includes('application/json')) {
          const contentType = object.httpMetadata?.contentType || 'application/octet-stream';
          if (contentType === 'application/json') {
            const text = await object.text();
            return new Response(JSON.stringify({ success: true, base64: text, content_type: 'application/json' }), {
              headers: { 'Content-Type': 'application/json', ...corsHeaders },
            });
          }

          const arrayBuffer = await object.arrayBuffer();
          const bytes = new Uint8Array(arrayBuffer);
          let binary = '';
          const chunkSize = 0x8000;
          for (let i = 0; i < bytes.length; i += chunkSize) {
            binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize) as any);
          }
          const base64 = btoa(binary);
          return new Response(JSON.stringify({ success: true, base64, content_type: contentType }), {
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }

        const headers = new Headers(corsHeaders);
        object.writeHttpMetadata(headers);
        headers.set('etag', object.httpEtag);
        return new Response(object.body, { headers });
      } catch (err: any) {
        return new Response('Error retrieving attachment', { status: 500, headers: corsHeaders });
      }
    }

    // =========================================================================
    // 7. UNIFIED ADMIN ROSTER & FAIR LOAD-BALANCING (Signed Auth Required)
    // =========================================================================
    if (request.method === 'POST' && url.pathname === '/api/roster/heartbeat') {
      try {
        if (!env.DB) throw new Error('D1 DB binding unavailable');
        await ensureD1Schema(env.DB);
        const auth = await authenticateSignedRequest(request, env.DB);
        if (!auth.ok) {
          return new Response(JSON.stringify({ error: auth.error }), {
            status: auth.status,
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }
        const caller = auth.caller;

        // Y1: NEVER insert a new admin via heartbeat! Caller MUST already be an existing admin in D1!
        const existing = await env.DB.prepare(
          'SELECT white_id, blind_id, enterprise_blind_id, counter, is_active, alias, role FROM whitedesk_admins WHERE white_id = ? OR blind_id = ? LIMIT 1'
        ).bind(caller.blindId, caller.blindId).first<any>();

        if (!existing) {
          return new Response(JSON.stringify({ error: 'Forbidden: caller is not a registered admin' }), {
            status: 403,
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }

        const body = JSON.parse(caller.rawBodyText || '{}') as any;
        const now = Date.now();
        const entBlindId = String(existing.enterprise_blind_id || 'default');
        const openTickets = typeof body.open_tickets === 'number' ? Math.max(0, Math.floor(body.open_tickets)) : 0;
        let isActive = typeof body.is_active === 'number' ? (body.is_active ? 1 : 0) : 1;
        let snoozeUntil = typeof body.snooze_until === 'number' ? body.snooze_until : 0;

        if (snoozeUntil > 0 && now >= snoozeUntil) {
          isActive = 1;
          snoozeUntil = 0;
        }

        let counter = Number(existing.counter ?? 0);
        if (existing.is_active === 0 && isActive === 1) {
          const minRes = await env.DB.prepare(`
            SELECT MIN(counter) as min_counter FROM whitedesk_admins
            WHERE enterprise_blind_id = ? AND is_active = 1 AND date_time > ?
          `).bind(entBlindId, now - 180_000).first<{ min_counter: number | null }>();

          if (minRes && minRes.min_counter !== null && typeof minRes.min_counter === 'number') {
            const minC = minRes.min_counter;
            if (counter < minC) counter = minC + Math.floor(0.20 * minC);
          }
        }

        await env.DB.prepare(`
          UPDATE whitedesk_admins
          SET open_tickets = ?,
              counter = ?,
              is_active = ?,
              snooze_until = ?,
              date_time = ?,
              pub_key = ?
          WHERE white_id = ?
        `).bind(openTickets, counter, isActive, snoozeUntil, now, caller.publicKeyHex, existing.white_id).run();

        return new Response(JSON.stringify({ success: true, blind_id: caller.blindId, is_active: isActive, counter, snooze_until: snoozeUntil }), {
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      } catch (err: any) {
        return new Response(JSON.stringify({ error: err.message }), {
          status: 500,
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      }
    }

    if (request.method === 'POST' && url.pathname === '/api/tickets/allocate') {
      try {
        if (!env.DB) return new Response(JSON.stringify({ success: true, assigned_admin_blind_id: 'unassigned' }), { headers: corsHeaders });
        await ensureD1Schema(env.DB);
        const auth = await authenticateSignedRequest(request, env.DB);
        if (!auth.ok) {
          return new Response(JSON.stringify({ error: auth.error }), {
            status: auth.status,
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }
        const caller = auth.caller;
        const body = JSON.parse(caller.rawBodyText || '{}') as any;
        const now = Date.now();
        const entBlindId = String(body.enterprise_blind_id || caller.effectiveEnterpriseBlindId || '').trim();
        if (!entBlindId || !canCallerAccessTenant(caller, entBlindId, false)) {
          return new Response(JSON.stringify({ error: 'Forbidden: cross-tenant allocation denied' }), {
            status: 403,
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }
        const targetOrg = body.org_id && body.org_id !== 'all' && body.org_id !== 'global' ? body.org_id.trim() : null;
        const targetCategory = (body.category || '').toLowerCase().trim();

        // Only allocate to real active admins with a valid registered P-256 public key (never pre-registrations — O9!)
        let query = `
          SELECT COALESCE(blind_id, white_id) AS blind_id, white_id, alias AS name, enterprise_blind_id,
                 org_id, app_id, categories, pub_key, authority_sig, signed_by_blind_id, signed_by_pub_key, signed_at,
                 open_tickets, counter, is_active, snooze_until, date_time
          FROM whitedesk_admins
          WHERE enterprise_blind_id = ?
            AND is_active = 1
            AND pub_key IS NOT NULL AND pub_key != ''
            AND (snooze_until = 0 OR snooze_until <= ?)
        `;
        const params: any[] = [entBlindId, now];
        if (targetOrg) {
          query += ` AND (org_id = ? OR org_id = 'default' OR org_id = 'all')`;
          params.push(targetOrg);
        }
        query += ` ORDER BY counter ASC, open_tickets ASC, date_time DESC`;

        const { results } = await env.DB.prepare(query).bind(...params).all<any>();
        let candidate: any = null;
        if (results && results.length > 0) {
          if (targetCategory && targetCategory !== 'general') {
            candidate = results.find((adm: any) => {
              try {
                const arr = JSON.parse(adm.categories || '[]');
                return Array.isArray(arr) && (arr.includes(targetCategory) || arr.includes('general') || arr.includes('all'));
              } catch {
                return true;
              }
            }) || results[0];
          } else {
            candidate = results[0];
          }
        }

        if (candidate) {
          const normalizedAdminBlindId = String(candidate.blind_id || candidate.white_id).toLowerCase();
          const nextCounter = (candidate.counter || 0) + 1;
          const nextOpen = (candidate.open_tickets || 0) + 1;
          await env.DB.prepare(`
            UPDATE whitedesk_admins
            SET counter = ?, open_tickets = ?, blind_id = ?
            WHERE white_id = ? OR blind_id = ?
          `).bind(nextCounter, nextOpen, normalizedAdminBlindId, candidate.white_id || candidate.blind_id, normalizedAdminBlindId).run();

          return new Response(JSON.stringify({
            success: true,
            assigned_admin_blind_id: normalizedAdminBlindId,
            assigned_admin_pub_key: candidate.pub_key,
            name: candidate.name,
            counter: nextCounter,
            open_tickets: nextOpen,
          }), { headers: { 'Content-Type': 'application/json', ...corsHeaders } });
        }

        return new Response(JSON.stringify({ success: true, assigned_admin_blind_id: 'unassigned', name: null }), {
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      } catch (err: any) {
        return new Response(JSON.stringify({ error: err.message }), {
          status: 500,
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      }
    }

    if (request.method === 'POST' && url.pathname === '/api/tickets/reissue-twin') {
      try {
        if (!env.DB) throw new Error('D1 DB binding unavailable');
        await ensureD1Schema(env.DB);
        const auth = await authenticateSignedRequest(request, env.DB);
        if (!auth.ok) {
          return new Response(JSON.stringify({ error: auth.error }), {
            status: auth.status,
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }
        const caller = auth.caller;
        const body = JSON.parse(caller.rawBodyText || '{}') as any;
        if (!isWd1TextEnvelope(body?.twin_a?.encrypted_payload) || !isWd1TextEnvelope(body?.twin_b?.encrypted_payload)) {
          return new Response(JSON.stringify({ error: 'ERR_PLAINTEXT_FORBIDDEN: Twin payloads must be WD1 envelopes' }), {
            status: 400,
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }
        const now = Date.now();
        const expiresAt = now + 72 * 3600 * 1000;
        const twinAId = body.twin_a.id || 'msg_' + crypto.randomUUID().replace(/-/g, '').substring(0, 16);
        const twinBId = body.twin_b.id || 'msg_' + crypto.randomUUID().replace(/-/g, '').substring(0, 16);

        await env.DB.batch([
          env.DB.prepare(`
            INSERT INTO transient_messages (id, ticket_id, enterprise_blind_id, recipient_blind_id, sender_blind_id, sender_pub_key, encrypted_payload, attachment_r2_key, created_at, expires_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).bind(twinAId, body.twin_a.ticket_id, body.enterprise_blind_id || caller.effectiveEnterpriseBlindId || 'default', body.twin_a.recipient_blind_id, caller.blindId, caller.publicKeyHex, body.twin_a.encrypted_payload, body.twin_a.attachment_r2_key || null, now, expiresAt),
          env.DB.prepare(`
            INSERT INTO transient_messages (id, ticket_id, enterprise_blind_id, recipient_blind_id, sender_blind_id, sender_pub_key, encrypted_payload, attachment_r2_key, created_at, expires_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).bind(twinBId, body.twin_b.ticket_id, body.enterprise_blind_id || caller.effectiveEnterpriseBlindId || 'default', body.twin_b.recipient_blind_id, caller.blindId, caller.publicKeyHex, body.twin_b.encrypted_payload, body.twin_b.attachment_r2_key || null, now, expiresAt),
        ]);

        if (body.old_admin_blind_id) {
          await env.DB.prepare('UPDATE whitedesk_admins SET counter = MAX(0, counter - 1), open_tickets = MAX(0, open_tickets - 1) WHERE white_id = ? OR blind_id = ?')
            .bind(body.old_admin_blind_id, body.old_admin_blind_id)
            .run();
        }
        if (body.new_admin_blind_id && body.new_admin_blind_id !== 'unassigned') {
          await env.DB.prepare('UPDATE whitedesk_admins SET counter = counter + 1, open_tickets = open_tickets + 1 WHERE white_id = ? OR blind_id = ?')
            .bind(body.new_admin_blind_id, body.new_admin_blind_id)
            .run();
        }

        return new Response(JSON.stringify({ success: true, twin_a_id: twinAId, twin_b_id: twinBId }), {
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      } catch (err: any) {
        return new Response(JSON.stringify({ error: err.message }), {
          status: 500,
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      }
    }

    if (request.method === 'GET' && url.pathname === '/api/roster/list') {
      try {
        if (!env.DB) return new Response(JSON.stringify({ roster: [] }), { headers: corsHeaders });
        await ensureD1Schema(env.DB);
        const auth = await authenticateSignedRequest(request, env.DB);
        if (!auth.ok) {
          return new Response(JSON.stringify({ error: auth.error, roster: [] }), {
            status: auth.status,
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }
        const caller = auth.caller;
        const entBlindId = (url.searchParams.get('enterprise_blind_id') || caller.effectiveEnterpriseBlindId || '').trim();
        if (!entBlindId || !canCallerAccessTenant(caller, entBlindId, false)) {
          return new Response(JSON.stringify({ error: 'Forbidden: cross-tenant roster denied', roster: [] }), {
            status: 403,
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }
        const now = Date.now();

        const { results } = await env.DB.prepare(`
          SELECT COALESCE(a.blind_id, a.white_id) AS blind_id, a.alias AS name, a.enterprise_blind_id,
                 a.org_id, a.app_id, a.categories, a.pub_key,
                 a.authority_sig, a.signed_by_blind_id, a.signed_by_pub_key, a.signed_at,
                 a.open_tickets, a.counter, a.is_active, a.snooze_until, a.date_time, a.role,
                 e.org_pub AS enterprise_org_pub
          FROM whitedesk_admins a
          LEFT JOIN whitedesk_enterprises e ON a.enterprise_blind_id = e.enterprise_blind_id
          WHERE a.enterprise_blind_id = ? OR a.role = 'founder'
          ORDER BY a.counter ASC, a.alias ASC
        `).bind(entBlindId).all<any>();

        const roster = (results || []).map((adm: any) => ({
          ...adm,
          blind_id: String(adm.blind_id || '').toLowerCase(),
          is_online: adm.date_time >= now - 120_000 && adm.is_active === 1,
        }));

        return new Response(JSON.stringify({ success: true, roster }), {
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      } catch (err: any) {
        return new Response(JSON.stringify({ error: err.message, roster: [] }), {
          status: 500,
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      }
    }

    if (request.method === 'POST' && url.pathname === '/api/tickets/claim-next-pool') {
      try {
        if (!env.DB) return new Response(JSON.stringify({ error: 'DB not available' }), { status: 500, headers: corsHeaders });
        await ensureD1Schema(env.DB);
        const auth = await authenticateSignedRequest(request, env.DB);
        if (!auth.ok) {
          return new Response(JSON.stringify({ error: auth.error }), {
            status: auth.status,
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }
        const caller = auth.caller;
        const body = JSON.parse(caller.rawBodyText || '{}') as any;
        const entBlindId = String(body.enterprise_blind_id || caller.adminEnterpriseBlindId || '').trim();
        if (!caller.isActiveAdmin || !canCallerAccessTenant(caller, entBlindId, true)) {
          return new Response(JSON.stringify({ error: 'Forbidden: active enterprise admin required' }), {
            status: 403,
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }

        // O1 FIX: Query structured `is_unassigned = 1` column instead of searching inside ciphertext!
        // Never mutate `encrypted_payload` (it is a WD1M: E2EE envelope sealed to all active enterprise admins).
        const candidate = await env.DB.prepare(`
          SELECT * FROM transient_messages
          WHERE (enterprise_blind_id = ? OR recipient_blind_id = ?)
            AND is_unassigned = 1
          ORDER BY created_at ASC LIMIT 1
        `).bind(entBlindId, entBlindId).first<any>();

        if (!candidate) {
          return new Response(JSON.stringify({ success: true, claimed: false, message: 'Pool is empty' }), {
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }

        const claimRes = await env.DB.prepare(
          'UPDATE transient_messages SET recipient_blind_id = ?, is_unassigned = 0 WHERE id = ? AND is_unassigned = 1'
        ).bind(caller.blindId, candidate.id).run();

        if (Number((claimRes as any)?.meta?.changes ?? 0) === 0) {
          return new Response(JSON.stringify({ success: true, claimed: false, message: 'Pool ticket already claimed' }), {
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          });
        }

        await env.DB.prepare(
          'UPDATE whitedesk_admins SET counter = counter + 1, open_tickets = open_tickets + 1 WHERE white_id = ? OR blind_id = ?'
        ).bind(caller.blindId, caller.blindId).run();

        return new Response(JSON.stringify({
          success: true,
          claimed: true,
          ticket_id: candidate.ticket_id,
          item: { ...candidate, recipient_blind_id: caller.blindId, is_unassigned: 0 },
        }), { headers: { 'Content-Type': 'application/json', ...corsHeaders } });
      } catch (err: any) {
        return new Response(JSON.stringify({ error: err.message }), {
          status: 500,
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      }
    }

    // =========================================================================
    // 8. DURABLE OBJECT ROUTING (Auth & Real-Time Ephemeral Signaling — Y2 Hardened)
    // =========================================================================
    if (request.method === 'POST' && url.pathname === '/dispatch-action') {
      if (!env.DB) {
        return new Response(JSON.stringify({ error: 'DB unavailable' }), { status: 503, headers: corsHeaders });
      }
      await ensureD1Schema(env.DB);
      const auth = await authenticateSignedRequest(request, env.DB);
      if (!auth.ok) {
        return new Response(JSON.stringify({ error: auth.error }), {
          status: auth.status,
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      }
      const caller = auth.caller;
      const body = JSON.parse(caller.rawBodyText || '{}') as any;
      const targetTenant = String(body.tenantBlindId || url.searchParams.get('tenant') || '').trim();
      if (!canCallerManageTenant(caller, targetTenant)) {
        return new Response(JSON.stringify({ error: 'Forbidden: Global Admin or Founder required to dispatch role signal' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      }
      // Y2: Forward ONLY a lightweight REFRESH_ROLE wakeup signal; target device verifies authoritative role via GET /api/auth/me!
      const wakeupPayload = {
        action: body.action === 'REVOKE' ? 'REVOKE' : 'PROMOTE',
        refreshRequired: true,
        targetWhiteId: String(body.targetWhiteId || '').trim().toLowerCase(),
        tenantBlindId: targetTenant,
        initiatorWhiteId: caller.blindId,
        initiatorRole: caller.role,
        timestamp: Date.now(),
      };
      const doId = env.AUTH_RELAY.idFromName(targetTenant || 'whitedesk_global_cluster');
      const stub = env.AUTH_RELAY.get(doId);
      const doRes = await stub.fetch(
        new Request(request.url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(wakeupPayload),
        })
      );
      const modifiedHeaders = new Headers(doRes.headers);
      modifiedHeaders.set('Access-Control-Allow-Origin', '*');
      return new Response(doRes.body, {
        status: doRes.status,
        statusText: doRes.statusText,
        headers: modifiedHeaders,
      });
    }

    if (url.pathname === '/status') {
      if (!env.DB) {
        return new Response(JSON.stringify({ error: 'DB unavailable' }), { status: 503, headers: corsHeaders });
      }
      await ensureD1Schema(env.DB);
      const auth = await authenticateSignedRequest(request, env.DB);
      if (!auth.ok) {
        return new Response(JSON.stringify({ error: auth.error }), {
          status: auth.status,
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      }
      const reqWhiteId = (url.searchParams.get('whiteId') || '').trim().toLowerCase();
      if (reqWhiteId && reqWhiteId !== auth.caller.blindId && !auth.caller.isActiveAdmin) {
        return new Response(JSON.stringify({ error: 'Forbidden: cannot inspect another user status' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      }
    }

    const tenantBlindId = url.searchParams.get('tenant') || 'whitedesk_global_cluster';
    const doId = env.AUTH_RELAY.idFromName(tenantBlindId);
    const stub = env.AUTH_RELAY.get(doId);

    const response = await stub.fetch(request);
    const modifiedHeaders = new Headers(response.headers);
    modifiedHeaders.set('Access-Control-Allow-Origin', '*');

    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: modifiedHeaders,
    });
  },

  /**
   * Scheduled Cron Trigger (Hourly Vaporization of Expired Ephemeral Items & Codes)
   */
  async scheduled(event: any, env: Env): Promise<void> {
    if (env.DB) {
      try {
        const now = Date.now();
        await purgeExpiredCodesAndPreregs(env.DB, now);
        try {
          await env.DB.prepare('DELETE FROM whitedesk_request_nonces WHERE created_at < ?').bind(now - 600_000).run();
        } catch {}

        // 1. Süresi dolmuş ekli dosyaları önce R2'den temizle (Orphan R2 file engelleme)
        if (env.BUCKET) {
          try {
            const { results: expiredItems } = await env.DB.prepare(
              'SELECT attachment_r2_key FROM transient_messages WHERE expires_at < ? AND attachment_r2_key IS NOT NULL'
            ).bind(now).all<{ attachment_r2_key: string }>();

            for (const item of expiredItems || []) {
              const expiredKeys = parseR2KeyList(item.attachment_r2_key);
              for (const rk of expiredKeys) {
                try {
                  await env.BUCKET.delete(rk);
                } catch {}
              }
            }
          } catch {}
        }

        // 2. Süresi dolan geçici mesaj ve tartışma satırlarını D1'den buharlaştır
        await env.DB.prepare('DELETE FROM transient_messages WHERE expires_at < ?').bind(now).run();

        // 3. 2 dakikadan eski WebRTC sinyal satırlarını buharlaştır
        await env.DB.prepare('DELETE FROM ephemeral_signals WHERE updated_at < ?').bind(now - 120_000).run();
      } catch {}
    }
  },
};
