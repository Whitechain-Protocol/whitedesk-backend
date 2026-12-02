# WHITEDESK PERFORMANS DARBOĞAZLARI ANALİZİ, PARÇALI KASA (SHARDED VAULT v2), 0ms LOCAL-FIRST GÖNDERİM VE BULUT MALİYET OPTİMİZASYONU MİMARİ TALİMATI

WhiteDesk Destek (Support) modülünde bilet sayısı ve fotoğraf/belge ekleri arttıkça ortaya çıkan yerel disk şişmesini, klavye/arayüz takılmalarını, gönderim anındaki ağ beklemelerini ve **Cloudflare D1 / R2 / Worker bulut maliyetlerini** kalıcı olarak minimize etmek için aşağıdaki **6 darboğaz çözümü** ve **maliyet disiplini** eksiksiz uygulanacaktır.

> **KESİN KURAL (ARAYÜZ DOKUNULMAZLIĞI):** Bu çalışma saf bir veri katmanı, kriptografik depolama, bellek yönetimi ve bulut maliyet optimizasyonudur. Mevcut ekran tasarımlarına, renklere, ikonlara ve CSS/stil yapılarına **kesinlikle müdahale edilmeyecektir**.

---

## DARBOĞAZ 1: Monolitik JSON Kasa Şişmesi ve Hex Çarpanı (`O(N)` Disk Darboğazı)

### Sorun Tespiti
Tüm biletlerin, tüm mesajların ve eklenen fotoğraf/belgelerin Base64 metinlerinin tek bir monolitik şifreli JSON dosyasında tutulması ve hex-string formatında şifrelenmesi dosya boyutunu ~2.7 kat şişirmektedir. Birkaç ekli biletten sonra gönderilen tek kelimelik bir yanıtta dahi onlarca MB'lık tüm kasa baştan sona okunup şifresi çözülüp tekrar şifrelenerek diske yazılmaktadır (`O(N)` karmaşıklık).

### Zorunlu Mühendislik Çözümü (`Sharded Vault v2 & Binary Offload`)
1. **Donanım Korumalı 256-Bit Kasa Anahtarı:** Yerel kasa şifreleme anahtarı cihazın donanım kasasında (`Android Keystore` / `iOS Keychain` — `SecureStore`) üretilip saklanan rastgele **256-bit** kriptografik anahtardan alınacaktır.
2. **3 Katmanlı Fiziksel Parçalama (`O(1)` Okuma/Yazma):**
   - **Katman A — Tüy-Hafif Başlık İndeksi (`wd_v2_tickets_<blindId>.dat`):** Yalnızca bilet üst verilerini ve eklerin `{ name, type, mimeType }` özetini tutar (`data: ""` olarak sıyrılır, kesinlikle Base64 içermez).
   - **Katman B — Bilet Başına İzole Mesaj Dosyası (`wd_v2_msgs_<blindId>_<ticketId>.dat`):** Her biletin mesaj dizisi kendi bağımsız şifreli dosyasında saklanır (`O(1)`).
   - **Katman C — Ham İkili (`Uint8Array`) Şifreli Ek Kasası (`wdvault://` İşaretçi Sistemi):** `512 byte` üzerindeki tekli veya çoklu tüm ekler mesaj JSON'unun dışına çıkarılır; ham ikili (`binary`) `AES-256-GCM` olarak `wd_v2_att_<msgId>_<idx>.bin` dosyasına yazılır. Mesaj kaydında yalnızca `wdvault://wd_v2_att::<msgId>::<idx>|<mimeType>` işaretçisi bırakılır.
3. **Veri Kayıpsız Otomatik Göç & Yetim Dosya Temizliği:** İlk açılışta eski monolitik kasa tespit edilirse tek seferde `v2` parçalı yapıya aktarılıp eski dosya silinir. Bilet silindiğinde bağlı tüm `.bin` ek dosyaları diskten otomatik temizlenir.
- **[💰 MALİYET ETKİSİ]:** İstemci her veriyi kalıcı olarak kendi donanım kasasında tuttuğu için sunucu tarafında **uzun süreli arşiv veritabanı veya kalıcı R2 depolama faturası %100 sıfırlanır**.

