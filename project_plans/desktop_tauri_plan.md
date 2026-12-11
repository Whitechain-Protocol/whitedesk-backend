# WhiteDesk Desktop (Windows `.exe` — Tauri v2) Mimari ve Uygulama Planı

## 1. Temel İlke: Mobil ile %100 İzolasyon
- Mobil kod tabanına (`src/`, `android/`, `App.tsx`, mobil `package.json` bağımlılıkları) **hiçbir müdahale yapılmaz**.
- Masaüstü uygulaması kök dizinde bağımsız **`c:\whitedesk\src-tauri\`** klasörü içinde kendi `package.json`, `vite.config.ts`, `tsconfig.json`, `Cargo.toml` ve `tauri.conf.json` yapısıyla yaşar ve doğrudan imzalanabilir Windows **`WhiteDesk.exe`** (NSIS / MSI kurulum + taşınabilir `.exe`) çıktısı üretir.
- **Tekil 60 Dil Kaynağı:** Masaüstü Vite derleyicisi mevcut `../src/locales/*.json` dosyalarını salt-okunur olarak tüketir; çeviri tekrarı oluşmaz.

---

## 2. Dizin Mimarisi (`c:\whitedesk\src-tauri\`)
```text
c:\whitedesk\src-tauri\
├── package.json               # Bağımsız Masaüstü Vite + React 19 + Tailwind + Lucide + Tauri CLI
├── vite.config.ts             # Salt-okunur ../src/locales ve @noble kripto paylaşımı
├── index.html                 # Inter (400/500/600/700) tipografi & native pencere kabuğu
├── ui\                        # Masaüstü React arayüzü (3 sütunlu kurumsal masa)
│   ├── App.tsx
│   ├── components\
│   │   ├── LeftRail.tsx       # Kurumsal logo/açıklama, kimlik, Aktif/Mola, durum filtreleri, Sibling Sync
│   │   ├── TopRightMenu.tsx   # Ekranın sağ üst köşesinde mobildekiyle birebir aynı Google 3 nokta (⋮) menüsü
│   │   ├── TicketListPane.tsx # İletişim başlat / Yeni bilet CTA (masaüstünde Telsiz YOK), Ctrl+K FTS5 arama, Inter kartlar
│   │   ├── ThreadPane.tsx     # ⌄ açılır Oluşturan/Temsilci, [Arama/Uzak Masaüstü/⋮], balonlar, sürükle-bırak ek
│   │   ├── ComposeModal.tsx   # Sekmeli (Tartışma | Bilet) veya tekli etkileşim oluşturma modalı
│   │   ├── SettingsDrawer.tsx # Kuruluş Adı/Açıklaması, Tema (Tema/İletişim/Yönetici/Kullanıcı) + WhitePDF Mavi Cam seçeneği
│   │   └── SiblingSyncBar.tsx # Telefon ↔ Masaüstü Kardeş Cihaz (Sibling Sync) şifreli eşleşme & durum
│   └── services\
│       ├── desktopCrypto.ts   # P-256 ECDH/ECDSA, WD1/WD1M/WDA1 (mobille %100 aynı protokol)
│       ├── desktopVault.ts    # Tauri IPC -> Rust DPAPI + SQLite WAL + RAM-only FTS5
│       └── desktopRelay.ts    # https://api.whitedesk.one (whitedesk-auth-v1 imzalı) + Sibling Sync
└── src\                       # Rust (Tauri v2) yerel çekirdek
    ├── main.rs                # Pencere yönetimi, sistem tepsisi (System Tray), bildirimler
    ├── dpapi_vault.rs         # Windows DPAPI (CryptProtectData) donanım/kullanıcı anahtar kasası
    ├── sqlite_wal.rs          # AES-256-GCM şifreli yerel desk.db + RAM-only temp.messages_fts
    ├── remote_desktop.rs      # Yerel Windows ekran yakalama / giriş kontrolü (Uzak Masaüstü)
    └── sibling_sync.rs        # Mobil ↔ Masaüstü şifreli delta senkronizasyon köprüsü
```

---

## 3. Güvenlik, Kriptografi ve Kardeş Cihaz (`Sibling Sync`) Mimarisi
1. **Aynı Protokol (`api.whitedesk.one`):**
   - Masaüstü istemcisi mobille birebir aynı `whitedesk-auth-v1` (P-256 ECDSA + timestamp + nonce), `WD1:` / `WD1M:` efemeral ECDH + `HKDF-SHA256` + `AES-256-GCM` ve 24 MB parçalı `WDA1` R2 ek şifrelemesini kullanır.
2. **Windows DPAPI Donanım Kasası:**
   - 12 kelimelik BIP-39 tohumu ve P-256 özel anahtarı Windows kullanıcı profiline bağlı **DPAPI (`CryptProtectData`)** ile şifrelenerek saklanır; düz metin diske yazılmaz.
3. **Kardeş Cihaz (`Sibling Sync`) Koruması (Mobil ↔ Masaüstü):**
   - Yönetici kendi telefonundaki **Profil QR (`wd_prof_...`)** veya **Kardeş Cihaz Eşleştirme QR'ı** ile masaüstünü eşlediğinde her iki cihaz aynı `blind_id` altında **ayrı kardeş cihaz alt-anahtarlarıyla** kaydedilir.
   - Bir cihaz `ACK` gönderip D1 satırını buharlaştırmadan önce (veya eşzamanlı olarak) diğer kardeş cihaza aralarındaki paylaşımlı P-256 ECDH anahtarıyla şifrelenmiş **senkron deltası** aktarılır; böylece telefonda okunan bilet anında masaüstünde, masaüstünde yanıtlanan bilet anında telefonda eksiksiz görünür.
4. **Sıfır Polling & Anlık Uyanma:**
   - Masaüstünde periyodik polling yerine kalıcı WebSocket / Durable Object uyanma sinyali (`WhiteDeskAuthDO`) + Windows Native Toast Bildirimi kullanılır; pencere kapatılsa bile sistem tepsisinde (System Tray) düşük bellek (< 45 MB RAM) ile sessizce bekler.

---

## 4. Aşamalı Uygulama Yol Haritası
| Faz | Kapsam | Çıktı |
| :--- | :--- | :--- |
| **Faz 1** | `src-tauri/` iskeleti, Rust + Vite + Tailwind + `Inter` fontu + Windows DPAPI kasası | Çalışan boş kabuk & `WhiteDesk.exe` derleme hattı |
| **Faz 2** | 3 sütunlu ana masaüstü arayüzü (Sol Kurumsal Ray, Bilet Listesi, Canlı Detay & Balonlar, 5 hedefli Tema) | Tam fonksiyonel masaüstü UI (60 dil desteği) |
| **Faz 3** | `api.whitedesk.one` E2EE (`WD1`/`WD1M`/`WDA1`), sürükle-bırak dosya ekleme, `Ctrl+K` RAM FTS5 arama, `Burn-on-ACK` | Mobil ↔ Masaüstü canlı bilet & tartışma yazışması |
| **Faz 4** | **Kardeş Cihaz (`Sibling Sync`)** eşleşmesi, Sistem Tepsisi (System Tray), Windows Toast & WebRTC Ses/PTT/Uzak Masaüstü | Üretime hazır `WhiteDesk-Setup.exe` |
