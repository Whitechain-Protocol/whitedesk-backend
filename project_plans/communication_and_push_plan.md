# WhiteDesk İletişim, Arama ve Bildirim Mimarisi: Durum ve Plan Raporu

Bu belge, son yapılan geliştirmeleri netleştirmek; **"Uygulama İçi Sesli Arama İzin/Handshake Süreci"** ile **"İşletim Sistemi Seviyesinde Üst Bant Push Bildirimleri"** arasındaki farkı ve yol haritasını özetlemektedir.

---

## 1. Kavramsal Ayrım: İki Ayrı Dünya

Kullanıcı ile Admin arasındaki iletişim iki farklı katmandan yürür:

| Kriter | 1. Katman: Uygulama İçi Canlı Arama (WebRTC) | 2. Katman: Üst Bant Bildirimi (OS Push Notification) |
| :--- | :--- | :--- |
| **Kapsam** | İki taraf da **uygulamadayken** yapılan uçtan uca sesli görüşme. | Uygulama **kapalıyken/arka plandayken** telefona düşen mesaj veya çağrı uyarısı. |
| **Gereken İzin** | **Mikrofon İzni** (`RECORD_AUDIO`) & Kurumsal/Kullanıcı Tercih İzni. | **Android Bildirim İzni** (`POST_NOTIFICATIONS`) & FCM Token. |
| **İletişim Kanalı** | Ephemeral Sinyalleşme (`/api/signal`) + WebRTC P2P (Stun/Turn). | Google FCM (Firebase Cloud Messaging) / Apple APNs. |
| **Ekrandaki Görünüm** | Tam ekran pastel cam efektli **`CallScreenModal`**. | Telefonun en üst bildirim çekmecesi (Status bar / Head-up banner). |

---

## 2. Az Önce Ne Yaptık? (Tamamlanan Kısım: Katman 1)

Az önce tamamen **Uygulama İçi Canlı Sesli Arama (WebRTC)** sürecini onardık ve kusursuzlaştırdık.

### Yapılanlar:
1. **Bilet Detayındaki 3 Nokta Menü:**
   * Detay ekranında render edilmediği için görünmeyen `TicketActionModal` detay görünümüne monte edildi. Artık bilet silme, imha sayacı başlatma vb. menüler anında açılıyor.
2. **Arama İsteği (Call Request Handshake):**
   * Eskiden arayan bastığında ekranda hiçbir şey olmuyor, aranan tarafta ise minik bir alt sheet diğer pencerelerin altında kayboluyordu.
   * **Düzeltildi:** Arayan bastığı an tam ekran **`CallScreenModal`** açılıyor (*"Görüşme İsteği İletiliyor..."*).
   * Aranan tarafta doğrudan zil sesi çalıyor ve tam ekran **`CallScreenModal`** açılıyor (*"Gelen Sesli Görüşme Talebi"* - Yeşil *"Yanıtla"*, Kırmızı *"Reddet"*).
3. **Otomatik Bağlantı (Auto-Connect):**
   * Aranan kişi *"Yanıtla"* dediği anda, arayana önceden çıkan *"Aramayı başlatmak ister misiniz?"* şeklindeki ikinci gereksiz popup kaldırıldı.
   * Karşı taraf kabul ettiği an arama **doğrudan WebRTC üzerinden bağlanıyor ve ses açılıyor**.
4. **Kişisel Sinyal Kanalı:**
   * Bilet listesindeki sadece ilk 3 bileti tarayan sınır kaldırıldı; doğrudan kullanıcının `blind_id` odasına hızlı sinyal fırlatıldı.

> [!NOTE]
> **Özetle:** Her iki taraf da uygulamayı açtığında veya ön plandayken birbirini araması, zil sesinin çalması, kabul/red ve sesli konuşma akışı şu an **tamamen hazır ve çalışır durumda**.

---

## 3. Henüz Yapılmayan / Sıradaki Adım: Katman 2 (Üst Bant Push Bildirimleri)

Kullanıcının veya yöneticinin **uygulaması kapalıyken** telefonun üstünden:
- *"Ahmet Bey biletinize yeni bir yanıt yazdı."*
- *"Destek Operatörü sesli arama başlattı."*
şeklinde bildirim gelmesi **ayrı bir native altyapı gerektirir**.

