# 06 — Maliyet Denetimi ve `user_bindings` Kararı

Tarih: 2026-12-11 · Durum: rapor, hiçbir madde uygulanmadı.

Ölçüm: gerçek sunucu kodu, bellekteki veritabanı, 10.000 kullanıcı, 100 kuruluş, 500 yönetici, 2.000 bekleyen mesaj. "Okunan satır", sorgu planından hesaplanan tahmindir. Cloudflare planı ve güncel birim fiyatları doğrulanmadığı için para tutarı verilmedi.

## 1. `whitedesk_user_bindings` pahalı mı?

**Hayır.** Kullanıcı başına bir kez bir satır yazılır, sonraki her istekte indeksle 1 satır okunur. Binlerce kullanıcının yazılması tek başına maliyet sorunu değildir. Sorun, iki ekranın bu tabloyu **baştan sona taramasıdır** (tablo 1). İndeksle çözülür.

### Seçenekler

| | A. Tablo kalsın + yerel bilet (öneri) | B. Tablo olmasın, yetki yalnızca cihazda |
|---|---|---|
| Onay | Satır yazılır ve kullanıcıya otomatik bilet gider; yetki cihaza da yazılır | Yalnızca bilet gider |
| Kullanıcıyı silme | Satır "silindi" işaretlenir, cihaza silme bileti gider. Cihaz kapalı olsa da erişim **hemen** kesilir (bugünkü kodda değil; bkz. bölüm 5) | Silme biletini almayan veya değiştirilmiş uygulama kullanan kişi erişmeye devam eder |
| Kuruluş izolasyonu | Sunucu kullanıcının kuruluşunu bilir | Sunucu bilemez; kullanıcının sözüne güvenmek gerekir |
| Lisans kullanıcı sayısı | Sayılabilir | Sayılamaz |
| Maliyet | Kullanıcı başına 1 satır | Satır yok, ama iptal listesi gerekir |

B ancak sunucunun imzaladığı üyelik sertifikası ve iptal listesiyle güvenli olur (belge 01, Faz 4). İptal listesi de okunacağı için belirgin bir tasarruf sağlamaz.

Sunucu her kullanıcının açık anahtarını `whitedesk_public_keys` tablosunda zaten tutar. Bu yüzden B, kullanıcı başına satırı ortadan kaldırmaz.

## 2. Uç başına ölçüm

| Uç | Sorgu | Yazma | Okunan satır |
|---|---:|---:|---:|
| Yeni sunucu örneğinin ilk isteği | 87 | 6 | 552 |
| `enterprises/config` (her açılışta) | 7 | 2 | **10.500** |
| `station/users` | 6 | 2 | **10.500** |
| `relay/send` | 7 | 3 | 1.100 |
| `push-notify` | 6 | 2 | 1.100 |
| `roster/list`, `keys/lookup`, `station/admins`, kalp atışı | 5–7 | 2–3 | 1.000 |
| `relay/inbox`, çağrı sinyali, `auth/me`, `allocate`, `relay/ack` | 5–6 | 2–3 | 500 |

## 3. Gereksiz maliyetler, önem sırasıyla

| # | Sorun | Öneri | Canlı veritabanı değişir mi |
|---|---|---|---|
| 1 | `enterprises/config` her açılışta tüm kullanıcıları sayıyor, uygulama bunu **iki kez** çağırıyor | `user_bindings(enterprise_blind_id)` indeksi; sayım yalnızca yöneticiye; çift çağrıyı kaldır | Evet (indeks) |
| 2 | Her istekte yönetici tablosu baştan sona taranıyor (`white_id = ? OR blind_id = ?`) | `blind_id` indeksi, tek alanla arama | Evet (indeks) |
| 3 | Çağrı sinyali çalarken 350 ms'de, görüşme boyunca 900 ms'de bir soruluyor: taraf başına saatte ~4.000 istek, her biri 2 yazma. Uzak masaüstü kurulurken 180 ms | Var olan WebSocket kanalından ilet; ara çözüm olarak bağlantı kurulunca sorgulamayı seyrelt | Hayır |
| 4 | Her imzalı istekte 2 yazma: tek kullanımlık numara + açık anahtar kaydı | Anahtar kaydını yalnızca anahtar değişince veya günde bir yaz | Hayır |
| 5 | Her yeni sunucu örneği 87 sorguyla tablo yapısını denetliyor | Tek satırlık sürüm kaydı; sürüm aynıysa atla | Evet (1 satır) |
| 6 | Yönetici listesi ve kök kuruluş araması tam tarama yapıyor | İndeks, kök kuruluş kimliğini bellekte tut | Evet (indeks) |
| 7 | Yönetici rolü 30 sn'de bir arka planda yeniden soruluyor | 5 dakikaya çıkar; yetki değişikliği zaten anlık sinyalle geliyor | Hayır |
| 8 | Bas-konuş ekranı açıkken 10 sn'de bir sağlık denetimi | Yalnızca bağlantı kopunca denetle | Hayır |

**Önerilen sıra:** 1, 2, 4 ve 5 birlikte (tek yayın, veritabanı yedeğiyle), ardından 3.

**Zaten iyi olanlar:** arka planda sürekli sorgulama yok, eşitleme bildirimle tetikleniyor, ayarlar ETag ile önbellekleniyor (veri trafiğini azaltır, veritabanı okumasını azaltmaz).

