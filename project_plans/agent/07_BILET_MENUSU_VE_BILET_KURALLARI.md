# 07 — Bilet Menüsü, Yetki ve Bilet Kuralları

Tarih: 2026-12-11 · Geçerli kural belgesi budur; eski belgelerle çeliştiği yerde bu belge esastır.
Kod: `src/services/helpdesk/ticketActionRules.ts`, `ticketLifecycleSync.ts` · Test: `npm run test:routing` (R14–R22, S, P, K)

**Roller:** Kurucu ("owner", yalnızca TheWhite'ta) · Küresel Yönetici · Yönetici · Kullanıcı.

## 1. Yetki kim tarafından, nereden verilir

| Verilen yetki | wdrun | Provizyon Konsolu | Bilet menüsü |
|---|---|---|---|
| Kurucu | Evet | Hayır | Hayır |
| Küresel Yönetici | Evet | Yalnızca Kurucu | Atama kuralı tablo 2'de |
| Yönetici | Evet | Kurucu, Küresel Yönetici | Kurucu, Küresel Yönetici |
| Kullanıcı | Evet | Kurucu, Küresel Yönetici | — |

- **Yönetici hiç kimseye yetki veremez ve kod üretemez.** Sunucu da reddeder.
- Provizyon Konsolu'nu yalnızca Kurucu ve Küresel Yönetici görür.
- Küresel Yönetici yalnızca kendi kuruluşu için yetki verir.
- Kurucunun müşteri kuruluşundaki tek yetkisi kod ve lisans vermektir.

Kod süreleri: Kurucu 24 saat, Küresel Yönetici 24 saat, Yönetici 12 gün, Kullanıcı 7 gün.

## 2. Bilet kartı 3 nokta menüsü

"Atanan" = bilet o yöneticiye atanmış. "Üst rol" = bakan kişinin rolü, bilet sahibinin rolünden yüksek.

| Adım | Kullanıcı (bilet sahibi) | Yönetici | Küresel Yönetici | Kurucu |
|---|---|---|---|---|
| Sistem tanılaması incele / ekle / sil | Evet | Atanan | Atanan | Atanan |
| Hizmeti değerlendir (ayara göre, bölüm 7) | Evet | — | — | — |
| **Çözüldü olarak işaretle** (bilet açıkken) | — | Atanan | Atanan | Atanan |
| **Değişmezlik makbuzu** (kapanmış bilette) | Evet | Atanan | Atanan | Atanan |
| Bileti devral | — | Atanan değilse | Atanan değilse | Atanan değilse |
| Birim değiştir | — | Evet | Evet | Evet |
| Bileti devret / devri iptal et | — | Atanan | Atanan | Atanan |
| **Silme sürecini başlat / durdur** | Evet | — | — | — |
| **Bileti sil** (yalnızca kendi kopyası) | — | — | Evet | Evet |
| **Yönetici yetkisi ver** (sahibi kullanıcıysa) | — | — | Evet | Evet |
| **Yöneticilik yetkisini iptal et** (sahibi yöneticiyse) | — | — | Üst rol | Üst rol |
| Küresel yönetici ata | — | — | Atanan, sahibi yöneticiyse | Atanan |
| Kullanıcıyı engelle | — | Atanan, üst rol | Atanan, üst rol | Atanan, üst rol |
| **Kullanıcıyı sil** (sahibi kullanıcıysa) | — | — | Evet | Evet |

Ek kurallar:
- Kimse kendisi için yetki, engelleme veya silme adımı görmez.
- TheWhite'a açılan destek biletinin (`root_support`) sahibi başka kuruluştandır. Bu biletlerde yetki verme, yetki alma ve kullanıcı silme çıkmaz.
- Sahibi yönetici olan bilette önce yetki alınır; "Kullanıcıyı sil" ondan sonra görünür.

## 3. Silme süreci

**Hiçbir bilet kendiliğinden silinmez.** Süreç yalnızca bilet kartının 3 nokta menüsündeki "Silme Sürecini Başlat" ile başlar; kapanma, çözüm onayı, değerlendirme ve kuruluş ayarı silmeyi başlatmaz, silme penceresi de kendiliğinden açılmaz. (Test: R22)

1. Süreci yalnızca **bilet sahibi** başlatır ve durdurur. Varsayılan süre 72 saattir; kuruluş ayarından 24 saat, 72 saat veya 7 gün seçilir.
2. Bilet kapanır, sahibinin cihazında geri sayım başlar. Süre bitince bilet, liste ilk açıldığında **yalnızca o cihazdan** silinir.
3. Yönetici tarafına haber gider: bilet kartında ve bilet başlığında **yeşil yaprak** çıkar. Kullanıcı süreci durdurursa yaprak kalkar.
4. Yönetici, Küresel Yönetici ve Kurucu, kullanıcının bileti için silme süreci başlatamaz.
5. **Yönetici bilet silemez.** İşten ayrılırsa kayıt kaybolmasın diye kopyaları cihazında kalır; Küresel Yönetici bunları veri hasadıyla toplar (3.1). "Bileti sil" yalnızca Küresel Yönetici ve Kurucudadır.
6. "Bileti sil" yalnızca silen kişinin cihazındaki kopyayı siler; kullanıcının ve diğer yöneticilerin kopyası kalır.

### 3.1 Veri hasadı

Amaç: yönetici ayrılsa da kayıtlar Küresel Yöneticide kalır. (Testler: H01–H10)

1. Hasadı yalnızca kuruluşun kendi Küresel Yöneticisi başlatır (TheWhite içinde Kurucu). Emir onun anahtarıyla imzalanır; telefon imzayı doğrulamadan veri vermez.
2. Sunucu seçilen yönetici ve kullanıcı telefonlarına sessiz sinyal gönderir. Sinyali kaçıran telefon günde bir kez sunucuya sorar.
3. Telefon o kuruluşa ait bilet, mesaj ve ekleri yalnızca hasadı başlatan kişinin açabileceği şekilde şifreler ve R2'ye (`harvest/...`) yükler. Telefondaki kayıtlar silinmez. Bağlantı koparsa kaldığı yerden sürer.
4. Küresel Yöneticinin telefonu paketi R2'den indirir, çözer ve o hasat için açılan **yeni SQLite veritabanına** yazar. Aynı bilet birden çok telefondan gelirse bir kez tutulur, en güncel durumu kalır.
5. Paket veritabanına yazıldıktan sonra R2'den silinir. Bozuk paket onaylanmaz, telefondan yeniden istenir.
6. Emir 28 gün geçerlidir. Kapalı telefon bu süre içinde açılınca teslim eder; ekran teslim eden ve beklenen cihazları gösterir.
7. Uygulamadan bir yöneticinin yetkisi kaldırılırken önce **son hasat** istenir. Telefon yetkisini kaybettikten sonra da teslim eder.
8. Veritabanı uygulamanın özel alanında şifreli durur. "Veritabanını Paylaş" şifresiz bir SQLite kopyası üretir ve bunu önceden söyler.

**Sınırlar:** Yönetici hasattan önce uygulamayı kaldırırsa o telefondaki kayıt alınamaz; bu yüzden hasat düzenli yapılmalıdır. wdrun'dan yapılan yetki kaldırma son hasadı başlatmaz, çünkü emri Küresel Yöneticinin telefonu imzalar. Eski sürümün `Download/WhiteDesk_Harvest` klasörüne yazdığı şifresiz dosyalar elle silinmelidir.

Kapatma ve silme süreci bildirimi yalnızca bilet sahibinden veya biletin kuruluşundaki bir yöneticiden kabul edilir.

## 4. Kullanıcıyı sil

- Yalnızca kendi kurumunun Küresel Yöneticisi siler (TheWhite içinde Kurucu da). wdrun her kurumda siler. Yönetici silemez; sunucu da reddeder.
- Yönetici yetkisi olan kişi silinmez, önce yetkisi alınır.
- Sunucu kaydı `removed` yapar, kullanıcıyı bekleyen mesajları siler ve telefonun kendini yeniden kaydetmesini reddeder. Dönüş yalnızca yeni kod veya onayla olur.
- Kullanıcının telefonuna sessiz bildirim gider. Telefon sunucuya sorar, sonra o kurumun bilgilerini ve biletlerini siler. Uygulama kapalıysa bunu ilk açılışta yapar.
- Yöneticilerdeki bilet kopyaları kalır.
- TheWhite'a açılan destek biletinin sahibi bu menüden engellenemez, silinemez.

## 5. Yönlendirme

- Kullanıcının bileti, kendi kuruluşunda uygun olan **en düşük sayaçlı** yöneticiye gider. Pasif, ertelemede veya anahtarı kayıtsız olan atlanır.
- Uygun yönetici yoksa küresel yöneticiye, o da yoksa kuruluşun havuzuna düşer.
- Yöneticinin açtığı bilet kendi küresel yöneticisine gider. Kimse kendi biletine atanmaz.
- Küresel Yöneticinin talebi TheWhite'ın en düşük sayaçlı yöneticisine gider.
- Tartışma, kuruluşun diğer tüm yöneticilerine gider. Kullanıcı tartışma açamaz ve göremez.
- Sayaç ömür boyu toplamdır; bilet kapanınca **azalmaz**.
- Havuzda bekleyen biletler de yeni biletler gibi **tek tek, en düşük sayaca göre** paylaştırılır; uygulamayı ilk açan hepsini almaz. (Testler: P01–P05)
  - Moladaki yönetici bir saat içinde dönecekse payı onu bekler, daha uzun yoksa bilet burada olanlara gider.
  - Aynı biletin sonraki mesajları aynı yöneticiye gider. Bilet açıldıktan sonra eklenen yönetici o bileti açamaz, bu yüzden ona verilmez.
  - SLA açıksa ve seçilen yönetici bileti hiç almadıysa sunucu bileti sıradakine verir.
- **Yeni gelen veya moladan dönen yönetici bir bilet alır, sonra ekiple sırayla devam eder.** Sayacı, ekibin en düşük sayacına getirilir; açığı kapatmak için biletler ona yığılmaz.
- Havuzdaki bileti alan veya devralan yönetici bilet sahibine bildirilir.
- Bilet kapatınca havuzdan ayrıca bilet verilmez; paylaştırma yukarıdaki kuralla olur.

## 6. Mesaj türleri

| Tür | Kim görür |
|---|---|
| Normal yanıt | Bilet sahibi ve atanan yönetici |
| Dahili not | Yalnızca yönetici tarafı; müşteriye mesaj ve bildirim gitmez |
| Fısıltı (`@rumuz`) | Yalnızca adı geçen yönetici |

## 7. Bilet yaşam döngüsü

Açık → yanıtlandı → kapandı → değerlendirme → (kullanıcı başlatırsa) silme geri sayımı. (Testler: K01–K06)

- **Atanan yönetici "Çözüldü Olarak İşaretle" der.** Çözüm onayı zorunluysa bilet açık kalır ve kullanıcıya hemen "çözüldü mü" sorulur. Zorunlu değilse bilet o anda kapanır.
- Kullanıcı yanıt yazarsa çözüldü işareti iki tarafta da kalkar.
- Yönetici işaretlemezse soru, otomatik kapanma süresinin yarısında çıkar (onay zorunluysa).
- Kullanıcı süre içinde tepki vermezse bilet kapanır. Süreyi kuruluş belirler (1–720 saat, varsayılan 48); çözüldü işaretinden, yoksa yöneticinin son yanıtından sayılır.
- **Son mesajı kullanıcı yazdıysa bilet kendiliğinden kapanmaz.**
- Bileti önce kullanıcının telefonu kapatır; bir saat içinde kapatmazsa atanan yöneticinin telefonu kapatır.
- Değerlendirme penceresi bir kez kendiliğinden açılır, sonra yalnızca menüden açılır. Anında izin kapalıysa kapanıştan 2 saat sonra çıkar. Değerlendirme kapalıysa hiç çıkmaz.
- Kullanıcı yalnızca kendi kuruluşunun yöneticisini puanlayabilir; sunucu diğerlerini reddeder.
- Düzenlenen mesaj metni karşı tarafta da değişir (önceden yalnızca yazanın telefonunda değişiyordu).

## 8. Üst 3 nokta menüsü

| Adım | Kullanıcı | Yönetici | Küresel Yönetici | Kurucu |
|---|---|---|---|---|
| Profil (ad, ünvan, kuruluş, birim, kimlik, kurtarma kelimeleri) | Evet | Evet | Evet | Evet |
| Çalışma durumu (Aktif/Pasif; artık Profil'in içinde, ayrı menü satırı yok) | — | Evet | Evet | Evet |
| Lisans | — | — | Evet | Evet |
| **Provizyon Konsolu** | — | **—** (önceden görünüyordu) | Evet | Evet |
| Kuruluş ayarları, gelişmiş özellikler, SDK | — | Evet | Evet | Evet |
| Federal veri hasadı, FDH sorgulama, yönetici değerlendirmeleri | — | — | Evet | Evet |
| Gelişmiş tercihler | Evet | — | — | — |
| Gizlilik ve güvenlik, kullanım kılavuzu | Evet | Evet | Evet | Evet |
| Yönetici kılavuzu | — | Evet | Evet | Evet |

## 9. Eski belgelerle çelişkiler

| Belge | Eski ifade | Geçerli kural |
|---|---|---|
| `ticket_hierarchy_and_roles.md` | Kurucu her kuruluşa girebilir | Giremez; yalnızca kod ve lisans verir |
| `ticket_hierarchy_and_roles.md` | Üst makam talebi tüm küresel yöneticilere dağıtılır | Tek küresel yöneticiye atanır |
| `ticket_processes_and_texts_plan.md` | Yönetici silme sürecini başlatabilir | Başlatamaz; "Bileti sil" yalnızca Küresel Yönetici ve Kurucudadır, kendi kopyasını siler |
| `General/profile_modal_and_menu_plan.md` | Lisans menüden kaldırıldı | Küresel Yönetici ve Kurucuda var |

## 10. Gelişmiş Özellikler (üst 3 nokta menüsü)

Ekranı her yönetici açabilir, ancak ayarları sunucu yalnızca **Küresel Yönetici ve Kurucudan** kabul eder. "Kullanıcı kontrolü" açıksa kullanıcı o özelliği kendi Gelişmiş Tercihler ekranından kapatabilir; kapalıysa yöneticinin seçimi geçerlidir.

"Durum" bilgisayardaki koda göredir; **hiçbiri henüz canlıda değil ve telefonda denenmedi.** Kaydet düğmesi artık sonucu doğru gösterir: kaydedildi, yetki yok veya tamamlanamadı.

### 10.1 Bilet güvenliği ve yaşam döngüsü

| Özellik | Ekrandaki kural | Durum |
|---|---|---|
| **SLA (yanıt süresi)** | 15 dk – 24 sa. Atanan yönetici sürede ilk yanıtı vermezse bilet sıradaki yöneticiye geçer; uygun kimse yoksa yerinde kalır | **Çalışıyor**, 10.3 |
| **Değişmezlik ispatı** | Kapanan her bilet için iki tarafın imzaladığı özet üretir | **Çalışıyor**, 10.4 |
| **Kapanınca makbuzu otomatik indir** | Varsayılan açık; kullanıcı kapatabilir | **Çalışıyor**. Bileti kapatan kişide açılır; kendiliğinden kapanan bilette menüden indirilir |
| Kriptografik veri imhası | Kullanıcının başlattığı silmenin süresini belirler: 24 saat, 72 saat, 7 gün | **Çalışıyor (canlıda değil).** Aç/kapat anahtarı yalnızca süre seçimini gösterir; kapalıyken de kullanıcı süreci başlatabilir |
| Kullanıcı çözüm onayı zorunlu | Kullanıcı onaylayana kadar bilet kapanmaz (süre dolması hariç) | **Çalışıyor** |
| Yanıt yoksa otomatik kapanma (saat) | Süreyi kuruluş belirler | **Çalışıyor** |
| Yönetici değerlendirme | 1–5 yıldız ve yorum; kapatılabilir | **Çalışıyor** |
| Anında değerlendirme izni | Kapalıysa 2 saat beklenir | **Çalışıyor** |
| Veri maskeleme | Kart, kimlik, IBAN ve gizli anahtar cihazdan çıkmadan maskelenir. Varsayılan açık | **Çalışıyor**: bilet, yanıt, devir notu ve değerlendirme yorumu. Kapatılınca ekranda da maskelenmez. Sipariş ve kargo numaraları artık maskelenmez. **Görsel ve belgelerin içi maskelenmez** |

### 10.2 İletişim kanalları (Live lisansı veya deneme süresi gerekir)

| Özellik | Kural | Durum |
|---|---|---|
| Bilet içi sesli görüşme | "Kullanıcı başlatabilir" açıksa kullanıcı da arar | Çalışıyor |
| Bilet içi bas-konuş | Aynı kural | Çalışıyor; konuşma 15 saniyede kendiliğinden kesilir, yeniden basılabilir |
| Telsiz yayını | Yalnızca seçilen birimlerin üyeleri yayın başlatabilir; hiç birim seçilmezse herkes. Yöneticiler her zaman | **Çalışıyor** |
| Uzak masaüstü | Yalnızca yönetici başlatır, kullanıcı onaylar; kapalı bilette çıkmaz | Çalışıyor |

Masaüstü uygulamasında sesli görüşme, bas-konuş ve telsiz yoktur.

### 10.3 SLA nasıl işler (Testler: S01–S08)

1. Süre, bilet yöneticiye atanınca başlar ve sunucuda tutulur. Yeni yönetici tam süre alır.
2. Süre dolunca sunucu önce bilet sahibinin, 10 dakika sonra geciken yöneticinin telefonunu sessizce uyandırır. Bileti bu telefon, görüşme ve ekleriyle yeni yönetici için şifreler; sunucu içeriği göremez.
3. İki telefon aynı anda denerse yalnızca biri başarır. En fazla 3 devir olur ve bilet geciken yöneticiye geri dönmez.
4. Dahili not ve fısıltı yanıt sayılmaz.
5. SLA kapalıysa hiçbir bilet taşınmaz.

**Sınır:** iki telefon da kapalıysa devir, biri açılana kadar bekler.

### 10.4 Değişmezlik makbuzu nasıl işler (Testler: K04–K06)

1. Bileti kapatan telefon, müşterinin gördüğü bütün metin mesajlarının özetini çıkarır ve kendi anahtarıyla imzalar. Dahili not ve fısıltı özete girmez.
2. Karşı telefon özeti **kendi mesajlarından** yeniden hesaplar. Aynıysa o da imzalar, farklıysa "aynı değil" bilgisini gönderir.
3. Menüdeki "Değişmezlik Makbuzu" durumu gösterir (iki imza tamam, imza bekleniyor, görüşmeler farklı) ve dosyayı indirir.
4. Bilet yeniden açılırsa makbuz silinir, yeni kapanışta yenisi üretilir.

**Sınırlar:** ek dosyaların içeriği özete girmez. Otomatik inen dosyada karşı imza henüz olmayabilir; iki imzalı dosya daha sonra menüden indirilir. Atanmış yöneticisi olmayan bilette ikinci imza olmaz.

## 11. inWhite yedeğindeki eski kurallar (1 Aralık 2026 yedeği, yalnızca okundu)

Yedekte değişmezlik makbuzu, dakika bazlı SLA ve yönetici değerlendirme **yok**; bunların çalışan eski sürümü bulunamadı. Bulunan kurallar:

| Eski kural | Bugünkü kod |
|---|---|
| **%20 avans:** yeni gelen veya moladan dönen yönetici, ekibin en düşük sayacının **%80'inden** başlar (en düşük 100 ise 80) | Uygulanmadı: bu kuralla yeni yönetici arka arkaya 20 bilet alır. Yerine bölüm 5'teki kural geldi: bir bilet, sonra sırayla |
| Aynı kural yeni eklenen yönetici için de geçerlidir | Aynı, yeni kuralla |
| Mola süresince bilet atanmaz, süre bitince kendiliğinden aktif olur | Aynı |
| Kurucu genel bilet dağıtımına hiç katılmaz | Kurucu molada başlar; mola penceresinden kendini aktif yaparsa dağıtıma katılır |
| Bilet kapanınca, veri imhası açıksa kullanıcıya 72 saatlik silme teklifi çıkar | **Kaldırıldı.** Silme yalnızca 3 nokta menüsünden başlar |
| Her kuruluşta tek küresel yönetici vardır; yenisi atanınca eskisi düşer | Aynı |
| Tartışmada sonradan gelen yöneticiye son 10 mesajlık geçmiş gider | Aynı |
| Küresel yönetici talebi Kurucunun, yönetici talebi Küresel Yöneticinin onayına düşer | Yerini tek kullanımlık kodlar aldı |
| Yönetici, bilete uzun basıp kullanıcıyı yönetici yapabilir | **Kaldırıldı.** Yalnızca Kurucu ve Küresel Yönetici |
| Biletler 0–6, 6–9 ve 9–12. günlerde kademe atlar, 12. günde silinir | Yok; yerini SLA aldı |

## 12. Karar bekleyenler

1. ~~Değerlendirilen biletlerde 7 günlük silme sayacı~~ Karar: sayaç kaldırıldı, bilet kendiliğinden silinmez.
2. ~~Sayaç, bilet kapanınca azalsın mı?~~ Karar: azalmaz.
3. ~~"Kiracı" sözcüğü~~ Karar: "Kuruluş". Uygulamada ve wdrun'da değiştirildi.
4. ~~wdrun'da sormadan ilk müşteri kuruluşuna kod üretilmesi~~ Düzeltildi: bütün kodlarda kuruluş seçimi zorunlu.
5. ~~Bölüm 10'daki çalışmayan ayarlar~~ Düzeltildi, yayın onayı bekliyor.
6. ~~Veri imhası açıkken kendiliğinden silme~~ Karar: bölüm 3 geçerli, önce kullanıcı başlatır.
7. ~~Moladan dönen yönetici %80'den mi başlasın~~ Bir bilet alır, sonra sırayla (bölüm 5).
9. ~~Yönetici Kılavuzu'nun 5 ve 7. kartları~~ 60 dilde yenilendi.
8. ~~Kurucu dağıtıma katılsın mı?~~ Karar: kendini aktif yaparsa katılır.
