// Kliva brief-to-song search powered by the Grok API (xAI).
// Usage: XAI_API_KEY=... node search.mjs "Upbeat 30 second TikTok ad for a coffee brand"
import { readFile } from "node:fs/promises";

const API_URL = "https://api.x.ai/v1/chat/completions";
const MODEL = process.env.GROK_MODEL || "grok-4.7";

const brief = process.argv.slice(2).join(" ").trim();
if (!brief) { console.error('Usage: node search.mjs "<content brief>"'); process.exit(1); }
if (!process.env.XAI_API_KEY) { console.error("Set XAI_API_KEY first."); process.exit(1); }

const catalog = JSON.parse(await readFile(new URL("./catalog.json", import.meta.url), "utf8"));

const system = `You are Kliva's music supervisor. Kliva licenses songs by independent artists for ads and content.
Given a content brief and a catalogue, pick the 3 best-fitting songs.
Reply with JSON only: {"intent":{"mood":string,"genre":string,"tempo":"slow"|"medium"|"fast","use":string},
"results":[{"id":string,"match":number (0-100),"reason":string (one sentence)}]}.
Only use ids from the catalogue.`;

const res = await fetch(API_URL, {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.XAI_API_KEY}` },
  body: JSON.stringify({
    model: MODEL,
    temperature: 0.2,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: system },
      { role: "user", content: `Brief: ${brief}\n\nCatalogue:\n${JSON.stringify(catalog)}` }
    ]
  })
});
if (!res.ok) { console.error("Grok API error", res.status, await res.text()); process.exit(1); }

const out = JSON.parse((await res.json()).choices[0].message.content);
const byId = Object.fromEntries(catalog.map(s => [s.id, s]));
console.log(`Brief: ${brief}`);
console.log(`Intent: ${out.intent.mood} · ${out.intent.genre} · ${out.intent.tempo} · ${out.intent.use}\n`);
for (const r of out.results.filter(r => byId[r.id])) {
  const s = byId[r.id];
  console.log(`${String(r.match).padStart(3)}%  ${s.title} — ${s.artist} (${s.genre}, ${s.bpm} BPM)\n      ${r.reason}`);
}