---

## DARBOĞAZ 2: Klavyede Her Harfte `Base64 + JSON.parse` Çalışması ve JS Köprüsü Tıkanması (UI/FPS Donması)

### Sorun Tespiti
Yanıt kutusuna (`replyText`) yazılan her harfte ekran yeniden çizilirken mesaj döngüsü içindeki ek ayrıştırma fonksiyonunun (`parseAttachments`) tekrar tekrar çalışıp Base64 çözme + `JSON.parse` yapması ve görsellerin dev `data:image/...;base64,...` metinleri olarak JS-Native köprüsünden geçirilmesi Hermes motorunu kilitlemektedir.

### Zorunlu Mühendislik Çözümü (`Memoized Parsing & Native File URI LRU`)
1. **Ön-Ayrıştırılmış (`Memoized`) Mesaj Ekleri:** Mesaj ekleri yalnızca mesaj listesi değiştiğinde bir kez çözümlenerek (`useMemo`) tutulur; klavyede yazı yazarken **sıfır `JSON.parse` ve sıfır Base64 dönüşümü** çalışır.
2. **24 Elemanlı RAM LRU Önbelleği ve Yerel `file://` URI:** İkili kasadan (`wdvault://`) çözülen görsel ve belgeler dev `data:` string'leri yerine uygulama içi güvenli önbellekte `file://` URI'si + en son kullanılan **24 eki** tutan LRU tablosu (`_attUriLruCache`) üzerinden sunulur.

---

## DARBOĞAZ 3: "Gönder"e Basıldığında Ağ ve Sunucu Ataması Beklenmesi

### Sorun Tespiti
Bilet oluştururken veya yanıtlarken yerel kasaya kayıt yapılmadan önce admin rol sorgusunun, hedef admin seçiminin (`/admin/select-target`) ve `D1`/`R2` yüklemesinin `await` edilmesi; zayıf mobil ağlarda gönder butonunun saniyelerce kilitli kalmasına ve kullanıcının tekrar basarak mükerrer istek üretmesine neden olmaktadır.

### Zorunlu Mühendislik Çözümü (`0ms Local-First & Fire-and-Forget Dispatch`)
1. **Anında Yerel Mühürleme (`0 ms` Hissi):** Kullanıcı veya admin **Gönder**'e bastığı salisede bilet/mesaj ve ekleri (`wdvault://` ikili ayrıştırmasıyla) doğrudan `Sharded Vault v2` ve RAM sıcak önbelleğine yazılır; metin kutusu ve ek tepsisi **anında** temizlenir, mesaj balonu sohbet ekranında beklemesiz görünür.
2. **Arka Planda Asenkron Şifreli İletim (`Non-Blocking`):** Hedef admin seçimi (`/admin/select-target`), `sort().join(':')` ortak anahtarıyla `AES-256-GCM` şifrelemesi, R2 `.enc` yüklemesi, atomik `D1` kaydı ve Sıfır-Veri FCM tetiklemesi arka planda tamamlanır.
- **[💰 MALİYET ETKİSİ]:** Admin rol/yetki bilgisi yerel donanım önbelleğinden (`_roleCache` / `SecureStore`) okunarak her bilet işleminde yapılan mükerrer `whitedesk_admins` SQL sorguları ve çift tıklama kaynaklı mükerrer Worker/D1 yazma maliyetleri kesilir.

---

## DARBOĞAZ 4: Ekran Açılışında Disk Şifre Çözme Beklemesi ve Liste İndeksinde Ek Yükleme

### Sorun Tespiti
Destek ekranına veya bir bilet detayına her girildiğinde asenkron disk okuması ve ağ senkronu beklenmesi açılışta gecikme oluşturmakta; ayrıca bilet listesi çizilirken açılmamış biletlerin eklerinin de belleğe alınması RAM tüketimini katlamaktadır.

