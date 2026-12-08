// Search engine basics: robots.txt, sitemap.xml, per-page meta (description, canonical, Open Graph,
// Twitter cards) and schema.org JSON-LD for songs and artists, so Google can show Kliva songs and
// artist pages, and links shared on WhatsApp/Instagram/X get a proper preview card.
import { config, TIERS } from "./config.mjs";
import { liveSongs } from "./db.mjs";
import { esc } from "./views.mjs";

export const OG_IMAGE = "/og.png"; // 1600×900 brand image, served from website/og.png
const abs = (p) => (/^https?:\/\//.test(p) ? p : config.baseUrl + p);

// Pages search engines should not index (private, per-user or transactional).
export const NOINDEX = /^\/(admin|dashboard|checkout|order|pay|reset|verify-email|login|signup|forgot|licences|api)(\/|$)/;

const prices = Object.values(TIERS).map((t) => t.priceIdr);
const clip = (s, n) => (s.length > n ? s.slice(0, n - 1).replace(/\s+\S*$/, "") + "…" : s);

// Head tags for page(). meta: { description, path, image, type, jsonLd, noindex }
export function headTags(title, meta = {}) {
  const t = [];
  const description = meta.description && clip(String(meta.description).replace(/\s+/g, " ").trim(), 160);
  if (description) t.push(`<meta name="description" content="${esc(description)}">`);
  if (meta.noindex) t.push(`<meta name="robots" content="noindex">`);
  if (meta.path && !meta.noindex) t.push(`<link rel="canonical" href="${esc(abs(meta.path))}">`);
  const img = abs(meta.image || OG_IMAGE);
  t.push(`<meta property="og:site_name" content="Kliva">`, `<meta property="og:title" content="${esc(title)}">`,
    `<meta property="og:type" content="${esc(meta.type || "website")}">`, `<meta property="og:image" content="${esc(img)}">`,
    `<meta name="twitter:card" content="${meta.image ? "summary" : "summary_large_image"}">`, `<meta name="twitter:site" content="@${esc(config.business.x)}">`);
  if (meta.path) t.push(`<meta property="og:url" content="${esc(abs(meta.path))}">`);
  if (description) t.push(`<meta property="og:description" content="${esc(description)}">`);
  if (process.env.GOOGLE_SITE_VERIFICATION) t.push(`<meta name="google-site-verification" content="${esc(process.env.GOOGLE_SITE_VERIFICATION)}">`);
  for (const ld of [].concat(meta.jsonLd || [])) t.push(`<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, "\\u003c")}</script>`);
  return t.join("\n");
}

const offers = (url) => ({ "@type": "AggregateOffer", priceCurrency: "IDR", lowPrice: Math.min(...prices), highPrice: Math.max(...prices), offerCount: prices.length, url });

export const songMeta = (s) => {
  const path = `/songs/${s.id}`;
  const facts = [s.genre, s.mood, s.bpm && `${s.bpm} BPM`].filter(Boolean).join(", ");
  return {
    path, type: "music.song", image: s.cover || undefined,
    description: `License “${s.title}” by ${s.artist} for TikTok, Instagram, YouTube and ads.${facts ? ` ${facts}.` : ""} One licence covers the song and the recording, from Rp ${Math.min(...prices).toLocaleString("id-ID")}.${s.description ? " " + s.description : ""}`,
    jsonLd: {
      "@context": "https://schema.org", "@type": "MusicRecording", name: s.title, url: abs(path),
      byArtist: { "@type": "MusicGroup", name: s.artist, url: abs(`/artists/${s.artistId}`) },
      ...(s.genre && { genre: s.genre }), ...(s.cover && { image: abs(s.cover) }), ...(s.year && { datePublished: String(s.year) }),
      ...(s.composer && { recordingOf: { "@type": "MusicComposition", name: s.title, composer: { "@type": "Person", name: s.composer } } }),
      ...(s.tags?.length && { keywords: s.tags.join(", ") }), ...(s.description && { description: s.description }),
      offers: offers(abs(`/checkout/${s.id}`)),
    },
  };
};

export const artistMeta = (a, songs, links = {}) => {
  const path = `/artists/${a.id}`;
  const genres = [...new Set(songs.map((s) => s.genre).filter(Boolean))].slice(0, 3);
  const sameAs = Object.values(links).filter((u) => /^https:\/\//.test(u || ""));
  return {
    path, type: "profile", image: a.photo_file ? `/media/${a.photo_file}` : undefined,
    description: `${a.name}${a.location ? ` (${a.location})` : ""}: ${songs.length} song${songs.length === 1 ? "" : "s"} you can license on Kliva${genres.length ? `, ${genres.join(", ")}` : ""}. ${a.bio || "Cleared for ads, TikTok, Instagram and YouTube in one licence."}`,
    jsonLd: {
      "@context": "https://schema.org", "@type": "MusicGroup", name: a.name, url: abs(path),
      ...(a.photo_file && { image: abs(`/media/${a.photo_file}`) }), ...(a.bio && { description: a.bio }), ...(genres.length && { genre: genres }),
      ...(sameAs.length && { sameAs }),
      track: songs.slice(0, 20).map((s) => ({ "@type": "MusicRecording", name: s.title, url: abs(`/songs/${s.id}`) })),
    },
  };
};

export const catalogMeta = () => ({
  path: "/catalog",
  description: "Browse indie songs cleared for ads, TikTok, Instagram and YouTube. Search by mood, genre or describe your video and let AI pick. One licence covers the song and the recording.",
});

export const homeJsonLd = () => [
  { "@context": "https://schema.org", "@type": "Organization", name: "Kliva", url: config.baseUrl, logo: abs(OG_IMAGE), email: config.business.email,
    sameAs: [config.business.x && `https://x.com/${config.business.x}`, config.business.instagram && `https://instagram.com/${config.business.instagram.replace(/^@/, "")}`].filter(Boolean) },
  { "@context": "https://schema.org", "@type": "WebSite", name: "Kliva", url: config.baseUrl,
    potentialAction: { "@type": "SearchAction", target: `${config.baseUrl}/catalog?q={search_term_string}`, "query-input": "required name=search_term_string" } },
];

// Adds description, canonical, OG and JSON-LD to the static landing page (website/index.html).
export function decorateLanding(html) {
  const tags = headTags("Kliva — Music licensing for ads and creators", {
    path: "/", jsonLd: homeJsonLd(),
    description: "License indie songs for ads, TikTok, Instagram and YouTube. One licence covers the song and the recording, cleared the same day. Artists keep 70%.",
  });
  return html.replace("</head>", `${tags}\n<script src="/k.js" defer></script>\n</head>`);
}

export function mountSeo(app, db) {
  app.get("/robots.txt", (_req, res) => res.type("text/plain").send(
    `User-agent: *\nAllow: /\n${["/admin", "/dashboard", "/checkout", "/order", "/pay", "/api", "/reset", "/verify-email", "/licences", "/login", "/signup", "/forgot"].map((p) => `Disallow: ${p}`).join("\n")}\n\nSitemap: ${config.baseUrl}/sitemap.xml\n`));

  app.get("/sitemap.xml", (_req, res) => {
    const songs = liveSongs(db);
    const artists = db.prepare(`SELECT a.id, MAX(s.created_at) last FROM artists a JOIN songs s ON s.artist_id = a.id AND s.status = 'live' GROUP BY a.id`).all();
    const day = (d) => (d ? String(d).slice(0, 10) : null);
    const newest = day(songs.reduce((m, s) => (s.createdAt > m ? s.createdAt : m), "")) || null;
    const urls = [
      ["/", "weekly", "1.0", null], ["/catalog", "daily", "0.9", newest], ["/harga", "monthly", "0.6", null], ["/artist", "monthly", "0.5", null],
      ...["/syarat", "/privasi", "/refund", "/kontak"].map((p) => [p, "yearly", "0.2", null]),
      ...songs.map((s) => [`/songs/${s.id}`, "weekly", "0.8", day(s.createdAt)]),
      ...artists.map((a) => [`/artists/${a.id}`, "weekly", "0.7", day(a.last)]),
    ];
    res.type("application/xml").set("Cache-Control", "public, max-age=3600").send(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map(([p, f, pr, lm]) => `<url><loc>${esc(abs(p))}</loc>${lm ? `<lastmod>${lm}</lastmod>` : ""}<changefreq>${f}</changefreq><priority>${pr}</priority></url>`).join("\n")}
</urlset>`);
  });
}
