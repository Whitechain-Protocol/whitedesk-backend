# Bilet Detay ve Yeni Bilet / Tartışma Modalı Tasarım Uyumlama Planı (`whitepdf` Standardı)

## 🎯 Kapsam Sınırı
* **Değişecek Bileşenler:** Yalnızca `TicketDetailView.tsx`, `TicketComposeView.tsx` ve `HelpDeskScreen.tsx` içindeki `compose` / `detail` katman sarmalayıcısı.
* **Dokunulmayacak Alanlar:** Ana liste ekranı (`TicketListView.tsx`), 4 satırlı bilet kartları (`TicketCard.tsx`), telsiz barı ve tüm yönetim modalları aynen korunacaktır. `C:\whitepdf` dizini yalnızca salt-okunur okunmuştur.

---

## 1. Bilet ve Tartışma Detay Ekranı (`TicketDetailView.tsx`)
1. **Üstte `WhiteDesk` / Kurumsal Logo Alanı + Zeminde Sağa Yanaşık Butonlar (`#F4F7FA`):**
   - Ana ekranda olduğu gibi en üstte **`WhiteDesk` / `TenantLogo`** alanı yer alır.
   - Hemen altında, **beyaz detay modalının üzerinde `#F4F7FA` zeminde**: solda `< Destek` geri satırı, **sağa yanaşık olarak da Sesli Görüşme (`Phone`), Bas-Konuş (`Mic`), Uzak Masaüstü (`Monitor`) ve Üç Nokta (`MoreVertical`)** butonları yer alır.
   - Onun hemen altından yuvarlatılmış beyaz detay kartı (`borderRadius: 24`) başlar; kartın üst barında tam genişlik **Konu**, altında **`TKT-/DSC-` · Birim** ve sağda **Durum Rozeti** (`Açık` / `Yanıtlandı` / `Kapalı`) yer alır.
2. **İnce Meta Şeridi (`mobDetailMetaStrip` — `#EAEFF5`):**
   - Solda oluşturulma tarihi-saati (ve imha sayacı varsa `Leaf` ikonu), sağda `Kapat` / `Yeniden Aç` metin aksiyonu bulunur. Varsa devir (`Transfer`) ve çözüm teyit şeritleri bu barın hemen altında kompakt gösterilir.
3. **Material 3 Sohbet Balonları (`#FAFBFD` Akış Zemini):**
   - Gönderen adı (`Ben` / Temsilci / Kullanıcı + `AdminBadge`) ve saat balonun üst dış satırında yer alır.
   - **Benim mesajım:** `#EAF2FA` zemin, sağ üst köşe `6px`, diğer köşeler `20px`.
   - **Karşı mesaj:** `#FFFFFF` zemin, `#E2E8F0` ince kenarlık, sol üst köşe `6px`, diğer köşeler `20px`.
   - Ekli dosyalar balon içinde yatay kaydırılabilir kompakt pill satırı (`msgAttachmentChip`) olarak gösterilir; kurumsal özel alanlar ve fısıltı rozeti korunur.
4. **Alt Mesaj Barı (`mobReplyDockBar`) ve Açılır `+` Ek Çekmecesi:**
   - Solda yuvarlak `+` butonu (`40x40`, `#EAF2FA`): basıldığında hemen üstte **Kamera**, **Galeri**, **Belge** ve **Sistem Tanısı** karolarını açar.
   - Ortada esnek kapsül `TextInput` (`borderRadius: 20`, `#F1F5F9`, odaklanınca `#FFFFFF` + `#2563EB` kenarlık).
   - Sağda yuvarlak `Send` butonu (`40x40`, pasif `#E2E8F0`, aktif `#2563EB`).

---

## 2. Yeni Bilet Açma ve Tartışma Başlatma Modalı (`TicketComposeView.tsx`)
1. **Üstte `WhiteDesk` Logosu Açıkta Kalacak Şekilde Klavye Duyarlı Alt Modal Kart (`newTicketMobileOverlay` + `newTicketModalCard`):**
   - Üstteki **`WhiteDesk` / `TenantLogo`** alanı görünür kalacak şekilde hemen altından yarı saydam örtü (`rgba(15, 23, 42, 0.22)`) başlar ve klavyenin hemen üstüne oturan `borderRadius: 20` beyaz modal kart açılır.
2. **Başlık Satırı (`newTicketModalHeader`):**
   - Solda sade başlık (`Yeni Bilet Oluştur` / `Tartışma Başlat` / `Destek Bileti`), sağda `32x32` yuvarlak `X` kapatma butonu yer alır (kart içi ikinci büyük kulaklık/başlık bloğu kaldırılır).
3. **Ortak Form Düzeni (Hem Yeni Bilet Hem Tartışma İçin Aynı):**
   - **Kategori Pill Satırı** *(yalnızca Yeni Bilet modunda görünür; seçili `#2563EB`)*.
   - **Konu Kutusu:** `height: 38`, `borderRadius: 14`, `#E2E8F0` kenarlık (odaklanınca `#2563EB`).
   - **Kurumsal Özel Alanlar & Katalog Arama** *(tanımlıysa kompakt kutularla korunur)*.
   - **Mesaj Kutusu:** `minHeight: 96`, `borderRadius: 14`, `#E2E8F0` kenarlık (`/help` komut rehberi korunur).
   - **Eklenen Dosyalar Satırı + Yuvarlak Ek İkonları (Başlıksız, 2–3 Ek Yan Yana):** `Ek` metin başlığı hiç yer almaz; eklenen dosya pill'leri (`m3StagedPill`) dosya sayısına göre dinamik kompakt genişlikle (`1 ek: 150px`, `2 ek: 110px`, `3+ ek: 68px` metin sınırı + dosya türü ikonu + `×`) aynı satırda **2–3 ek yan yana tam görünecek şekilde** doğrudan `36x36` yuvarlak ek ikonlarının üstündeki satırda sıralanır (4+ ekte yatay kayar ve sağda `...` göstergesi çıkar).
   - **Gönder Butonu:** Tam genişlik `height: 40`, `borderRadius: 14` — Yeni Bilet aktifken **`#2563EB`** mavi, Tartışma aktifken **`#EA6A15`** turuncu.


---

## Ek: Bilet Oluşturma Ekranı (Compose View) Başlık Kuralları

1. Gri üst alanda yalnızca geri oku (`<`) ve başlık yer alır (`paddingTop: safeTop + 6`).
2. Yeşil destek butonu (`supportTicketTarget === 'thewhite'`) açıldığında başlık kısa olarak **"Destek Bileti"** (`Support Ticket`) gösterilir.
3. Beyaz kart içi üst başlıkta kulaklık ikonu, rol başlığı (`WhiteDesk` / `WhiteDesk Admin`) ve organizasyon alt başlığı yer alır; ana liste ekranı düzeni korunur.
