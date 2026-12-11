# 08 — Telefon test listesi (rol, kullanıcı silme, arama, maliyet, dağıtım, gelişmiş özellikler)

Tarih: 2026-12-11. Kod bilgisayarda hazır; sunucuya yüklenmedi, uygulama derlenip telefona kurulmadı.

## Hazırlık

1. Önce sunucu yüklenir, sonra yeni uygulama telefonlara kurulur. Tersi olursa aramalar eskisi gibi çalışır ama sessiz bildirim gelmez.
2. Gerekenler: iki telefon (A = Küresel Yönetici, B = kullanıcı), mümkünse üçüncü telefon (C = yönetici), wdrun.
3. Müşteri kurumundaki Küresel Yönetici uygulamayı en az bir kez açmış olmalı (sunucuda açık anahtarı yok).
4. Testi deneme kurumunda yapın; silinen kullanıcının telefonundaki biletler geri gelmez.

## A. Kullanıcı silme

| # | Yapılacak | Beklenen |
|---|---|---|
| A1 | B bir bilet açar, A cevaplar. A bilette 3 nokta → Kullanıcıyı Sil | Onay penceresinde yeni metin çıkar |
| A2 | B'nin uygulaması açıkken silin | B'de ses ve bildirim olmadan liste boşalır, kurum adı kalkar |
| A3 | A'nın bilet listesine bakın | Bilet A'da durur |
| A4 | B yeni bilet açmayı dener | Kuruma bilet gitmez, B kendi kendine geri giremez |
| A5 | A yeni kullanıcı kodu üretir, B kodu girer | B yeniden üye olur, bilet açabilir |
| A6 | B'nin uygulamasını tamamen kapatın, B'yi silin, 1 dakika sonra B'de uygulamayı açın | Eski biletler kısa süre görünüp silinebilir; sonunda boş olmalı |
| A7 | B uçak modundayken silin, sonra bağlantıyı açın | Bağlantı gelince aynı temizlik olur |
| A8 | Silmeyi wdrun'dan yapın | Aynı sonuç |
| A9 | Yönetici (C) aynı menüyü açar | "Kullanıcıyı Sil" görünmez |

## B. Yetki verme ve alma

| # | Yapılacak | Beklenen |
|---|---|---|
| B1 | A, B'nin biletinde 3 nokta → yönetici yap | B'de yetki bildirimi penceresi çıkar, yönetici ekranı gelir |
| B2 | A, B'nin yetkisini alır | B'de yetki alındı penceresi çıkar, kullanıcı ekranına döner |
| B3 | B2'yi B'nin uygulaması kapalıyken yapın | Uygulama açılınca birkaç saniye içinde yetki düşer |
| B4 | wdrun'dan yönetici silin | Telefonda yetki düşer |
| B5 | Uçak modunda yönetici uygulamasını açın | Rol telefondan okunur, ekran beklemeden açılır |
| B6 | Bir yöneticinin biletinde 3 nokta | "Yetkiyi al" görünür, "Kullanıcıyı Sil" görünmez |

## C. Arama ve telsiz (en dikkatli bakılacak bölüm)

| # | Yapılacak | Beklenen |
|---|---|---|
| C1 | A, B'yi arar, B açar | Ses iki yönde gelir |
| C2 | B çalarken A vazgeçer | B'de zil hemen susar |
| C3 | B reddeder | A'da arama hemen biter |
| C4 | Görüşmede A kapatır, sonra aynısını B ile deneyin | Karşı taraf yaklaşık 1 saniyede kapanır |
| C5 | 5 dakika konuşun | Ses kopmaz |
| C6 | Görüşmede Wi-Fi'dan mobil veriye geçin, sonra kapatın | Karşı taraf en geç 10 saniyede kapanır |
| C7 | Telsiz odasına iki kişi girin, sırayla konuşun | Konuşan kişi ve girdi/çıktı yazıları görünür |
| C8 | Telsiz ekranında uçak modunu açıp düğmeye basın, sonra kapatın | Düğme griye döner, bağlantı gelince yaklaşık 10 saniyede düzelir |
| C9 | Uygulama kapalıyken arayın | Arama bildirimi eskisi gibi çıkar |

## D. Lisans ve sayılar

| # | Yapılacak | Beklenen |
|---|---|---|
| D1 | Lisans ekranını ve yönetim konsolunu açın | Yönetici ve kullanıcı sayısı doğru, silinenler sayılmaz |
| D2 | Kurum adını değiştirin | Yeni ad hemen görünür |

