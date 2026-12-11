-- =============================================================================
-- WHITEDESK SOVEREIGN ARCHITECTURE — %100 CLOUDFLARE D1 (SQLITE EDGE) MASTER SCHEMA
-- =============================================================================
-- Mimari: Tüm Kalıcı (Egemen) ve Geçici (Buharlaşan) Tablolar Tekil Cloudflare D1
--         Veritabanında (`whitedesk_d1_relay` — ID: 3604a42f-2803-4c40-9cde-aad220a20b50)
--         Birleştirilmiştir.
--         Ölü, Yetim ve Güvenlik Riski Taşıyan Tüm Eski Tablolar Tasfiye Edilmiştir.
-- =============================================================================

-- Tasfiye Edilen Eski / Ölü Tabloların Temizliği
DROP TABLE IF EXISTS admin_roster;
DROP VIEW IF EXISTS whitedesk_tenant_licenses;
DROP TABLE IF EXISTS whitedesk_tenant_licenses;
DROP TABLE IF EXISTS whitedesk_config;
DROP TABLE IF EXISTS whitedesk_system_config;
DROP TABLE IF EXISTS whitedesk_user_preferences;
DROP TABLE IF EXISTS whitedesk_user_devices;
DROP TABLE IF EXISTS whitedesk_desktop_sessions;
DROP TABLE IF EXISTS tenant_configs;
DROP TABLE IF EXISTS whitedesk_genesis_vault;
DROP TABLE IF EXISTS transient_rtc_signals;

-- 1. KİRACILAR & LİSANSLAR / KURUMSAL ÇATI (whitedesk_enterprises)
CREATE TABLE IF NOT EXISTS whitedesk_enterprises (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  enterprise_blind_id TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  description TEXT DEFAULT '',
  org_pub TEXT,
  is_founder_enterprise INTEGER DEFAULT 0,
  is_test_enterprise INTEGER DEFAULT 0, -- set only when created; wdrun may open temporary test identities here
  allow_role_downgrade INTEGER DEFAULT 0, -- wdrun toggle: allows higher-rank devices to claim lower-rank codes for this enterprise
  custom_fields TEXT DEFAULT '[]',
  catalog TEXT DEFAULT '[]',
  advanced_features_config TEXT DEFAULT '{}',
  logo_uri TEXT,
  logo_align TEXT DEFAULT 'left',
  plan_id TEXT DEFAULT 'trial',
  billing_cycle TEXT DEFAULT 'monthly',
  subscription_start_at TEXT DEFAULT (datetime('now')),
  subscription_end_at TEXT DEFAULT (datetime('now', '+7 days')),
  created_at INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000)
);

-- 2. LİSANS PLANLARI (whitedesk_license_plans)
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
);

