// Minimal SMTP client (implicit TLS, AUTH PLAIN) so Kliva can send through a Gmail account
// with an app password, without a verified domain or an extra dependency.
// Defaults: smtp.gmail.com:465. Env: SMTP_USER, SMTP_PASS, optional SMTP_HOST, SMTP_PORT.
import tls from "node:tls";
import { randomBytes } from "node:crypto";

export const smtpEnabled = () => Boolean(process.env.SMTP_USER && process.env.SMTP_PASS);

const b64 = (s) => Buffer.from(s).toString("base64");
const wrap = (s) => s.replace(/.{1,76}/g, "$&\r\n");
const encWord = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`);
const addrOf = (s) => (s.match(/<([^>]+)>/)?.[1] || s).trim();
const fromHeader = (s) => { const m = s.match(/^\s*(.*?)\s*<([^>]+)>\s*$/); return m && m[1] ? `${encWord(m[1].replace(/"/g, ""))} <${m[2]}>` : addrOf(s); };

export function buildMime({ from, to, subject, text, html, attachments = [] }) {
  const alt = "alt_" + randomBytes(8).toString("hex"), mix = "mix_" + randomBytes(8).toString("hex");
  const head = [`From: ${fromHeader(from)}`, `To: ${to}`, `Subject: ${encWord(subject)}`, `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${randomBytes(12).toString("hex")}@${addrOf(from).split("@")[1] || "kliva"}>`, "MIME-Version: 1.0"];
  const altPart = [`Content-Type: multipart/alternative; boundary="${alt}"`, "",
    `--${alt}`, "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "", wrap(b64(text || "")),
    `--${alt}`, "Content-Type: text/html; charset=UTF-8", "Content-Transfer-Encoding: base64", "", wrap(b64(html || "")), `--${alt}--`].join("\r\n");
  if (!attachments.length) return [...head, altPart].join("\r\n");
  const parts = attachments.map((a) => [`--${mix}`, `Content-Type: application/octet-stream; name="${a.filename}"`, "Content-Transfer-Encoding: base64",
    `Content-Disposition: attachment; filename="${a.filename}"`, "", wrap(Buffer.from(a.content).toString("base64"))].join("\r\n"));
  return [...head, `Content-Type: multipart/mixed; boundary="${mix}"`, "", `--${mix}`, altPart, ...parts, `--${mix}--`].join("\r\n");
}

export function smtpSend(msg, { host = process.env.SMTP_HOST || "smtp.gmail.com", port = Number(process.env.SMTP_PORT || 465),
  user = process.env.SMTP_USER, pass = process.env.SMTP_PASS || "", connect = tls.connect, timeoutMs = 20_000 } = {}) {
  pass = String(pass).replace(/\s+/g, ""); // Google shows app passwords as "abcd efgh ijkl mnop"
  const from = msg.from || `Kliva <${user}>`;
  const data = buildMime({ ...msg, from }).replace(/^\./gm, "..");
  const steps = [
    [null, 220], [`EHLO kliva`, 250], [`AUTH PLAIN ${b64(`\0${user}\0${pass}`)}`, 235],
    [`MAIL FROM:<${addrOf(from)}>`, 250], [`RCPT TO:<${addrOf(msg.to)}>`, 250], ["DATA", 354], [`${data}\r\n.`, 250], ["QUIT", 221],
  ];
  return new Promise((resolve, reject) => {
    const sock = connect({ host, port, servername: host });
    let buf = "", i = 0, done = false;
    const finish = (err) => { if (done) return; done = true; clearTimeout(t); sock.destroy(); err ? reject(err) : resolve({ sent: true }); };
    const t = setTimeout(() => finish(new Error("SMTP timeout")), timeoutMs);
    sock.setEncoding("utf8");
    sock.on("error", finish);
    sock.on("data", (chunk) => {
      buf += chunk;
      // a reply is complete when its last line is "NNN text" (not "NNN-text")
      const lines = buf.split("\r\n"); if (lines.at(-1) !== "") return;
      const last = lines.at(-2) || ""; if (!/^\d{3} /.test(last)) return;
      buf = "";
      const code = Number(last.slice(0, 3)), want = steps[i][1];
      if (code !== want) {
        if (steps[i][0] === "QUIT") return finish();
        return finish(new Error(`SMTP ${code} after ${String(steps[i][0] || "connect").split(" ")[0]}: ${last.slice(4, 200)}`));
      }
      i++;
      if (i >= steps.length) return finish();
      sock.write(steps[i][0] + "\r\n");
    });
    sock.on("close", () => (i >= steps.length - 1 ? finish() : finish(new Error("SMTP connection closed"))));
  });
}
