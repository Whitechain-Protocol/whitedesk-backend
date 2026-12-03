# Gelişmiş Özellikler: Admin – Kullanıcı – Lisans Uçtan Uca Koordinasyon Planı

## Problem Özeti ve Hedef

Mevcut yapıda Admin **Gelişmiş Özellikler** ile Kullanıcı **Gelişmiş Tercihler** ekranları birbirinden kopuk çalışmaktadır:
1. `getAdvancedFeaturesConfig` ilk okumadan sonra yerel önbelleğe kilitlendiği için Admin'in yaptığı değişiklikler D1 üzerinden kullanıcı cihazlarına yansımamaktadır.
2. `getUserAdvancedPreferences` D1'deki `whitedesk_user_preferences` tablosunu hiç okumadığı için Admin cihazı karşı tarafın tercihini her zaman varsayılan `açık` sanmaktadır.
3. **Uzak Masaüstü**, **Makbuzu Otomatik İndir** ve **Hassas Veri Maskeleme** kartlarında *"Kullanıcı değiştirebilsin"* alt şalteri; **Gelişmiş Tercihler** modalında ise **Telsiz Yayını** satırı ve kilitli/gri `Switch` davranışı eksiktir.
4. `CORE` veya süresi dolmuş lisanslarda canlı iletişim özellikleri engellenmemekte; PII maskeleme ise ayar kapalı olsa dahi her ekranda koşulsuz çalışmaktadır.

Bu çalışma ile **6 gelişmiş özelliğin tamamı** (**Bilet İçi Sesli Görüşme**, **Bilet İçi Bas-Konuş**, **Telsiz Yayını**, **Uzak Masaüstü**, **Makbuzu Otomatik İndir**, **Hassas Veri Maskeleme**) tek bir merkezi kural motoru, gerçek zamanlı Cloudflare D1 senkronizasyonu (sıfır-polling) ve **WhiteDesk Live / Deneme** lisans kilidi ile uçtan uca bağlanacaktır.

---

## Kullanıcı İncelemesi ve Tasarım Onayı (`GEMINI.md` Kural #6)

> [!IMPORTANT]
> **Ekran Tasarımı ve Metin Disiplini Onayı (`GEMINI.md` Kural #6):**
> Mevcut kart, modal ve ikon tasarımlarına hiçbir ek renk, rozet veya parantez içi açıklama eklenmeyecek; yalnızca aşağıdaki standart satır ve kilit davranışları uygulanacaktır:
> 1. **Admin – Gelişmiş Özellikler (`AdvancedFeaturesSection`):**
>    - **6 özelliğin tamamında** ana şalter açıkken altında **"Kullanıcı kontrolü"** alt şalteri yer alır:
>      - Açık olduğunda (`true`): Kullanıcı kendi **Gelişmiş Tercihler** ekranından o özelliği isteğine göre kapatıp açabilir.
>      - Kapalı olduğunda (`false`): Özellik tüm kullanıcılarda aktif kalır; kullanıcı ekranında şalter **açık + kilitli + gri** görünür (kullanıcı kapatamaz).
>    - **Sesle ilgili 3 özelliğin** (**Bilet İçi Sesli Görüşme**, **Bilet İçi Bas-Konuş**, **Telsiz Yayını**) altında ikinci alt şalter olarak **"Kullanıcı başlatabilsin"** yer alır:
>      - Açık olduğunda (`true`) ve kullanıcının kendi toggle'ı da açıksa: **Sesli Görüşme** ve **Bas-Konuş** ikonları kullanıcının bilet detayı üst barında; **Bir telsiz yayını başlat** butonu ise kullanıcının ana ekranında görünür. Kapalıysa (veya kullanıcı kendi toggle'ını kapattıysa) kullanıcıda bu başlatma ikonları/butonu görünmez.
>    - **`CORE` Lisans Pasif & Uyarı Kuralı:** `CORE` modelde (veya süresi dolmuş lisansta) tüm sesli özellikler (**Sesli Görüşme**, **Bilet İçi Bas-Konuş**, **Telsiz Yayını**) ve **Uzak Masaüstü** şalterleri pasif/kapalı görünür; herhangi birini açmaya çalışınca mevcut alt onay penceresiyle *"Bu özellik için WhiteDesk Live lisansı gerekmektedir. Lisanslar bölümünü görmek ister misiniz?"* (**Evet** / **İptal**) çıkar (`Evet` -> Lisans ekranı).
>    - **`LIVE` ve 7 Günlük Deneme Tam Açık Varsayılan Kuralı:** `LIVE` ve aktif `Deneme` lisanslarında hem Admin tarafındaki tüm ana şalterler, **"Kullanıcı kontrolü"** ve **"Kullanıcı başlatabilsin"** alt şalterleri hem de Kullanıcı tarafındaki **6 şalterin tamamı** varsayılan **AÇIK (`true`)** gelir (`CORE`'dan `LIVE`'a yükseltmede de otomatik açılır).
> 2. **Kullanıcı – Gelişmiş Tercihler (`UserPreferencesModal`):**
>    - **Telsiz Yayını** ayrı bir satır olarak eklenecek ve toplam **6 satır** yer alacaktır: *Sesli Çağrı*, *Bilet İçi Bas-Konuş*, *Telsiz Yayını*, *Uzak Masaüstü*, *Makbuzu Otomatik İndir*, *Hassas Veri Maskeleme*.
>    - Admin ana şalteri kapattığında (veya `CORE` lisansta canlı 4 özellik için) ilgili kullanıcı şalteri **kapalı + kilitli + gri** olur; ikonlar ve Telsiz butonu Admin dahil hiç kimsede görünmez.
>    - Admin ana şalteri açıp **"Kullanıcı kontrolü"** şalterini kapattığında ilgili kullanıcı şalteri **açık + kilitli + gri** kalır.
>    - Admin ana şalteri ve **"Kullanıcı kontrolü"** şalterini açtığında kullanıcı şalteri varsayılan **açık** gelir; isteyen kullanıcı kapatıp tekrar açabilir.

