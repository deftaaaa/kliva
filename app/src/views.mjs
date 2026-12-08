// Server-rendered page shell for the app, using the same design tokens as the landing page
// (website/index.html): black + holographic foil, Unbounded headings, Geist text, Geist Mono labels,
// glass cards, pill buttons. Keep the two in sync when the brand changes.
import { AsyncLocalStorage } from "node:async_hooks";

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const idr = (n) => "Rp " + Number(n).toLocaleString("id-ID");

// Holds the logged-in user for the current request, so every page's nav knows who is signed in.
export const requestContext = new AsyncLocalStorage();
// Filled in by feature modules so the nav can show live counts (e.g. unread notifications).
export const navHooks = { unread: null };

// Links Midtrans (and buyers) look for on every page.
export const LEGAL_LINKS = [["/harga", "Harga"], ["/syarat", "Syarat &amp; Ketentuan"], ["/privasi", "Kebijakan Privasi"], ["/refund", "Kebijakan Refund"], ["/kontak", "Kontak"]];

const LOGO = `<svg style="display:block;height:auto" role="img" aria-label="Kliva" width="88" height="33" viewBox="0 0 420 160" fill="none" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="happ" x1="226" y1="128" x2="308" y2="50" gradientUnits="userSpaceOnUse"><stop offset="0.00" stop-color="#FF8FD0"></stop><stop offset="0.25" stop-color="#B69CFF"></stop><stop offset="0.50" stop-color="#6FD6FF"></stop><stop offset="0.75" stop-color="#7DFFCF"></stop><stop offset="1.00" stop-color="#FFF19A"></stop></linearGradient><linearGradient id="dapp" x1="170" y1="18" x2="206" y2="52" gradientUnits="userSpaceOnUse"><stop offset="0.00" stop-color="#FF8FD0"></stop><stop offset="0.25" stop-color="#B69CFF"></stop><stop offset="0.50" stop-color="#6FD6FF"></stop><stop offset="0.75" stop-color="#7DFFCF"></stop><stop offset="1.00" stop-color="#FFF19A"></stop></linearGradient></defs><g stroke="#F5F4FA" stroke-width="26" stroke-linecap="round" stroke-linejoin="round"><path d="M40 22 V130"></path><path d="M44 100 L98 60"></path><path d="M66 86 L102 130"></path><path d="M145 22 V130"></path><path d="M188 80 V130"></path><circle cx="362" cy="102" r="28"></circle><path d="M390 76 V130"></path></g><path d="M228 96 L254 128 L306 52" stroke="url(#happ)" stroke-width="26" stroke-linecap="round" stroke-linejoin="round"></path><circle cx="188" cy="34" r="18" fill="url(#dapp)"></circle><circle cx="188" cy="34" r="5" fill="#060609"></circle><circle cx="188" cy="34" r="11" stroke="#060609" stroke-opacity="0.25" stroke-width="1.5"></circle></svg>`;

// Installable app (PWA): manifest, icons, and the service worker that powers offline + push.
export const PWA_HEAD = `<link rel="manifest" href="/manifest.webmanifest"><link rel="icon" href="/icons/icon.svg" type="image/svg+xml"><link rel="apple-touch-icon" href="/icons/apple-touch-icon.png"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-status-bar-style" content="black-translucent"><meta name="apple-mobile-web-app-title" content="Kliva">`;
export const PWA_SCRIPT = `<script>if("serviceWorker" in navigator)addEventListener("load",()=>navigator.serviceWorker.register("/sw.js").catch(()=>{}));
addEventListener("beforeinstallprompt",e=>{e.preventDefault();const b=document.getElementById("install");if(!b)return;b.hidden=false;b.onclick=async()=>{b.hidden=true;e.prompt();await e.userChoice}});</script>`;