-- 2.5 GENEL ZERO-KNOWLEDGE SİSTEM LOGU (whitedesk_system_logs)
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
  created_at INTEGER NOT NULL,
  enterprise_blind_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_whitedesk_syslogs_created ON whitedesk_system_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_whitedesk_syslogs_enterprise ON whitedesk_system_logs(enterprise_blind_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_whitedesk_syslogs_module ON whitedesk_system_logs(module, created_at DESC);

-- 2.6 P-256 AÇIK ANAHTAR DİZİNİ VE TEKRAR SALDIRISI KORUMASI (whitedesk_public_keys & whitedesk_request_nonces)
CREATE TABLE IF NOT EXISTS whitedesk_public_keys (
  blind_id TEXT PRIMARY KEY,
  pub_key TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS whitedesk_request_nonces (
  nonce TEXT PRIMARY KEY,
  blind_id TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_whitedesk_nonces_created ON whitedesk_request_nonces(created_at);

-- 3. UYGULAMALAR (whitedesk_apps)
CREATE TABLE IF NOT EXISTS whitedesk_apps (
  app_id TEXT NOT NULL,
  enterprise_blind_id TEXT NOT NULL DEFAULT 'default',
  unit_id TEXT DEFAULT 'default',
  app_blind_id TEXT,
  name TEXT NOT NULL,
  description TEXT,
  icon TEXT DEFAULT 'HelpCircle',
  is_active INTEGER DEFAULT 1,
  created_at INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  PRIMARY KEY (enterprise_blind_id, app_id)
);

-- 4. BİRİMLER (whitedesk_units)
CREATE TABLE IF NOT EXISTS whitedesk_units (
  unit_id TEXT NOT NULL,
  enterprise_blind_id TEXT NOT NULL,
  name TEXT NOT NULL,
  public_key TEXT,
  created_by TEXT,
  created_at INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  PRIMARY KEY (enterprise_blind_id, unit_id)
);

-- 5. DİNAMİK DEPARTMAN KATEGORİLERİ (whitedesk_categories)
CREATE TABLE IF NOT EXISTS whitedesk_categories (
  category_id TEXT NOT NULL,
  enterprise_blind_id TEXT NOT NULL DEFAULT 'default',
  unit_id TEXT NOT NULL DEFAULT 'default',
  app_id TEXT NOT NULL DEFAULT 'all',
  scope_type TEXT NOT NULL DEFAULT 'app',
  name_tr TEXT,
  name_en TEXT,
  categories TEXT DEFAULT '[]',
  is_active INTEGER DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (enterprise_blind_id, category_id)
);

-- 6. BİRLEŞİK YÖNETİCİLER / TEMSİLCİLER & İMZALI YETKİ ZİNCİRİ TABLOSU (whitedesk_admins)
CREATE TABLE IF NOT EXISTS whitedesk_admins (
  white_id TEXT PRIMARY KEY,
  blind_id TEXT,
  enterprise_blind_id TEXT NOT NULL DEFAULT 'default',
  alias TEXT,
  is_custom_alias INTEGER DEFAULT 0,
  role TEXT NOT NULL DEFAULT 'admin',
  pub_key TEXT,
  authority_sig TEXT,
  signed_by_blind_id TEXT,
  signed_by_pub_key TEXT,
  signed_at INTEGER,
  granted_by TEXT,
  unit_id TEXT DEFAULT 'default',
  app_id TEXT DEFAULT 'all',
  categories TEXT DEFAULT '["general"]',
  is_active INTEGER DEFAULT 1,
  duty_status TEXT DEFAULT 'online',
  last_duty_update TEXT DEFAULT (datetime('now')),
  open_tickets INTEGER DEFAULT 0,
  counter INTEGER DEFAULT 0,
  snooze_until INTEGER DEFAULT 0,
  date_time INTEGER DEFAULT 0,
  assigned_tickets_count INTEGER DEFAULT 0,
  last_assigned_at INTEGER DEFAULT 0,
  created_at INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  updated_at TEXT DEFAULT (datetime('now'))
);

-- 6.5 YÖNETİCİ DAVET ÖN KAYITLARI (Kod kullanılana kadar bilet dağıtımına GİRMEZ — O9 koruması)
CREATE TABLE IF NOT EXISTS whitedesk_admin_preregistrations (
  pre_reg_id TEXT PRIMARY KEY,
  enterprise_blind_id TEXT NOT NULL,
  alias TEXT NOT NULL,
  unit_id TEXT DEFAULT 'default',
  app_id TEXT DEFAULT 'all',
  categories TEXT DEFAULT '["all"]',
  expires_at INTEGER NOT NULL,
  created_by TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_whitedesk_prereg_ent ON whitedesk_admin_preregistrations(enterprise_blind_id, expires_at);

-- 7. KÜRESEL YÖNETİCİ ÇİFT ONAY KUYRUĞU (whitedesk_approvals)
CREATE TABLE IF NOT EXISTS whitedesk_approvals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,
  enterprise_blind_id TEXT NOT NULL,
  enterprise_name TEXT,
  candidate_white_id TEXT,
  candidate_blind_id TEXT NOT NULL,
  candidate_pub_key TEXT,
  candidate_alias TEXT,
  target_unit_id TEXT DEFAULT 'default',
  target_app_id TEXT DEFAULT 'whitedesk',
  target_categories TEXT DEFAULT '[]',
  payload TEXT DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending',
  requested_at INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  reviewed_at INTEGER,
  reviewed_by TEXT
);

-- 8. KURUM PERSONELİ BİRİM BAĞLAMALARI VE ENGELLİ LİSTESİ (whitedesk_user_bindings)
CREATE TABLE IF NOT EXISTS whitedesk_user_bindings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_blind_id TEXT UNIQUE NOT NULL,
  pub_key TEXT,
  enterprise_blind_id TEXT NOT NULL,
  unit_id TEXT NOT NULL DEFAULT 'default',
  app_id TEXT NOT NULL DEFAULT 'whitedesk',
  alias TEXT,
  status TEXT NOT NULL DEFAULT 'approved',
  created_at INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000)
);

-- 9. SIFIR-AÇIK-KOD YETKİ VE GEÇİŞ ANAHTARLARI (whitedesk_recovery_hashes)
-- `hash` alanında ASLA açık kod saklanmaz; yalnızca SHA-256 özeti (`sha256:<64hex>`) ve `wdrun` açık anahtarına
-- zarflanmış (`WD1:...`) kopya (`wdrun_sealed_code`) tutulur.
CREATE TABLE IF NOT EXISTS whitedesk_recovery_hashes (
  hash TEXT PRIMARY KEY,
  code_prefix TEXT,
  type TEXT NOT NULL,
  enterprise_blind_id TEXT NOT NULL,
  unit_id TEXT DEFAULT 'default',
  app_id TEXT DEFAULT 'whitedesk',
  categories TEXT DEFAULT '["general"]',
  invited_alias TEXT,
  pre_reg_id TEXT,
  wdrun_sealed_code TEXT,
  target_blind_id TEXT,
  claim_tx_id TEXT,
  used INTEGER DEFAULT 0,
  used_at INTEGER,
  used_by_blind_id TEXT,
  max_uses INTEGER DEFAULT 1,
  uses_count INTEGER DEFAULT 0,
  expires_at INTEGER NOT NULL,
  created_by_blind_id TEXT,
  created_at INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000)
);
CREATE INDEX IF NOT EXISTS idx_whitedesk_hashes_expires ON whitedesk_recovery_hashes(expires_at);
CREATE INDEX IF NOT EXISTS idx_whitedesk_hashes_enterprise ON whitedesk_recovery_hashes(enterprise_blind_id, type);

