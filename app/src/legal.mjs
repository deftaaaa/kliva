// Public business pages that payment gateways (Midtrans) check before activating production:
// pricing in IDR, terms, privacy, refund policy and contact details.
// The text is a starting draft written for an Indonesian audience. A lawyer should review it before launch.
import { config, TIERS } from "./config.mjs";
import { page, esc, idr } from "./views.mjs";

const UPDATED = "7 Desember 2026";
const b = config.business;
const operator = () => (b.owner ? `${esc(b.owner)}, yang menjalankan ${esc(b.name)}` : esc(b.name));
const mail = () => `<a href="mailto:${esc(b.email)}">${esc(b.email)}</a>`;
const legal = (title, body) => page(title, `<div class="prose"><h1>${esc(title)}</h1><p class="mut">Terakhir diperbarui: ${UPDATED}</p>${body}</div>`, "id");

export function pricingPage() {
  return page("Harga", `<div class="prose"><h1>Harga lisensi</h1>
    <p>Satu lisensi berlaku untuk satu lagu dan mencakup hak cipta lagu (komposisi) dan rekaman (master).
    Harga sudah final dan dibayar sekali. Tidak ada langganan dan tidak ada biaya tersembunyi.</p>
    ${Object.values(TIERS).map((t) => `<div class="card"><b>${esc(t.name)}</b> · <b>${idr(t.priceIdr)}</b> per lagu
      <p class="mut" style="margin:6px 0 0">${esc(t.usage)}<br>Masa berlaku: ${esc(t.term)}</p></div>`).join("")}
    <h2>Cara membeli</h2>
    <ol><li>Cari lagu di <a href="/">halaman utama</a> dan pilih lagu.</li>
      <li>Pilih paket lisensi, isi nama dan email.</li>
      <li>Bayar lewat Midtrans (QRIS, GoPay, transfer virtual account, atau kartu jika tersedia).</li>
      <li>Sertifikat lisensi (PDF) langsung bisa diunduh setelah pembayaran berhasil, dan bisa dicek keasliannya di <a href="/verify">/verify</a>.</li></ol>
    <p class="mut">Semua harga dalam Rupiah (IDR). Baca juga <a href="/syarat">Syarat &amp; Ketentuan</a> dan <a href="/refund">Kebijakan Refund</a>.</p></div>`, "id");
}

export function termsPage() {
  return legal("Syarat & Ketentuan", `
    <p>Syarat ini mengatur penggunaan situs ${esc(config.baseUrl)} dan pembelian lisensi musik di ${esc(b.name)}.
    Layanan ini dijalankan oleh ${operator()} ("kami"). Dengan membeli lisensi atau mengunggah lagu, Anda setuju dengan syarat ini.</p>

    <h2>1. Layanan</h2>
    <p>${esc(b.name)} menjual lisensi penggunaan lagu untuk konten dan iklan. Kami memperoleh hak dari musisi atau pemegang hak
    melalui perjanjian tertulis, lalu memberikan lisensi kepada pembeli atas nama kami sendiri. Setiap lagu diperiksa sebelum tampil di katalog.</p>

    <h2>2. Pembelian dan pembayaran</h2>
    <ul><li>Harga tercantum dalam Rupiah di halaman <a href="/harga">Harga</a> dan di halaman checkout sebelum Anda membayar.</li>
      <li>Pembayaran diproses oleh Midtrans (PT Midtrans). Kami tidak menyimpan data kartu atau rekening Anda.</li>
      <li>Lisensi terbit otomatis setelah pembayaran dinyatakan berhasil oleh Midtrans.</li></ul>

    <h2>3. Isi lisensi</h2>
    <ul><li>Lisensi bersifat non-eksklusif, tidak dapat dipindahtangankan, dan hanya untuk penggunaan, wilayah, dan masa berlaku yang tertulis di sertifikat.</li>
      <li>Satu lisensi berlaku untuk satu lagu dan satu pemegang lisensi (orang atau merek yang tertulis di sertifikat).</li>
      <li>Anda tidak boleh menjual ulang, membagikan file audio secara terpisah, mendaftarkan lagu ke sistem Content ID atas nama Anda, atau memakai lagu untuk konten yang melanggar hukum.</li>
      <li>Penggunaan di luar paket (misalnya siaran TV pada paket yang tidak mencakupnya) memerlukan lisensi tambahan.</li></ul>

    <h2>4. Musisi dan pemegang hak</h2>
    <ul><li>Musisi yang mengunggah lagu menyatakan bahwa mereka memiliki atau menguasai hak komposisi dan rekaman lagu tersebut.</li>
      <li>Musisi memberi kami hak non-eksklusif untuk menawarkan dan memberikan lisensi lagu kepada pembeli, dan menerima bagi hasil sesuai perjanjian.</li>
      <li>Kami dapat menolak atau menurunkan lagu yang diragukan hak ciptanya.</li></ul>

    <h2>5. Klaim hak cipta</h2>
    <p>Jika Anda yakin sebuah lagu di ${esc(b.name)} melanggar hak Anda, kirim email ke ${mail()} dengan bukti kepemilikan.
    Kami akan menurunkan lagu sementara selama klaim diperiksa.</p>

    <h2>6. Batas tanggung jawab</h2>
    <p>Tanggung jawab kami atas satu lisensi paling banyak sebesar harga yang Anda bayar untuk lisensi tersebut, kecuali diatur lain oleh hukum yang berlaku.</p>

    <h2>7. Perubahan</h2>
    <p>Kami dapat mengubah syarat ini. Lisensi yang sudah terbit tetap mengikuti syarat yang berlaku saat lisensi dibeli.</p>

    <h2>8. Hukum yang berlaku</h2>
    <p>Syarat ini tunduk pada hukum Republik Indonesia. Sengketa diselesaikan secara musyawarah terlebih dahulu.</p>

    <p>Pertanyaan: ${mail()} atau halaman <a href="/kontak">Kontak</a>.</p>`);
}