---

## Karar Matrisi (Tekil Doğruluk Tablosu)

```mermaid
flowchart TD
    L["Lisans Kontrolü (Canlı 4 Özellik için): Deneme veya LIVE aktif mi?"]
    L -- Hayır --> LOCK_OFF["Admin Şalteri: Pasif Gri (Basınca Live Lisans Onayı)\nKullanıcı Şalteri: Kapalı + Kilitli + Gri\nİkonlar & Telsiz Butonu: Hiç Kimsede Görünmez"]
    L -- Evet / Temel Özellik --> A["Admin Ana Şalteri Açık mı?"]
    A -- Hayır --> MASTER_OFF["Kullanıcı Şalteri: Kapalı + Kilitli + Gri\nİkonlar & Telsiz Butonu: Hiç Kimsede Görünmez\nServis & Bildirim: Tamamen Kapalı"]
    A -- Evet --> SUB["Admin 'Kullanıcı Değiştirebilir' Açık mı?"]
    SUB -- Hayır --> FORCED_ON["Kullanıcı Şalteri: Açık + Kilitli + Gri\nÖzellik Zorunlu Aktif"]
    SUB -- Evet --> USER_PREF["Kullanıcı Şalteri: Serbest (Varsayılan Açık)\nKullanıcı Kapatırsa İlgili İkon/Buton Gizlenir ve Çağrı/Özellik Durur"]
```

