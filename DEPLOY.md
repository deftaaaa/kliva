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
| `RESEND_API_KEY` | optional | sends emails (licence PDF to buyers, email confirmation, password reset, "song approved", sale and payout notices) through [Resend](https://resend.com). Without it emails are only written to the server log |
| `EMAIL_FROM` | with Resend (Actions **variable**) | sender, e.g. `Kliva <hello@yourdomain>`; the domain must be verified in Resend |

3. Optional **variables**: `FLY_APP` (default `kliva`, change if the name is taken) and `BASE_URL` (default `https://<app>.fly.dev`, set it when you add your own domain).
4. Actions → "Deploy to Fly.io" → Run workflow, or just merge to `main`.
5. In the Midtrans sandbox dashboard set the Notification URL to `https://<app>.fly.dev/api/payments/midtrans/notify`.

## Data

The SQLite database, uploaded songs and the licence signing key live on the Fly volume `kliva_data` at `/data`. Back up `/data/licence-signing-key.pem` once (`fly ssh sftp get /data/licence-signing-key.pem`), because losing it means old licences can only be checked against the database.