-- 10. UYGULAMA TESCİL TALEPLERİ (whitedesk_app_requests)
CREATE TABLE IF NOT EXISTS whitedesk_app_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  enterprise_blind_id TEXT NOT NULL DEFAULT '',
  app_id TEXT NOT NULL,
  app_name TEXT NOT NULL,
  description TEXT,
  requestor_id TEXT NOT NULL,
  status TEXT DEFAULT 'pending',
  created_at INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  reviewed_at INTEGER,
  reviewed_by TEXT,
  UNIQUE (enterprise_blind_id, app_id)
);

-- 11. YÖNETİCİ DEĞERLENDİRMELERİ VE PERFORMANS PUANLARI (whitedesk_ticket_ratings)
CREATE TABLE IF NOT EXISTS whitedesk_ticket_ratings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id TEXT NOT NULL,
  enterprise_blind_id TEXT NOT NULL,
  admin_blind_id TEXT NOT NULL,
  admin_white_id TEXT,
  unit_id TEXT DEFAULT 'default',
  score INTEGER NOT NULL CHECK (score >= 1 AND score <= 5),
  feedback_note TEXT,
  created_at INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  UNIQUE (enterprise_blind_id, ticket_id)
);

-- 12. DIŞ UYGULAMA SDK KÖPRÜLERİ (whitedesk_sdk_bridges)
CREATE TABLE IF NOT EXISTS whitedesk_sdk_bridges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bridge_key TEXT UNIQUE NOT NULL,
  enterprise_blind_id TEXT NOT NULL,
  unit_id TEXT DEFAULT 'default',
  app_name TEXT,
  created_at INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  is_active INTEGER DEFAULT 1
);