| Özellik | Admin Ana Şalter Kapalı (veya `CORE` Lisans) | Admin Açık + "Kullanıcı Kontrolü" Kapalı + "Kullanıcı Başlatabilsin" Kapalı | Admin Açık + "Kullanıcı Kontrolü" Açık + Kullanıcı Kapattı |
|---|---|---|---|
| **1. Bilet İçi Çağrı** | İkon kimsede yok; Kullanıcıda kapalı+kilitli+gri | Kullanıcıda 3 başlatma butonu da **görünmez**; şalter açık+kilitli+gri kalır; Admin aradığında kullanıcıya çağrı düşer ve kabul edip konuşabilir | Kullanıcıda ikon gizlenir; Admin'de ikon görünür ancak basınca karşı telefon çalmadan D1'den anında tespit edilip *"Kullanıcının sesli çağrı özelliği kapalı durumdadır."* uyarısı çıkar |
| **2. Bilet İçi Bas-Konuş** | İkon kimsede yok; Kullanıcıda kapalı+kilitli+gri | Kullanıcıda başlatma ikonu **görünmez**; şalter açık+kilitli+gri kalır; Admin bas-konuş başlattığında kullanıcıya düşer ve katılabilir | Kullanıcıda ikon gizlenir; Admin'de basılınca karşı telefon çalmadan D1'den tespit edilip *"Kullanıcının bas-konuş özelliği kapalı durumdadır."* uyarısı çıkar |
| **3. Telsiz Yayını** | Ana ekrandaki Telsiz butonu **hiç kimsede yok**; Kullanıcıda kapalı+kilitli+gri | Kullanıcıda ana ekrandaki Telsiz butonu **görünmez**; şalter açık+kilitli+gri kalır; Admin anons yaptığında kullanıcıya düşer ve dinleyip katılabilir | Kullanıcıda Telsiz butonu gizlenir ve gelen genel telsiz anonsu o kullanıcıda çalmaz |
| **4. Uzak Masaüstü** | Admin bilet detayında ikon yok; Kullanıcıda kapalı+kilitli+gri | Kullanıcıda şalter açık+kilitli+gri kalır; Admin uzak masaüstü isteği gönderebilir ve kullanıcı onaylayabilir | Admin ikona bastığında istek gönderilmeden D1'den tespit edilip *"Kullanıcı ayarlarından uzak masaüstü iznini kapatmış."* uyarısı çıkar |
| **5. Makbuzu Otomatik İndir** | Otomatik indirme yok; Kullanıcıda kapalı+kilitli+gri | Kullanıcıda açık+kilitli+gri; Kapanışta otomatik indirilir | O kullanıcıda kapanışta otomatik makbuz indirilmez |
| **6. Hassas Veri Maskeleme** | Maskeleme yapılmaz; Kullanıcıda kapalı+kilitli+gri | Kullanıcıda açık+kilitli+gri; Seçili 4 kategori maskelenir | O kullanıcının gönderdiği/gördüğü metinlerde maskeleme yapılmaz |

