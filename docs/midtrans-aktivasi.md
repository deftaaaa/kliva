# Checklist aktivasi production Midtrans untuk Kliva

Status per 7 Desember 2026: akun Midtrans masih sandbox, checkout ke Snap sandbox sudah jalan di https://kliva.fly.dev.

## Rekomendasi: daftar sebagai perorangan dulu

| | Perorangan | PT / CV / PT Perorangan |
|---|---|---|
| Dokumen | KTP + NPWP pemilik | Akta + SK Kemenkumham, KTP & NPWP direktur, NPWP perusahaan, NIB |
| Rekening pencairan | atas nama di KTP | atas nama perusahaan |
| Metode bayar awal | VA bank, GoPay, QRIS | sama, ditambah lebih mudah untuk kartu |
| Waktu siap | bisa hari ini | PT Perorangan ±1 sampai 3 hari lewat AHU + OSS, PT biasa lebih lama |

Perorangan cukup untuk validasi (QRIS, GoPay dan VA menutup sebagian besar pembeli Indonesia). Upgrade ke PT Perorangan atau PT saat butuh kartu kredit, faktur pajak, atau kontrak dengan brand besar.

## Yang harus Rafael siapkan (tidak bisa dikerjakan Claude)

1. **Foto KTP** yang jelas (asli, bukan fotokopi).
2. **NPWP** (kartu atau nomor; sejak 2024 NIK bisa dipakai sebagai NPWP jika sudah dipadankan).
3. **Rekening bank atas nama yang sama dengan KTP**, untuk pencairan dana. Siapkan foto halaman depan buku tabungan atau screenshot m-banking jika diminta.
4. **Nomor HP** untuk akun Midtrans yang belum pernah dipakai di Midtrans, GoBiz, GoFood atau GoPay merchant.
5. **Alamat usaha** (boleh alamat rumah) yang sama dengan yang diisi di form Midtrans. Sebelum submit, isi GitHub Variables (Settings > Secrets and variables > Actions > Variables) `BUSINESS_OWNER`, `BUSINESS_ADDRESS`, dan opsional `CONTACT_WHATSAPP`, `CONTACT_INSTAGRAM`, lalu jalankan ulang deploy, supaya halaman Kontak lengkap.
6. **Mengunggah dokumen sendiri** di dashboard Midtrans (banner "One more step! Complete your registration process here").

## Yang sudah disiapkan di website (PR ini)

- [x] Harga dalam Rupiah di halaman utama dan di `/harga` (Midtrans mewajibkan harga IDR)
- [x] Informasi produk jelas: apa yang dijual, isi tiap paket, cara beli, cara lisensi dikirim
- [x] Syarat & Ketentuan `/syarat`
- [x] Kebijakan Privasi `/privasi` (merujuk UU PDP No. 27/2022)
- [x] Kebijakan Refund `/refund`
- [x] Kontak `/kontak` (email Kliva, X; WhatsApp, alamat dan nama pemilik bisa diisi lewat secret)
- [x] Tautan semua halaman di footer setiap halaman, dan persetujuan Syarat/Refund di halaman checkout
- [x] URL notifikasi pembayaran sudah ada: `/api/payments/midtrans/notify`

## Isi form pendaftaran Midtrans (saran jawaban)

- **Nama usaha / brand:** Kliva
- **Kategori:** Produk digital / Hiburan (lisensi musik)
- **URL website:** https://kliva.fly.dev (lebih baik domain sendiri, misalnya kliva.id, sebelum submit)
- **Deskripsi:** Marketplace lisensi musik. Pembeli (kreator, UMKM, agensi) membeli lisensi penggunaan lagu dari musisi indie untuk konten dan iklan. Sertifikat lisensi PDF terbit otomatis setelah pembayaran.
- **Perkiraan transaksi:** Rp 149.000 sampai Rp 4.990.000 per transaksi

## Hal yang perlu diwaspadai

- Midtrans melarang "platform yang menagih pembayaran untuk sub-merchant tidak terdaftar". Karena itu Syarat & Ketentuan menulis Kliva sebagai pihak yang memberi lisensi atas namanya sendiri berdasarkan perjanjian dengan musisi, lalu membayar bagi hasil. Perjanjian artis harus konsisten dengan ini.
- Midtrans juga melarang produk yang melanggar HAKI, jadi proses review lagu dan klaim hak cipta (`/syarat` bagian 5) penting saat reviewer bertanya.
- Akun Midtrans yang sekarang dibuat dengan email pribadi; boleh dipakai terus, tetapi dokumen yang diunggah harus atas nama pemilik akun.

## Setelah disetujui

1. Di dashboard: switch environment ke **Production**, isi General Settings.
2. Configuration: Payment Notification URL `https://kliva.fly.dev/api/payments/midtrans/notify`, tes harus balas 200.
3. Ambil **Server Key production**, ganti GitHub secret `MIDTRANS_SERVER_KEY` dengan key itu, dan ubah `MIDTRANS_PRODUCTION` di `fly.toml` menjadi `"true"` (Claude bisa buat PR-nya). Deploy berjalan otomatis.
4. Lakukan transaksi asli minimal **Rp 10.000** untuk tes (perlu paket uji murah sementara atau refund manual).

## Sumber

- https://docs.midtrans.com/docs/what-are-the-legal-documents-required-for-midtrans-account-registration
- https://docs.midtrans.com/docs/what-are-the-website-or-application-criterias-for-registering-a-midtrans-account
- https://docs.midtrans.com/docs/can-all-types-of-businesses-accept-payments-through-midtrans
- https://docs.midtrans.com/docs/how-do-i-migrate-my-account-from-sandbox-to-production
- https://dewatatech.com/en/panduan-akun-midtrans (panduan pihak ketiga: urutan aktivasi, metode bayar awal)