## 4. İndeks denemesi (ölçüldü, bellekteki veritabanı)

Dört indeks eklenip aynı istekler yeniden ölçüldü: `whitedesk_admins(blind_id)`, `whitedesk_admins(role)`, `whitedesk_user_bindings(enterprise_blind_id, status)`, `whitedesk_enterprises(is_founder_enterprise)`.

| İstek | Önce taranan satır | Sonra |
|---|---:|---:|
| `enterprises/config`, `station/users` | 10.500 | 0 |
| `relay/send`, `push-notify` | 1.100 | 0 |
| `roster/list`, `keys/lookup`, `station/admins`, kalp atışı | 1.000 | 0 |
| Gelen kutusu, çağrı sinyali, `auth/me`, `allocate`, `relay/ack` | 500 | 0 |

"0", tablonun baştan sona taranmadığı anlamına gelir; sonuç satırları yine okunur (örneğin 100 kullanıcılı kuruluşu saymak 100 satır). Bedeli: ilgili tabloya her yeni kayıtta küçük bir ek yazma.

Dokunulmaması gereken: tek kullanımlık istek numarasının yazılması. Ele geçirilen bir isteğin yeniden gönderilmesini engeller.

## 5. Kullanıcı silme: bulunan hata ve tasarım

**Hata (test ortamında doğrulandı):** silinen kullanıcının telefonu `/api/users/sync-binding` ile kaydını yeniden "onaylı" yapabiliyor; uygulama bunu yeni bilet açarken kendiliğinden deniyor.

Tasarım (karar 2026-12-11: telefondaki eski biletler de silinir):
1. Sunucu kaydı `removed` yapar, bekleyen mesajlarını siler, `sync-binding` isteğini reddeder. Dönüş yalnızca yeni kodla olur.
2. Kullanıcıya imzalı silme bileti ve bildirim gider.
3. Telefon `auth/me` ile doğrular, sonra kuruluş bilgisini, yetkiyi ve o kuruluşun biletlerini siler.
4. Telefon kapalıysa aynı temizlik uygulamanın ilk açılışında yapılır.
5. Yönetici tarafındaki kopyalar **kalır**. Bugünkü kod, silen yöneticinin cihazındaki biletleri de siliyor; bu kaldırılacak.

## 6. Yapılanlar (2026-12-11, kodda; canlıda değil)

| Konu | Yeni davranış | Kod |
|---|---|---|
| Rol kontrolü | Rol telefondan okunur. Sunucuya 24 saatte bir veya sessiz bildirim gelince sorulur. Kurumu olmayan telefon uygulama açılışında bir kez sorar | `src/services/helpdesk/authorityCheckPolicy.ts`, `helpDeskAuthService.ts` |
| Sessiz bildirim | Rol, birim veya üyelik değişince yalnızca ilgili telefona gider. Yetki taşımaz, telefon `/api/auth/me` ile doğrular. Kapalı uygulamada işaret saklanır, 28 gün geçerlidir | `cloudflare-worker/src/authorityNotice.ts`, `WhiteDeskMessagingService.kt` |
| Küresel Yönetici değişimi | Yeniden mühürlenecek bekleyen mesajı olan gönderenler de uyarılır (en çok 40 kişi) | `enterpriseMembership.ts` |
| Kullanıcı silme | Satır `removed` olur, bekleyen mesajlar ve dosyaları silinir, `sync-binding` reddeder, telefon o kurumu siler; yöneticideki kopya kalır | `enterpriseMembership.ts`, `membershipWipe.ts` |
| 4 indeks ve şema sürümü | Yeni sunucu örneği şemayı tek okumayla denetler (önce 87 sorgu). Şema değişince `SCHEMA_VERSION` artırılmalı | `cloudflare-worker/src/schemaVersion.ts` |
| Açık anahtar | Yalnızca değişince yazılır | `securityAuth.ts` |
| Üye sayısı | Yalnızca lisans ve yönetim ekranı açılınca sayılır; aynı anda açılan ekranlar tek ayar isteğini paylaşır | `helpDeskLicenseService.ts`, `HelpDeskScreen.tsx` |
| Arama sinyali | Odada değişiklik olunca telefon uyarılır; sessizken 10 saniyede bir okunur. Canlı bağlantı yoksa eskisi gibi her 0,9 (çalarken 0,35) saniyede okur | `signalWaker.ts`, `WhiteDeskAuthDO` |
| Telsiz ekranı | Bağlantı yalnızca koptuğunda 10 saniyede bir denenir | `PttScreenModal.tsx` |
| Canlı bağlantı nesnesi | Zamanlayıcı kaldırıldı; telefonlar bağlıyken boşta uyur, süre ücreti yazmaz | `WhiteDeskAuthDO` |

Aynı işte bulunan ve düzeltilen hatalar:

- Bilet menüsü bilet sahibinin rolü yerine telefonun kendi rolüne bakıyordu. Bu yüzden "Kullanıcıyı Sil" ve "Yönetici yap" hiç görünmüyordu.
- Bir kurumun yöneticisi başka kurumun kullanıcısını engelleyebiliyor veya birimini değiştirebiliyordu; artık reddedilir.
- Başarısız bildirim gönderiminde sunucu yanlış hata yazıyordu.

Testler: `npm run test:routing` M01–M13.