*(Not: Sesli Çağrı, Bilet İçi Bas-Konuş ve Telsiz Yayını için mevcut **"Kullanıcı başlatabilir / Grup üyeleri yayın başlatabilir"** alt şalteri de korunur: kapalıysa kullanıcı çağrı/yayın başlatma butonunu görmez, ancak özelliği kapatmadıysa Admin'den gelen çağrıyı/yayını alabilir.)*

---

## Önerilen Değişiklikler

### 1. Veri Modeli ve Merkezi Kural Motoru

#### [MODIFY] [types.ts](file:///c:/whitedesk/src/components/helpdesk/types.ts)
- `AdvancedFeaturesConfig` içine eksik `allowUserToggle` alanları eklenir ve `DEFAULT_ADVANCED_FEATURES_CONFIG` içinde tüm ana şalterler ile kullanıcı izin alt şalterleri (`allowUserInitiate: true`, `allowUserPtt: true`, `allowGroupBroadcast: true`, `autoDownloadReceipt: true`, tüm `allowUserToggle: true`) varsayılan **AÇIK (`true`)** yapılır:
  - `voiceCall.allowUserToggle?: boolean` (`true`)
  - `pushToTalk.allowUserPttToggle?: boolean` (`true`), `pushToTalk.allowGroupBroadcast` (`true`)
  - `pushToTalk.allowUserRadioToggle?: boolean` (`true`)
  - `remoteDesktop.allowUserToggle?: boolean` (`true`)
  - `proofOfIntegrity.autoDownloadReceipt` (`true`), `proofOfIntegrity.allowUserToggle?: boolean` (`true`)
  - `piiRedaction.allowUserToggle?: boolean` (`true`)
- `UserAdvancedPreferences` içine `radioBroadcastEnabled: boolean` eklenir ve `DEFAULT_USER_ADVANCED_PREFERENCES` altındaki **6 şalterin tamamı** (`voiceCallEnabled`, `pushToTalkEnabled`, `radioBroadcastEnabled`, `remoteDesktopEnabled`, `autoDownloadReceipt`, `piiRedactionEnabled`) varsayılan **AÇIK (`true`)** olarak tanımlanır.
- `upgradeTenantLicense(..., 'live', ...)` çağrıldığında kiracının ses ve uzak masaüstü şalterleri (kullanıcı izin alt şalterleri dahil) otomatik olarak açık (`true`) konuma getirilir.

#### [NEW] [featurePolicyResolver.ts](file:///c:/whitedesk/src/services/helpdesk/featurePolicyResolver.ts)
- Tekil ve saf (`pure`) hesaplama modülü:
  - `hasLiveCapabilities(license, isFounder)`: `isFounder || (!license.isExpired && (license.planId === 'live' || license.planId === 'trial'))`
  - `resolveUserPreferenceLocks(config, userPrefs, hasLive)`: `UserPreferencesModal` içindeki 6 satırın her biri için `{ value: boolean, locked: boolean }` döndürür.
  - `resolveTicketDetailActions({ config, hasLive, isAdmin, ownPrefs, peerPrefs, isClosed })`: Bilet detayındaki `showVoiceCall`, `showPushToTalk`, `showRemoteDesktop` görünürlüklerini hesaplar.
  - `resolveRadioBroadcastVisibility({ config, hasLive, isAdmin, ownPrefs, userOrgId })`: Ana ekrandaki *"Bir telsiz yayını başlat"* butonunun görünürlüğünü ve gelen anons kabulünü hesaplar.
  - `resolveEffectivePiiOptions(config, ownPrefs)`: Maskeleme aktifse `{ maskCards, maskIdentity, maskIban, maskSecrets }`, kapalıysa `null` döndürür.

---

### 2. Cloudflare D1 Senkronizasyonu ve Yerel Native Bildirim Kilidi

#### [MODIFY] [helpDeskLicenseService.ts](file:///c:/whitedesk/src/services/helpdesk/helpDeskLicenseService.ts)
- **`getAdvancedFeaturesConfig(enterpriseBlindId, forceRemote)`:**
  - `'default'` gelen kimlikleri `resolveEnterpriseBlindIdForLicense` ile gerçek `enterprise_blind_id` değerine çözümler.
  - Bayat `SafeSecureStore` önbelleğine takılı kalmak yerine D1 `whitedesk_enterprises.advanced_features_config` değerini çekip iç içe (`deep merge`) birleştirir ve yerel önbelleği günceller (çevrimdışıysa yerel önbelleğe düşer).
- **`updateAdvancedFeaturesConfig(enterpriseBlindId, config)`:**
  - D1 üzerinde `INSERT ... ON CONFLICT(enterprise_blind_id) DO UPDATE` ile satır yoksa bile kesin kayıt yapar ve `DeviceEventEmitter.emit('onAdvancedConfigUpdated', config)` yayınlar.
- **`getUserAdvancedPreferences(whiteId, forceRemote)`:**
  - Karşı tarafın (`callee` / bilet sahibi / atanmış admin) `blind_id` değeri sorulduğunda doğrudan Cloudflare D1 `whitedesk_user_preferences` tablosundan `SELECT prefs FROM whitedesk_user_preferences WHERE white_id = ...` çeker ve yerel önbelleği günceller.
  - Kendi tercihlerini okurken de uygulama açılışında ve modal açılışında D1 ile senkronize eder.
- **`updateUserAdvancedPreferences(whiteId, prefs)`:**
  - Hem yerel kasaya hem D1 `whitedesk_user_preferences` tablosuna yazar ve `DeviceEventEmitter.emit('onUserPrefsUpdated', prefs)` tetikler.

#### [MODIFY] [WhiteDeskNotificationModule.kt](file:///c:/whitedesk/android/app/src/main/java/com/mceryilmaz/whitedesk/WhiteDeskNotificationModule.kt) & [WhiteDeskMessagingService.kt](file:///c:/whitedesk/android/app/src/main/java/com/mceryilmaz/whitedesk/WhiteDeskMessagingService.kt) & [notificationService.ts](file:///c:/whitedesk/src/services/notificationService.ts)
- `setFeaturePermissions(voice: Boolean, ptt: Boolean, radio: Boolean, rd: Boolean)` native metodu eklenir (`WhiteDeskPushPrefs` içine yazar).
- Uygulama arka planda veya tamamen kapalıyken dahi kapalı bir kanal için (`incoming_call`, `direct_ptt`, `org_ptt`, `remote_desktop_offer`) FCM Push gelirse `WhiteDeskMessagingService.kt` bildirimi zil çaldırmadan düşürür.

---

### 3. Admin Gelişmiş Özellikler & Live Lisans Kapısı

#### [MODIFY] [AdvancedFeaturesSection.tsx](file:///c:/whitedesk/src/components/helpdesk/station/AdvancedFeaturesSection.tsx) & [AdvancedStationModal.tsx](file:///c:/whitedesk/src/components/helpdesk/station/AdvancedStationModal.tsx)
- `hasLiveLicense: boolean` ve `onRequireLiveLicense: () => void` prop'ları geçirilir.
- `HelpDeskModalsContainer` / `useHelpDeskModalsProps` içinde `onRequireLiveLicense`:
  - Global Admin / Kurucu için `BottomConfirmationSheet` açar:
    - Başlık: `WhiteDesk Live Lisansı`
    - Açıklama: `Bu özellik için WhiteDesk Live lisansı gerekmektedir. Lisanslar bölümünü görmek ister misiniz?`
    - Butonlar: **Evet** (`setAdminScreenType(null); setLicenseModalVisible(true);`) / **İptal**.
  - Lisans ekranı yetkisi olmayan normal operatör (`admin`) için yalnızca bilgi mesajı ve **Tamam** butonu gösterir.

#### [MODIFY] Politikalar (`src/components/helpdesk/station/advanced/`)
- **[VoiceCallPolicy.tsx](file:///c:/whitedesk/src/components/helpdesk/station/advanced/VoiceCallPolicy.tsx):** `!hasLiveLicense` iken ana şalter `false` ve pasif gri görünür, basılınca `onRequireLiveLicense()` çağrılır. Açıkken altında 1) **"Kullanıcı kontrolü"** (`allowUserToggle`) ve 2) **"Kullanıcı başlatabilsin"** (`allowUserInitiate`) şalterleri yer alır.
- **[TicketPttPolicy.tsx](file:///c:/whitedesk/src/components/helpdesk/station/advanced/TicketPttPolicy.tsx):** `!hasLiveLicense` iken pasif gri + `onRequireLiveLicense()`. Açıkken altında 1) **"Kullanıcı kontrolü"** (`allowUserPttToggle`) ve 2) **"Kullanıcı başlatabilsin"** (`allowUserPtt`) şalterleri yer alır.
- **[OrgRadioPolicy.tsx](file:///c:/whitedesk/src/components/helpdesk/station/advanced/OrgRadioPolicy.tsx):** `!hasLiveLicense` iken pasif gri + `onRequireLiveLicense()`. Açıkken altında 1) **"Kullanıcı kontrolü"** (`allowUserRadioToggle`) ve 2) **"Kullanıcı başlatabilsin"** (`allowGroupBroadcast`) şalterleri yer alır.
- **[RemoteDesktopPolicy.tsx](file:///c:/whitedesk/src/components/helpdesk/station/advanced/RemoteDesktopPolicy.tsx):** `!hasLiveLicense` iken pasif gri + `onRequireLiveLicense()`. Açıkken altında **"Kullanıcı kontrolü"** (`allowUserToggle`) şalteri yer alır.
- **[ResolutionProofPolicy.tsx](file:///c:/whitedesk/src/components/helpdesk/station/advanced/ResolutionProofPolicy.tsx):** `enabled && autoDownloadReceipt` açıkken altında **"Kullanıcı kontrolü"** (`allowUserToggle`) şalteri yer alır.
- **[PiiPolicy.tsx](file:///c:/whitedesk/src/components/helpdesk/station/advanced/PiiPolicy.tsx):** `enabled` açıkken altında **"Kullanıcı kontrolü"** (`allowUserToggle`) şalteri yer alır.

---

### 4. Kullanıcı Gelişmiş Tercihler Modalı (6 Satır + Kilitli & Gri Switch)

#### [MODIFY] [UserPreferencesModal.tsx](file:///c:/whitedesk/src/components/helpdesk/modals/UserPreferencesModal.tsx)
- Modal açıldığında güncel `advancedFeaturesConfig` ve `hasLiveLicense` bilgisiyle `resolveUserPreferenceLocks` çalıştırılır.
- **Telsiz Yayını** (`Radio` ikonu ile) 3. sıraya eklenir (toplam 6 satır).
- `locked === true` olan her satırda:
  - Satır kapsayıcısına `opacity: 0.52` uygulanır.
  - `<Switch value={resolved.value} disabled={true} trackColor={{ false: '#E2E8F0', true: '#CBD5E1' }} thumbColor="#94A3B8" />` ile hem kilitli hem gri gösterilir (`value`, Admin kapattıysa `false`, Admin zorunlu açtıysa `true` olur).
- Parantez içi ek metinler (`(Bas-Konuş)`, `(KVKK/GDPR Uyumlu)`, `(.json)`) `GEMINI.md` Kural #6 uyarınca temizlenir.

---

### 5. Ekran İkonları, Telsiz Butonu ve Çalışma Zamanı Denetimleri

#### [MODIFY] [HelpDeskScreen.tsx](file:///c:/whitedesk/src/screens/HelpDeskScreen.tsx) & [useHelpDeskTicketState.ts](file:///c:/whitedesk/src/components/helpdesk/hooks/useHelpDeskTicketState.ts) & [useHelpDeskVoice.ts](file:///c:/whitedesk/src/components/helpdesk/hooks/useHelpDeskVoice.ts)
- Aktif kiracının lisans durumu (`activeLicense`) `HelpDeskScreen` seviyesinde tutulur ve `hasLiveCapabilities` hesaplanır.
- Bilet detayına girildiğinde (`openTicketDetail`), hem güncel `getAdvancedFeaturesConfig(ticketTenantId, true)` hem karşı tarafın güncel `getUserAdvancedPreferences(peerBlindId, true)` verisi D1'den tazelenir.
- **Bilet Detayı İkonları (`TicketDetailView`):**
  - `showVoiceCall`, `showPushToTalk`, `showRemoteDesktop` değerleri `resolveTicketDetailActions` üzerinden verilir.
- **Ana Ekran Telsiz Butonu (`TicketListView` -> `showRadioBroadcastBar`):**
  - `resolveRadioBroadcastVisibility` ile bağlanır: Admin kapattıysa veya `CORE` lisanstaysa **Admin dahil hiç kimsede görünmez**.
- **PII Maskeleme (`TicketCard.tsx`, `TicketDetailView.tsx`, `useHelpDeskTicketState.ts`):**
  - `resolveEffectivePiiOptions` `null` dönerse metin maskelenmez; aktifse Admin'in seçtiği 4 alt kategori (`maskCards`, `maskIdentity`, `maskIban`, `maskSecrets`) `piiSanitizer.sanitize(text, opts)` fonksiyonuna geçirilir.
- **Otomatik Makbuz (`processTicketClosure`):**
  - `resolveUserPreferenceLocks` sonucundaki efektif `autoDownloadReceipt` değerine göre çalışır.
- **Servis Seviyesi Güvenlik (`callService.ts`, `pttP2pService.ts`, `voice/index.ts`, `remoteDesktopService.ts`):**
  - Başlatma ve gelen çağrı karşılama adımlarında `hasLiveCapabilities` + `resolveEffectiveFeatures` kontrol edilerek yetkisiz tüm istekler reddedilir.

---

### 6. Deneme Süresinin 14 Günden 7 Güne İndirilmesi (+3 Gün Grace Period Korunarak)

#### [MODIFY] [whitedesk_schema.sql](file:///c:/whitedesk/whitedesk_schema.sql) & [cloudflare-worker/schema.sql](file:///c:/whitedesk/cloudflare-worker/schema.sql) (`GEMINI.md` Kural #4)
- `whitedesk_enterprises.subscription_end_at` varsayılan değeri `datetime('now', '+14 days')` yerine `datetime('now', '+7 days')` olarak güncellenir (`gracePeriodDays: 3` ve `warningIntervals: 12` aynen korunur).

#### [MODIFY] [helpDeskLicenseService.ts](file:///c:/whitedesk/src/services/helpdesk/helpDeskLicenseService.ts)
- Yeni kiracı / deneme anahtarı oluşturma ve varsayılan lisans hesaplamalarındaki tüm `14 * 24 * 60 * 60 * 1000` süreleri `7 * 24 * 60 * 60 * 1000` (`7 gün`) ve `trialDaysRemaining` varsayılanları `7` yapılır (satırlar: `107`, `248`, `298`, `664`, `688`, `752`, `1251`, `1378`).

#### [MODIFY] [LicenseModal.tsx](file:///c:/whitedesk/src/components/helpdesk/modals/identity/LicenseModal.tsx) & [LicenseStationModal.tsx](file:///c:/whitedesk/src/components/helpdesk/station/LicenseStationModal.tsx)
- Yedek (`fallback`) kalan gün gösterimleri `14` yerine `7` yapılır.

---

### 7. 60 Dil Tamlık Güncellemesi (`GEMINI.md` Kural #9)

#### [MODIFY] `src/locales/*.json` (60 Dil Dosyası)
- Yeni alt şalter metni (*"Kullanıcı tercihlerinden değiştirebilir"*), Telsiz Yayını kullanıcı tercihi satırı ve WhiteDesk Live lisans uyarı metinleri parantezsiz, kısa ve net ifadelerle **60 dil dosyasının tamamına** eklenir.
- Deneme süresiyle ilgili **11 dil anahtarının tamamı** (`trial_14_days_default`, `trial_badge`, `license_subtitle`, `trial_14_days_pill`, `operator_hash_trial_expired`, `user_hash_expired`, `access_key_trial_expired`, `feature_trial_14_days`, `plan_trial_14_days`, `tenant_created_success`, `export_trial_header`) 60 dilin tamamında (yerel rakam sistemleri `১৪ -> ৭` dahil) **14 günden 7 güne** güncellenir.

---

## Doğrulama Planı

### Otomatik Kontroller
1. `npx tsc --noEmit` — Sıfır tip hatası (`TSC_EXIT=0`).
2. `npm run i18n:check` — 60 dil × tüm anahtarlar ve yer tutucular eksiksiz.
3. `npm run build:android` — Kotlin (`WhiteDeskNotificationModule.kt`, `WhiteDeskMessagingService.kt`) ve JS paketi hatasız APK üretimi.

### Cihaz Üzerinde Canlı Doğrulama (S24 Admin & Tablet Kullanıcı)
1. **Admin Kapatma Testi:** S24'te 6 özelliğin ana şalteri kapatılıp kaydedilir -> Tablet'te **Gelişmiş Tercihler** açıldığında 6 şalterin de **kapalı + kilitli + gri** olduğu, her iki cihazda da bilet içi ikonların ve ana ekrandaki **Telsiz Yayını** butonunun kaybolduğu doğrulanır.
2. **Zorunlu Aktif Testi:** S24'te ana şalter açılıp *"Kullanıcı tercihlerinden değiştirebilir"* kapatılır -> Tablet'te şalterin **açık + kilitli + gri** kaldığı doğrulanır.
3. **Kullanıcı Tercihi Testi:** S24'te *"Kullanıcı tercihlerinden değiştirebilir"* açılır -> Tablet'te özellik kapatıldığında ilgili ikonların gizlendiği ve çağrı/uzak masaüstü/maskeleme/makbuz davranışının anında durduğu; tekrar açıldığında geri geldiği doğrulanır.
4. **Live Lisans Kilidi Testi:** `CORE` lisanslı kiracıda 4 canlı özelliğin Gelişmiş Özellikler'de pasif gri göründüğü, basıldığında *"Bu özellik için WhiteDesk Live lisansı gerekmektedir. Lisanslar bölümünü görmek ister misiniz?"* (**Evet / İptal**) penceresinin açıldığı ve **Evet** ile Lisans ekranına geçildiği; `Deneme` ve `LIVE` paketlerinde ise açık çalıştığı doğrulanır.
