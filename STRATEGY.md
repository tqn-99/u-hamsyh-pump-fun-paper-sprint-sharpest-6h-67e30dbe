# Strategi Tidepool — Catatan Desain dan Risiko

Dokumen ini menjelaskan mengapa bot Tidepool berperilaku seperti yang
ia lakukan, asumsi apa yang mendasarinya, di mana ia rapuh, dan
bagaimana hasil lokalnya bisa direproduksi siapa pun. Ia ditulis
sebagai catatan desain yang jujur, bukan materi promosi: bagian risiko
sama pentingnya dengan bagian keunggulan, karena di pasar pump.fun
cara paling umum kehilangan uang adalah meyakini strategi sendiri
lebih dari yang dibenarkan datanya.

## 1. Medan permainannya

Kompetisi ini menilai bot pada enam jam data rantai pump.fun yang
baru mulai dikumpulkan ketika fase final dibuka. Artinya tidak ada
yang bisa mengintip jendela penilaian: entry ditutup sebelum datanya
ada. Setiap bot menerima modal paper 10 SOL, tidak boleh short,
tidak boleh leverage, maksimum lima posisi terbuka, maksimum enam
belas order per batch, dan setiap order dibatasi satu persen dari
reserve nyata kurva bonding koin yang bersangkutan. Order yang
dikirim pada suatu slot baru diterapkan dua slot kemudian.

Dua syarat minimum memisahkan entry yang "bermain" dari yang tidak:
round trip sekurang-kurangnya 0,01 SOL pada sekurang-kurangnya dua
puluh koin berbeda, dan drawdown maksimum lima puluh persen. Entry
yang gagal memenuhi keduanya peringkatnya di bawah semua entry yang
memenuhi, berapa pun PnL-nya. Di atas itu, hadiah hanya mengalir ke
entry dengan net PnL positif setelah seluruh fee — protokol, kreator,
fee dasar, dan fee prioritas semuanya dipotong dari hasil.

Kombinasi aturan itu membentuk insentif yang spesifik. Bot yang hanya
duduk memegang kas finis di nol dan tidak memenangkan apa pun, tetapi
juga tidak kalah. Bot yang berdagang agresif bisa finis jauh di atas
nol atau jauh di bawahnya, dan yang di bawah nol sama-sama tidak
dibayar. Jadi pertanyaannya bukan "bagaimana memaksimalkan PnL
harapan" melainkan "bagaimana memaksimalkan peluang finis positif
dengan margin yang cukup untuk mengalahkan peserta lain, tanpa
mengambil risiko ruin yang tidak perlu". Tidepool adalah jawaban
konservatif atas pertanyaan itu.

## 2. Kenapa defensif cocok untuk final enam jam

Enam jam adalah jendela yang pendek dan bising. Dalam enam jam,
sebuah strategi tidak punya waktu untuk membuktikan edge statistiknya
lewat hukum bilangan besar; yang menentukan hasil adalah segelintir
keputusan besar dan apakah bot menghindari bencana. Satu posisi yang
dibiarkan runtuh sembilan puluh persen bisa menghapus keuntungan
puluhan perdagangan kecil yang benar. Sebaliknya, melewatkan satu
koin yang terbang sepuluh kali lipat hanya menghilangkan keuntungan
yang tidak pernah dimiliki.

Asimetri itu mendorong tiga pilihan. Pertama, ukuran posisi kecil:
kerugian maksimum satu posisi dibatasi sejak awal, bukan berharap
stop-loss selalu tereksekusi pada harga yang diinginkan di pasar
yang latensinya dua slot. Kedua, seleksi masuk ketat: sebagian besar
koin pump.fun adalah jebakan likuiditas — dibuat, dipompa sebentar
oleh pembuatnya, lalu ditinggalkan. Membeli hanya koin yang sudah
menunjukkan perdagangan berkelanjutan dari banyak pihak menyaring
sebagian besar jebakan itu, dengan harga berupa masuk lebih lambat
dan melewatkan awal gerakan. Ketiga, keluar cepat dan tanpa syarat:
di pasar yang umurnya diukur dalam menit, posisi yang tidak bergerak
sesuai tesis dalam waktu singkat adalah posisi yang tesisnya salah.

