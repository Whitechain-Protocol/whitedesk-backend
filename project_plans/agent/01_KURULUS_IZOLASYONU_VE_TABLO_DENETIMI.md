# 01 — Kuruluş (Enterprise) İzolasyonu ve D1 Tablo Denetimi

- **Tarih:** 2026-12-10
- **Durum (2026-12-11):** İsim birleştirmesi canlıda. Faz 1 canlıda (sürüm `243f7a4b`, önceki sürüm `0f44c369`). Faz 2 (kuruluş başına ayrı birim, uygulama, kategori ve bilet numarası; uygulama talepleri ve sistem kayıtlarında kuruluş bilgisi) kodda hazır, canlıda değil. Faz 3–4 sırada.
- **Kapsam:** Cloudflare Worker (`cloudflare-worker/src`), D1 şeması (`cloudflare-worker/schema.sql`), wdrun (`scripts/wd.js`, `wdrun.html`), mobil uygulama servisleri.

---

## 1. Özet

- Bilet **atama** adımı (`/api/tickets/allocate`) doğru çalışıyor: bilet yalnızca kendi kuruluşunun en düşük sayaçlı aktif yöneticisine atanıyor.
- Atamadan sonra mesajı kaydeden adım (`/api/relay/send`) kuruluş, alıcı ve süre bilgisini **istemciden olduğu gibi** alıyor.
- Birim, uygulama ve kategori tablolarında birincil anahtar tüm sistemde tekil. Bu yüzden bir kuruluş **başka bir kuruluşun kaydını değiştirebiliyor**.
- `user_bindings` her imzalı istekte okunuyor (1 satır). Asıl maliyet yönetici tablosundaki indekssiz `OR` taraması ve her istekteki iki yazma işlemi.

---

## 2. Tablo envanteri

### 2.1 Kuruluş sütunu olmayan tablolar

| Tablo | Karar |
|---|---|
| `ephemeral_signals` (arama sinyalleşmesi) | `enterprise_blind_id` eklenecek; arayan ve aranan aynı kuruluşta mı diye denetlenecek |
| `whitedesk_app_requests` | `enterprise_blind_id` eklenecek |
| `whitedesk_system_logs` | `enterprise_blind_id` eklenecek; Küresel Yönetici yalnızca kendi kuruluşunun kayıtlarını görecek |
| `whitedesk_license_plans` | Bilinçli istisna: tüm kuruluşlar için ortak plan kataloğu |
| `whitedesk_public_keys` | Bilinçli istisna: genel anahtar dizini. TheWhite desteği kuruluşlar arası anahtar bulmayı gerektiriyor |
| `whitedesk_request_nonces` | Bilinçli istisna: kısa ömürlü tekrar gönderim (replay) koruması |

### 2.2 Kuruluş sütunu var ama birincil anahtar sistem genelinde tekil (kritik)

| Tablo | Sorunlu anahtar | Etki |
|---|---|---|
| `whitedesk_orgs` (→ `whitedesk_units`) | `org_id` | B kuruluşu `merkez` birimini eklerse A'nın `merkez` birimi yeniden adlandırılır; B'ye kayıt açılmaz |
| `whitedesk_apps` | `app_id` | B `whitedesk` uygulamasını eklerse A'nın uygulama kaydı B'nin birimine taşınır |
| `whitedesk_categories` | `category_id` | B `genel` kategorisini kaydederse A'nın `genel` kategorisinin içeriği değişir |
| `whitedesk_ticket_ratings` | `ticket_id` | 6 karakterlik bilet kimliği iki kuruluşta çakışırsa değerlendirme yazılamaz |

**Çözüm:** birincil anahtar `(enterprise_blind_id, <id>)` olacak. Tüm `ON CONFLICT`, `UPDATE` ve `DELETE` sorguları kuruluşla sınırlanacak. Cihazdaki yerel `orgs`, `apps` ve `categories` tablolarında da aynı düzeltme yapılacak.

### 2.3 Eksik indeksler

