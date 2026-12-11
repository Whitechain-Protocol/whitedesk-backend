# 02 — Şema İsim Standardı: Enterprise ve Unit

- **Tarih:** 2026-12-10
- **Durum:**
  - **Aşama A (tenant → enterprise):** kod hazır ve test edildi, deploy edilmedi.
  - **Aşama B:** madde 1 ve 1b (org → unit) canlıda. Madde 2–8 sırada.

---

## 1. Temel kural

| Kavram | Kullanılacak | Kullanılmayacak |
|---|---|---|
| Şirket (en üst düzey) | **enterprise** (`enterprise_blind_id`, `enterprise_name`) | tenant |
| Şirketin alt bölümü | **unit** (`unit_id`); Türkçe arayüzde "Birim" | org, organization (kuruluşun kendisiyle karışıyor) |

Bu kural şemada, Worker'da, wdrun'da, provizyon konsolunda, uygulamada ve arayüz metinlerinde aynen uygulanır.

---

## 2. Aşama A: tenant → enterprise (tamamlandı, canlıda)

### 2.1 Değişen adlar

| Yer | Eski | Yeni |
|---|---|---|
| D1 `whitedesk_user_bindings`, `whitedesk_recovery_hashes`, `whitedesk_approvals` | `tenant_blind_id` | `enterprise_blind_id` |
| D1 `whitedesk_approvals` | `tenant_name` | `enterprise_name` |
| D1 `whitedesk_enterprises` | `is_founder_tenant` | `is_founder_enterprise` |
| D1 indeks | `idx_whitedesk_hashes_tenant` | `idx_whitedesk_hashes_enterprise` |
| Cihaz `config.db` | `tenants` tablosu | `enterprises` |
| Cihaz `config.db` ayar anahtarları | `all_tenants`, `tenant_meta::*` | `all_enterprises`, `enterprise_meta::*` |
| Cihaz indeksleri | `idx_*_tenant` | `idx_*_enterprise` |
| FDH dışa aktarım (`fdh_batches`, `fdh_tickets`) | `tenant_blind_id`, `tenant_name` | `enterprise_blind_id`, `enterprise_name` |
| wdrun yerel DR dosyası (`tenants/<ad>/keys.json`) | `tenant_*` alanları | `enterprise_*` |

### 2.2 Veri taşıma

- **Canlı D1:** `ensureEnterpriseNaming()` (`securityAuth.ts`) Worker'ın giriş noktasında isolate başına bir kez çalışır. Eski sütunları `ALTER TABLE … RENAME COLUMN` ile yeniden adlandırır; veri ve indeksler korunur. İşlem idempotenttir.
- **Cihaz:** `configDb` geçişi tablo oluşturmadan önce çalışır, idempotenttir.
- **Geriye dönük uyumluluk:**
  - Worker, istek gövdesinde ve sorgu parametresinde `tenant_blind_id` adını eski ad olarak kabul eder.
  - wdrun eski `keys.json` dosyalarını okuyabilir.
  - FDH sorgusu dış depodan gelen eski adları okuyabilir.

### 2.3 Bilinçli olarak değiştirilmeyenler

- Koddaki değişken adları (`tenantBlindId` gibi): tablo değil.
- Çeviri anahtarları.
- Cihaz depolama anahtarı `inwhite_helpdesk_active_tenant_blind_id`: değişirse mevcut kurulumlar oturum bilgisini kaybeder.
- wdrun'ın yerel `tenants/` klasörü ve `/api/tenant/*` yerel rota adları.

### 2.4 Doğrulama

- Eski şemalı (son commit) ve dolu bir D1 üzerinde yeni Worker çalıştırıldı. Sütunlar ve indeks yeniden adlandırıldı, veri korundu, tüm kod akışları geçti (11/11).
- `npx tsc --noEmit` 0 hata, `npm run i18n:check` 0 sorun, güvenlik paketi 18/18.

---

## 3. Aşama B: kalan tutarsızlıklar (onay bekliyor)

