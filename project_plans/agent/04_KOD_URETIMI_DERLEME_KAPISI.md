# 04 — Kod Üretimi Derleme Kapısı (`npm run test:codes`)

**Amaç:** wdrun ve Küresel Yönetici provizyon konsolunun her zaman sistemin kabul ettiği, birbirine denk kodlar ürettiğini her derlemede otomatik doğrulamak. Bir sorun varsa derleme durur.

## Ne test ediliyor

Test `tests/codes-parity.test.ts`, kopya istek gövdeleri değil **gerçek kodu** çalıştırır:

| Taraf | Çalışan gerçek kod |
|---|---|
| wdrun | `scripts/wd.js`: `createFounderHash`, `createGlobalAdminHash`, `addAdminToTenant`, `createBatchUserHash`, `createUserDivisionalHash` (wdrun-server ve CLI bu fonksiyonları çağırır) |
| Konsol | `src/services/helpdesk/provisioningRequest.ts` içindeki `generateProvisionCode` (ProvisioningHashModal'ın "Kod Oluştur" düğmesi bunu çağırır) ve `helpDeskLicenseService` istek yolu |
| Sunucu | Gerçek Worker (`cloudflare-worker/src/index.ts`), esbuild ile paketlenip bellek içi `node:sqlite` D1 üzerinde |

Tüm `fetch` çağrıları süreç içinde Worker'a yönlendirilir. Ağa, `api.whitedesk.one`'a veya üretim D1'e hiçbir istek gitmez. Yönetici sırrı test başına rastgele üretilir.

## Senaryolar

| Kod | Doğrulama |
|---|---|
| G01 | wdrun Kurucu kodu üretilir, biçimi/TTL'si doğrudur, talep edilince TheWhite'ta Kurucu olur |
| G02 | Konsol Kurucu kodu üretemez (403) |
| G-global_admin / G-admin / G-user | İki taraf aynı rol için kod üretir; biçim, sha256 saklama, düz metin yokluğu, TTL, wdrun açabilirliği; saklanan `type`, `enterprise_blind_id`, `org_id`, `app_id`, `max_uses`, `categories` alanları **birebir aynı**; iki kod da talep edilir ve dönen rol/kuruluş/birim alanları aynıdır; yönetici satırları ve kullanıcı bağlaması doğrulanır |
| G03 | Tek kullanımlık kodlar iki taraftan da bir talepten sonra yanar |
| G04 | Çok kullanımlık kullanıcı kodu birden çok cihazı kabul eder; hak bitince silinir |
| G05 | wdrun CLI bölüm kullanıcı kodu kabul edilir |
| G06 | Konsol Küresel Yöneticisi başka kuruluşa kod üretemez |
| G07 | wdrun, sunucunun vermediği bozuk bir kodu göstermeyi reddeder |
| G08 | İstekler süreç dışına çıkmadı |

## Derleme kapıları (`package.json`)

```
"test:codes":       "node tests/codes-parity.test.ts"
"prebuild":         "npm run i18n:check && npm run test:codes"
"predeploy:worker": "npm run i18n:check && npm run test:codes"
"build:android":    "npm run i18n:check && npm run test:codes && npm run bundle:android && ..."
```

`install:s24`, `install:tab` ve `install:all` `build:android` üzerinden geçtiği için onlar da kapıdan geçer.

## Kapının çalıştığının kanıtı (2026-12-10)

| Deneme | Sonuç |
|---|---|
| Mevcut kod | 11/11 geçti |
| Konsolda kullanıcı kodu hakkı 25 → 1 yapıldı | G-user ve G04 kaldı, çıkış kodu 1 (geri alındı) |
| wdrun yönetici kodunda kategoriler sabit `['all']` yapıldı | G-admin kaldı: `stored categories differs` (geri alındı) |

Ayrıca: `npx tsc --noEmit` 0 hata, `npm run i18n:check` 0 sorun, `npm run test:security` 18/18.

## Sınırlar

- `wdrun.html` tarayıcı formu doğrudan test edilmez; form wdrun-server rotalarına gider, rotalar test edilen `wd.js` fonksiyonlarını çağırır. Formun kendi alan varsayılanları (ör. kullanıcı kodu hakkı 25) elle denetlendi.
- Konsolun React arayüzü (düğme, seçim) render edilmez; düğmenin çağırdığı tek fonksiyon `generateProvisionCode` test edilir.
- `tenants/.wdrun_authority_keys.json` varsa mühür doğrulaması onun anahtarıyla yapılır (anahtar yazdırılmaz); yoksa testin geçici anahtarı kullanılır, böylece CI'da da çalışır.
