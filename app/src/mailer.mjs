// Transactional email. Two transports:
// - Gmail SMTP: SMTP_USER (e.g. musickliva@gmail.com) + SMTP_PASS (a Google app password). Works without a domain.
// - Resend (https://resend.com): RESEND_API_KEY + EMAIL_FROM on a domain verified in Resend.
// SMTP wins when both are set. Without either, emails are printed to the server log, so nothing breaks in development.
import { config } from "./config.mjs";
import { esc } from "./views.mjs";
import { smtpEnabled, smtpSend } from "./smtp.mjs";

export const emailEnabled = () => smtpEnabled() || Boolean(process.env.RESEND_API_KEY);
export const emailTransport = () => (smtpEnabled() ? "gmail" : process.env.RESEND_API_KEY ? "resend" : null);
export const outbox = []; // last emails, for tests and the dev log

export async function sendEmail({ to, subject, text, html, attachments }, { fetchImpl = fetch, smtpImpl = smtpSend } = {}) {
  const msg = { to, subject, text };
  outbox.push(msg); if (outbox.length > 50) outbox.shift();
  if (!emailEnabled()) { console.log(`[email not sent: no SMTP_USER/SMTP_PASS or RESEND_API_KEY] to=${to} subject="${subject}"\n${text}`); return { sent: false }; }
  if (smtpEnabled()) {
    try {
      const from = process.env.EMAIL_FROM && process.env.EMAIL_FROM.includes(process.env.SMTP_USER) ? process.env.EMAIL_FROM : `Kliva <${process.env.SMTP_USER}>`;
      return await smtpImpl({ from, to, subject, text, html: html || textToHtml(text), attachments });
    } catch (e) { console.error("sendEmail (smtp) failed:", e.message); return { sent: false, error: e.message }; }
  }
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