## E. Önceki değişiklikler (yine canlıda değil)

| # | Yapılacak | Beklenen |
|---|---|---|
| E1 | Yönetici bilette 3 noktayı açar | "Silme Sürecini Başlat" ve "Bileti Sil" yoktur |
| E2 | Kullanıcı silme sürecini başlatır, yönetici listeyi yeniler | Yöneticide bilet kartında ve başlıkta yeşil yaprak çıkar; kullanıcı durdurunca kalkar |
| E3 | Yönetici üst 3 nokta menüsüne bakar | Provizyon Konsolu görünmez; Küresel Yönetici ve Kurucuda görünür |
| E4 | Küresel Yönetici destek bileti açar | Yalnızca TheWhite'a gider |
| E5 | Kullanıcı "Evet, çözüldü" der | Bilet kapanır, silme penceresi açılmaz |
| E6 | Kullanıcı bileti değerlendirir, 3 noktayı açar | Silme sayacı yoktur, "Silme Sürecini Başlat" görünür |
| E7 | Küresel Yönetici "Bileti Sil" der | Bilet yalnızca onun telefonundan silinir, kullanıcıda ve atanan yöneticide kalır |

## F. Veri hasadı (bir Küresel Yönetici, en az iki yönetici telefonu)

| # | Yapılacak | Beklenen |
|---|---|---|
| F1 | Bir yönetici telefonunda uygulama açık, diğerinde kapalıyken hasadı başlatın | Yönetici telefonlarında ses ve bildirim çıkmaz; ekranda teslim eden sayısı artar |
| F2 | Uygulaması kapalı olan telefon 5 dakikada teslim etmezse o telefonda uygulamayı açın | Açılınca teslim eder |
| F3 | Bir telefonu uçak moduna alıp hasat başlatın, sonra uçak modunu kapatın | Önce bekliyor görünür, sonra teslim eder |
| F4 | Hasat bitince "FDH Sorgulama"yı açın | Bütün telefonlardaki biletler birer kez görünür, ek dosyalar açılır |
| F5 | "Veritabanını Paylaş" ile dosyayı bilgisayara alın, bir SQLite programında açın | Tablolar ve metinler okunur |
| F6 | Bir yöneticinin yetkisini uygulamadan kaldırın | FDH Sorgulama'da o kişinin adıyla ayrı bir hasat çıkar |
| F7 | Çok ekli (100 MB üzeri) bir telefondan hasat alın | Uygulama takılmaz, hasat tamamlanır |

## G. Bilet dağıtımı ve SLA (bir kullanıcı, iki yönetici)

| # | Yapılacak | Beklenen |
|---|---|---|
| G1 | Kullanıcı art arda 4 bilet açar | Yöneticilere 2–2 dağılır |
| G2 | İki yönetici de Profil'den "Pasif" olsun, kullanıcı 4 bilet açsın. Sonra ikisi de "Aktif"e dönsün | Biletler ikisine paylaşılır; uygulamayı ilk açan hepsini almaz |
| G3 | SLA'yı 15 dakikaya alın, ekli bir bilet açın, yönetici yanıtlamasın. Bütün uygulamaları kapatın | Yaklaşık 15–25 dakikada bilet, ekiyle birlikte diğer yöneticiye geçer |
| G4 | G3'te geciken yöneticinin uygulamasını açın | Biletin başkasına geçtiği görünür |
| G5 | SLA'yı kapatıp G3'ü tekrarlayın | Bilet yerinde kalır |

## H. Gelişmiş özellikler

| # | Yapılacak | Beklenen |
|---|---|---|
| H1 | Yönetici (Küresel değil) bir ayarı değiştirip Kaydet der | Kırmızı uyarı: yalnızca Küresel Yönetici değiştirebilir |
| H2 | Atanan yönetici bilette 3 nokta → "Çözüldü Olarak İşaretle" | Kullanıcıya bildirim gider, bileti açınca "çözüldü mü" sorusu çıkar |
| H3 | Çözüm onayını kapatıp H2'yi tekrarlayın | Bilet hemen kapanır |
| H4 | Otomatik kapanmayı 1 saat yapın, yönetici yanıtlasın, kullanıcı bir şey yapmasın | Bir saat sonra kullanıcı uygulamayı açınca bilet kapanır |
| H5 | H4'te kullanıcı son mesajı yazsın | Bilet kapanmaz |
| H6 | Değerlendirmeyi kapatıp bilet kapatın | Puan penceresi ve menü adımı çıkmaz |
| H7 | Kapanan bilette iki telefonda 3 nokta → "Değişmezlik Makbuzu" | İki tarafın da imzaladığı yazar, dosya iner |
| H8 | Yönetici son mesajını düzenlesin | Kullanıcıda da değişir |
| H9 | Maskelemeyi kapatıp geçerli bir kart numarası içeren mesaj gönderin | Numara açık görünür; ayar açıkken maskelenir |
| H10 | Telsizde bir birim seçin, başka birimin kullanıcısıyla bakın | Yayın çubuğu çıkmaz |
| H11 | Bilet içi bas-konuşta düğmeyi 20 saniye basılı tutun | 15. saniyede ses kesilir |