| # | Sorun | Nerede | Standart |
|---|---|---|---|
| 1 | Birim adı | `org_id` (~450 yer), `target_org_id`, FDH `organization_id`, tablolar `whitedesk_orgs` ve yerel `orgs` | `unit_id`, `target_unit_id`, `whitedesk_units`, `units`; `org_blind_id` kaldırılacak (her zaman `org_id` ile aynı) |
| 1b | Uygulama adı | FDH `application_id` | `app_id` |
| 2 | Kimlik sütunlarında karışık son ekler | `white_id` ile `blind_id` (yöneticiler), `candidate_white_id` ile `candidate_blind_id`, `admin_white_id` ile `admin_blind_id`, `requestor_id`, `created_by`, `granted_by`, `reviewed_by` | Her yerde `*_blind_id`; aynı bilgiyi tutan `white_id` kopyaları kaldırılacak |
| 3 | Zaman bazen sayı (milisaniye), bazen metin | Kategoriler (`created_at`, `updated_at`), lisans planları (`created_at`), yöneticiler (`updated_at`, `last_duty_update`), abonelik tarihleri | Tümü milisaniye cinsinden `INTEGER` |
| 4 | Kategori etiketleri iki adla | D1 `name_tr`, `name_en`; yerel `label_tr`, `label_en` | Tek ad |
| 5 | Açık anahtar üç adla | `pub_key`, `public_key` (birimler), `org_pub` (kuruluşlar) | `pub_key` |
| 6 | Ad alanları | `app_name` (SDK köprüleri, uygulama talepleri) ile `name` | `name` |
| 7 | Aynı bilgiyi tutan sütunlar | Yöneticilerde `counter`, `open_tickets` ve `assigned_tickets_count`; `date_time` ile `created_at` | Kopyalar kaldırılacak. Hangi sayacın kullanıldığına önce karar verilmeli |
| 8 | Mesaj ve ek kimlikleri | Yerel `msg_id`, `att_id`; FDH `message_id` | `message_id`, `attachment_id` |

### 3.0 Uygulanan: madde 1 ve 1b (2026-12-11, canlıda)

**Yayın kaydı:** Aşama A ile birlikte canlıya alındı (Worker `189e0653`). Yedek: `tenants/backups/d1_pre_unit_20261211_002506.sql` (git dışında). Geçiş önce canlı verinin kopyasında denendi; yayın sonrası canlı veri yedekle karşılaştırıldı, 18 tabloda kayıp satır yok. Önceki Worker sürümü `2af04424`; ona dönmek için veritabanının da yedekten dönmesi gerekir.

**Ek yayın (canlıda, 2026-12-11):** eski WhiteDesk sürümleri için yanıtlara `tenant_blind_id`, `tenant_name`, `is_founder_tenant` yansıtması.


- D1: `whitedesk_orgs` → `whitedesk_units`; 10 tabloda `org_id` → `unit_id`; `target_org_id` → `target_unit_id`; `org_blind_id` kaldırıldı. Worker geçişi ilk istekte kendisi yapar.
- Cihaz: `config.db` (`orgs` → `units`) ve `desk.db` (`tickets.unit_id`) açılışta taşınır. Bu iki geçiş cihazda henüz denenmedi.
- FDH dışa aktarımı: `organization_id` → `unit_id`, `application_id` → `app_id`.
- Geriye uyumluluk: Worker eski alan adlarını girişte kabul eder, yanıtlarda `org_id` de gönderir (inWhite okuyor). Uygulama, Worker deploy edilmeden önce de iki adı birden gönderir.
- wdrun canlı D1 ile yeni adlarla okuma yaparak denendi.
- Bilinçli olarak değişmeyenler: API yolları, cihaz depolama anahtarları, çeviri anahtarı adları, camelCase değişkenler.
- Test: `npm run test:naming` eski şemadan başlar, satırların korunduğunu doğrular.

### 3.1 Arayüz metinleri (uygulandı)

Çoğu dilde birim metinleri "Organizasyon" diyordu; "Birimi Sil" düğmesi de dahil. 20 dolayında anahtar 60 dilde birim terimiyle düzeltildi. `admin.add_org.*`, `profile.modal.default_org`, `helpdesk.ptt.default_org`, `helpdesk.cert_default_org` ve `fdh.harvest.default_org` kuruluşun kendisini anlattığı için değiştirilmedi (planın ilk hali bunların bir kısmını yanlışlıkla birim sayıyordu).

### 3.2 Uygulama yöntemi

- Aşama A ile aynı: canlı D1 ve cihazlar idempotent geçişle, veri kaybı olmadan taşınacak.
- Eski uygulama sürümlerinin gönderdiği eski alan adları Worker'da kabul edilecek.
- Aşama A ile tek bir Worker deploy'unda birleştirilmesi önerilir.

İlgili: [01_KURULUS_IZOLASYONU_VE_TABLO_DENETIMI.md](./01_KURULUS_IZOLASYONU_VE_TABLO_DENETIMI.md)
