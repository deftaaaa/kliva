// Transactional email through Resend (https://resend.com/docs/api-reference/emails/send-email).
// Set RESEND_API_KEY and EMAIL_FROM (e.g. "Kliva <hello@kliva.id>", on a domain verified in Resend).
// Without a key, emails are printed to the server log instead, so nothing breaks in development.
import { config } from "./config.mjs";
import { esc } from "./views.mjs";

export const emailEnabled = () => Boolean(process.env.RESEND_API_KEY);
export const outbox = []; // last emails, for tests and the dev log

export async function sendEmail({ to, subject, text, html, attachments }, { fetchImpl = fetch } = {}) {
  const msg = { to, subject, text };
  outbox.push(msg); if (outbox.length > 50) outbox.shift();
  if (!emailEnabled()) { console.log(`[email not sent: RESEND_API_KEY missing] to=${to} subject="${subject}"\n${text}`); return { sent: false }; }
  try {
    const res = await fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: process.env.EMAIL_FROM || "Kliva <onboarding@resend.dev>", to: [to], subject, text, html: html || textToHtml(text),
        attachments: attachments?.map((a) => ({ filename: a.filename, content: a.content.toString("base64") })) }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`Resend ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return { sent: true };
  } catch (e) { console.error("sendEmail failed:", e.message); return { sent: false, error: e.message }; }
}

const textToHtml = (t) => `<div style="font:15px/1.6 system-ui,sans-serif;color:#111;max-width:560px">${esc(t)
  .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>').replace(/\n/g, "<br>")}</div>`;

const sign = "\n\nKliva\nMusic licensing for ads and creators\n" + config.baseUrl;

export const mails = {
  verify: (u, token) => ({ to: u.email, subject: "Confirm your email for Kliva",
    text: `Hi ${u.name},\n\nConfirm your email so we can send your licences and payouts to the right place:\n${config.baseUrl}/verify-email/${token}\n\nThis link works for 7 days.${sign}` }),
  reset: (u, token) => ({ to: u.email, subject: "Reset your Kliva password",
    text: `Hi ${u.name},\n\nSomeone asked to reset your Kliva password. If it was you, open this link within 2 hours:\n${config.baseUrl}/reset/${token}\n\nIf it wasn't you, ignore this email.${sign}` }),
  licence: (o, lic, pdf) => ({ to: o.buyer_email, subject: `Your licence for "${o.title}"`,
    text: `Hi ${o.buyer_name},\n\nThanks for licensing "${o.title}". Your licence ${lic.id} is attached as a PDF.\n\nDownload again: ${config.baseUrl}/licences/${lic.id}.pdf\nAnyone can check it: ${config.baseUrl}/verify/${lic.id}\nAll your licences: ${config.baseUrl}/dashboard${sign}`,
    attachments: pdf ? [{ filename: `kliva-licence-${lic.id}.pdf`, content: pdf }] : undefined }),
  songReviewed: (a, song, status, note) => ({ to: a.email, subject: status === "live" ? `"${song.title}" is live on Kliva` : `"${song.title}" was not approved`,
    text: status === "live"
      ? `Hi ${a.name},\n\n"${song.title}" passed review and is now live in Kliva search and the catalog:\n${config.baseUrl}/songs/${song.id}\n\nTrack sales and earnings in your dashboard: ${config.baseUrl}/dashboard${sign}`
      : `Hi ${a.name},\n\nWe couldn't approve "${song.title}" this time.${note ? `\n\nReason: ${note}` : ""}\n\nYou can upload a new version from your dashboard: ${config.baseUrl}/dashboard${sign}` }),
  sale: (a, o, share) => ({ to: a.email, subject: `You made a sale: "${o.title}"`,
    text: `Hi ${a.name},\n\n"${o.title}" was just licensed (${o.tierName} plan). Your share: Rp ${share.toLocaleString("id-ID")}.\n\nSee your earnings: ${config.baseUrl}/dashboard${sign}` }),
  custom: (to, subject, text) => ({ to, subject, text: text + sign }),
  payout: (a, p) => ({ to: a.email, subject: "Kliva sent your payout",
    text: `Hi ${a.name},\n\nWe sent Rp ${p.amount_idr.toLocaleString("id-ID")} to your account.${p.reference ? ` Transfer reference: ${p.reference}.` : ""}\n\nDetails in your dashboard: ${config.baseUrl}/dashboard${sign}` }),
};
