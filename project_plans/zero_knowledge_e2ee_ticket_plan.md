# WhiteDesk Zero-Knowledge E2EE (`AES-256-GCM`) & Burn-on-ACK Tamamlama Planı

Bu plan, mevcut bilet yaşam döngüsündeki 3 temel güvenlik açığını kapatarak süreci %100 **Zero-Knowledge / `AES-256-GCM` E2EE / Kesinti Korumalı Burn-on-ACK** standardına yükseltir.

---

## Faz 1: Gerçek `AES-256-GCM` E2EE Şifreleme Katmanı

### 1.1 Kriptografi Çekirdeği (`src/whitedesk-sdk/core/crypto.ts`)
Mevcut `@noble/ciphers/aes.js` (`gcm`, `managedNonce`) ve `@noble/hashes/hmac.js` (`hmac`, `sha256`) kullanılarak 3 yeni deterministik fonksiyon eklenecek:
- **`derivePairKey(blindIdA, blindIdB): Uint8Array`**
  - İki `blind_id` normalize edilir (`generateBlindId` → küçük harf), alfabetik sıralanır (`[a, b].sort().join(':')`) ve `HMAC-SHA256(DEFAULT_SYSTEM_SALT, canonicalPair)` ile 256-bit (32 byte) ortak simetrik anahtar türetilir.
  - Ağ üzerinden hiçbir şifreleme anahtarı taşınmaz; yalnızca iki taraf aynı anahtarı cihazında üretebilir.
- **`encryptForPair(plainText, blindIdA, blindIdB): string`**
  - `managedNonce(gcm)(aesKey)` ile rastgele 96-bit IV + 128-bit doğrulama etiketi (Auth Tag) eklenerek şifrelenir.
  - Çıktı formatı: `E2EE_GCM_V1:<hex>`
- **`decryptForPair(cipherOrPlain, blindIdA, blindIdB): string`**
  - `E2EE_GCM_V1:` öneki varsa GCM ile çözülür ve doğrulanır.
  - Geçiş sürecinde havuzda kalmış eski düz JSON mesajlar için geriye dönük uyumlu fallback korunur.
- **`encryptWithRoomKey(plainText, roomKeyHex)` / `decryptWithRoomKey(cipherText, roomKeyHex)`**
  - Çoklu admin tartışmaları (`isDiscussion`) için tekil 256-bit oda anahtarıyla `AES-256-GCM` şifreleme/çözme.

### 1.2 Gönderici ve Alıcı Entegrasyonu
- **[helpDeskTicketService.ts](file:///c:/whitedesk/src/services/helpdesk/helpDeskTicketService.ts):**
  - `createTicket`, `replyToTicket`, `editMessage`, `setTicketStatus`, devir ve tüm `sendRelayMessage` çağrılarında `encrypted_payload` alanı gönderilmeden önce `WhiteDeskCrypto.encryptForPair(relayPayload, blindId, targetRecipientBlindId)` ile şifrelenecek.
  - R2'ye yüklenen dosya ekleri (`uploadRelayAttachmentBase64`) cihazdan çıkmadan önce aynı ortak anahtarla `AES-256-GCM` şifrelenip `.enc` (`application/octet-stream`) olarak yüklenecek.
  - `getTicketMessages` tarafında D1'den çekilen zarf ve R2'den indirilen ek, cihazda `decryptForPair` ile çözülüp `keystoreTicketVault` yerel kasasına yazılacak.
- **[helpDeskRelayService.ts](file:///c:/whitedesk/src/services/helpdesk/helpDeskRelayService.ts):**
  - `syncRelayInbox` içerisindeki tüm `JSON.parse(item.encrypted_payload)` noktaları önce `decryptForPair(item.encrypted_payload, item.sender_blind_id, item.recipient_blind_id)` (veya tartışmada `room_key`) ile çözülecek; R2 ekleri de çözüldükten sonra yerel kasaya kaydedilecek.

---

## Faz 2: Kesinti Koruması, R2 Rollback ve Yetkili `Burn-on-ACK`

### 2.1 İstemci Kesinti Koruması (`helpDeskTicketService.ts` & `helpDeskRelayService.ts`)
- Bir mesajda `attachment_r2_key` mevcutsa ve `fetchRelayAttachment(r2Key)` ağ hatası nedeniyle `null` dönerse veya `AES-256-GCM` çözme hatası oluşursa:
  - İstemci o mesaj için **kesinlikle `confirmRelayAck` çağırmaz** (`continue`).
  - Böylece ek eksiksiz indirilene kadar D1 ve R2'deki şifreli kopya korunur.

### 2.2 Cloudflare Worker Güvenli `POST /api/relay/send` ve `POST /api/relay/ack` (`cloudflare-worker/src/index.ts`)
- **Yetim R2 Dosyası Temizliği (Rollback):** `POST /api/relay/send` sırasında D1 `INSERT` başarısız olursa ve `body.attachment_r2_key` doluysa Worker `env.BUCKET.delete(body.attachment_r2_key)` ile yetim `.enc` dosyasını anında temizler.
- **Yetkili ACK ve Referans Sayımı (`COUNT(*) === 0`):**
  - `POST /api/relay/ack` çağrısında `callerBlindId` (`admin_blind_id` / `recipient_blind_id`) satırın yetkili alıcısı mı diye kontrol edilir.
  - D1 satırı silindikten sonra R2 nesnesi (`r2_key`) yalnızca:
    ```sql
    SELECT COUNT(*) AS cnt FROM transient_messages WHERE attachment_r2_key = ?
    ```
    sonucu **`0`** ise `env.BUCKET.delete(targetR2Key)` ile buharlaştırılır (ikiz bilet / SLA devri veya çoklu tartışmada diğer alıcının eki asla erken silinmez).

---

## Faz 3: Alıcı Dilinde `event_type` Tabanlı Data-Only Push

- **[pushClient.ts](file:///c:/whitedesk/src/services/pushClient.ts)** & **[helpDeskTicketService.ts](file:///c:/whitedesk/src/services/helpdesk/helpDeskTicketService.ts):**
  - Push isteğine `event_type: 'NEW_TICKET' | 'ADMIN_REPLY' | 'USER_REPLY'` eklenir.
- **[cloudflare-worker/src/fcm.ts](file:///c:/whitedesk/cloudflare-worker/src/fcm.ts):**
  - Data-only payload içinde `event_type` ve `ticketId` taşınır.
- **[WhiteDeskMessagingService.kt](file:///c:/whitedesk/android/app/src/main/java/com/mceryilmaz/whitedesk/WhiteDeskMessagingService.kt):**
  - Gelen `event_type` değerine göre alıcı cihazın yerel dil kaynağından başlık/gövde metni üretilir (fallback olarak mevcut yerelleştirilmiş `title`/`body` korunur).

---

## Faz 4: Doğrulama ve Canlıya Alma

1. `npx tsc --noEmit` ile sıfır TypeScript hatası teyidi.
2. `cloudflare-worker` → `npm run deploy` (`Cemalettin.eryilmaz@gmail.com` kilitli hesap).
3. D1 `transient_messages` tablosunda yeni bilet zarfının gerçekten `E2EE_GCM_V1:...` (okunamaz ciphertext) olduğunun canlı kontrolü.
4. `npm run build:android` + S24 ve Tablet üzerinde bilet + ek + yanıt + ACK buharlaşma uçtan uca testi.
