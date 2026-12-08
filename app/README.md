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
- Emails go through Gmail SMTP when `SMTP_USER` + `SMTP_PASS` are set, else Resend when `RESEND_API_KEY` is set, otherwise to the log.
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

## Buyer trust (src/trust.mjs)

- **Reviews**: after a custom request is completed the buyer rates the creator 1 to 5 stars, can edit for 30 days, and the creator can reply once publicly. Shown on the artist page, the song's custom-version card and the artist dashboard. Admin can hide a review at `/admin/trust`.
- **Help, claims and refunds** on every paid order (`/order/:id/help`): copyright claim (goes to the artist to release), licence not issued, double charge, cancel within 7 days if the song wasn't used, other. Admin decides at `/admin/trust`; a full refund revokes the licence (verify page shows it), removes allowlisted channels and drops the sale from the artist's earnings. Unfinished custom work keeps its own dispute flow in the chat.
- **Invoices** (`/order/:id/invoice`): Invoice / Kwitansi PDF numbered `INV/KLV/YYYYMM/0001` per month, with the buyer's company, NPWP (15 or 16 digits) and address, saved to `/dashboard/billing` for next time. Not PKP by default: no PPN, faktur pajak requests are only recorded. Set `TAX_PKP=true` once Kliva is a PKP: prices are then treated as including PPN 12% on DPP nilai lain 11/12 (check with an accountant) and the admin enters the Coretax faktur number. `BUSINESS_NPWP` prints Kliva's NPWP.
- **YouTube Content ID allowlist**: artists say per song whether it is registered with Content ID (upload form and `/dashboard/content-id`). Buyers add a channel at checkout, in `/dashboard/billing` (added to every new licence automatically), or later at `/order/:id/youtube` (max 3 per licence). Songs not in Content ID are cleared at once; otherwise the artist allowlists the channel in their distributor and marks it done, and Kliva sees overdue ones after 48 hours. Allowlisted channels appear on the public verify page. No distributor offers an API for this, so the artist step is manual.

## Notifications, saved songs and the phone app

- **Notifications** (`src/notify.mjs`, `src/inbox.mjs`): one `notify(db, {...})` call writes to the in-app inbox (bell in the nav, `/notifications`) and sends email, WhatsApp and a push notification, each only if the person has it on in `/dashboard/notifications`. Wired today for: licence issued (buyer), sale (artist), upload approved/rejected (artist), payout sent (artist). Custom request updates (`kind: "request"`) go through it too.
- **WhatsApp**: people add their number in `/dashboard/notifications` and confirm it with a 6-digit code sent on WhatsApp. Set `WHATSAPP_PROVIDER=fonnte` + `FONNTE_TOKEN` (fastest start), or `meta` + `WHATSAPP_TOKEN` + `WHATSAPP_PHONE_ID` for the official Cloud API (needs an approved utility template named `kliva_update` with three body variables: title, text, link). Without a provider, messages go to the log. WhatsApp texts are in Indonesian.
- **Push**: the service worker shows notifications when the app is closed. VAPID keys are generated into the data volume on first run (or set `VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY`). iPhone needs Kliva added to the Home Screen first (iOS 16.4+).
- **Saved songs** (`src/favorites.mjs`): heart on every song saves to "Favorites"; `/collections` for project collections ("Ramadan campaign"), with ideas based on what's inside. Saves per song: `SELECT COUNT(DISTINCT user_id) FROM collection_songs WHERE song_id = ?`.
- **Similar songs**: on each song page and at `/api/songs/:id/similar`. Scores genre, mood, shared tags, tempo within 8–20 BPM, and "saved together" by the same people.
- **Installable app** (`src/pwa.mjs`): `/manifest.webmanifest`, `/sw.js`, icons in `public/icons`, `/offline`, and `/app` with install steps. Only public pages are cached for offline use; dashboards, payments and APIs never are.