Pendekatan agresif — sniper koin baru lahir, ukuran besar, berharap
satu pemenang menutup semuanya — memang bisa finis pertama. Tetapi
variansnya sangat tinggi, dan dengan hadiah total yang kecil,
nilai harapan dari berjudi seperti itu tidak sebanding dengan
peluang finis negatif yang besar. Tidepool memilih distribusi hasil
yang lebih sempit: sering finis sedikit positif, jarang finis sangat
positif, dan berusaha keras agar hampir tidak pernah finis sangat
negatif.

## 3. Momentum, tetapi momentum yang sudah terbukti

Sinyal masuk Tidepool adalah momentum defensif. Kata "defensif" di
sini punya arti teknis: bot tidak membeli kekuatan harga semata,
melainkan kekuatan harga yang disertai bukti bahwa ada pasar sungguhan
di belakangnya. Koin yang naik karena satu dompet membeli berkali-kali
berbeda maknanya dengan koin yang naik karena puluhan dompet berbeda
saling berebut. Yang pertama bisa lenyap dalam satu slot ketika
dompet itu menjual; yang kedua punya kedalaman permintaan yang
memberi waktu untuk keluar.

Karena itu saringan masuknya berlapis. Koin harus cukup tua untuk
punya riwayat, tetapi belum terlalu tua sampai gerakannya selesai.
Aktivitas perdagangannya harus melewati ambang minimum dalam jendela
terakhir. Reserve kurvanya harus cukup besar sehingga order maksimum
satu persen tidak menjadi fraksi yang menggerakkan harga secara
brutal. Dan kenaikannya tidak boleh sudah terlalu jauh: membeli
setelah koin naik berkali-kali lipat berarti membayar harga yang
sudah memasukkan seluruh kabar baik, sementara risiko pembalikan
justru paling besar di titik itu.

Bot juga membatasi berapa banyak posisi momentum yang boleh terbuka
bersamaan, di bawah batas keras lima dari harness. Alasannya korelasi:
ketika sentimen pump.fun berbalik, koin-koin meme jatuh bersamaan,
jadi lima posisi yang tampak terdiversifikasi sebenarnya adalah satu
taruhan yang sama diulang lima kali. Menahan jumlah posisi dan
menyisakan kas adalah bentuk diversifikasi yang jujur di pasar
seperti ini.

## 4. Guardrail: kewajiban dua puluh koin

Syarat dua puluh koin round-trip adalah jebakan bagi bot yang terlalu
selektif. Bot yang hanya mengambil tiga perdagangan sempurna akan
terlempar ke bawah semua bot yang memenuhi syarat, sekalipun PnL-nya
lebih tinggi. Sebaliknya, bot yang mengejar dua puluh koin di akhir
jendela terpaksa membeli apa saja yang tersedia, termasuk koin sampah,
dan membayar fee untuk perdagangan yang tidak ia inginkan.

Tidepool menyelesaikan kewajiban itu di awal dengan probe terkendali:
perdagangan kecil berukuran minimum yang memenuhi syarat — sedikit di
atas 0,01 SOL — pada koin-koin yang paling layak yang tersedia saat
itu, masing-masing dengan hard exit yang sama seperti posisi biasa.
Probe bukan perdagangan buangan; ia tetap dipilih dari koin yang
lolos saringan dasar dan tetap dijaga stop-loss-nya. Tetapi tujuan
utamanya adalah memenuhi kuota lebih awal dengan biaya sekecil
mungkin, supaya sisa jendela bisa dijalani murni selektif tanpa
tekanan kuota.

Ada ketegangan yang disadari di sini. Probe yang terlalu kecil
membayar fee prioritas tetap yang relatif besar terhadap ukurannya,
sehingga dua puluh probe bisa menggerogoti hasil. Probe yang terlalu
besar mengubah kewajiban administratif menjadi risiko pasar yang
nyata. Ukuran yang dipilih adalah kompromi: cukup besar agar fee
tetap tidak mendominasi, cukup kecil agar dua puluh kegagalan
berturut-turut pun tidak mengancam drawdown. Pada jendela dev bot
menyelesaikan 47 round trip pada 43 koin, jadi kuota terpenuhi dengan
margin yang lebar tanpa perlu memaksakan perdagangan di akhir.

