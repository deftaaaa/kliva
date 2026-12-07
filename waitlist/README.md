# Waitlist ke Google Sheets

Form waitlist di `website/index.html` mengirim data ke Google Apps Script, yang menyimpannya sebagai baris baru di Google Sheet. Gratis, tanpa server, dan datanya bisa langsung dibuka tim.

Kolom yang tersimpan: waktu, form (buyer/artist), nama, kontak (email atau WhatsApp), tipe dan kebutuhan (buyer), link musik dan hak (artist), halaman asal.

## Pasang (sekitar 5 menit)

1. Buat Google Sheet baru, misalnya "Kliva Waitlist".
2. Buka **Extensions > Apps Script**, hapus isi `Code.gs`, tempel isi file [`Code.gs`](Code.gs) dari folder ini, lalu simpan.
3. Klik **Deploy > New deployment**, pilih tipe **Web app**.
   - Execute as: **Me**
   - Who has access: **Anyone**
4. Klik **Deploy**, izinkan aksesnya, lalu salin **Web app URL** (berakhiran `/exec`).
5. Di `website/index.html`, isi `const WAITLIST_URL = "";` dengan URL tadi.

Tab "Waitlist" dibuat otomatis saat data pertama masuk.

Kalau browser login dengan beberapa akun Google dan Extensions > Apps Script error, buat script terpisah di script.google.com (pilih akun yang benar), lalu isi `SHEET_ID` di `Code.gs` dengan ID Sheet-nya.

URL Web App boleh ada di repo publik: siapa pun hanya bisa menambah baris, tidak bisa membaca isi Sheet. Kalau suatu saat dibanjiri spam, buat deployment baru dan ganti URL-nya.

Kalau `Code.gs` diubah, pakai **Deploy > Manage deployments > Edit > New version** supaya URL tetap sama.
