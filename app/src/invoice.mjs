// Invoices (Invoice / Kwitansi) for paid orders, in Indonesian with English under each heading,
// like the licence certificate. Numbering: INV/KLV/YYYYMM/0001, one sequence per month.
import PDFDocument from "pdfkit";
import { config, TIERS, TRUST } from "./config.mjs";

const idr = (n) => "Rp " + Number(n || 0).toLocaleString("id-ID");
const tgl = (iso) => new Date(iso).toLocaleDateString("id-ID", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Jakarta" });

// Split a price that includes PPN (PMK 131/2024: 12% on DPP nilai lain 11/12 of the selling price).
export function taxSplit(total, pkp = TRUST.pkp) {
  if (!pkp) return { pkp: false, base: total, dpp: null, ppn: 0 };
  const eff = TRUST.ppnRate * TRUST.dppFactor; // 0.11
  const base = Math.round(total / (1 + eff));
  return { pkp: true, base, dpp: Math.round(base * TRUST.dppFactor), ppn: total - base };
}

export const invoiceNumber = (period, seq) => `INV/KLV/${period}/${String(seq).padStart(4, "0")}`;

const PAY = { qris: "QRIS", gopay: "GoPay", shopeepay: "ShopeePay", bank_transfer: "Transfer virtual account", echannel: "Mandiri Bill", credit_card: "Kartu kredit/debit",
  cstore: "Alfamart / Indomaret", akulaku: "Akulaku", kredivo: "Kredivo", mock: "Mode uji (tanpa uang)" };
export const payLabel = (o) => PAY[o.payment_type] || PAY[o.provider] || (o.provider === "midtrans" ? "Midtrans" : o.provider || "-");

export async function invoicePdf(inv, o) {
  const doc = new PDFDocument({ size: "A4", margin: 56, info: { Title: `Invoice ${invoiceNumber(inv.period, inv.seq)}`, Author: "Kliva" } });
  const chunks = []; doc.on("data", (c) => chunks.push(c));
  const done = new Promise((r) => doc.on("end", () => r(Buffer.concat(chunks))));
  const B = config.business;
  const num = invoiceNumber(inv.period, inv.seq);

  doc.font("Helvetica-Bold").fontSize(26).fillColor("#060609").text("kliva", 56, 56);
  doc.font("Helvetica").fontSize(10).fillColor("#555").text("Invoice / Kwitansi", 56, 88);
  doc.font("Helvetica-Bold").fontSize(11).fillColor("#0a7d55").text("LUNAS  ·  PAID", 380, 60, { width: 160, align: "right" });
  doc.font("Helvetica").fontSize(9).fillColor("#333").text(num, 330, 78, { width: 210, align: "right" })
    .text(`Tanggal: ${tgl(inv.issued_at)}`, { width: 210, align: "right" })
    .text(`Dibayar: ${tgl(o.paid_at ? o.paid_at.replace(" ", "T") + (o.paid_at.includes("Z") ? "" : "Z") : inv.issued_at)}`, { width: 210, align: "right" });

  const col = (x, y, head, en, lines) => {
    doc.font("Helvetica-Bold").fontSize(9).fillColor("#060609").text(head, x, y, { continued: true }).font("Helvetica").fillColor("#999").text(`  ${en}`);
    doc.font("Helvetica").fontSize(9.5).fillColor("#333");
    lines.filter(Boolean).forEach((l) => doc.text(l, x, undefined, { width: 230 }));
  };
  col(56, 140, "Penjual", "Seller", [B.owner ? `${B.owner} (Kliva)` : B.name, B.address, B.npwp ? `NPWP ${B.npwp}` : null, B.email]);
  col(310, 140, "Ditagihkan kepada", "Bill to", [inv.bill_company, inv.bill_name, inv.bill_address, inv.bill_npwp ? `NPWP ${inv.bill_npwp}` : null, inv.bill_email]);

  // Line item table
  let y = 270;
  doc.moveTo(56, y).lineTo(540, y).strokeColor("#ddd").stroke();
  doc.font("Helvetica-Bold").fontSize(8.5).fillColor("#777").text("DESKRIPSI  ·  DESCRIPTION", 56, y + 8).text("JUMLAH  ·  AMOUNT", 380, y + 8, { width: 160, align: "right" });
  y += 26; doc.moveTo(56, y).lineTo(540, y).stroke();
  const t = TIERS[o.tier] || {};
  const what = o.kind === "custom" ? `Karya custom dan lisensi sinkronisasi ${t.name || o.tier}: "${o.title}" oleh ${o.artist}` : `Lisensi sinkronisasi ${t.name || o.tier}: "${o.title}" oleh ${o.artist}`;
  const x = taxSplit(inv.amount_idr, Boolean(inv.pkp));
  doc.font("Helvetica").fontSize(10).fillColor("#111").text(what, 56, y + 10, { width: 310 });
  const sub = [o.project && `Produksi: ${o.project}`, o.licence_id && `ID Lisensi: ${o.licence_id}`, `Pesanan: ${o.id}`].filter(Boolean).join("  ·  ");
  doc.fontSize(8.5).fillColor("#777").text(sub, 56, undefined, { width: 310 });
  doc.fontSize(10).fillColor("#111").text(idr(x.base), 380, y + 10, { width: 160, align: "right" });
  y = Math.max(doc.y, y + 40) + 12; doc.moveTo(56, y).lineTo(540, y).stroke();

  const sum = (k, v, bold = false) => { y += 8; doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(bold ? 11 : 9.5).fillColor(bold ? "#060609" : "#444").text(k, 300, y, { width: 140 }).text(v, 440, y, { width: 100, align: "right" }); y += bold ? 16 : 13; };
  if (x.pkp) { sum("Harga jual", idr(x.base)); sum("DPP nilai lain (11/12)", idr(x.dpp)); sum("PPN 12%", idr(x.ppn)); }
  if (o.refunded_idr) sum("Dikembalikan (refund)", `- ${idr(o.refunded_idr)}`);
  sum("Total dibayar", idr(inv.amount_idr), true);
  doc.font("Helvetica").fontSize(9).fillColor("#444").text(`Metode pembayaran: ${payLabel(o)}${o.provider_ref ? `  ·  Ref: ${String(o.provider_ref).slice(0, 40)}` : ""}`, 56, y + 14, { width: 484 });

  doc.moveDown(1.2).fontSize(8.5).fillColor("#555").text(x.pkp
    ? `Harga sudah termasuk PPN.${inv.faktur_number ? ` Faktur pajak: ${inv.faktur_number}.` : " Faktur pajak dapat diminta melalui halaman invoice."}`
    : "Penjual belum dikukuhkan sebagai Pengusaha Kena Pajak (PKP), sehingga transaksi ini tidak dipungut PPN dan tidak disertai faktur pajak. Invoice ini adalah bukti pembayaran yang sah.", { width: 484 });
  doc.moveDown(0.8).text(`Cek keaslian lisensi: ${config.baseUrl}/verify${o.licence_id ? `/${o.licence_id}` : ""}`, { width: 484 });
  doc.moveDown(0.4).font("Courier").fontSize(7).fillColor("#777").text(`${config.baseUrl}/order/${o.id}/invoice`);
  doc.end();
  return done;
}
