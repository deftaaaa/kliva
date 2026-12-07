// The buyer licence agreement (Perjanjian Lisensi Sinkronisasi), version 1.0, shown at /lisensi.
// Source: the Indonesian draft doc (claude.ai/artifact/HyDRH89waAavez9BLtrMzY). Bracketed choices in
// that draft were filled with the defaults below and still need a lawyer's review:
//   liability cap 3x the fee (indemnity 10x), 14 days to cure, 30 days to upgrade, 3 working days
//   for content-ID claims, Pengadilan Niaga Jakarta Pusat, Indonesian text prevails.
import { config, TIERS } from "./config.mjs";
import { page, esc, idr } from "./views.mjs";

export const AGREEMENT_VERSION = "1.0";
export const AGREEMENT_DATE = "7 Desember 2026";
export const AGREEMENT_PATH = "/lisensi";

const b = config.business;
const kliva = () => b.owner ? `<b>${esc(b.owner)}</b>, yang menjalankan layanan ${esc(b.name)}` : `<b>pengelola ${esc(b.name)}</b> sebagaimana tercantum di halaman <a href="/kontak">Kontak</a>`;

export function agreementPage() {
  return page("Perjanjian Lisensi", `<div class="prose">
  <span class="eyebrow">Versi ${AGREEMENT_VERSION} · ${AGREEMENT_DATE}</span>
  <h1>Perjanjian Lisensi Sinkronisasi Kliva</h1>
  <p class="mut">Perjanjian ini berlaku untuk setiap lisensi yang dibeli di Kliva. Dengan menyelesaikan pembayaran, Anda menyetujui perjanjian ini. Sertifikat lisensi Anda menyebut versi perjanjian yang berlaku untuk lisensi tersebut.</p>

  <h2>Pasal 1. Para pihak dan definisi</h2>
  <p>Perjanjian Lisensi ini ("Perjanjian") berlaku sejak tanggal terbit yang tercantum pada Sertifikat Lisensi, antara:</p>
  <ol><li>${kliva()}, selanjutnya disebut <b>"Kliva"</b>; dan</li>
    <li><b>Pihak yang namanya tercantum sebagai Pemegang Lisensi</b> pada Sertifikat Lisensi, baik perorangan maupun badan usaha, selanjutnya disebut <b>"Pemegang Lisensi"</b>.</li></ol>
  <p>Definisi:</p>
  <ul><li><b>Lagu</b>: Ciptaan musik beserta liriknya (jika ada) dan Fonogram rekamannya, sebagaimana diidentifikasi pada Sertifikat Lisensi.</li>
    <li><b>Ciptaan</b>: komposisi musik dan lirik Lagu, sebagaimana dimaksud dalam UU No. 28 Tahun 2014 tentang Hak Cipta ("UUHC").</li>
    <li><b>Fonogram</b> atau <b>Master</b>: rekaman suara Lagu yang disediakan Kliva.</li>
    <li><b>Pemilik Hak</b>: pencipta, pelaku pertunjukan, dan/atau produser fonogram yang memberi Kliva hak untuk melisensikan Lagu.</li>
    <li><b>Sinkronisasi</b>: penggabungan Lagu, seluruhnya atau sebagian, dengan gambar bergerak atau konten visual dalam satu Produksi.</li>
    <li><b>Produksi</b>: satu karya audiovisual yang dibuat oleh atau untuk Pemegang Lisensi, misalnya satu video, satu iklan beserta versi potongnya, atau satu materi kampanye.</li>
    <li><b>Tier</b>: paket penggunaan Creator, Business, atau Campaign sebagaimana diatur dalam Lampiran A.</li>
    <li><b>Sertifikat Lisensi</b>: dokumen PDF bertanda tangan digital yang diterbitkan Kliva, memuat ID lisensi, Lagu, Tier, nama Pemegang Lisensi, merek, dan tanggal terbit, yang keasliannya dapat diperiksa di <a href="/verify">${esc(config.baseUrl.replace(/^https?:\/\//, ""))}/verify</a>.</li>
    <li><b>Masa Publikasi</b>: jangka waktu di mana Produksi boleh pertama kali dipublikasikan, sesuai Tier.</li></ul>

  <h2>Pasal 2. Pemberian lisensi</h2>
  <ol><li>Setelah pembayaran diterima penuh, Kliva memberi Pemegang Lisensi lisensi <b>non-eksklusif, tidak dapat dialihkan, dan tidak dapat dilisensikan ulang</b> untuk melakukan Sinkronisasi Lagu ke dalam <b>satu Produksi</b> dan mengumumkan, mendistribusikan, serta mengomunikasikan Produksi tersebut kepada publik, sesuai ruang lingkup Tier pada Lampiran A.</li>
    <li>Lisensi mencakup sekaligus hak atas <b>Ciptaan</b> (hak ekonomi pencipta, Pasal 9 UUHC) dan hak atas <b>Fonogram</b> (hak ekonomi pelaku pertunjukan dan produser fonogram, Pasal 23 dan 24 UUHC), sejauh diperlukan untuk penggunaan yang diizinkan.</li>
    <li><b>Wilayah:</b> seluruh dunia, kecuali dibatasi Tier.</li>
    <li><b>Merek:</b> lisensi berlaku untuk satu merek atau satu kanal milik Pemegang Lisensi yang tercantum pada Sertifikat Lisensi. Agensi yang membeli atas nama klien wajib mencantumkan nama klien sebagai merek.</li>
    <li><b>Penyuntingan:</b> Pemegang Lisensi boleh memotong, mengulang, memudarkan, dan mengatur volume Lagu agar sesuai durasi Produksi. Pemegang Lisensi tidak boleh mengubah melodi atau lirik, membuat remix atau aransemen baru, atau memadukan Lagu dengan vokal lain tanpa persetujuan tertulis Kliva.</li>
    <li><b>Jangka waktu:</b> Produksi harus pertama kali dipublikasikan dalam Masa Publikasi. Produksi yang dipublikasikan dalam Masa Publikasi boleh tetap tersedia tanpa batas waktu di kanal tempat ia dipublikasikan, kecuali Tier menyebut jangka waktu penayangan yang lebih pendek. Iklan berbayar hanya boleh ditayangkan selama jangka waktu Tier.</li>
    <li><b>Kredit:</b> jika format memungkinkan, Pemegang Lisensi mencantumkan kredit "Musik: [Judul] oleh [Artis], via Kliva". Tidak mencantumkan kredit tidak membatalkan lisensi.</li>
    <li>Semua hak yang tidak secara tegas diberikan dalam Perjanjian ini tetap pada Pemilik Hak. Kepemilikan hak cipta atas Lagu tidak beralih kepada Pemegang Lisensi.</li></ol>

  <h2>Pasal 3. Harga dan pembayaran</h2>
  <ol><li>Harga lisensi sesuai Tier yang dipilih saat checkout, dalam Rupiah, dan merupakan jumlah final yang dibayar Pemegang Lisensi.</li>
    <li>Lisensi baru berlaku setelah pembayaran dikonfirmasi oleh penyedia pembayaran (Midtrans) dan Sertifikat Lisensi diterbitkan.</li>
    <li>Karena lisensi digital langsung diterbitkan, pembayaran tidak dapat dikembalikan, kecuali Kliva mencabut lisensi menurut Pasal 6 ayat 3 bukan karena kesalahan Pemegang Lisensi. Lihat juga <a href="/refund">Kebijakan Refund</a>.</li>
    <li>Penggunaan di luar ruang lingkup Tier memerlukan pembelian Tier yang lebih tinggi atau lisensi tambahan. Pemegang Lisensi dapat meningkatkan Tier dengan membayar selisih harga dalam 30 hari sejak tanggal terbit.</li></ol>

  <h2>Pasal 4. Larangan</h2>
  <p>Pemegang Lisensi tidak boleh:</p>
  <ol><li>Menjual, menyewakan, melisensikan ulang, atau membagikan Lagu sebagai file audio tersendiri, termasuk sebagai bagian dari library musik, template, atau preset.</li>
    <li>Mendaftarkan Lagu atau Produksi yang memuat Lagu ke sistem identifikasi konten (misalnya YouTube Content ID, Meta Rights Manager) atau mengklaim kepemilikan atas Lagu.</li>
    <li>Menggunakan Lagu dalam konten politik praktis, kampanye pemilu, konten yang mengandung ujaran kebencian, pornografi, SARA, atau yang melanggar hukum Indonesia.</li>
    <li>Menggunakan Lagu sebagai lagu tema, jingle, atau identitas suara merek yang dipakai berulang lintas Produksi, kecuali dengan perjanjian terpisah.</li>
    <li>Menyiarkan Produksi di televisi terestrial atau bioskop, kecuali Tier mengizinkannya.</li>
    <li>Menggunakan Lagu untuk melatih, menyempurnakan, atau menguji model kecerdasan buatan, atau untuk menghasilkan musik baru dengan model tersebut.</li>
    <li>Menyiratkan bahwa artis atau Pemilik Hak mendukung produk atau merek Pemegang Lisensi.</li></ol>

  <h2>Pasal 5. Jaminan dan ganti rugi</h2>
  <ol><li><b>Jaminan Kliva.</b> Kliva menjamin bahwa (a) Kliva telah memperoleh dari Pemilik Hak hak tertulis untuk memberikan lisensi ini, dan (b) penggunaan Lagu sesuai Perjanjian ini tidak melanggar hak cipta atau hak terkait pihak ketiga.</li>
    <li><b>Klaim konten.</b> Jika Produksi menerima klaim hak cipta otomatis di platform atas Lagu, Kliva akan membantu melepaskan klaim tersebut dalam 3 hari kerja sejak diberi tahu, dengan bukti Sertifikat Lisensi.</li>
    <li><b>Ganti rugi oleh Kliva.</b> Kliva akan membela dan mengganti kerugian Pemegang Lisensi atas klaim pihak ketiga bahwa penggunaan Lagu sesuai Perjanjian ini melanggar hak cipta, sepanjang Pemegang Lisensi segera memberi tahu Kliva dan tidak menyelesaikan klaim tanpa persetujuan Kliva.</li>
    <li><b>Ganti rugi oleh Pemegang Lisensi.</b> Pemegang Lisensi mengganti kerugian Kliva dan Pemilik Hak atas klaim yang timbul dari penggunaan di luar ruang lingkup Tier, pelanggaran Pasal 4, atau isi Produksi selain Lagu.</li>
    <li><b>Batas tanggung jawab.</b> Tanggung jawab total Kliva berdasarkan Perjanjian ini dibatasi sebesar tiga kali harga lisensi yang dibayar, kecuali untuk kewajiban ganti rugi pada ayat 3 yang dibatasi sebesar sepuluh kali harga lisensi yang dibayar. Kliva tidak bertanggung jawab atas kerugian tidak langsung atau kehilangan keuntungan. Batas ini tidak mengurangi hak konsumen yang dijamin undang-undang.</li></ol>

  <h2>Pasal 6. Pengakhiran</h2>
  <ol><li>Lisensi berakhir otomatis jika Pemegang Lisensi melanggar Pasal 4 atau menggunakan Lagu di luar ruang lingkup Tier dan tidak memperbaikinya dalam 14 hari sejak pemberitahuan tertulis.</li>
    <li>Jika lisensi berakhir karena pelanggaran, Pemegang Lisensi wajib menurunkan Produksi dari semua kanal yang dikuasainya dan tidak berhak atas pengembalian pembayaran.</li>
    <li>Jika Kliva menerima klaim hak yang sah atas Lagu dari pihak ketiga, Kliva dapat meminta Pemegang Lisensi mengganti Lagu dalam Produksi yang belum dipublikasikan. Untuk Produksi yang sudah dipublikasikan, Kliva akan menawarkan Lagu pengganti tanpa biaya atau mengembalikan pembayaran penuh, sesuai pilihan Pemegang Lisensi, dan tetap menanggung kewajiban Pasal 5 ayat 3.</li>
    <li>Pengakhiran tidak memengaruhi Produksi yang dipublikasikan secara sah sebelumnya, kecuali pada ayat 1 dan 2.</li></ol>

  <h2>Pasal 7. Ketentuan umum</h2>
  <ol><li><b>Hukum yang berlaku:</b> hukum Republik Indonesia.</li>
    <li><b>Penyelesaian sengketa:</b> para pihak terlebih dahulu bermusyawarah selama 30 hari. Jika gagal, sengketa diselesaikan melalui Pengadilan Niaga pada Pengadilan Negeri Jakarta Pusat.</li>
    <li><b>Bahasa:</b> Perjanjian ini dibuat dalam bahasa Indonesia. Terjemahan ke bahasa lain hanya untuk kemudahan; jika terdapat perbedaan, versi bahasa Indonesia yang berlaku.</li>
    <li><b>Kontrak elektronik:</b> Perjanjian ini disetujui secara elektronik saat checkout dan dibuktikan dengan Sertifikat Lisensi bertanda tangan digital, sesuai UU No. 11 Tahun 2008 tentang Informasi dan Transaksi Elektronik beserta perubahannya.</li>
    <li><b>Data pribadi:</b> data Pemegang Lisensi diproses menurut <a href="/privasi">Kebijakan Privasi</a> Kliva dan UU No. 27 Tahun 2022 tentang Pelindungan Data Pribadi. Nama dan merek Pemegang Lisensi ditampilkan di halaman verifikasi publik; email tidak.</li>
    <li><b>Pengalihan:</b> Pemegang Lisensi tidak boleh mengalihkan Perjanjian ini tanpa persetujuan tertulis Kliva, kecuali kepada penerus usahanya dalam merger atau akuisisi.</li>
    <li><b>Keterpisahan:</b> jika satu ketentuan tidak sah, ketentuan lain tetap berlaku.</li></ol>

  <h2>Lampiran A. Tier lisensi</h2>
  <div class="card" style="overflow-x:auto"><table><tr><th>Tier</th><th>Harga</th><th>Penggunaan yang diizinkan</th><th>Jangka waktu</th><th>Tidak termasuk</th></tr>
  ${Object.values(TIERS).map((t) => `<tr><td><b>${esc(t.name)}</b></td><td>${idr(t.priceIdr)}</td><td>${esc(t.usageId)}</td><td>${esc(t.termId)}</td><td>${esc(t.excludedId)}</td></tr>`).join("")}</table></div>
  <p>Untuk TV, bioskop, jangka waktu lebih panjang, atau penggunaan eksklusif, hubungi Kliva untuk lisensi khusus.</p>
  <p>Pemutaran Produksi di ruang publik (misalnya layar toko) dapat menimbulkan kewajiban royalti pengumuman tersendiri kepada LMKN berdasarkan PP No. 56 Tahun 2021, yang tidak termasuk dalam lisensi ini.</p>

  <h2>Lampiran B. Isi Sertifikat Lisensi</h2>
  <p>Sertifikat Lisensi memuat: ID lisensi (KLV-…), tanggal terbit, ID pesanan, judul Lagu dan nama artis, nama Pemegang Lisensi dan merek, Tier dan ruang lingkupnya, wilayah, pernyataan bahwa lisensi mencakup Ciptaan dan Fonogram secara non-eksklusif, larangan utama dari Pasal 4, tautan dan kode QR ke halaman verifikasi, serta tanda tangan digital Ed25519.</p>
  </div>`, "id");
}

export function mountAgreement(app) {
  app.get(AGREEMENT_PATH, (_req, res) => res.send(agreementPage()));
  app.get("/licence-agreement", (_req, res) => res.redirect(301, AGREEMENT_PATH));
}