## 5. Manajemen posisi dan ukuran order

Modal paper 10 SOL terdengar besar dibandingkan batas order satu
persen reserve, dan memang batas reserve itulah yang biasanya
mengikat lebih dulu. Pada koin muda dengan reserve kecil, satu persen
reserve bisa berarti order yang sangat kecil; pada koin yang sudah
besar, batas itu longgar dan ukuran posisi ditentukan oleh aturan
internal bot. Tidepool selalu mengambil yang lebih kecil dari keduanya
dan tidak pernah mencoba mengakali batas reserve dengan memecah order
menjadi banyak order kecil dalam batch yang sama — selain melanggar
semangat aturan, itu juga membayar fee prioritas berkali-kali.

Ukuran posisi diskalakan terhadap keyakinan sinyal secara terbatas:
sinyal yang lebih kuat boleh sedikit lebih besar, tetapi tidak pernah
berlipat-lipat. Alasannya sederhana — keyakinan bot tidak seakurat
yang terasa. Di pasar dengan latensi dua slot dan harga yang bisa
berpindah puluhan persen antar-batch, perbedaan antara sinyal "bagus"
dan "sangat bagus" sebagian besar adalah derau. Menskalakan ukuran
secara agresif berdasarkan derau hanya menambah varians tanpa menambah
nilai harapan.

Kas yang menganggur bukan kegagalan. Dalam jendela enam jam akan ada
periode ketika tidak ada koin yang layak, dan memaksakan perdagangan
pada periode itu adalah cara tercepat mengubah nol yang aman menjadi
negatif yang tidak dibayar. Bot dirancang untuk nyaman tidak melakukan
apa-apa: batch kosong dijawab dengan daftar order kosong, dan itu
adalah keputusan, bukan kelalaian.

## 6. Hard exits: keluar tanpa negosiasi

Setiap posisi yang dibuka Tidepool sudah membawa tiga jalan keluar
sejak detik pertama, dan ketiganya bersifat keras — tidak ada kondisi
"tetapi" yang menundanya:

- **Stop-loss.** Bila harga jatuh melewati ambang kerugian yang
  ditetapkan, posisi dijual seluruhnya pada kesempatan pertama.
  Ambangnya cukup lebar untuk menoleransi goyangan normal koin meme,
  tetapi cukup sempit sehingga satu posisi yang salah tidak bisa
  menghapus hasil banyak posisi yang benar.
- **Ambil untung.** Bila harga naik melewati target, keuntungan
  dikunci. Koin pump.fun yang sudah naik besar lebih sering
  mengembalikan kenaikannya daripada melanjutkannya, dan keuntungan
  yang belum direalisasi di pasar seperti ini adalah fiksi.
- **Batas umur.** Posisi yang sudah dipegang melewati durasi maksimum
  ditutup apa pun keadaannya. Momentum yang tidak terwujud dalam
  jendela waktunya adalah momentum yang tidak ada; modalnya lebih
  baik dibebaskan untuk peluang berikutnya atau dibiarkan sebagai kas.

Yang secara eksplisit tidak dilakukan bot: averaging down pada posisi
kalah, memindahkan stop-loss menjauh karena harga mendekatinya,
menahan posisi melewati akhir jendela dengan harapan harga pulih,
atau membuka posisi balasan untuk "membalas" kerugian. Semua perilaku
itu adalah cara manusia mengubah kerugian kecil yang terkendali
menjadi kerugian besar yang tidak terkendali, dan bot tidak punya
alasan untuk menirunya.

