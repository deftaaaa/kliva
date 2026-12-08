// Central config. Every value can be set with an environment variable.
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const env = process.env;

export const config = {
  root,
  port: Number(env.PORT || 3000),
  baseUrl: (env.BASE_URL || `http://localhost:${env.PORT || 3000}`).replace(/\/$/, ""),
  dataDir: env.DATA_DIR || path.join(root, "data"),
  websiteFile: path.resolve(root, "..", "website", "index.html"),
  seedCatalog: path.resolve(root, "..", "grok-search", "catalog.json"),
  adminToken: env.ADMIN_TOKEN || "",
  xaiKey: env.XAI_API_KEY || "",
  grokModel: env.GROK_MODEL || "grok-4.7",
  midtrans: {
    serverKey: env.MIDTRANS_SERVER_KEY || "",
    production: env.MIDTRANS_PRODUCTION === "true",
  },
  // Mock payments are only allowed when no real gateway is configured and we are not in production.
  allowMockPayments: !env.MIDTRANS_SERVER_KEY && env.NODE_ENV !== "production",
  licensePrivateKey: env.LICENSE_PRIVATE_KEY || "",
  // Business identity shown on /kontak and the legal pages (Midtrans checks these). Set real values in Fly secrets.
  business: {
    name: env.BUSINESS_NAME || "Kliva",
    owner: env.BUSINESS_OWNER || "", // legal name of the person or company that runs Kliva
    address: env.BUSINESS_ADDRESS || "",
    email: env.CONTACT_EMAIL || "musickliva@gmail.com",
    whatsapp: env.CONTACT_WHATSAPP || "", // e.g. 62812xxxxxxx
    instagram: env.CONTACT_INSTAGRAM || "",
    x: env.CONTACT_X || "KlivaMusic",
    npwp: env.BUSINESS_NPWP || "", // shown on invoices once set
  },
  artistShare: 0.7, // README: early partners get 70% for their first 12 months
};

// Licence tiers. Prices are still Rafael's to confirm. Indonesian scope (usageId, termId, excludedId)
// follows Lampiran A of the buyer licence agreement (/lisensi, src/agreement.mjs).
export const TIERS = {
  creator: {
    name: "Creator",
    priceIdr: 149_000,
    usage: "Organic content on the licensee's own social media and YouTube channels, one production (no paid ads).",
    term: "Publish within 12 months; stays up on that channel for good",
    usageId: "Konten organik di kanal media sosial dan YouTube milik Pemegang Lisensi sendiri, satu Produksi",
    termId: "Masa Publikasi 12 bulan. Produksi boleh tetap tayang selamanya di kanal tersebut",
    excludedId: "Iklan berbayar, boosting, konten untuk klien, TV, OOH",
  },
  business: {
    name: "Business",
    priceIdr: 1_490_000,
    usage: "Organic content and paid digital ads (social, YouTube, websites) for one brand, one production and its cut-downs.",
    term: "Publish within 12 months; paid ads run for 12 months from issue",
    usageId: "Konten organik dan iklan digital berbayar (media sosial, YouTube, situs web) untuk satu merek, satu Produksi beserta versi potongnya",
    termId: "Masa Publikasi 12 bulan. Organik: selamanya. Iklan berbayar: 12 bulan sejak tanggal terbit",
    excludedId: "TV, radio, bioskop, OOH, in-store",
  },
  campaign: {
    name: "Campaign",
    priceIdr: 4_990_000,
    usage: "One campaign for one brand across digital, OOH (digital billboards) and in-store. No TV broadcast.",
    term: "12 months from issue date",
    usageId: "Satu kampanye untuk satu merek di kanal digital, OOH (billboard digital), dan in-store",
    termId: "12 bulan sejak tanggal terbit",
    excludedId: "Siaran TV terestrial, bioskop, jingle merek",
  },
};

// Custom requests (chat + quote). DECIDED 2026-12-07: Kliva keeps 20%, artist gets 80%.
// The other numbers are defaults from the design doc that Rafael has not decided yet.
export const CUSTOM = {
  artistShare: 0.8,
  replyHours: 72, // artist must quote or decline within this, or the request expires
  offerDays: 7, // an offer stays open this long
  reviewDays: 3, // buyer has this long to accept or ask for a revision; silence = accepted (GUESS)
  lateGraceDays: 3, // after the deadline plus this, the buyer may cancel for a full refund (GUESS)
  minPriceIdr: 100_000, // floor for any offer; each artist sets their own "from" price on top (default Rp 500rb, GUESS)
  maxOpenForNewBuyer: 3, // open requests for a buyer who has never paid
  maxMessagesBeforeOffer: 20, // buyer messages allowed before the first offer
  types: { edit: "Cut to length", instrumental: "No vocals", lyrics: "New lyrics", jingle: "New jingle", exclusive: "Exclusive rights" },
};

// Buyer trust: reviews, refunds and problem reports, invoices, Content ID allowlisting. See src/trust.mjs.
export const TRUST = {
  refundDays: 7, // matches /refund: cancel within 7 days if the song was not used yet
  reviewEditDays: 30, // buyers can change their review for this long
  maxChannels: 3, // YouTube channels allowlisted per licence
  whitelistHours: 48, // artist has this long to allowlist a channel or release a claim before Kliva steps in (GUESS)
  // Tax. Kliva is not a PKP yet, so invoices carry no PPN and faktur pajak requests are only recorded.
  // When TAX_PKP=true, prices are treated as including PPN 12% on DPP nilai lain 11/12 (PMK 131/2024),
  // i.e. 11% of the selling price. Check with an accountant before turning it on.
  pkp: env.TAX_PKP === "true",
  ppnRate: 0.12,
  dppFactor: 11 / 12,
};
