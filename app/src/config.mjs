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
  },
  artistShare: 0.7, // README: early partners get 70% for their first 12 months
};

// GUESS: prices in IDR per licence tier. Rafael to confirm. Website shows "$300 / $900" per song.
export const TIERS = {
  creator: {
    name: "Creator",
    priceIdr: 149_000,
    usage: "Organic social media posts on the licensee's own channels (no paid ads).",
    term: "Perpetual for content published within 12 months",
  },
  business: {
    name: "Business",
    priceIdr: 1_490_000,
    usage: "Organic and paid digital ads (social, YouTube, websites) for one brand.",
    term: "12 months from issue date",
  },
  campaign: {
    name: "Campaign",
    priceIdr: 4_990_000,
    usage: "One campaign across digital, OOH and in-store, for one brand. No TV broadcast.",
    term: "12 months from issue date",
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