export function privacyPage() {
  return legal("Kebijakan Privasi", `
    <p>Kebijakan ini menjelaskan data pribadi apa yang dikumpulkan ${esc(b.name)}, untuk apa, dan hak Anda,
    sesuai Undang-Undang No. 27 Tahun 2022 tentang Pelindungan Data Pribadi.</p>

    <h2>1. Data yang kami kumpulkan</h2>
    <ul><li><b>Pembeli:</b> nama, email, nama perusahaan atau merek (opsional), nama proyek (opsional), dan riwayat pesanan.</li>
      <li><b>Musisi:</b> nama artis atau label, email, file lagu, dan informasi lagu.</li>
      <li><b>Waitlist:</b> data yang Anda isi di formulir pendaftaran.</li>
      <li><b>Pembayaran:</b> diproses oleh Midtrans. Kami hanya menerima status pembayaran dan nomor referensi, bukan data kartu atau rekening.</li>
      <li><b>Statistik pemakaian:</b> halaman yang dibuka, pencarian, lagu yang diputar, dan langkah checkout, terhubung ke kode acak di cookie <code>kv_vid</code>.
        Kami tidak menyimpan alamat IP dan tidak memakai pelacak pihak ketiga. Browser dengan pengaturan "Do Not Track" tidak dihitung.</li></ul>

    <h2>2. Untuk apa data dipakai</h2>
    <ul><li>Menerbitkan dan mengirim sertifikat lisensi, dan memverifikasinya.</li>
      <li>Memproses pembayaran dan bagi hasil kepada musisi.</li>
      <li>Menghubungi Anda tentang pesanan atau lagu Anda.</li>
      <li>Memperbaiki situs: melihat di langkah mana pengunjung berhenti, dan mencatat error supaya cepat diperbaiki.</li>
      <li>Memenuhi kewajiban hukum, misalnya pencatatan transaksi.</li></ul>

    <h2>3. Pihak lain</h2>
    <p>Kami tidak menjual data Anda. Data dibagikan hanya kepada penyedia layanan yang kami perlukan:
    Midtrans (pembayaran), penyedia hosting server, dan Google (formulir waitlist). Halaman verifikasi lisensi menampilkan nama dan
    perusahaan pemegang lisensi, tetapi tidak menampilkan email.</p>

    <h2>4. Penyimpanan</h2>
    <p>Data pesanan dan lisensi disimpan selama lisensi berlaku dan selama diwajibkan oleh aturan perpajakan dan pencatatan.
    Data lain dihapus jika tidak lagi diperlukan atau atas permintaan Anda.</p>

    <h2>5. Hak Anda</h2>
    <p>Anda dapat meminta salinan, perbaikan, atau penghapusan data Anda, dan menarik persetujuan, dengan email ke ${mail()}.
    Kami menjawab paling lambat 3 x 24 jam hari kerja.</p>

    <h2>6. Keamanan</h2>
    <p>Situs memakai HTTPS. Akses admin dilindungi token rahasia. Sertifikat lisensi ditandatangani secara digital supaya tidak bisa dipalsukan.</p>`);
}

