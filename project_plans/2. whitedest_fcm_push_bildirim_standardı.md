# WhiteDesk FCM Push Bildirim Standardı

Projedeki tüm FCM push bildirimlerini (Cloudflare Worker, Android ve Tauri istemcileri) aşağıdaki 4 standart kurala göre uygula. Bu 4 durum dışında ekstra bildirim metni, kategori adı veya mesaj önizlemesi ekleme.

## Bildirim Tablosu

| Olay | Alıcı | Bildirim Metni (TR) | Event Kodu | i18n Anahtarı |
| :--- | :--- | :--- | :--- | :--- |
| Kullanıcı yeni bilet açar | Atanan Admin | Yeni bir destek talebi | `NEW_TICKET` | `push.new_ticket` |
| Kullanıcı yanıt yazar | Atanan Admin | Kullanıcı yanıtı | `USER_REPLY` | `push.user_reply` |
| Admin yanıt yazar | Kullanıcı | Talebinize yanıt geldi | `ADMIN_REPLY` | `push.admin_reply` |
| Tartışma açılır | Diğer Adminler | Yeni bir tartışma başlatıldı | `NEW_DISCUSSION` | `push.new_discussion` |

## Teknik Kurallar

1. **Sıfır Bilgi (Zero-Knowledge):** FCM payload içerisinde asla mesaj içeriği, kullanıcı/admin adı veya kategori bilgisi gönderme.
2. **Data-Only Payload:** Cloudflare Worker yalnızca `event_type` (yukarıdaki Event Kodu) ve `ticket_id` değerlerini gönderir.
3. **60 Dil Desteği ve i18n Entegrasyonu:** Tablodaki 4 bildirim metni, projedeki mevcut **60 dilin tamamına** (Microsoft UI yerelleştirme terminolojisine uygun şekilde) çevrilerek yukarıdaki anahtarlarla (`push.*`) tüm i18n dil dosyalarına dahil edilir. İstemci (Android / Tauri), gelen `event_type` kodunu ilgili i18n anahtarıyla eşleştirerek bildirimi kullanıcının/adminin seçili dilinde ekrana basar. Türkçe karşılıklar birebir yukarıdaki tablodaki gibi olmalıdır.
4. **Yönlendirme:** Bildirime tıklandığında uygulama doğrudan ilgili `ticket_id` ekranını açar ve D1/R2 senkronizasyonunu tetikler.