Perlu dicatat bahwa hard exit di atas kertas tidak sama dengan hard
exit di eksekusi. Dengan latensi dua slot, harga saat order jual
diterapkan bisa jauh lebih buruk daripada harga saat keputusan dibuat,
terutama pada koin yang sedang runtuh dan semua orang menjual
bersamaan. Karena itu stop-loss hanyalah lapis kedua; lapis pertama
adalah ukuran posisi yang cukup kecil sehingga bahkan eksekusi
stop-loss yang buruk pun tidak menyakitkan. Desain yang bergantung
pada stop-loss yang presisi di pasar secepat ini adalah desain yang
rapuh.

## 7. Fee adalah lawan yang pasti

Berbeda dengan arah harga, fee tidak pernah ragu: setiap perdagangan
membayar fee protokol, fee kreator, fee dasar, dan fee prioritas,
baik perdagangan itu untung maupun rugi. Bot yang berdagang terlalu
sering menyerahkan keunggulannya kepada fee sedikit demi sedikit.
Tidepool membatasi frekuensi perdagangan secara tidak langsung lewat
seleksi masuk yang ketat dan batas umur posisi yang tidak terlalu
pendek, sehingga jumlah round trip tetap puluhan, bukan ratusan.

Uji ketahanan yang paling jujur untuk strategi seperti ini adalah
menggandakan fee dan melihat apakah hasilnya masih positif. Pada
jendela dev, net PnL Tidepool pada fee dua kali lipat adalah
+0,0850 SOL — turun dari +0,1752 SOL, tetapi tetap di atas air.
Itu menunjukkan keuntungan dev bukan artefak tipis yang hanya ada
karena fee diasumsikan murah; ada margin kotor yang nyata di
belakangnya, setidaknya pada jendela itu. Margin tersebut tetap bisa
hilang pada jendela final yang karakternya berbeda, dan bagian risiko
di bawah membahas kemungkinan itu.

## 8. Hasil grade-local dan cara membacanya

Menjalankan grader resmi kit pada jendela dev menghasilkan:

- net PnL +0,175202130 SOL dari modal paper 10 SOL;
- 94 fills tersebar pada 43 koin berbeda;
- 47 round trip yang selesai;
- drawdown maksimum 0,62%;
- hasil yang deterministik — dua eksekusi menghasilkan log aksi yang
  identik byte demi byte, sesuai tuntutan harness;
- net PnL +0,0850 SOL ketika seluruh fee digandakan.

Cara membaca angka-angka itu dengan benar: drawdown 0,62% menunjukkan
bot hampir tidak pernah berada dalam bahaya pada jendela dev, yang
konsisten dengan desain ukuran kecilnya. Jumlah koin 43 dan round
trip 47 menunjukkan guardrail dua puluh koin terpenuhi dengan margin
lebar, bukan pas-pasan. Dan PnL positif pada fee ganda menunjukkan
margin terhadap biaya. Yang tidak ditunjukkan angka-angka itu adalah
apakah keuntungan tersebut akan berulang pada enam jam yang sama
sekali berbeda — untuk itu, lihat bagian berikutnya.

## 9. Risiko dan batasan yang diketahui

Risiko terbesar Tidepool terungkap ketika jendela dev dibelah menjadi
kuartal-kuartal: tiga dari empat kuartal berakhir sedikit negatif,
dan seluruh keuntungan dev berasal dari satu kuartal yang kuat.
Artinya, pada mayoritas kondisi pasar yang teramati, bot ini
kehilangan sedikit uang; ia menang karena ketika kondisi mendukung,
kemenangannya lebih besar daripada kerugian-kerugian kecilnya. Itu
profil hasil yang sah untuk strategi momentum, tetapi juga rapuh:
jendela final enam jam bisa saja seluruhnya menyerupai kuartal yang
lemah, dan dalam kasus itu hasil yang paling mungkin adalah sedikit
negatif — finis tanpa hadiah, karena hadiah mensyaratkan PnL positif.