### Mevcut Durum:
* Kod tabanında backend'e bildirim isteği atan fonksiyonlar (`apiClient.sendHelpDeskPushNotification`) yazılıdır.
* Ancak telefon tarafında **Firebase Cloud Messaging (FCM)** veya **`expo-notifications`** kütüphanesi henüz entegre edilmemiştir.
* `google-services.json` henüz Android projesinde yoktur.
* Bu yüzden uygulama tamamen kapalıyken üst banttan bildirim henüz düşmez.

---

## 4. Şimdi Ne Yapacağız? (Adım Adım Yol Haritası)

```mermaid
flowchart LR
    A[Mevcut Durum: Canlı Arama & 3 Nokta Menüsü Tamam] --> B{Sıradaki Karar}
    B -->|Seçenek 1: Canlı Test| C[Tablette Canlı Arama ve Menüleri Test Etmek]
    B -->|Seçenek 2: Push Kurulumu| D[Üst Bant Push Bildirim Altyapısını Kurmak]
    D --> D1[expo-notifications / FCM Bağlantısı]
    D --> D2[POST_NOTIFICATIONS İzni]
    D --> D3[Kapalıyken Bildirim Testi]
```

1. **Önce Test:** İsterseniz az önce tablete kurduğumuz sürümde **3 nokta menüsünü** ve **arama isteği/kabul akışını** deneyip her şeyin yerli yerine oturduğunu görebilirsiniz.
2. **Ardından Push:** Eğer hazırsanız, **uygulama kapalıyken üst banttan bildirim düşürme** sürecine (FCM / expo-notifications entegrasyonu) sırasıyla geçebiliriz.


---

## 5. FCM Push Bilet Bildirim Metinleri (60 Dil Matrisi — Sıfır-Bilgi Uyumlu)