### Zorunlu Mühendislik Çözümü (`0.00ms Warm RAM Cache & Lazy Attachment Hydration`)
1. **Senkron RAM Önbellek (`getWarmSnapshotSync` / `getWarmTicketMessagesSync`):** Bellekte `_ticketsIndexCache` ve `_msgsCache` sıcak tutularak ekran ve sohbet geçişlerinde **`0.00 ms`** gecikmeyle senkron ilk çizim yapılır.
2. **Tembel Ek Hidrasyonu (`Lazy Hydration`):** İkili kasadaki (`wdvault://`) ek dosyaları bilet listesinde kesinlikle çözülmez; **yalnızca kullanıcının o an içine girdiği biletin** mesaj ekleri çözülerek LRU havuzuna alınır.

---

## DARBOĞAZ 5: Tekli Seçim Kısıtı, Ham Yüksek Boyutlu Fotoğraflar ve Kör MIME Tipi

### Sorun Tespiti
Galeri ve belge seçicide tek seferde yalnızca bir dosya seçilebilmesi kullanıcı akışını yavaşlatmakta; ham kamera/galeri fotoğraflarının (8–15 MB) sıkıştırılmadan veya Base64 metin şişmesiyle gönderilmesi R2 depolama ve Worker RAM/bant genişliği maliyetini katlamaktadır.

### Zorunlu Mühendislik Çözümü (`Fast Multi-Attachment Staging & Client-Side Compression`)
1. **Paralel Çoklu Seçim ve Cihaz İçi Ön Sıkıştırma:** Galeri (`allowsMultipleSelection: true`) ve belge seçicide (`multiple: true`) çoklu seçim açılır. Seçilen fotoğraflar `Promise.all` ile paralel olarak en fazla **`1600 px`** genişliğe orantılı küçültülüp **`%80` JPEG** kalitesinde sıkıştırılır.
2. **Otomatik MIME Tespiti ve Sıcak Önbellek:** Jenerik `application/octet-stream` gelen dosyalarda uzantı ve sihirli byte başlıklarından (`%PDF`, `PNG`, `JFIF`, `PK..`) gerçek MIME tipi çözümlenir; seçilen dosyalar anında sıcak LRU havuzuna alınır.
- **[💰 MALİYET ETKİSİ]:**
  - `10 MB` ham fotoğraf cihaz içinde `~220 KB`'a düşürülerek R2 depolama ve ağ aktarım boyutu **%95+ azaltılır**.
  - Çoklu ekler tek mesaj paketinde birleştirildiği için 5 ayrı dosya için 5 ayrı `D1 INSERT` + 5 ayrı `R2 PUT (Class A)` + 5 ayrı `FCM Push` yerine **yalnızca 1 işlem** harcanır (**Class A yazma maliyetinde %80 düşüş**).

---

## DARBOĞAZ 6: Gereksiz Cloudflare D1 & R2 Tekrar Okumaları (Ana Bulut Maliyet Darboğazı)

### Sorun Tespiti
Her bilet detayına girişte, ekran odaklanmasında, periyodik yoklamalarda (`polling`) ve kendi yanıtımızı gönderdikten hemen sonra Cloudflare D1'e fazladan `/ticket/messages` ve tam tablo `/pull` sorguları atılması; ayrıca sohbet her açıldığında R2'den ek indirilmesi bulut faturasını katlamaktadır.

