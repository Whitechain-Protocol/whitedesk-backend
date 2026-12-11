# 03 — Yetki Kodu Üretimi: wdrun ve Küresel Yönetici Konsolu Uyumu

- **Tarih:** 2026-12-10
- **Durum:** Düzeltmeler kodda hazır ve test edildi. Sunucu tarafındaki düzeltme (6. madde) deploy bekliyor.

---

## 1. Kod türleri (sunucu politikası)

| Rol | Biçim | Geçerlilik | Kullanım | Kimler üretebilir |
|---|---|---|---|---|
| Kurucu | `tw_founder_` + 48 hex | 24 saat | Tek | Yalnızca wdrun |
| Küresel Yönetici | `ga_cosmos_` + 48 hex | 24 saat | Tek | wdrun, uygulamada Kurucu |
| Yönetici | `adm_oper_` + 48 hex | 12 gün | Tek | wdrun, kendi kuruluşu için Küresel Yönetici |
| Kullanıcı | `usr_div_` + 48 hex | 7 gün | Varsayılan 25 (en fazla 10.000) | wdrun, kendi kuruluşu için Küresel Yönetici |
| Kuruluş açılış anahtarları | `adm_rec_`, `usr_acc_` | 12 gün / 7 gün | Tek | Sunucu, kuruluş oluşturulurken |
| Profil geçişi | `wd_prof_` | 10 dakika | Tek, aynı cihaz kimliği | Uygulama |

- **Saklama:** sunucu kodun kendisini saklamaz, yalnızca SHA-256 parmak izini (`sha256:<hex>`) tutar. wdrun kendi açık anahtarıyla şifrelenmiş bir kopyayı açabilir.
- **Kullanıcı kodları kişiye bağlı değildir.** Kodu giren kişinin kimliği (Blind ID), cihazın P-256 imzasından hesaplanır. Her giriş `whitedesk_user_bindings` tablosuna ayrı bir satır yazar.

---

## 2. Doğrulanan uyum

- **Aynı sonuç:** iki konsolun ürettiği aynı roldeki kodlar, girildiğinde aynı sonucu verir: rol, kuruluş, birim, uygulama, kategoriler ve ad.
- **Aynı giriş biçimleri:** düz kod, `admin …` / `user …` ve QR bağlantısı her iki kaynak için de aynı çalışır.
- **Tek kullanım:** kullanılan kod silinir; ikinci girişte reddedilir.
- **Değiştirme:** ikinci bir Kurucu veya Küresel Yönetici, kodun kaynağından bağımsız olarak öncekinin yerine geçer.
- **Rol düşürme:** daha yüksek role sahip bir cihazda düşük rollü kod reddedilir ve kod harcanmaz.
- **Kuruluş sınırı:** Küresel Yönetici başka bir kuruluş için kod üretemez.

---

## 3. Giderilen farklılıklar

| # | Sorun | Düzeltme |
|---|---|---|
| 1 | Uygulama konsolu Yönetici kodlarında seçilen kategorileri göndermiyordu | Kategoriler gönderiliyor (`generateNewAdminHash` parametresi) |
| 2 | Uygulama konsolu her açılışta ve her seçim değişikliğinde yeni ve geçerli bir kod üretiyordu | Kod yalnızca **Kod Oluştur** düğmesiyle üretiliyor (`provisioning.generate_btn`, 60 dil). Seçim değişince eski kod ekrandan kalkıyor |
| 3 | Varsayılan uygulama farklıydı (uygulama `inwhite`, wdrun `whitedesk`) | Her ikisi de `whitedesk`; Küresel Yönetici kodları her ikisinde `all` |
| 4 | Kullanıcı kodu kullanım sayısı farklıydı; wdrun'daki saat alanı yok sayılıyordu | Varsayılan 25 (wdrun'da değiştirilebilir); saat alanı yerine sabit "7 gün" |
| 5 | wdrun'ın yeni yönetici formu kullanılmayan bir Blind ID istiyordu | Alan yalnızca düzenleme modunda görünüyor |
| 6 | Uygulamada kuruluş açan Küresel Yöneticinin adı "Global Admin" olarak kaydediliyordu | Ad boş kalıyor (`authorityApi.ts`, deploy gerekir) |

### 3.1 Kabul edilen kod güvencesi

- **Uygulama:** `requestServerCode()` (`helpDeskLicenseService.ts`)
  - eksik veya `default` kuruluşu yöneticinin kendi kuruluşuyla değiştirir,
  - kodu yalnızca rolün biçimine uyuyorsa döndürür; uymuyorsa çevrilmiş bir hata mesajı gösterir.
- **wdrun:** `requireIssuedCode()` (`wd.js`) ve `requireCode()` (`wdrun.html`), biçime uymayan kodu göstermez.

---

## 4. Test yöntemi

- Gerçek Worker esbuild ile derlendi ve bellek içi bir D1 üzerinde çalıştırıldı (`tests/security.test.ts` altyapısı).
- İki konsolun gönderdiği istek gövdeleri birebir tekrarlandı. Her kod yeni cihazlarla girildi; saklanan değerler ve oluşan yönetici kaydı alan alan karşılaştırıldı.
- Sonuç: 10/10 karşılaştırma ve 18/18 güvenlik testi geçti.

---

## 5. Açık noktalar

- **Tekrar girişte kullanım harcanıyor:** aynı kişi aynı kullanıcı kodunu iki kez girerse yeni kayıt oluşmaz, ama kullanım sayacı yine artar.
- **Lisans kullanıcı sayısını sınırlamıyor:** kod girildiğinde kuruluşun planına bakılmıyor.
- **Uygulama konsolunda tek kullanımlık kullanıcı kodu yok:** wdrun'daki gibi bir seçenek eklenebilir.