-- =============================================================================
-- 13–14. BUHARLAŞMA HAVUZU VE GERÇEK ZAMANLI SİNYAL TABLOLARI (D1 EPHEMERAL)
-- =============================================================================

-- 13. Geçici Asenkron Bilet / Tartışma Kuyruğu (ACK sonrası anında silinir)
CREATE TABLE IF NOT EXISTS transient_messages (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL,
  ticket_type TEXT DEFAULT 'ticket',
  thread_id TEXT,
  enterprise_blind_id TEXT,
  unit_id TEXT,
  app_id TEXT,
  category TEXT,
  is_unassigned INTEGER DEFAULT 0,
  needs_reencrypt_for TEXT,
  recipient_blind_id TEXT NOT NULL,
  sender_blind_id TEXT NOT NULL,
  sender_pub_key TEXT,
  encrypted_payload TEXT NOT NULL,
  key_envelopes TEXT,
  pending_admins TEXT,
  attachment_r2_key TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

-- 14. WebRTC Hızlı Sinyalizasyon Tablosu (Anycast D1)
CREATE TABLE IF NOT EXISTS ephemeral_signals (
  room_name TEXT PRIMARY KEY,
  offer_sdp TEXT,
  answer_sdp TEXT,
  signal_type TEXT,
  target_mode TEXT,
  caller_blind_id TEXT,
  callee_blind_id TEXT,
  caller_candidates TEXT DEFAULT '[]',
  callee_candidates TEXT DEFAULT '[]',
  updated_at INTEGER NOT NULL
);

-- =============================================================================
-- PERFORMANS İNDEKSLERİ
-- =============================================================================
CREATE INDEX IF NOT EXISTS idx_whitedesk_approvals_status ON whitedesk_approvals(status);
CREATE INDEX IF NOT EXISTS idx_whitedesk_categories_lookup ON whitedesk_categories(enterprise_blind_id, app_id, is_active);
CREATE INDEX IF NOT EXISTS idx_whitedesk_admins_lookup ON whitedesk_admins(enterprise_blind_id, role, is_active);
CREATE INDEX IF NOT EXISTS idx_whitedesk_admins_alloc ON whitedesk_admins(enterprise_blind_id, unit_id, app_id, is_active, counter);
CREATE INDEX IF NOT EXISTS idx_whitedesk_admins_blind ON whitedesk_admins(blind_id);
CREATE INDEX IF NOT EXISTS idx_whitedesk_admins_role ON whitedesk_admins(role);
CREATE INDEX IF NOT EXISTS idx_whitedesk_bindings_enterprise ON whitedesk_user_bindings(enterprise_blind_id, status);
CREATE INDEX IF NOT EXISTS idx_whitedesk_enterprises_founder ON whitedesk_enterprises(is_founder_enterprise);
CREATE INDEX IF NOT EXISTS idx_whitedesk_ratings_admin ON whitedesk_ticket_ratings(admin_blind_id);
CREATE INDEX IF NOT EXISTS idx_transient_recipient ON transient_messages(recipient_blind_id, created_at);
CREATE INDEX IF NOT EXISTS idx_transient_pool ON transient_messages(enterprise_blind_id, is_unassigned, created_at);
CREATE INDEX IF NOT EXISTS idx_transient_unassigned ON transient_messages(enterprise_blind_id) WHERE is_unassigned = 1;
CREATE INDEX IF NOT EXISTS idx_transient_reencrypt ON transient_messages(sender_blind_id, needs_reencrypt_for);
CREATE INDEX IF NOT EXISTS idx_transient_ticket ON transient_messages(ticket_id);
CREATE INDEX IF NOT EXISTS idx_transient_expires ON transient_messages(expires_at);
CREATE INDEX IF NOT EXISTS idx_signals_updated ON ephemeral_signals(updated_at);

-- =============================================================================
-- VARSAYILAN BAŞLANGIÇ VERİLERİ (SEED DATA)
-- =============================================================================
INSERT OR IGNORE INTO whitedesk_license_plans (id, name, tier_level, monthly_price, annual_price, features, grace_period, grace_period_warning_interval, is_active)
VALUES
  ('trial', 'Ücretsiz Deneme', 0, 0.00, 0.00, '["Ücretsiz deneme süresi","Bütün temel özellikler","Cihazda yerel AES-256 şifreleme","Mobil ve masaüstü istemcileri"]', '3', '12', 1),
  ('core', 'CORE Paketi', 1, 49.00, 39.00, '["Cihazda yerel AES-256 şifreleme","Uçtan uca şifreleme","Sunucuda sıfır veri\nVeriler yerel cihazlarda tutulur","Federal veri hasadı\nTek tuşla verileri merkezde toplama","Cihazda otomatik veri maskeleme","Kör kimlik koruması","Sistem ve hata tanısı ekleme","Çift onaylı yetki kuyruğu","Mobil ve masaüstü istemcileri","Sınırsız operatör ve kullanıcı","Kategori ve organizasyon yönetimi","Dosya ve ekran görüntüsü ekleri","Gelişmiş denetim ve raporlama özellikleri"]', '{"monthly":5,"annual":15}', '{"monthly":24,"annual":48}', 1),
  ('live', 'LIVE Paketi', 2, 129.00, 99.00, '["Bütün temel özellikler","Uzak masaüstü","Bilet içerisinden sesli görüşme","Bilet içerisinden bas-konuş","Telsiz yayını"]', '{"monthly":5,"annual":15}', '{"monthly":24,"annual":48}', 1);

-- 15. FEDERAL VERİ HASADI: imzalı hasat emri ve telefonların teslim durumu. Paketler şifreli olarak R2'de durur,
-- Küresel Yöneticinin telefonu alınca silinir; alınmayan 28 gün sonra silinir.
CREATE TABLE IF NOT EXISTS whitedesk_harvest_jobs (
  job_id TEXT PRIMARY KEY,
  enterprise_blind_id TEXT NOT NULL,
  initiator_blind_id TEXT NOT NULL,
  initiator_pub_key TEXT NOT NULL,
  directive TEXT NOT NULL,
  signature TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS whitedesk_harvest_targets (
  job_id TEXT NOT NULL,
  blind_id TEXT NOT NULL,
  role TEXT NOT NULL,
  alias TEXT,
  status TEXT NOT NULL DEFAULT 'waiting',
  signalled_at INTEGER NOT NULL DEFAULT 0,
  parts INTEGER NOT NULL DEFAULT 0,
  manifest TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (job_id, blind_id)
);

CREATE INDEX IF NOT EXISTS idx_whitedesk_harvest_target ON whitedesk_harvest_targets(blind_id, status);
CREATE INDEX IF NOT EXISTS idx_whitedesk_harvest_initiator ON whitedesk_harvest_jobs(initiator_blind_id);

-- 16. YANIT SÜRESİ (SLA): atanan yöneticinin son yanıt zamanı. Süre dolunca bilet sahibinin telefonu uyandırılır ve
-- bileti sıradaki yönetici için şifreler. Bilet içeriği burada yoktur; ilk yanıtta satır silinir.
CREATE TABLE IF NOT EXISTS whitedesk_ticket_sla (
  ticket_id TEXT PRIMARY KEY,
  enterprise_blind_id TEXT NOT NULL,
  owner_blind_id TEXT NOT NULL,
  admin_blind_id TEXT NOT NULL,
  limit_minutes INTEGER NOT NULL,
  stage INTEGER NOT NULL DEFAULT 0,
  passed_admins TEXT NOT NULL DEFAULT '[]',
  due_at INTEGER NOT NULL,
  signalled INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_whitedesk_ticket_sla_due ON whitedesk_ticket_sla(signalled, due_at);