- `whitedesk_user_bindings(enterprise_blind_id, unit_id)`: kuruluş kullanıcılarını listeleme ve sayma şu an tüm tabloyu tarıyor.
- `whitedesk_admins(blind_id)`: her istekte çalışan `white_id = ? OR blind_id = ?` sorgusu tüm tabloyu tarıyor.
- `whitedesk_approvals(enterprise_blind_id, status)`
- `whitedesk_ticket_ratings(enterprise_blind_id, admin_blind_id)`

---

## 3. İzolasyon bulguları

### 3.1 Doğru çalışanlar

- **Atama:** yalnızca hedef kuruluşun aktif yöneticileri arasından seçim yapılıyor; `canCallerAccessTenant` denetimi var.
- **TheWhite desteği:** yalnızca Küresel Yönetici ve Kurucu, TheWhite'a destek bileti açabiliyor.
- **Gelen kutusu:** yöneticiler yalnızca kendi kuruluşlarının havuzunu görüyor.
- **Kullanıcı bağlama:** bir cihaz aynı anda tek bir kuruluşa bağlı olabiliyor.

### 3.2 Açıklar

| # | Önem | Bulgu | Düzeltme |
|---|---|---|---|
| I1 | Yüksek | Bölüm 2.2'deki çakışma: bir kuruluş başka bir kuruluşun birim, uygulama ve kategori verisini değiştirebiliyor | Birleşik anahtar ve kuruluşla sınırlı sorgular |
| I2 | Yüksek | `/api/relay/send` gövdedeki `enterprise_blind_id`, `recipient_blind_id`, `is_unassigned` ve `expires_at` değerlerini denetlemiyor. Değiştirilmiş bir istemci başka bir kuruluşun havuzuna bilet bırakabilir, başka bir kuruluşun yöneticisine doğrudan yazabilir ve 72 saatlik süreyi uzatabilir | Kuruluş sunucuda belirlenecek, alıcının aynı kuruluşta olduğu doğrulanacak (TheWhite desteği hariç), süre en fazla 72 saat |
| I3 | Yüksek | `/api/tickets/reissue-twin`: I2'nin aynısı, artı herhangi bir yöneticinin sayacını değiştirme | Aynı denetimler; sayaç yalnızca aynı kuruluştaki yöneticiler için |
| I4 | Orta | Kurucunun gelen kutusu tüm kuruluşların atanmamış havuzunu görüyor (`is_unassigned = 1` filtresinde kuruluş yok). İçerik şifreli ama bilet kimliği, zaman ve kuruluş bilgisi görünüyor | Kurucu yalnızca TheWhite havuzunu görecek |
| I5 | Orta | `canCallerAccessTenant` kurucuya her kuruluşta tam erişim veriyor. Bu, "Kurucu kuruluşlarda yetkili değildir" kuralına aykırı | Kurucunun yetkisi kod üretmeyle sınırlanacak |
| I6 | Orta | Bildirimde kuruluş boşsa tüm kuruluşların tüm yöneticilerine bildirim gidiyor (her bildirimde yönetici tablosunun tamamı okunuyor). Gönderen adı istemciden geliyor, taklit edilebilir | Kuruluş zorunlu; gönderen adı sunucudan |
| I7 | Düşük | Kurucu kuruluşu işaretli değilse kök kuruluş adında "thewhite" geçmesinden bulunuyor. "TheWhite Sahte A.Ş." adlı bir kuruluş destek biletlerini ele geçirebilir | Yalnızca `is_founder_enterprise = 1` |
| I8 | Yüksek | (Faz 1 sırasında bulundu) Bir kuruluşun Küresel Yöneticisi, başka bir kuruluşun yöneticisini Blind ID ile değiştirebiliyor, kaldırabiliyor veya kendi kuruluşuna alabiliyor | Başka kuruluşa ait yönetici kaydına yapılan işlem reddedilir (403) |

---

## 4. `user_bindings` okuma maliyeti ve üyelik sertifikası tasarımı

### 4.1 Mevcut durum: her imzalı istekte

| İşlem | Maliyet |
|---|---|
| `whitedesk_user_bindings` okuma | 1 satır (tekil indeksle) |
| `whitedesk_admins` araması (`white_id = ? OR blind_id = ?`) | **Tüm tablo taranıyor** (`blind_id` indekssiz) |
| Nonce kaydı | 1 yazma (güvenlik için gerekli) |
| Açık anahtar dizinini güncelleme | 1 yazma (gereksiz) |