const CSS = `
:root{color-scheme:dark;--bg:#060609;--fg:#f5f4fa;--fgs:rgba(245,244,250,.66);--dim:rgba(245,244,250,.42);--line:rgba(255,255,255,.12);
--pink:#ff8fd0;--lilac:#b69cff;--cyan:#6fd6ff;--mint:#7dffcf;--butter:#fff19a;
--holo:linear-gradient(100deg,#ff8fd0,#b69cff 22%,#6fd6ff 44%,#7dffcf 64%,#fff19a 82%,#ff8fd0);
--glass:linear-gradient(160deg,rgba(255,255,255,.1),rgba(255,255,255,.025))}
*{box-sizing:border-box;min-width:0}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--fg);font:400 16px/1.6 Geist,system-ui,Arial,sans-serif;overflow-x:clip;-webkit-font-smoothing:antialiased}
h1,h2,h3{font-family:Unbounded,system-ui,sans-serif;font-weight:700;letter-spacing:-.035em;line-height:1.08}
h1{font-size:clamp(30px,4.4vw,46px);margin:34px 0 10px}h2{font-size:20px;margin:36px 0 12px}
a{color:var(--lilac)}a:hover{color:var(--fg)}
:focus-visible{outline:2px solid var(--cyan);outline-offset:3px}
.mono,.tag,th{font-family:"Geist Mono",ui-monospace,monospace;letter-spacing:.06em;text-transform:uppercase}
.eyebrow{display:inline-flex;align-items:center;gap:10px;color:var(--fgs);font:500 12.5px "Geist Mono",monospace;letter-spacing:.06em;text-transform:uppercase;margin-top:34px}
.eyebrow::before{content:"";width:22px;height:2px;border-radius:2px;background:var(--holo)}
.eyebrow+h1{margin-top:12px}
.holo{background:var(--holo);background-size:220% 100%;-webkit-background-clip:text;background-clip:text;color:transparent;animation:sheen 7s linear infinite}
@keyframes sheen{to{background-position:-220% 0}}
.aurora{position:fixed;inset:0;z-index:-1;pointer-events:none;overflow:hidden}
.aurora i{position:absolute;width:60vmax;height:60vmax;border-radius:50%;filter:blur(90px);opacity:.13;animation:drift 22s ease-in-out infinite alternate}
.aurora i:nth-child(1){background:var(--lilac);left:-20vmax;top:-20vmax}.aurora i:nth-child(2){background:var(--cyan);right:-25vmax;top:30vh;animation-delay:-7s}.aurora i:nth-child(3){background:var(--pink);left:10vw;bottom:-35vmax;animation-delay:-14s}
@keyframes drift{to{transform:translate(12vmax,8vmax) scale(1.2)}}
body::after{content:"";position:fixed;inset:0;pointer-events:none;z-index:90;opacity:.06;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.85' numOctaves='3'/%3E%3C/filter%3E%3Crect width='160' height='160' filter='url(%23n)'/%3E%3C/svg%3E")}
/* nav: same floating glass pill as the landing page */
nav.top{position:sticky;top:0;z-index:50;padding:12px max(4vw,14px)}
nav.top .in{max-width:1100px;margin:0 auto;display:flex;align-items:center;gap:22px;min-height:58px;padding:0 10px 0 22px;border-radius:999px;background:rgba(14,14,22,.6);-webkit-backdrop-filter:blur(18px);backdrop-filter:blur(18px);border:1px solid var(--line)}
nav.top .brand{display:flex;align-items:center}
nav.top .nl{display:flex;gap:22px;margin-left:auto;font-size:15px;align-items:center}
nav.top .nl a,nav.top .nl button{white-space:nowrap;color:var(--fgs);text-decoration:none;background:none;border:0;font:inherit;cursor:pointer;padding:0}
nav.top .nl a:hover,nav.top .nl button:hover,nav.top .nl a.on{color:var(--fg)}
nav.top .nl a.btn{padding:0 16px;color:#0b0a12;background:var(--holo);background-size:220% 100%}nav.top .nl form{margin:0}nav.top .btn{min-height:42px;padding:0 18px;font-size:14px;margin:0}
nav.top .bell{position:relative;display:inline-grid;place-items:center;width:36px;height:36px}nav.top .bell .dot{position:absolute;top:0;right:-4px;min-width:18px;height:18px;padding:0 5px;border-radius:99px;background:var(--holo);color:#0b0a12;font:600 11px/18px Geist,sans-serif;text-align:center}
#install[hidden]{display:none}
@media(max-width:700px){nav.top .nl{gap:12px;font-size:14px}nav.top .bell{width:28px}nav.top .nl .hide-sm{display:none}nav.top .in{padding-left:16px;gap:12px}}
main{max-width:720px;margin:0 auto;padding:8px max(5vw,18px) 80px}main.wide{max-width:1100px}
p{margin:0 0 12px}.mut,p.mut{color:var(--fgs)}
.card{background:var(--glass);border:1px solid var(--line);border-radius:26px;padding:24px;margin:18px 0;-webkit-backdrop-filter:blur(18px);backdrop-filter:blur(18px);position:relative}
.hb::before{content:"";position:absolute;inset:0;border-radius:inherit;padding:1.5px;background:var(--holo);background-size:220% 100%;animation:sheen 7s linear infinite;-webkit-mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);-webkit-mask-composite:xor;mask-composite:exclude;pointer-events:none;opacity:.85}
label{display:block;margin:16px 0 6px;font-size:14px;color:var(--fgs)}
input,select,textarea{width:100%;min-height:48px;padding:12px 16px;border-radius:14px;border:1px solid rgba(255,255,255,.16);background:rgba(255,255,255,.04);color:var(--fg);font:inherit;transition:border-color .2s,background .2s}
input:focus,select:focus,textarea:focus{outline:none;border-color:var(--lilac);background:rgba(182,156,255,.08)}
input:disabled{opacity:.6}
input[type=checkbox],input[type=radio]{width:auto;min-height:0;margin:4px 8px 0 0;accent-color:var(--lilac)}
.chk{display:flex;align-items:flex-start;gap:4px;color:var(--fg);font-size:15px}
/* buttons: .btn = primary holographic (landing .btn.h), .btn.ghost = glass (landing .btn) */
.btn{display:inline-flex;align-items:center;justify-content:center;gap:9px;min-height:50px;margin-top:20px;padding:0 22px;border-radius:999px;font:600 15.5px Geist,sans-serif;border:0;background:var(--holo);background-size:220% 100%;animation:sheen 7s linear infinite;color:#0b0a12;box-shadow:0 10px 40px -10px rgba(182,156,255,.7);cursor:pointer;text-decoration:none;white-space:nowrap;transition:transform .35s cubic-bezier(.34,1.8,.64,1),box-shadow .3s,background-color .2s}
.btn:hover{transform:translateY(-2px) scale(1.03);color:#0b0a12;box-shadow:0 14px 50px -8px rgba(111,214,255,.8)}.btn:active{transform:scale(.96)}
.btn.ghost{background:rgba(255,255,255,.06);animation:none;color:var(--fg);border:1px solid rgba(255,255,255,.22);box-shadow:none}.btn.ghost:hover{background:rgba(255,255,255,.12);color:var(--fg)}
.btn.sm{min-height:40px;padding:0 16px;font-size:14px}
.tier{display:block;border:1px solid var(--line);border-radius:18px;padding:14px 16px;margin:10px 0;color:var(--fg);cursor:pointer;background:rgba(255,255,255,.03);transition:border-color .2s,background .2s}
.tier:has(input:checked){border-color:var(--lilac);background:rgba(182,156,255,.1)}
.ok{color:var(--mint)}.bad{color:var(--pink)}
.tag{display:inline-block;font-size:11px;padding:3px 9px;border-radius:99px;background:rgba(255,255,255,.08);border:1px solid var(--line);color:var(--fgs);margin:0 4px 4px 0}
table{width:100%;border-collapse:collapse}td,th{text-align:left;padding:10px 8px;border-bottom:1px solid var(--line);font-size:14.5px;vertical-align:top}
th{font-size:11px;font-weight:500;color:var(--dim)}
.err{background:rgba(255,143,208,.1);border:1px solid var(--pink);padding:12px 16px;border-radius:14px}
.notice{background:rgba(182,156,255,.1);border:1px solid rgba(182,156,255,.5);padding:12px 16px;border-radius:14px;margin:16px 0}.notice form{display:inline}.notice button{background:none;border:0;color:var(--lilac);text-decoration:underline;font:inherit;cursor:pointer;padding:0}
.pill{font:500 11px "Geist Mono",monospace;letter-spacing:.06em;text-transform:uppercase;padding:3px 9px;border-radius:99px;border:1px solid currentColor;white-space:nowrap}
.pill.live,.pill.paid{color:var(--mint)}.pill.pending{color:var(--butter)}.pill.rejected,.pill.failed,.pill.expired{color:var(--pink)}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:16px}.grid .card{margin:0;display:flex;flex-direction:column;gap:8px}
.grid .card h3{font-size:17px;margin:0}.grid .row{margin-top:auto}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;margin:18px 0}
.stat{background:var(--glass);border:1px solid var(--line);border-radius:20px;padding:16px 18px}.stat b{display:block;font:700 22px Unbounded,sans-serif;letter-spacing:-.03em}.stat span{color:var(--fgs);font-size:13px}
.filters{display:grid;grid-template-columns:2fr 1fr 1fr auto;gap:10px;align-items:end}.filters label{margin:0}.filters .btn{margin:0}.filters+p{margin-top:16px}
@media(max-width:700px){.filters{grid-template-columns:1fr 1fr}}
.row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}.row .btn{margin-top:8px}
audio{width:100%;height:40px;border-radius:99px;color-scheme:dark}
code{font-family:"Geist Mono",monospace;font-size:.9em;color:var(--fgs)}
footer.site{font-size:12px;max-width:1100px;margin:0 auto;padding:30px max(5vw,18px) 40px;border-top:1px solid var(--line);color:var(--dim);display:flex;justify-content:space-between;flex-wrap:wrap;gap:10px}
footer.site a{color:var(--dim)}footer.site .legal a{margin-left:16px}footer.site .legal{text-align:right}
.prose h2{font-size:20px;margin:28px 0 6px}.prose li{margin:4px 0}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important}}
`;