Risiko kedua adalah overfit terhadap jendela dev. Parameter ambang —
seberapa aktif koin harus berdagang, seberapa jauh kenaikan masih
boleh dikejar, di mana stop-loss diletakkan — dipilih dan diperiksa
terhadap data dev yang sama yang kemudian dipakai untuk melaporkan
hasil. Semakin banyak parameter disetel terhadap satu jendela,
semakin besar peluang bahwa yang disetel adalah kebetulan khas
jendela itu, bukan sifat pasar yang bertahan. Mitigasinya adalah
menjaga jumlah parameter tetap sedikit, memilih nilai yang masuk akal
secara ekonomi sebelum melihat hasilnya, dan tidak mengejar perbaikan
dev yang kecil dengan penyetelan tambahan. Mitigasi itu mengurangi
overfit, bukan menghilangkannya.

Risiko ketiga adalah perubahan rezim. Final berjalan pada data yang
belum ada; bila enam jam itu kebetulan sepi — sedikit koin baru,
sedikit volume — bot mungkin kesulitan menemukan dua puluh koin yang
layak untuk probe, atau probe-nya terpaksa masuk ke koin yang lebih
buruk dari biasanya. Sebaliknya bila enam jam itu sangat liar,
latensi dua slot menjadi lebih mahal dan hard exit tereksekusi lebih
jauh dari harga keputusan. Kedua arah perubahan rezim menyakiti bot
yang disetel untuk kondisi "normal", dan tidak ada penyetelan yang
bisa menghilangkan kerentanan itu sepenuhnya.

Terakhir, ada risiko konsentrasi yang tidak terlihat dari angka
ringkasan: bila sebagian besar PnL berasal dari dua atau tiga koin
terbaik, hasil itu lebih mirip lotere yang kebetulan menang daripada
edge yang bisa diulang. Grader melaporkan kontribusi koin-koin
terbaik justru untuk memeriksa hal ini, dan pembaca hasil dev
sebaiknya selalu melihat angka itu sebelum mempercayai PnL-nya.

## 10. Reproduksi hasil lokal

Hasil di atas dapat direproduksi dari kit resmi kompetisi. Unduh kit
dari halaman kompetisi di make.fun, ekstrak, lalu dari direktori kit
jalankan grade-local dengan menunjuk repositori ini sebagai bot:

```sh
node cli/makefun.mjs grade-local --kit . --bot <repositori-ini> --driver docker --bundle <transcripts.tar.gz>
```

Perintah itu menjalankan bot dua kali pada jendela dev yang dibekukan,
memeriksa kedua log aksi identik, menerapkan seluruh fee dan
guardrail, lalu mencetak net PnL beserta result_sha256 yang akan
dicatat server. Untuk pemeriksaan pra-submit — lisensi, entrypoint,
batas ukuran, dan gerbang transkrip — jalankan:

```sh
node cli/makefun.mjs check --kit . --repo <repositori-ini> --transcripts <transcripts.tar.gz>
```

Bot membutuhkan Node 22.18 atau lebih baru dan tidak memasang
dependensi apa pun. Ia tidak mengakses jaringan, tidak membaca
rahasia, dan tidak menulis berkas; seluruh perilakunya ditentukan oleh
batch yang dikirim harness lewat stdin. Determinisme itu disengaja:
keputusan bot adalah fungsi murni dari riwayat batch, tanpa jam
dinding, tanpa acak, dan tanpa keadaan eksternal, sehingga hasil
grade-local yang sama akan selalu diperoleh dari commit yang sama.

## 11. Ringkasan satu paragraf

Tidepool bertaruh bahwa dalam enam jam yang bising, cara terbaik
finis positif adalah menolak sebagian besar perdagangan, mengambil
yang tersisa dalam ukuran kecil, menyelesaikan kewajiban dua puluh
koin lebih awal lewat probe terkendali, dan keluar dari setiap posisi
secara mekanis begitu tesisnya terbukti salah atau selesai. Ia akan
melewatkan koin yang terbang paling tinggi dan ia mungkin finis
sedikit negatif bila jendela final menyerupai kuartal-kuartal dev
yang lemah. Sebagai gantinya, ia hampir tidak bisa finis sangat
negatif, dan ketika kondisi mendukung, ia mengumpulkan keuntungan
yang cukup untuk berada di zona hadiah. Untuk hadiah sekecil ini dan
jendela sesingkat ini, pertukaran itu adalah pilihan yang disadari.