**Örnek hesap:** 10.000 kullanıcı günde 50 istek, 50 yönetici:
- bindings okuması günde ~500 bin satır,
- yönetici taraması günde **~25 milyon** satır,
- yazmalar günde ~1 milyon.

### 4.2 Önerilen: imzalı üyelik sertifikası

1. **Sertifika:** kullanıcı kodu girdiğinde sunucu bir üyelik sertifikası verir. İçinde Blind ID, açık anahtar, kuruluş, birim, uygulama, sürüm ve geçerlilik süresi (örneğin 7 gün) vardır; sunucunun anahtarıyla **imzalıdır**. Cihaz sertifikayı değiştiremez.
2. **Saklama:** cihaz sertifikayı Keystore ile şifrelenmiş yerel alanda tutar.
3. **İstekler:** her istekte sertifika başlıkla gönderilir. Sunucu imzayı ve Blind ID eşleşmesini doğrular, `user_bindings` tablosunu okumaz.
4. **Yenileme:** süre dolunca sertifika arka planda yenilenir; yenilemede D1 bir kez okunur.
5. **İptal:** yönetici bilete sağ tıklayıp "Kullanıcıyı sil"i seçer. Sunucu kaydı siler ve kişinin Blind ID'sine şifreli bir iptal zarfı gönderir; cihaz yerel sertifikayı siler.
6. **Kötü niyetli istemciye karşı:** küçük bir iptal listesi tutulur. Worker bu listeyi bellekte saklar ve dakikada bir yeniler; istek başına okuma yapılmaz. Listedeki kayıt yalnızca sertifika süresi boyunca saklanır.
7. **Yöneticiler için uygulanmaz:** yönetici yetkisi kaldırıldığında anında geçersiz olmalı. Yönetici tablosu küçük; `blind_id` indeksi yeterli.

---

## 5. Uygulama fazları

| Faz | İçerik | Gerekenler |
|---|---|---|
| 1 | I2–I8 güvenlik düzeltmeleri ve testleri | **Canlıda (2026-12-11)** |
| 2 | Birleşik anahtarlar (I1), eksik kuruluş sütunları, indeksler, yedek alma | Canlı D1 geçiş onayı |
| 3 | `admins` sorgusundaki `OR`'u kaldırma; açık anahtar dizinini yalnızca kayıtta yazma; bildirimdeki tam tablo taramasını kaldırma | Worker deploy onayı |
| 4 | Üyelik sertifikası, iptal listesi, iptal zarfı ve "Kullanıcıyı sil" menüsü (60 dil) | Uygulama ve Worker değişikliği |

### 5.1 Faz 1'in uygulanışı

Kural: mesaj, ikiz bilet ve bildirim yalnızca gönderen ile alıcı aynı kuruluştaysa geçer. Tek istisna, Küresel Yönetici ile TheWhite arasındaki destek hattıdır. Kural tek dosyada: `cloudflare-worker/src/relayScope.ts`.

| Kurucu, müşteri kuruluşunda | Durum |
|---|---|
| Yetki kodu üretme (Küresel Yönetici, yönetici, kullanıcı) | Açık |
| Küresel Yönetici atama veya değiştirme | Açık |
| Lisans atama, kuruluş adlarını görme | Açık |
| Yönetici, birim, uygulama, kategori, kullanıcı ve değerlendirme listeleri | Kapalı |
| Yönetici veya kullanıcı değiştirme, müşteri havuzunu görme | Kapalı |

- **Testler:** `npm run test:security` içinde S19–S26; her bulgu için hem saldırı hem de geçerli kullanım denenir.
- **Veritabanı:** Faz 1 tablo değiştirmez; önceki Worker sürümüne dönmek yeterlidir.
- **inWhite:** kendi sunucularını kullanır, etkilenmez.
- **Açık kalan (I6):** sunucuda kullanıcı adı tutulmadığı için arama bildiriminde kullanıcının adı hâlâ istemciden gelir. Yönetici adı sunucudan alınır.

İlgili: [02_ISIM_STANDARDI_ENTERPRISE_UNIT.md](./02_ISIM_STANDARDI_ENTERPRISE_UNIT.md)
