// Licence issuing: an Ed25519-signed JSON payload, rendered to a PDF with a QR code that points to
// the public verify page. Anyone can also check the signature offline with the public key at
// /licence-public-key.pem.
import { generateKeyPairSync, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import PDFDocument from "pdfkit";
import QRCode from "qrcode";
import { config, TIERS } from "./config.mjs";
import { newId } from "./db.mjs";
import { AGREEMENT_VERSION, AGREEMENT_PATH } from "./agreement.mjs";

let keys;
export function signingKeys() {
  if (keys) return keys;
  let pem = config.licensePrivateKey.replace(/\\n/g, "\n");
  if (!pem) {
    const file = path.join(config.dataDir, "licence-signing-key.pem");
    if (!existsSync(file)) {
      mkdirSync(config.dataDir, { recursive: true });
      const { privateKey } = generateKeyPairSync("ed25519");
      writeFileSync(file, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
    }
    pem = readFileSync(file, "utf8");
  }
  const privateKey = createPrivateKey(pem);
  const publicKey = createPublicKey(privateKey);
  keys = { privateKey, publicKey, publicPem: publicKey.export({ type: "spki", format: "pem" }) };
  return keys;
}

export const signPayload = (payloadJson) => sign(null, Buffer.from(payloadJson), signingKeys().privateKey).toString("base64url");
export const verifyPayload = (payloadJson, sig) => {
  try { return verify(null, Buffer.from(payloadJson), signingKeys().publicKey, Buffer.from(sig, "base64url")); }
  catch { return false; }
};

// Issue the licence for a paid order. Idempotent: a second call returns the existing licence.
// extra: for custom orders, { request_id, description, deliverable_sha256 } goes into the signed payload.
export function issueLicence(db, orderId, extra = null) {
  const existing = db.prepare("SELECT * FROM licences WHERE order_id = ?").get(orderId);
  if (existing) return existing;
  const o = db.prepare(`SELECT o.*, s.title, s.id AS sid, a.name AS artist FROM orders o
    JOIN songs s ON s.id = o.song_id JOIN artists a ON a.id = s.artist_id WHERE o.id = ?`).get(orderId);
  if (!o || o.status !== "paid") throw new Error("Order is not paid");
  const tier = TIERS[o.tier];
  const id = newId("KLV").replace("KLV_", "KLV-");
  const payload = JSON.stringify({
    v: 1, licence_id: id, order_id: o.id, issued_at: new Date().toISOString(),
    licensor: config.business?.owner ? `${config.business.owner} (Kliva)` : "Kliva",
    agreement: { version: AGREEMENT_VERSION, url: `${config.baseUrl}${AGREEMENT_PATH}` },
    song: { id: o.sid, title: o.title, artist: o.artist },
    rights: ["composition", "master recording"],
    licensee: { name: o.buyer_name, email: o.buyer_email, company: o.buyer_company || null },
    project: o.project || null,
    tier: o.tier, usage: tier.usage, term: tier.term, territory: "Worldwide",
    usage_id: tier.usageId, term_id: tier.termId, excluded_id: tier.excludedId,
    exclusive: false, amount_idr: o.amount_idr,
    ...(extra ? { custom: extra } : {}),
  });
  const signature = signPayload(payload);
  db.prepare("INSERT INTO licences (id, order_id, payload, signature) VALUES (?, ?, ?, ?)").run(id, o.id, payload, signature);
  return db.prepare("SELECT * FROM licences WHERE id = ?").get(id);
}

export function checkLicence(row) {
  if (!row) return { found: false };
  const signatureOk = verifyPayload(row.payload, row.signature);
  return { found: true, valid: signatureOk && row.status === "valid", signatureOk, status: row.status, licence: JSON.parse(row.payload) };
}

const idr = (n) => "Rp " + n.toLocaleString("id-ID");

// Certificate in Indonesian (UU 24/2009 Pasal 31), with English in grey under each heading.
export async function licencePdf(row) {
  const L = JSON.parse(row.payload);
  const t = TIERS[L.tier] || {};
  const verifyUrl = `${config.baseUrl}/verify/${L.licence_id}`;
  const qr = await QRCode.toBuffer(verifyUrl, { margin: 1, width: 300 });
  const doc = new PDFDocument({ size: "A4", margin: 56, info: { Title: `Sertifikat Lisensi Kliva ${L.licence_id}`, Author: "Kliva" } });
  const chunks = []; doc.on("data", (c) => chunks.push(c));
  const done = new Promise((r) => doc.on("end", () => r(Buffer.concat(chunks))));

  doc.font("Helvetica-Bold").fontSize(26).fillColor("#060609").text("kliva", 56, 56);
  doc.font("Helvetica").fontSize(10).fillColor("#555").text("Sertifikat Lisensi Musik  ·  Music licence certificate", 56, 88);
  doc.image(qr, 440, 50, { width: 100 });
  doc.fontSize(8).text("Pindai untuk verifikasi", 440, 152, { width: 100, align: "center" });

  doc.fillColor("#060609").font("Helvetica-Bold").fontSize(16).text(`"${L.song.title}" oleh ${L.song.artist}`, 56, 190);
  doc.font("Helvetica").fontSize(10).fillColor("#333").moveDown(0.3).text(`ID Lisensi: ${L.licence_id}`);
  doc.text(`Tanggal terbit: ${L.issued_at.slice(0, 10)}   ·   Pesanan: ${L.order_id}`);

  const row2 = (k, en, v) => {
    doc.moveDown(0.6).font("Helvetica-Bold").fontSize(10).fillColor("#060609").text(k, { continued: Boolean(en) });
    if (en) doc.font("Helvetica").fontSize(8).fillColor("#999").text(`   ${en}`);
    doc.font("Helvetica").fontSize(10).fillColor("#333").text(v);
  };
  doc.moveDown(1);
  row2("Pemberi Lisensi", "Licensor", L.licensor || "Kliva");
  row2("Pemegang Lisensi", "Licensee", [L.licensee.name, L.licensee.company, L.licensee.email].filter(Boolean).join(" · "));
  if (L.project) row2("Produksi", "Production", L.project);
  if (L.custom) row2("Karya custom", "Custom work", `${L.custom.description}${L.custom.deliverable_sha256 ? `\nSHA-256 file hasil: ${L.custom.deliverable_sha256}` : ""}`);
  row2("Hak yang diberikan", "Rights granted", "Lisensi sinkronisasi non-eksklusif atas Ciptaan (komposisi dan lirik) dan Fonogram (rekaman master) Lagu ini, untuk satu Produksi.");
  row2(`Tier: ${t.name || L.tier}`, "Plan", L.usage_id || t.usageId || L.usage);
  row2("Jangka waktu", "Term", L.term_id || t.termId || L.term);
  if (L.excluded_id || t.excludedId) row2("Tidak termasuk", "Not included", L.excluded_id || t.excludedId);
  row2("Wilayah", "Territory", "Seluruh dunia");
  row2("Biaya", "Fee paid", idr(L.amount_idr));
  row2("Dilarang", "Not allowed", "Menjual atau melisensikan ulang Lagu secara terpisah, mendaftarkannya ke Content ID, memakainya untuk melatih AI, atau dalam konten politik, SARA, atau yang melanggar hukum.");

  const ag = L.agreement;
  doc.moveDown(1.5).font("Helvetica").fontSize(8.5).fillColor("#444")
    .text(ag ? `Lisensi ini tunduk pada Perjanjian Lisensi Sinkronisasi Kliva versi ${ag.version} yang disetujui Pemegang Lisensi saat pembelian, tersedia di ${ag.url}.`
      : "Lisensi ini diterbitkan sebelum Perjanjian Lisensi versi 1.0 dan tunduk pada syarat yang berlaku saat pembelian.");
  doc.moveDown(0.8).font("Courier").fontSize(7).fillColor("#555")
    .text(`Verifikasi: ${verifyUrl}`).text(`Tanda tangan Ed25519: ${row.signature}`);
  doc.end();
  return done;
}