Aşağıdaki 3 bilet bildirimi ve başlık metni, src/locales/*.json dosyalarında 60 dilin tamamında tanımlıdır. Bilet konusu veya mesaj içeriği Google FCM sunucularına **asla** gönderilmez.

| # | Dil | Başlık (push_support_title) | Admine Yeni Bilet (push_new_ticket_title) | Kullanıcıya Yanıt (push_support_message_body) | Admine Devam Mesajı (push_user_message_body) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | am | WhiteDesk ድጋፍ | አዲስ የድጋፍ ጥያቄ | ለድጋፍ ጥያቄዎ ምላሽ ደርሷል | የተጠቃሚ ምላሽ |
| 2 | ar | دعم WhiteDesk | طلب دعم جديد | وصل رد على طلب الدعم الخاص بك | رد المستخدم |
| 3 | az | WhiteDesk Dəstək | Yeni dəstək sorğusu | Dəstək sorğunuza cavab gəldi | İstifadəçi cavabı |
| 4 | bg | WhiteDesk Поддръжка | Нова заявка за поддръжка | Получихте отговор на заявката си за поддръжка | Отговор от потребител |
| 5 | bn | WhiteDesk সহায়তা | নতুন সহায়তার অনুরোধ | আপনার সহায়তার অনুরোধে উত্তর এসেছে | ব্যবহারকারীর উত্তর |
| 6 | ca | Suport WhiteDesk | Nova sol·licitud de suport | Ha arribat una resposta a la vostra sol·licitud de suport | Resposta de l'usuari |
| 7 | cs | Podpora WhiteDesk | Nový požadavek na podporu | Na váš požadavek na podporu přišla odpověď | Odpověď uživatele |
| 8 | da | WhiteDesk Support | Ny supportanmodning | Der er kommet et svar på din supportanmodning | Brugersvar |
| 9 | de | WhiteDesk Support | Neue Supportanfrage | Ihre Supportanfrage wurde beantwortet | Benutzerantwort |
| 10 | el | Υποστήριξη WhiteDesk | Νέο αίτημα υποστήριξης | Λάβατε απάντηση στο αίτημα υποστήριξής σας | Απάντηση χρήστη |
| 11 | en | WhiteDesk Support | New support request | Your support request received a reply | User reply |
| 12 | es | Soporte WhiteDesk | Nueva solicitud de soporte | Has recibido una respuesta a tu solicitud de soporte | Respuesta del usuario |
| 13 | et | WhiteDesk Tugi | Uus tugipäring | Teie tugipäringule saabus vastus | Kasutaja vastus |
| 14 | eu | WhiteDesk Laguntza | Laguntza-eskaera berria | Zure laguntza-eskaerak erantzuna jaso du | Erabiltzailearen erantzuna |
| 15 | fa | پشتیبانی WhiteDesk | درخواست پشتیبانی جدید | پاسخی برای درخواست پشتیبانی شما ارسال شد | پاسخ کاربر |
| 16 | fi | WhiteDesk Tuki | Uusi tukipyyntö | Tukipyyntöösi on vastattu | Käyttäjän vastaus |
| 17 | fr | Support WhiteDesk | Nouvelle demande d'assistance | Votre demande d'assistance a reçu une réponse | Réponse de l'utilisateur |
| 18 | ha | Tallafin WhiteDesk | Sabuwar buƙatar tallafi | An sami amsa ga buƙatar tallafin ku | Amsar mai amfani |
| 19 | he | תמיכת WhiteDesk | בקשת תמיכה חדשה | התקבלה תשובה לבקשת התמיכה שלך | תגובת משתמש |
| 20 | hi | WhiteDesk सहायता | नया सहायता अनुरोध | आपके सहायता अनुरोध पर उत्तर आया है | उपयोगकर्ता उत्तर |
| 21 | hr | WhiteDesk Podrška | Novi zahtjev za podršku | Stigao je odgovor na vaš zahtjev za podršku | Odgovor korisnika |
| 22 | hu | WhiteDesk Támogatás | Új támogatási kérelem | Válasz érkezett a támogatási kérelmére | Felhasználói válasz |
| 23 | id | Dukungan WhiteDesk | Permintaan dukungan baru | Balasan diterima untuk permintaan dukungan Anda | Balasan pengguna |
| 24 | is | WhiteDesk Aðstoð | Ný þjónustubeiðni | Svar barst við þjónustubeiðni þinni | Svar notanda |
| 25 | it | Supporto WhiteDesk | Nuova richiesta di supporto | Hai ricevuto una risposta alla tua richiesta di supporto | Risposta dell'utente |
| 26 | ja | WhiteDesk サポート | 新しいサポートリクエスト | サポートリクエストに返信がありました | ユーザーからの返信 |
| 27 | ka | WhiteDesk მხარდაჭერა | ახალი მხარდაჭერის მოთხოვნა | თქვენს მხარდაჭერის მოთხოვნაზე პასუხი მოვიდა | მომხმარებლის პასუხი |
| 28 | kk | WhiteDesk Қолдау | Жаңа қолдау сұрауы | Қолдау сұрауыңызға жауап келді | Пайдаланушы жауабы |
| 29 | ko | WhiteDesk 지원 | 새 지원 요청 | 지원 요청에 답변이 도착했습니다 | 사용자 답변 |
| 30 | ky | WhiteDesk Колдоо | Жаңы колдоо өтүнүчү | Колдоо өтүнүчүңүзгө жооп келди | Колдонуучунун жообу |
| 31 | lt | WhiteDesk Pagalba | Nauja pagalbos užklausa | Gautas atsakymas į jūsų pagalbos užklausą | Vartotojo atsakymas |
| 32 | lv | WhiteDesk Atbalsts | Jauns atbalsta pieprasījums | Saņemta atbilde uz jūsu atbalsta pieprasījumu | Lietotāja atbilde |
| 33 | mn | WhiteDesk Дэмжлэг | Шинэ дэмжлэгийн хүсэлт | Таны дэмжлэгийн хүсэлтэд хариу ирлээ | Хэрэглэгчийн хариу |
| 34 | ms | Sokongan WhiteDesk | Permintaan sokongan baharu | Balasan diterima untuk permintaan sokongan anda | Balasan pengguna |
| 35 | my | WhiteDesk ပံ့ပိုးမှု | ပံ့ပိုးမှုတောင်းဆိုချက်အသစ် | သင့်ပံ့ပိုးမှုတောင်းဆိုချက်အတွက် ပြန်ကြားချက်ရောက်ရှိပါပြီ | အသုံးပြုသူပြန်ကြားချက် |
| 36 | nl | WhiteDesk Ondersteuning | Nieuw ondersteuningsverzoek | Er is een antwoord op uw ondersteuningsverzoek | Antwoord van gebruiker |
| 37 | no | WhiteDesk Brukerstøtte | Ny støtteforespørsel | Det har kommet svar på støtteforespørselen din | Brukersvar |
| 38 | pl | Wsparcie WhiteDesk | Nowe zgłoszenie wsparcia | Otrzymano odpowiedź na Twoje zgłoszenie wsparcia | Odpowiedź użytkownika |
| 39 | pt | Suporte WhiteDesk | Nova solicitação de suporte | Sua solicitação de suporte recebeu uma resposta | Resposta do usuário |
| 40 | ro | Suport WhiteDesk | Cerere nouă de suport | Ați primit un răspuns la cererea dvs. de suport | Răspuns utilizator |
| 41 | ru | Поддержка WhiteDesk | Новый запрос в поддержку | Получен ответ на ваш запрос в поддержку | Ответ пользователя |
| 42 | sk | Podpora WhiteDesk | Nová žiadosť o podporu | Na vašu žiadosť o podporu prišla odpoveď | Odpoveď používateľa |
| 43 | sl | Podpora WhiteDesk | Nova zahteva za podporo | Prejeli ste odgovor na vašo zahtevo za podporo | Odgovor uporabnika |
| 44 | sq | Mbështetja WhiteDesk | Kërkesë e re për mbështetje | Kërkesa juaj për mbështetje mori një përgjigje | Përgjigjja e përdoruesit |
| 45 | sr | WhiteDesk Подршка | Нови захтев за подршку | Стигао је одговор на ваш захтев за подршку | Одговор корисника |
| 46 | sv | WhiteDesk Support | Ny supportförfrågan | Du har fått svar på din supportförfrågan | Användarsvar |
| 47 | sw | Msaada wa WhiteDesk | Ombi jipya la msaada | Jibu limewasili kwa ombi lako la msaada | Jibu la mtumiaji |
| 48 | ta | WhiteDesk ஆதரவு | புதிய ஆதரவு கோரிக்கை | உங்கள் ஆதரவு கோரிக்கைக்கு பதில் வந்துள்ளது | பயனர் பதில் |
| 49 | th | ฝ่ายสนับสนุน WhiteDesk | คำขอความช่วยเหลือใหม่ | มีการตอบกลับคำขอความช่วยเหลือของคุณแล้ว | การตอบกลับจากผู้ใช้ |
| 50 | tl | Suporta ng WhiteDesk | Bagong kahilingan sa suporta | May dumating na tugon sa iyong kahilingan sa suporta | Tugon ng user |
| 51 | tr | WhiteDesk Destek | Yeni destek talebi | Destek talebinize yanıt geldi | Kullanıcı yanıtı |
| 52 | uk | Підтримка WhiteDesk | Новий запит на підтримку | На ваш запит на підтримку надійшла відповідь | Відповідь користувача |
| 53 | ur | WhiteDesk سپورٹ | نئی سپورٹ درخواست | آپ کی سپورٹ درخواست کا جواب آ گیا ہے | صارف کا جواب |
| 54 | uz | WhiteDesk Qo'llab-quvvatlash | Yangi qo'llab-quvvatlash so'rovi | Qo'llab-quvvatlash so'rovingizga javob keldi | Foydalanuvchi javobi |
| 55 | vi | Hỗ trợ WhiteDesk | Yêu cầu hỗ trợ mới | Yêu cầu hỗ trợ của bạn đã có phản hồi | Phản hồi từ người dùng |
| 56 | zh-CN | WhiteDesk 支持 | 新的支持请求 | 您的支持请求已收到回复 | 用户回复 |
| 57 | zh-HK | WhiteDesk 支援 | 新的支援請求 | 您的支援請求已收到回覆 | 用戶回覆 |
| 58 | zh-SG | WhiteDesk 支持 | 新的支持请求 | 您的支持请求已收到回复 | 用户回复 |
| 59 | zh-TW | WhiteDesk 支援 | 新的支援請求 | 您的支援請求已收到回覆 | 使用者回覆 |
| 60 | zh | WhiteDesk 支持 | 新的支持请求 | 您的支持请求已收到回复 | 用户回复 |