## I. Teslimat ve yanıtlar

| # | Yapılacak | Beklenen |
|---|---|---|
| I1 | Küresel Yönetici TheWhite'a bilet açsın, TheWhite yanıtlasın, Küresel Yönetici tekrar yazsın | İki taraf da bütün mesajları görür |
| I2 | Yönetici bilet açsın, Küresel Yönetici yanıtlasın, yönetici tekrar yazsın | Aynı; bilet "Açık"a döner |
| I3 | Uçak modunda bilet açın, sonra bağlantıyı açın | Mesajın altında bekliyor yazar, birkaç dakikada kendiliğinden gider |
| I4 | Dosyalı bir bileti elle başka yöneticiye devredin | Dosyalar yeni yöneticide açılır |
| I5 | 30 MB'lık bir dosya gönderin (lisans sınırı uygunsa) | Alıcıda açılır |
| I6 | wdrun'da test kuruluşu oluşturun, kullanıcı kodu üretip Deploy deyin, panelden bilet açın | Bilet test kuruluşunun yöneticisinin telefonuna düşer |

## J. Profil (3 nokta → Profil)

| # | Yapılacak | Beklenen |
|---|---|---|
| J1 | Kullanıcı, yönetici ve Küresel Yönetici Profil'i açsın | Sıra: QR, altında kimlik, ad, kurtarma kelimeleri, Aktif/Pasif, en altta ünvan-kuruluş-birim. Aktif/Pasif kullanıcıda görünmez |
| J2 | Adı değiştirin, sonra eski haline getirin | "Kaydet" değişince çıkar, eski haline dönünce kaybolur |
| J3 | Ad isteğe bağlıyken adı silip Kaydet deyin, uygulamayı kapatıp açın | Ad boş kalır |
| J4 | Yönetici "Pasif → İzinde → Özel" seçip 1 gün yazsın, pencereyi kapatıp yeniden açsın | Neden ve bitiş zamanı durur; bu sürede bilet düşmez |
| J5 | 15 dakikalık mola seçin, nedeni değiştirin | Bitiş zamanı değişmez; süre dolunca kendiliğinden Aktif olur |
| J6 | "Kurtarma kelimeleri"ne basın | Her seferinde parmak izi veya yüz sorulur; tanımlı değilse telefonun PIN'i istenir |
| J7 | Ekran kilidi olmayan telefonda aynı satıra basın | Kelimeler açılmaz, ekran kilidi tanımlama uyarısı çıkar |
| J8 | Kelimeler açıkken ekran görüntüsü alın, sonra uygulamayı arka plana atın | Görüntü alınamaz; pencere kapanır |
| J9 | Kelimeleri yazıp doğrulayın, önce bir kelimeyi yanlış girin | Yanlışta uyarı çıkar, doğruda "Yedeklendi" yazar |
| J10 | Yedeklemeden Oturumu Kapat'a basın (onaylamadan vazgeçin) | Kurtarma kelimeleri uyarısı çıkar |
| J11 | Pasif bir yöneticinin 12 kelimesini yazın, oturumu kapatın, kelimelerle yeniden girin | Aynı ünvan ve kimlik gelir, Pasif durumu korunur |
| J12 | Küresel Yönetici Ayarlar'da "Ad Soyad Girişi Zorunlu"yu açsın, başka telefonda Profil'i açın | Ad orada da zorunlu olur; kapatınca isteğe bağlıdır |
| J13 | Kullanıcı 12 kelimeyle başka telefondan girsin | Kaydettiği ad gelir |
| J14 | Uçak modunda adı değiştirip Kaydet deyin, sonra interneti açın | Yeni ad kısa sürede yönetici tarafında da görünür |

Hata görürseniz madde numarasını, saati ve hangi telefonda olduğunu yazın; ekran görüntüsü yeterli.
