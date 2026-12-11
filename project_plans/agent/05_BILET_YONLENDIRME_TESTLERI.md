# 05 — Bilet Yönlendirme Testleri

Tarih: 2026-12-11 · Komut: `npm run test:routing` · Sonuç: **80/80 geçti**
Durum: düzeltmeler yalnızca bilgisayarda, **canlıda değil**.

## 1. Sorulan üç akış

| Akış | Sonuç | Test |
|---|---|---|
| Kullanıcının bileti → kendi kuruluşunun en düşük sayaçlı yöneticisi | Doğru. 10 bilet iki yöneticiye 5–5 dağılıyor, biletin içini yalnızca atanan yönetici açabiliyor | R01, R02 |
| Küresel yöneticinin tartışması → kendi kuruluşunun tüm yöneticileri | Doğru. Kullanıcılar ve başka kuruluşlar göremiyor | R05, R06, R10 |
| Küresel yöneticinin talebi → TheWhite'ın en düşük sayaçlı yöneticisi | Doğru. Uygun yönetici yoksa TheWhite havuzunda bekliyor, sonra tek yöneticiye veriliyor | R04, R11 |

## 2. Testlerin bulduğu ve düzeltilen hatalar

| # | Hata | Düzeltme yeri |
|---|---|---|
| 1 | Müşteri kuruluşunun tartışması TheWhite kurucusu için de mühürleniyordu | Uygulama |
| 2 | Yönetici, kendi açtığı bilete atanabiliyordu | Sunucu |
| 3 | Yöneticinin üst makam talebi küresel yönetici yerine başka bir yöneticiye gidiyordu | Sunucu |
| 4 | Aynı anda açılan 6 bilet sayaçta 1 görünüyor ve hepsi aynı kişiye gidiyordu | Sunucu |
| 5 | TheWhite'ta uygun yönetici yokken küresel yöneticinin talebi hiç iletilmiyordu | Sunucu + uygulama |
| 6 | Kodla katılan (sertifikasız) yöneticiler tartışmaları okuyamıyordu | Uygulama |
| 7 | `@yönetici` fısıltısı **müşteriye** gidiyordu | Uygulama |
| 8 | Kullanıcının bilet kapatma bildirimi yöneticiye ulaşmıyordu | Uygulama |
| 9 | Silme geri sayımı bitince bilet silinmiyordu, yalnızca ekranda sayıyordu | Uygulama |
| 10 | Aynı kuruluştan bilet numarasını bilen biri, başkasının biletini kapatma veya silme bildirimi gönderebiliyordu | Uygulama |
| 11 | SLA süresi geçen bilet, yanıt vermeyen yöneticiye yeniden atanabiliyordu | Sunucu + uygulama |
| 12 | Havuzda bekleyen biletlerin hepsi, uygulamayı ilk açan yöneticiye gidiyordu | Sunucu + uygulama |
| 13 | Sayacı 0 olan yeni yönetici, ekibi yakalayana kadar bütün biletleri alıyordu | Sunucu |
| 14 | SLA'da taşınan bilet yeni yöneticiye hiç ulaşmıyordu | Sunucu + uygulama |
| 15 | Kullanıcı son mesajı yazmış olsa bile bilet 48 saatte kapanıyordu | Uygulama |
| 16 | Düzenlenen mesaj karşı tarafta değişmiyordu | Uygulama |
| 17 | Bir kullanıcı başka kuruluşun yöneticisini puanlayabiliyordu | Sunucu |
| 18 | Makbuzdaki yönetici imzası, kapatan kişinin kendi imzasıydı | Uygulama |
| 19 | Mola, yöneticinin yetkisini de kaldırıyordu | Sunucu + uygulama |
| 20 | Arama ve telsiz odalarına kuruluş dışından girilebiliyordu | Sunucu |
| 21 | Aynı birim, uygulama veya kategori kodunu kullanan iki kuruluş birbirinin kaydını değiştirebiliyordu | Sunucu + wdrun |
| 22 | Elle devredilen bilet dosyalarını yeni yöneticiye götürmüyordu | Uygulama |
| 23 | 24 MB üstü dosya alıcıda açılmıyordu | Sunucu + uygulama |
| 24 | 72 saatte alınmayan mesaj sessizce siliniyordu; şimdi gönderene haber gidiyor ve telefonu bir kez daha gönderiyor | Sunucu + uygulama |
| 25 | Yönetici anahtarı veya bağlantı yokken yazılan bilet kayboluyordu; şimdi telefonda bekliyor | Uygulama |
| 26 | Uygulama kapalıyken Android, gönderen kontrolü olmadan bilet silebiliyor ve devir geçmişini kaybediyordu | Uygulama |
| 27 | Açık bilet ekranı, durum ve devir bildirimlerini boş mesaj sanıp yutuyordu | Uygulama |
| 28 | TheWhite'ın Küresel Yöneticiye yanıtı hiç ulaşmıyordu | Uygulama |
| 29 | Yönetici kendi açtığı bilete yazınca mesaj kendisine gidiyor, bilet "yanıtlandı" görünüyordu | Uygulama |
| 30 | Havuzdaki bilete eklenen sistem tanısı kimseye ulaşmıyordu | Uygulama |

