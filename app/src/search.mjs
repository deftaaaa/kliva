// Brief-to-song search. Uses Grok (xAI) when XAI_API_KEY is set, otherwise a keyword fallback
// so the site still works offline and in tests. Same prompt as grok-search/search.mjs.
import { config } from "./config.mjs";

const SYSTEM = `You are Kliva's music supervisor. Kliva licenses songs by independent artists for ads and content.
Given a content brief and a catalogue, pick the 3 best-fitting songs.
Reply with JSON only: {"intent":{"mood":string,"genre":string,"tempo":"slow"|"medium"|"fast","use":string},
"results":[{"id":string,"match":number (0-100),"reason":string (one sentence)}]}.
Only use ids from the catalogue.`;

export async function grokSearch(brief, catalog, { fetchImpl = fetch } = {}) {
  const slim = catalog.map(({ id, title, artist, genre, mood, bpm, tags }) => ({ id, title, artist, genre, mood, bpm, tags }));
  const res = await fetchImpl("https://api.x.ai/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.xaiKey}` },
    body: JSON.stringify({
      model: config.grokModel, temperature: 0.2, response_format: { type: "json_object" },
      messages: [{ role: "system", content: SYSTEM }, { role: "user", content: `Brief: ${brief}\n\nCatalogue:\n${JSON.stringify(slim)}` }],
    }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Grok API ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const out = JSON.parse((await res.json()).choices[0].message.content);
  const byId = new Map(catalog.map((s) => [s.id, s]));
  return {
    engine: "grok", intent: out.intent || null,
    results: (out.results || []).filter((r) => byId.has(r.id)).slice(0, 3)
      .map((r) => ({ ...byId.get(r.id), match: Math.round(Number(r.match) || 0), reason: String(r.reason || "") })),
  };
}

export function keywordSearch(brief, catalog) {
  const words = brief.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2);
  const scored = catalog.map((s) => {
    const hay = [s.title, s.genre, s.mood, ...(s.tags || [])].filter(Boolean).join(" ").toLowerCase().split(/[^a-z0-9]+/);
    let score = 0;
    for (const w of words) for (const k of hay) { if (k === w) score += 3; else if (k.startsWith(w) || w.startsWith(k)) score += 1; }
    return { s, score };
  }).sort((a, b) => b.score - a.score);
  const top = scored[0]?.score || 0;
  return {
    engine: "keyword", intent: null,
    results: scored.slice(0, 3).map(({ s, score }, i) => ({
      ...s, match: score ? Math.max(60, Math.round(95 - i * 6 - (top - score) * 2)) : 0,
      reason: score ? `Matches ${[s.mood, s.genre].filter(Boolean).join(" ").toLowerCase() || "your brief"}${s.mood || s.genre ? " and your keywords" : ""}.` : "A general pick from our catalogue.",
    })),
  };
}

export async function search(brief, catalog, opts) {
  if (config.xaiKey) {
    try { return await grokSearch(brief, catalog, opts); }
    catch (e) { console.error("Grok search failed, using keyword fallback:", e.message); }
  }
  return keywordSearch(brief, catalog);
}
