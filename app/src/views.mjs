// Tiny server-rendered pages, styled to match the landing page's colours.
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const idr = (n) => "Rp " + Number(n).toLocaleString("id-ID");

// Links Midtrans (and buyers) look for on every page.
export const LEGAL_LINKS = [["/harga", "Harga"], ["/syarat", "Syarat &amp; Ketentuan"], ["/privasi", "Kebijakan Privasi"], ["/refund", "Kebijakan Refund"], ["/kontak", "Kontak"]];
const FOOTER = `<footer class="legal">${LEGAL_LINKS.map(([h, t]) => `<a href="${h}">${t}</a>`).join("")}</footer>`;

export const page = (title, body, lang = "en") => `<!doctype html><html lang="${lang}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} · Kliva</title>
<style>
:root{--bg:#060609;--fg:#F5F4FA;--mut:#a9a7b8;--holo:linear-gradient(90deg,#FF8FD0,#B69CFF,#6FD6FF,#7DFFCF,#FFF19A)}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.55 system-ui,-apple-system,Segoe UI,sans-serif}
main{max-width:680px;margin:0 auto;padding:40px 20px 80px}a{color:#B69CFF}
.brand{font-weight:800;font-size:28px;text-decoration:none;background:var(--holo);-webkit-background-clip:text;background-clip:text;color:transparent}
h1{font-size:30px;line-height:1.2;margin:28px 0 8px}p.mut,.mut{color:var(--mut)}
.card{background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.12);border-radius:20px;padding:22px;margin:18px 0}
label{display:block;margin:14px 0 4px;font-size:14px;color:var(--mut)}
input,select,textarea{width:100%;padding:12px 14px;border-radius:12px;border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.05);color:var(--fg);font:inherit}
input[type=checkbox],input[type=radio]{width:auto;margin-right:8px}
.chk{display:flex;align-items:flex-start;gap:4px;color:var(--fg);font-size:15px}
.btn{display:inline-block;margin-top:20px;padding:13px 22px;border-radius:999px;border:0;background:var(--holo);color:#060609;font-weight:700;font:inherit;font-weight:700;cursor:pointer;text-decoration:none}
.btn.ghost{background:transparent;color:var(--fg);border:1px solid rgba(255,255,255,.3)}
.tier{display:block;border:1px solid rgba(255,255,255,.18);border-radius:14px;padding:12px 14px;margin:8px 0;color:var(--fg);cursor:pointer}
.tier:has(input:checked){border-color:#B69CFF;background:rgba(182,156,255,.1)}
.ok{color:#7DFFCF}.bad{color:#FF8FD0}.tag{display:inline-block;font-size:12px;padding:2px 8px;border-radius:99px;background:rgba(255,255,255,.1);margin-right:4px}
table{width:100%;border-collapse:collapse}td,th{text-align:left;padding:8px;border-bottom:1px solid rgba(255,255,255,.1);font-size:14px;vertical-align:top}
footer.legal{margin-top:56px;padding-top:18px;border-top:1px solid rgba(255,255,255,.1);font-size:13px;color:var(--mut)}footer.legal a{color:var(--mut);margin-right:14px}
.prose h2{font-size:20px;margin:28px 0 6px}.prose li{margin:4px 0}
.err{background:rgba(255,143,208,.12);border:1px solid #FF8FD0;padding:12px;border-radius:12px}
</style></head><body><main><a class="brand" href="/">kliva</a>${body}${FOOTER}</main></body></html>`;

export const notFound = (what = "Page") => page("Not found", `<h1>${esc(what)} not found</h1><p class="mut"><a href="/">Back to Kliva</a></p>`);