const bell = (user, on) => { let n = 0; try { n = navHooks.unread?.(user) || 0; } catch {}
  return `<a href="/notifications" class="bell ${on === "notifications" ? "on" : ""}" aria-label="Notifications${n ? `, ${n} new` : ""}"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15zM10 20.5a2 2 0 0 0 4 0"/></svg>${n ? `<span class="dot">${n > 9 ? "9+" : n}</span>` : ""}</a>`; };
const navHtml = (user, on) => `<nav class="top"><div class="in"><a class="brand" href="/" aria-label="Kliva home">${LOGO}</a><div class="nl"><button id="install" class="hide-sm" type="button" hidden>Install app</button>
  <a href="/catalog" class="${on === "catalog" ? "on" : ""}">Catalog</a><a href="/artist" class="hide-sm ${on === "artist" ? "on" : ""}">Sell your music</a>
  ${user ? `<a href="/collections" class="hide-sm ${on === "saved" ? "on" : ""}">Saved</a><a href="/dashboard" class="${on === "dashboard" ? "on" : ""}">Dashboard</a>${bell(user, on)}<form method="post" action="/logout"><button>Log out</button></form>`
    : `<a href="/login" class="${on === "login" ? "on" : ""}">Log in</a><a class="btn sm" href="/signup">Sign up</a>`}</div></div></nav>`;

// opts: { on: active nav item, wide: wider main column for grids, lang } or just a language code ("id").
export const page = (title, body, opts = {}) => { if (typeof opts === "string") opts = { lang: opts }; return `<!doctype html><html lang="${opts.lang || "en"}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#060609">${PWA_HEAD}<title>${esc(title)} · Kliva</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Unbounded:wght@600;700&family=Geist:wght@400;500;600&family=Geist+Mono:wght@400;500&display=swap">
<style>${CSS}</style></head><body><div class="aurora" aria-hidden="true"><i></i><i></i><i></i></div>
${navHtml(requestContext.getStore()?.user, opts.on)}<main${opts.wide ? ' class="wide"' : ""}>${body}</main>
<footer class="site mono"><span>Music licensing for ads and creators</span><span class="legal"><a href="/verify">Verify a licence</a>${LEGAL_LINKS.map(([h, t]) => `<a href="${h}">${t}</a>`).join("")}</span></footer>${PWA_SCRIPT}</body></html>`; };

export const notFound = (what = "Page") => page("Not found", `<h1>${esc(what)} not found</h1><p class="mut"><a href="/">Back to Kliva</a></p>`);
