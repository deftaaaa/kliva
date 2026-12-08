// Pages and APIs for notifications: the inbox behind the bell (/notifications), notification
// settings with WhatsApp number verification (/dashboard/notifications), and push subscriptions.
import { page, esc, navHooks } from "./views.mjs";
import { requireUser, tooManyTries, resetTries } from "./auth.mjs";
import {
  ensureNotifyTables, KINDS, CHANNELS, prefsOf, wants, normalisePhone, waProvider, vapidKeys, unreadCount, startPhoneVerify, checkPhoneCode,
} from "./notify.mjs";

const clean = (v, max = 200) => String(v ?? "").trim().slice(0, max);
const ago = (s) => {
  const sec = Math.max(0, (Date.now() - new Date(s.replace(" ", "T") + "Z").getTime()) / 1000);
  return sec < 60 ? "just now" : sec < 3600 ? `${Math.floor(sec / 60)} min ago` : sec < 86400 ? `${Math.floor(sec / 3600)} h ago` : `${Math.floor(sec / 86400)} d ago`;
};
const ICON = { licence: "📄", request: "💬", sale: "💸", review: "🎧", payout: "🏦" };
// Only same-site paths are followed from a notification.
const safeUrl = (u) => (typeof u === "string" && /^\/(?![/\\])/.test(u) ? u : "/dashboard");

export const INBOX_CSS = `
.nlist{display:flex;flex-direction:column;gap:2px}.nitem{display:grid;grid-template-columns:40px 1fr auto;gap:14px;align-items:start;padding:14px 16px;border-radius:18px;color:var(--fg);text-decoration:none}
.nitem:hover{background:rgba(255,255,255,.05);color:var(--fg)}.nitem .ic{width:40px;height:40px;border-radius:50%;display:grid;place-items:center;background:rgba(255,255,255,.06);font-size:18px}
.nitem b{display:block;font-weight:600}.nitem .mut{font-size:14px}.nitem time{font:500 11px "Geist Mono",monospace;color:var(--dim);white-space:nowrap;letter-spacing:.04em}
.nitem.new{background:rgba(182,156,255,.08)}.nitem.new b::after{content:"";display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--holo);margin-left:8px;vertical-align:2px}
.prefs th,.prefs td{text-align:center}.prefs th:first-child,.prefs td:first-child{text-align:left}.prefs input{margin:0}
.switch{display:inline-flex;align-items:center;gap:6px;font-size:13px;color:var(--fgs)}`;