### Zorunlu Mühendislik Çözümü (`Zero-HTTP Attachment Open, Burn-on-ACK & Scoped O(1) Sync`)
1. **Arka Plan R2 `.enc` Spool -> `wdvault://` Sıfır-HTTP Açılış:** FCM uyandırma sinyali geldiği saniyede (uygulama kapalı/`killed state` olsa dahi) arka plan servisi R2 üzerindeki şifreli `.enc` ek dosyasını **yalnızca 1 kez** indirip çözerek yerel `wdvault://` ikili kasasına mühürler ve `POST /ack` ile D1 + R2'den anında buharlaştırır. Kullanıcı sohbeti 100 kez açsa dahi buluta **sıfır HTTP / sıfır R2 Class B isteği** atılır.
2. **Fazla Sorguların Kesilmesi ve `O(1)` Hedefli Çekim:** Kendi oluşturduğumuz bilet veya yanıt sonrasında tekrar sunucudan `getTicketMessages` / tam `loadData` çekilmez. Periyodik `polling` kesinlikle yasaktır; yalnızca FCM olayı geldiğinde `GET /pull?ticket_id=<id>` ile tüm tablo yerine **yalnızca tek biletin satırı (`O(1)`)** okunur.

---

## 💰 BULUT VE ALTYAPI MALİYETİNİ DÜŞÜREN UNSURLAR (ÖZET MALİYET ETKİ TABLOSU)

Bu mimarinin devreye alınmasıyla sunucu ve bulut faturasında sağlanan **6 doğrudan maliyet kazancı**:

| Maliyet Kalemi | Eski / Klasik Davranış | Yeni Mimari Davranışı | Doğrudan Maliyet Kazancı |
| :--- | :--- | :--- | :--- |
| **1. Cloudflare D1 Satır Okuma (`Rows Read`)** | Periyodik polling + her ekran/detay açılışında ve kendi gönderimimiz sonrasında tüm tabloyu tarama (`O(N)`) | **Sıfır Polling** + yalnızca FCM geldiğinde `GET /pull?ticket_id=<id>` ile indeksli **tek satır (`O(1)`)** okuma + kendi gönderiminden sonra sıfır geri-okuma | **%85 – %95 daha az D1 satır okuma** |
| **2. Cloudflare D1 & R2 Kalıcı Depolama (`GB-Month`)** | Biletlerin, mesajların ve büyük eklerin günlerce/kalıcı olarak bulutta beklemesi | Alıcı cihaz milisaniyeler içinde uyandırılıp veri yerel `Sharded Vault v2` kasasına alındığı an **`Burn-on-ACK`** ile buluttan silinmesi | Bulutta ortalama kalış süresi **< 2 saniye** -> **Depolama faturası ~0 $** |
| **3. Cloudflare R2 Okuma İstekleri (`Class B Ops`)** | Kullanıcı bileti her açtığında görsel/PDF için R2 URL'sine tekrar HTTP `GET` atılması | Eklerin arka planda **tek sefer** çekilip yerel `wdvault://` ikili kasasına mühürlenmesi (**Zero-HTTP Open**) | Mesaj başına **en fazla 1 R2 GET** -> **Tekrar okuma maliyeti %100 sıfır** |
| **4. Cloudflare R2 Yazma & Bant Genişliği (`Class A Ops`)** | Ham 8–15 MB fotoğraflar + çoklu dosyada her ek için ayrı mesaj/istek | Cihaz içi `1600px / %80 JPEG` küçültme + tek pakette çoklu ek gönderimi + ham binary `.enc` akışı | Dosya boyutunda **%90+**, Class A yazma sayısında **%70+ tasarruf** |
| **5. Cloudflare Worker İstek & CPU Süresi** | Sürekli arka plan yoklama istekleri, mükerrer `/sql` rol sorguları ve JSON/Base64 parse yükü | Tamamen olay güdümlü (`Zero-Data FCM` tetiklemeli) mimari, yerel rol önbelleği ve doğrudan `DB.batch` atomik yazım | **Boşta (idle) Worker isteği = 0** (Free Tier sınırları içinde yüz binlerce bilet kapasitesi) |
| **6. Üçüncü Parti Bildirim / SaaS Bağımlılığı** | Harici ücretli push/helpdesk servisleri veya ağır metin taşıyan bildirim kuyrukları | Doğrudan Worker Edge üzerinden 60 byte'lık **Sıfır-Veri FCM** + cihaz içi yerel sözlükten (`i18n`) bildirim üretimi | **0 $ harici SaaS / bildirim maliyeti** |