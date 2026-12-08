# Deploying Kliva

One container on [Fly.io](https://fly.io) serves both the landing page (`website/`) and the licensing app (`app/`), in Singapore (`sin`). Fly's free plan covers $5 of usage a month, which this setup (one small machine that sleeps when idle, 1 GB volume) fits inside.

Every push to `main` runs the tests and deploys through [.github/workflows/deploy.yml](.github/workflows/deploy.yml). The first run creates the Fly app and its volume by itself.

## One-time setup (owner only)

1. Make a Fly.io account and create a deploy token: `fly tokens create org personal` or Dashboard → Tokens.
2. In GitHub → Settings → Secrets and variables → Actions, add these **secrets**:

| Secret | Required | What it is |
| --- | --- | --- |
| `FLY_API_TOKEN` | yes | the Fly token from step 1 |
| `ADMIN_TOKEN` | yes | 16+ random characters, opens `/admin?token=…` |
| `MIDTRANS_SERVER_KEY` | for checkout | sandbox Server Key (`SB-Mid-server-…`). Without it checkout is off in production |
| `XAI_API_KEY` | optional | Grok search; without it search uses keywords |
| `SMTP_PASS` | recommended | Google **app password** of the Kliva Gmail (`musickliva@gmail.com`, change with the Actions variable `SMTP_USER`). Sends all emails (email confirmation, password reset, licence PDFs, sale and payout notices) through Gmail, no domain needed. Make it at https://myaccount.google.com/apppasswords (needs 2-Step Verification). Gmail allows about 500 emails a day |
| `RESEND_API_KEY` | optional, alternative | sends emails (licence PDF to buyers, email confirmation, password reset, "song approved", sale and payout notices) through [Resend](https://resend.com). Without it emails are only written to the server log |
| `BACKUP_PASSPHRASE` | optional | encrypts the nightly backup; without it `ADMIN_TOKEN` is used |
| `EMAIL_FROM` | with Resend (Actions **variable**) | sender, e.g. `Kliva <hello@yourdomain>`; the domain must be verified in Resend |

3. Optional **variables**: `FLY_APP` (default `kliva`, change if the name is taken) and `BASE_URL` (default `https://<app>.fly.dev`, set it when you add your own domain). Also optional: `ALERT_EMAIL` (where error and downtime emails go, default the contact email) and `GOOGLE_SITE_VERIFICATION` (the code from Google Search Console's "HTML tag" method).
4. Actions → "Deploy to Fly.io" → Run workflow, or just merge to `main`.
5. In the Midtrans sandbox dashboard set the Notification URL to `https://<app>.fly.dev/api/payments/midtrans/notify`.

## Data

The SQLite database, uploaded songs and the licence signing key live on the Fly volume `kliva_data` at `/data`. The nightly backup (below) includes the signing key, because losing it means old licences can only be checked against the database.

## Monitoring, analytics and SEO

- **Errors**: server crashes and browser errors are stored and listed at `/admin/health?token=…`. Each new kind of error is emailed to `ALERT_EMAIL` at most once an hour (needs `RESEND_API_KEY`).
- **Uptime**: [.github/workflows/uptime.yml](.github/workflows/uptime.yml) checks the site every 30 minutes. A failed run emails the repo owner (GitHub) and `ALERT_EMAIL` (Resend).
- **Analytics**: `/admin/analytics?token=…` shows the funnel from first visit to paid, traffic sources, searches with no results and the most viewed songs. First-party only: no IP addresses, no third-party scripts. Tag links you share with `?utm_source=instagram` (or `?ref=…`) to see which channel brings buyers.
- **SEO**: `/sitemap.xml`, `/robots.txt`, and description, canonical, Open Graph and schema.org data on the landing page, catalog, songs and artists. Submit `https://<domain>/sitemap.xml` in Google Search Console once.

## Backups

Three layers, nothing to do by hand:

1. **Daily database copy on the server**: `/data/backups/kliva-<time>.db`, last 14 kept. "Back up now" on `/admin/health`.
2. **Nightly off-site copy**: [.github/workflows/backup.yml](.github/workflows/backup.yml) downloads the database and the licence signing key at 02:00 WIB, encrypts them and keeps them 30 days under Actions → "Nightly backup" → Artifacts.
3. **Fly volume snapshots**: daily, kept 14 days (set by the deploy workflow). These include uploaded audio and images.

### Restore from a backup

From a nightly artifact (download and unzip it first):

```sh
openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -in kliva-backup-YYYY-MM-DD.tar.gz.enc -out backup.tar.gz   # passphrase: BACKUP_PASSPHRASE or ADMIN_TOKEN
tar -xzf backup.tar.gz            # kliva.db, licence-signing-key.pem
fly ssh sftp shell -a kliva       # put kliva.db /data/kliva.db.restore ; put licence-signing-key.pem /data/licence-signing-key.pem
fly ssh console -a kliva -C "sh -c 'mv /data/kliva.db.restore /data/kliva.db && rm -f /data/kliva.db-wal /data/kliva.db-shm'"
fly machine restart -a kliva
```

From a server copy: `fly ssh console -a kliva -C "sh -c 'cp /data/backups/<file>.db /data/kliva.db && rm -f /data/kliva.db-wal /data/kliva.db-shm'"`, then restart. Whole disk: `fly volumes snapshots list <volume id>`, then `fly volumes create kliva_data --snapshot-id <id> -a kliva` and move the machine to it.