export function mountInbox(app, db, deps = {}) {
  ensureNotifyTables(db);
  navHooks.unread = (user) => unreadCount(db, user.id);

  // ---------- inbox ----------
  app.get("/notifications", requireUser, (req, res) => {
    const rows = db.prepare("SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 100").all(req.user.id);
    const unread = rows.filter((r) => !r.read_at).length;
    res.send(page("Notifications", `<style>${INBOX_CSS}</style><span class="eyebrow">Inbox</span><h1>Notifications</h1>
      <div class="row" style="justify-content:space-between"><p class="mut" style="margin:0">${unread ? `${unread} new` : "You're all caught up."}</p>
        <div class="row">${unread ? `<form method="post" action="/notifications/read"><button class="btn ghost sm" style="margin:0">Mark all as read</button></form>` : ""}
        <a class="btn ghost sm" style="margin:0" href="/dashboard/notifications">Settings</a></div></div>
      <div class="card" style="padding:10px">${rows.length ? `<div class="nlist">${rows.map((r) => `<a class="nitem ${r.read_at ? "" : "new"}" href="/notifications/${esc(r.id)}">
        <span class="ic" aria-hidden="true">${ICON[r.kind] || "🔔"}</span><span><b>${esc(r.title)}</b><span class="mut">${esc(r.body)}</span></span><time datetime="${esc(r.created_at)}Z">${ago(r.created_at)}</time></a>`).join("")}</div>`
        : `<p class="mut" style="margin:14px">Nothing yet. We'll let you know here when a licence is ready, a song sells, or money is on its way.</p>`}</div>
      <p class="mut" style="font-size:14px">Want these on WhatsApp or as phone notifications? <a href="/dashboard/notifications">Turn them on</a>.</p>`, { on: "notifications" }));
  });
  // Opening one marks it read, then goes where it points.
  app.get("/notifications/:id", requireUser, (req, res) => {
    const n = db.prepare("SELECT * FROM notifications WHERE id = ? AND user_id = ?").get(req.params.id, req.user.id);
    if (!n) return res.redirect(303, "/notifications");
    db.prepare("UPDATE notifications SET read_at = COALESCE(read_at, datetime('now')) WHERE id = ?").run(n.id);
    res.redirect(303, safeUrl(n.url || "/notifications"));
  });
  app.post("/notifications/read", requireUser, (req, res) => {
    db.prepare("UPDATE notifications SET read_at = datetime('now') WHERE user_id = ? AND read_at IS NULL").run(req.user.id);
    res.redirect(303, "/notifications");
  });
  app.get("/api/notifications", (req, res) => {
    if (!req.user) return res.status(401).json({ error: "login required" });
    res.json({ unread: unreadCount(db, req.user.id), items: db.prepare("SELECT id, kind, title, body, url, read_at, created_at FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 20").all(req.user.id) });
  });

  // ---------- settings ----------
  const settings = (req, msg = "", err = "") => {
    const u = db.prepare("SELECT * FROM users WHERE id = ?").get(req.user.id);
    const verified = Boolean(u.phone && u.phone_verified_at), waiting = Boolean(u.phone && !u.phone_verified_at && u.phone_code);
    const local = (p) => p ? "0" + String(p).slice(2) : "";
    return page("Notification settings", `<style>${INBOX_CSS}</style><span class="eyebrow">Dashboard</span><h1>Notifications</h1>
      <p class="mut">Choose how Kliva tells you about licences, sales and payouts. <a href="/notifications">See your inbox</a></p>
      ${msg ? `<p class="notice">${esc(msg)}</p>` : ""}${err ? `<p class="err">${esc(err)}</p>` : ""}
      <div class="card"><b>WhatsApp</b>
        ${verified ? `<p class="ok" style="margin:8px 0 0">✓ Messages go to ${esc(local(u.phone))}</p>
          <form method="post" action="/dashboard/notifications/phone/remove" style="display:inline"><button class="btn ghost sm">Remove number</button></form>`
        : waiting ? `<p class="mut" style="margin:8px 0 0">We sent a 6-digit code to ${esc(local(u.phone))} on WhatsApp.</p>
          <form method="post" action="/dashboard/notifications/phone/verify"><label>Code<input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" required pattern="\\d{6}" style="max-width:200px"></label><button class="btn">Verify</button></form>
          <form method="post" action="/dashboard/notifications/phone"><input type="hidden" name="phone" value="${esc(local(u.phone))}"><button class="btn ghost sm">Send a new code</button></form>`
        : `<p class="mut" style="margin:8px 0 0">Get updates on WhatsApp, the moment they happen. We only message you about your own orders, songs and payouts.</p>
          <form method="post" action="/dashboard/notifications/phone"><label>WhatsApp number<input name="phone" type="tel" inputmode="tel" autocomplete="tel" placeholder="0812 3456 7890" required maxlength="20" style="max-width:280px"></label><button class="btn">Send code</button></form>`}
        ${waProvider() ? "" : `<p class="mut" style="font-size:13px;margin-top:10px">WhatsApp sending is being set up. Your number is saved and messages start as soon as it's live.</p>`}
      </div>
      <div class="card"><b>Phone notifications</b>
        <p class="mut" style="margin:8px 0 0">Install Kliva on your phone and allow notifications to get alerts even when the app is closed. On iPhone, add Kliva to your Home Screen first.</p>
        <div class="row"><button class="btn ghost sm" type="button" id="pushon">Turn on on this device</button><span class="mut" id="pushst" style="font-size:14px"></span></div>
      </div>
      <form class="card" method="post" action="/dashboard/notifications/prefs"><b>What to send where</b>
        <table class="prefs" style="margin-top:10px"><tr><th>Event</th><th>Email</th><th>WhatsApp</th><th>Phone</th></tr>
        ${Object.entries(KINDS).map(([k, d]) => `<tr><td>${esc(d.label)}</td>${CHANNELS.map((c) => `<td><input type="checkbox" name="${k}.${c}" value="1" aria-label="${esc(d.label)} by ${c}" ${wants(u, k, c) ? "checked" : ""}></td>`).join("")}</tr>`).join("")}
        </table><p class="mut" style="font-size:13px;margin-top:10px">Account emails (password reset, email confirmation) always go out. Every notification also stays in your inbox.</p>
        <button class="btn">Save</button></form>
      <script>{const b=document.getElementById("pushon"),st=document.getElementById("pushst");
      const ok="serviceWorker" in navigator&&"PushManager" in window;
      if(!ok){b.disabled=true;st.textContent="This browser doesn't support phone notifications. On iPhone, add Kliva to your Home Screen and open it from there."}
      else navigator.serviceWorker.ready.then(r=>r.pushManager.getSubscription()).then(s=>{if(s&&Notification.permission==="granted"){st.textContent="On for this device.";b.textContent="Turn off on this device";b.dataset.on=1}});
      const b64=s=>{const p="=".repeat((4-s.length%4)%4),d=atob((s+p).replace(/-/g,"+").replace(/_/g,"/"));return Uint8Array.from(d,c=>c.charCodeAt(0))};
      b.addEventListener("click",async()=>{try{const r=await navigator.serviceWorker.ready;
        if(b.dataset.on){const s=await r.pushManager.getSubscription();if(s){await fetch("/api/push/unsubscribe",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({endpoint:s.endpoint})});await s.unsubscribe()}
          delete b.dataset.on;b.textContent="Turn on on this device";st.textContent="Off for this device.";return}
        if(await Notification.requestPermission()!=="granted"){st.textContent="Notifications are blocked. Allow them in your browser settings.";return}
        const {key}=await (await fetch("/api/push/key")).json();
        const s=await r.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:b64(key)});
        const x=await fetch("/api/push/subscribe",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(s)});
        if(!x.ok)throw new Error();b.dataset.on=1;b.textContent="Turn off on this device";st.textContent="On for this device."}catch(e){st.textContent="Couldn't turn it on. Try again."}})}</script>`, { on: "dashboard" });
  };
  app.get("/dashboard/notifications", requireUser, (req, res) => res.send(settings(req)));
  app.post("/dashboard/notifications/prefs", requireUser, (req, res) => {
    const prefs = {};
    for (const k of Object.keys(KINDS)) for (const c of CHANNELS) if (req.body[`${k}.${c}`] !== "1") prefs[`${k}.${c}`] = false;
    db.prepare("UPDATE users SET notify_prefs = ? WHERE id = ?").run(JSON.stringify(prefs), req.user.id);
    res.send(settings(req, "Saved."));
  });
  app.post("/dashboard/notifications/phone", requireUser, async (req, res) => {
    const phone = normalisePhone(clean(req.body.phone, 20));
    if (!phone) return res.status(400).send(settings(req, "", "That doesn't look like an Indonesian mobile number. Try 0812…"));
    if (tooManyTries(`wa-send|${req.user.id}`)) return res.status(429).send(settings(req, "", "Too many codes. Wait 15 minutes and try again."));
    await startPhoneVerify(db, req.user, phone, deps);
    res.send(settings(req, "Code sent. Check WhatsApp."));
  });
  app.post("/dashboard/notifications/phone/verify", requireUser, (req, res) => {
    const key = `wa-code|${req.user.id}`;
    if (tooManyTries(key)) return res.status(429).send(settings(req, "", "Too many wrong codes. Wait 15 minutes, then ask for a new one."));
    if (!checkPhoneCode(db, req.user.id, clean(req.body.code, 10))) return res.status(400).send(settings(req, "", "That code is wrong or expired."));
    resetTries(key);
    res.send(settings(req, "WhatsApp number verified. Updates will arrive there."));
  });
  app.post("/dashboard/notifications/phone/remove", requireUser, (req, res) => {
    db.prepare("UPDATE users SET phone = NULL, phone_verified_at = NULL, phone_code = NULL, phone_code_expires = NULL WHERE id = ?").run(req.user.id);
    res.send(settings(req, "Number removed. We won't send WhatsApp messages."));
  });

  // ---------- push subscriptions ----------
  app.get("/api/push/key", (_req, res) => res.json({ key: vapidKeys().publicKey }));
  app.post("/api/push/subscribe", (req, res) => {
    if (!req.user) return res.status(401).json({ error: "login required" });
    const s = req.body || {};
    if (typeof s.endpoint !== "string" || !/^https:\/\//.test(s.endpoint) || s.endpoint.length > 1000 || !s.keys?.p256dh || !s.keys?.auth) return res.status(400).json({ error: "bad subscription" });
    db.prepare("INSERT INTO push_subscriptions (endpoint, user_id, keys) VALUES (?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, keys = excluded.keys")
      .run(s.endpoint, req.user.id, JSON.stringify({ p256dh: String(s.keys.p256dh).slice(0, 200), auth: String(s.keys.auth).slice(0, 100) }));
    res.json({ ok: true });
  });
  app.post("/api/push/unsubscribe", (req, res) => {
    if (!req.user) return res.status(401).json({ error: "login required" });
    db.prepare("DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?").run(String(req.body?.endpoint || ""), req.user.id);
    res.json({ ok: true });
  });
}
export { prefsOf };
