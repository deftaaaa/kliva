# Kliva app (MVP)

The first version of the licensing flow: an artist uploads a song, Kliva approves it, a buyer finds it with Grok search on the landing page, pays through Midtrans, and gets a signed licence PDF that anyone can verify.

```bash
cd app
npm install
ADMIN_TOKEN=change-me-to-something-long npm start   # http://localhost:3000
npm test
```

Node 22.13 or newer (uses the built-in `node:sqlite`, no database to install). Settings are in [.env.example](.env.example). With no keys set, everything still runs: search uses keywords and payments use a local test page.

## Flow

| Step | URL |
| --- | --- |
| Landing page, search wired to `/api/search` | `/` |
| Artist uploads a song (MP3/WAV, confirms both rights) | `/artist` |
| Kliva approves or rejects uploads, sees orders and the 70% artist share | `/admin?token=…` |
| Buyer picks a plan and pays | `/checkout/:songId` → Midtrans Snap |
| Midtrans tells us the payment settled | `POST /api/payments/midtrans/notify` |
| Order page with the licence download | `/order/:orderId` |
| Licence PDF with QR code | `/licences/:id.pdf` |
| Public verify page and JSON | `/verify/:id`, `/api/licences/:id` |
| Public key to check signatures offline | `/licence-public-key.pem` |

## How the licence is verifiable

When a payment settles, the server writes the licence terms as JSON (song, licensee, plan, term, territory, fee) and signs it with an Ed25519 key. The PDF carries the licence ID, the signature and a QR code to `/verify/:id`. The verify page re-checks the signature against the stored terms, so an edited database row or a fake ID shows as invalid. The signing key lives in `data/licence-signing-key.pem` unless `LICENSE_PRIVATE_KEY` is set; back it up, because losing it means old licences can only be checked against the database.

## Midtrans setup

1. Sign up at dashboard.sandbox.midtrans.com and copy the sandbox **Server Key** into `MIDTRANS_SERVER_KEY`.
2. In Settings → Payment → Notification URL, set `https://<your-domain>/api/payments/midtrans/notify`.
3. Set `BASE_URL` to your public URL so the "finish" redirect and the QR code point to it.

Notifications are checked with `SHA512(order_id + status_code + gross_amount + ServerKey)` and the amount must match the order.

## Not done yet

- No accounts or login. Artists are identified by email; the admin page uses a token.
- No email sending (licence link is shown on the order page only).
- No artist payouts; the 70% share is only recorded on each order.
- Licence text, prices and plan names are placeholders and need a lawyer's review.
- Files and the database are on local disk; production needs a persistent volume or object storage.

## Accounts and dashboards

- `/signup`, `/login`, `/forgot`: email + password accounts (scrypt hashes, HttpOnly session cookie). One account can buy and sell.
- `/dashboard`: buyers see every licence with PDF and verify links; artists see songs with review status, sales, their 70% share, balance owed and payouts. `/dashboard/profile` holds payout bank or e-wallet details.
- `/catalog` and `/songs/:id`: public catalog with AI brief search (Grok, keyword fallback) and genre/mood/text filters.
- Uploading at `/artist` needs an account. Checkout works without one; guest purchases join the account once its email is confirmed.
- `/admin/payouts?token=…`: what each artist is owed, their payout details, and a form to record a transfer (the artist gets an email).
- Emails go through Resend when `RESEND_API_KEY` is set, otherwise to the log.
- Music pages: `/artists/:id` public artist profile (photo, bio, city, links, verified badge, songs), song pages with cover art and credits (performer, writer, producer), catalog with cover tiles and a shared bottom player. Songs without cover art get generated holographic art. `/admin/artists?token=…` verifies artists.

## Custom requests (chat + quote)

Buyers can ask an artist for a custom version of a song (cut to length, no vocals, new lyrics, jingle) from the song page. Code: `src/custom.mjs`, tests: `test/custom.test.mjs`, design doc: https://claude.ai/artifact/HupJuXW8iFXdD3W6qVs4As

1. Buyer sends a brief (`/songs/:id/request`). Nothing is charged. Artist gets an email and has 72 hours to reply.
2. Artist and buyer chat at `/requests/:id`. Phone numbers, emails, chat-app links and @handles are hidden; other links too until payment.
3. Artist sends an offer card: price, days, revisions, licence tier. A new offer replaces the old one. Offers last 7 days.
4. Buyer pays through Midtrans (same checkout as fixed-price). The order has `kind = 'custom'`; the artist's 80% is **held** (not in their balance) and no licence is issued yet.
5. Artist uploads a preview and a full-quality file (stored in `DATA_DIR/private`, never under `/media`). The buyer can only stream the preview.
6. Buyer accepts, asks for a revision (up to the offer's count), or stays silent for 3 days (auto-accept). On acceptance the signed licence is issued (with the custom description and the file's SHA-256), the full file unlocks and the artist's share is released.
7. Problems: the artist can cancel (buyer refunded), the buyer can cancel when the work is 3+ days late, and either side can open a dispute while the money is held. `/admin/requests?token=…` lists disputes (release, partial or full refund), refunds to send and reported messages.

Refunds are recorded, not sent automatically: refund card, e-wallet and QRIS payments in the Midtrans dashboard; bank-transfer (VA) payments need a manual transfer. Artist settings are at `/dashboard/custom`. Commission (20%) and timers are in `CUSTOM` in `src/config.mjs`; only the 20% is decided, the rest are defaults.