**6. maddenin bedeli:** Tartışmalar artık sertifikası olmayan yöneticiler için de mühürleniyor. Yönetici listesini sunucu verdiği için, sunucu ele geçirilirse listeye sahte yönetici eklenebilir. Kalıcı çözüm, belge 01 Faz 4'teki üyelik sertifikası.

Test grupları: R yönlendirme · S yanıt süresi (SLA) · P havuz ve sayaç · K kapanış, değerlendirme, makbuz, maskeleme, telsiz · M üyelik ve yetki · H veri hasadı · T dosya, süre aşımı ve bağlantısız çalışma · W wdrun paneli.

## 3. Bu testlere ne kadar güvenilir?

Testler uygulamanın gerçek kodunu ve gerçek sunucu kodunu, bellekteki bir veritabanıyla çalıştırır. Her "cihazın" kendi anahtarı vardır ve alıcı zarfı gerçekten açar. Canlıya hiçbir istek gitmez.

| Kapsıyor | Kapsamıyor |
|---|---|
| Biletin kime gittiği, kimin okuyabildiği, sayaçlar | Gerçek telefonda bildirimin gelmesi |
| Havuz, tartışma, fısıltı, silme ve kapatma bildirimleri | Ekranın görünüşü ve dokunma akışı |
| Yetki reddi (403) ve kuruluş izolasyonu | Gerçek ağ koşulları, cihazdaki şifreli veritabanı |

Test, Android derlemesinden ve Worker yayınından önce kendiliğinden çalışır; hata varsa derleme durur.

## 4. wdrun "Deploy + Panel" (hazır, testler: W01–W05)

Testlerin yerine değil, yanına eklendi. Testler kuralları her derlemede korur. Panel ise canlı akışı gözle görmeyi sağlar.

Nasıl çalışır:
1. Yalnızca **test kuruluşunda** çalışır. Kuruluş oluşturulurken "Test kuruluşu" kutusu işaretlenir, sonradan değiştirilemez. Müşteri kuruluşunda düğme çıkmaz, wdrun da kodu kullanmayı reddeder.
2. Kod üretildiği satırda "Deploy" denince wdrun geçici bir kimlik üretir ve kodu kullanır. Süre 30 dk / 2 sa / 24 sa seçilir.
3. "Test Kimlikleri" tablosundaki "Panel" sütunu mini pencereyi açar: o kimliğin biletleri, yeni bilet, yanıt. Arama, telsiz ve bas-konuş yoktur.
4. Süre bitince veya wdrun kapanınca kimlik, yetki ve bekleyen mesajlar silinir. wdrun yarıda kesilirse silme, bir sonraki açılışta yapılır; o ana kadar kimlik sunucuda kalır.
5. Geçici anahtar yalnızca wdrun belleğinde durur. Dosyaya yalnızca kimlik numarası yazılır.
6. Küresel Yönetici kodu Deploy edilirse test kuruluşunun mevcut Küresel Yöneticisi yetkisini kaybeder.
7. Panel dosyaları açmaz, yalnızca adını gösterir; tartışmaya yanıt yazmaz.

Dikkat: wdrun canlı sunucuya bağlanır. Deploy edilen her kimlik, süresi boyunca gerçek bir kullanıcı veya yöneticidir.

## 5. Canlıda bilinen durum

Müşteri kuruluşunun tek yöneticisinin anahtarı kayıtlı değil. Bu yüzden o kuruluşun kullanıcı biletleri havuza düşer. Yöneticinin uygulamayı bir kez açması yeterlidir.