export function refundPage() {
  return legal("Kebijakan Refund", `
    <p>Lisensi adalah produk digital yang langsung terbit setelah pembayaran. Karena itu refund hanya diberikan pada kondisi berikut.</p>

    <h2>Refund penuh diberikan jika</h2>
    <ul><li>Anda membayar dua kali untuk pesanan yang sama.</li>
      <li>Pembayaran berhasil tetapi lisensi tidak terbit dan kami tidak bisa memperbaikinya dalam 2 x 24 jam.</li>
      <li>Lagu ternyata tidak bisa dilisensikan secara sah (misalnya ada klaim hak cipta yang terbukti).</li>
      <li>Anda membatalkan dalam 7 hari setelah pembelian <b>dan</b> lagu belum dipakai atau dipublikasikan di konten apa pun.</li></ul>

    <h2>Refund tidak diberikan jika</h2>
    <ul><li>Lagu sudah dipakai di konten yang dipublikasikan.</li>
      <li>Lebih dari 7 hari sejak pembelian, kecuali karena kesalahan dari pihak kami.</li>
      <li>Anda salah memilih paket. Dalam kasus ini kami bisa membantu meng-upgrade paket dengan membayar selisih harga.</li></ul>

    <h2>Cara mengajukan</h2>
    <ol><li>Buka halaman pesanan Anda (link ada di email lisensi atau di Dashboard), pilih <b>Got a claim or a problem?</b>, lalu isi formulirnya. Bisa juga lewat email ke ${mail()} dengan nomor pesanan (ord_…) atau ID lisensi (KLV-…) dan alasannya.</li>
      <li>Kami menjawab dalam 2 x 24 jam hari kerja.</li>
      <li>Jika disetujui, dana dikembalikan lewat metode pembayaran asal melalui Midtrans, atau ke rekening Anda, dalam 7 sampai 14 hari kerja.</li>
      <li>Lisensi yang di-refund dibatalkan dan halaman verifikasinya akan menunjukkan status dibatalkan.</li></ol>`);
}

export function contactPage() {
  const rows = [
    ["Nama usaha", esc(b.name)],
    b.owner && ["Pengelola", esc(b.owner)],
    ["Email", mail()],
    b.whatsapp && ["WhatsApp", `<a href="https://wa.me/${esc(b.whatsapp.replace(/\D/g, ""))}">+${esc(b.whatsapp.replace(/\D/g, ""))}</a>`],
    b.instagram && ["Instagram", `<a href="https://instagram.com/${esc(b.instagram)}">@${esc(b.instagram)}</a>`],
    b.x && ["X", `<a href="https://x.com/${esc(b.x)}">@${esc(b.x)}</a>`],
    ["Alamat", esc(b.address || "Indonesia")],
    ["Jam layanan", "Senin sampai Jumat, 09.00 sampai 17.00 WIB"],
  ].filter(Boolean);
  return page("Kontak", `<div class="prose"><h1>Kontak</h1>
    <p>Ada pertanyaan soal lisensi, pembayaran, refund, atau ingin memasukkan lagu? Hubungi kami.</p>
    <div class="card"><table>${rows.map(([k, v]) => `<tr><th>${k}</th><td>${v}</td></tr>`).join("")}</table></div>
    <p class="mut">Untuk pesanan, sertakan nomor pesanan (ord_…) atau ID lisensi (KLV-…) supaya kami bisa cepat membantu.</p></div>`, "id");
}

export function mountLegal(app) {
  app.get("/harga", (_req, res) => res.send(pricingPage()));
  app.get("/syarat", (_req, res) => res.send(termsPage()));
  app.get("/privasi", (_req, res) => res.send(privacyPage()));
  app.get("/refund", (_req, res) => res.send(refundPage()));
  app.get("/kontak", (_req, res) => res.send(contactPage()));
  // English aliases, for reviewers and links that use the usual names.
  for (const [from, to] of [["/pricing", "/harga"], ["/terms", "/syarat"], ["/privacy", "/privasi"], ["/refund-policy", "/refund"], ["/contact", "/kontak"]]) {
    app.get(from, (_req, res) => res.redirect(301, to));
  }
}
