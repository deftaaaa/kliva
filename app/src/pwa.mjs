// Makes Kliva installable on phones (PWA): web app manifest, icons, a service worker that keeps the
// app shell working on a bad connection and shows push notifications, an offline page, and /app with
// install steps for iPhone and Android.
import express from "express";
import path from "node:path";
import { config } from "./config.mjs";
import { page } from "./views.mjs";

// Bump when the service worker's caching logic changes, so old caches are dropped.
const SW_VERSION = "kliva-v1";

export const MANIFEST = {
  id: "/?source=pwa", name: "Kliva", short_name: "Kliva",
  description: "Licensed music for ads and creators. Find a song, pay, and get your licence in minutes.",
  start_url: "/catalog?source=pwa", scope: "/", display: "standalone", display_override: ["standalone", "minimal-ui"], orientation: "portrait",
  background_color: "#060609", theme_color: "#060609", lang: "en", dir: "ltr", categories: ["music", "business", "productivity"],
  icons: [
    { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
    { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
    { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    { src: "/icons/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
  ],
  shortcuts: [
    { name: "Find a song", url: "/catalog?source=shortcut", icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }] },
    { name: "Saved songs", url: "/collections?source=shortcut", icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }] },
    { name: "Notifications", url: "/notifications?source=shortcut", icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }] },
  ],
};

// Network first for pages (so prices, licences and balances are never stale), falling back to the
// last copy and then /offline. Only public pages are kept offline; nothing personal (dashboard,
// notifications, saved songs) is stored on the device. Icons and fonts are cache-first. Payments, admin, APIs and media are
// never cached.
const SW = `const V=${JSON.stringify(SW_VERSION)},SHELL=["/offline","/icons/icon-192.png","/icons/icon.svg","/manifest.webmanifest"];
self.addEventListener("install",e=>{e.waitUntil(caches.open(V).then(c=>c.addAll(SHELL)).then(()=>self.skipWaiting()))});
self.addEventListener("activate",e=>{e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==V).map(k=>caches.delete(k)))).then(()=>self.clients.claim()))});
const PUBLIC=/^\\/($|catalog|songs\\/|artists\\/|app$|harga|syarat|privasi|refund|kontak|lisensi)/;
const NEVER=/^\\/(api|pay|checkout|admin|order|licences|media|logout|login|signup|reset|verify-email|requests)(\\/|$)/;
self.addEventListener("fetch",e=>{const r=e.request,u=new URL(r.url);if(r.method!=="GET")return;
 if(u.origin!==location.origin){if(/fonts\\.(googleapis|gstatic)\\.com$/.test(u.hostname))e.respondWith(caches.open(V).then(c=>c.match(r).then(h=>h||fetch(r).then(res=>{c.put(r,res.clone());return res}))));return}
 if(u.pathname.startsWith("/icons/"))return e.respondWith(caches.match(r).then(h=>h||fetch(r)));
 if(NEVER.test(u.pathname))return;
 if(r.mode!=="navigate")return;const pub=PUBLIC.test(u.pathname);
 e.respondWith(fetch(r).then(res=>{if(pub&&res.ok){const c=res.clone();caches.open(V).then(x=>x.put(r,c))}return res})
   .catch(()=>caches.match(r).then(h=>h||caches.match("/offline"))))});
self.addEventListener("push",e=>{let d={};try{d=e.data.json()}catch{d={title:"Kliva",body:e.data&&e.data.text()}}
 e.waitUntil(self.registration.showNotification(d.title||"Kliva",{body:d.body||"",icon:"/icons/icon-192.png",badge:"/icons/icon-192.png",tag:d.tag,data:{url:d.url||"/notifications"}}))});
self.addEventListener("notificationclick",e=>{e.notification.close();const url=new URL(e.notification.data?.url||"/notifications",location.origin).href;
 e.waitUntil(clients.matchAll({type:"window",includeUncontrolled:true}).then(ws=>{for(const w of ws)if("focus" in w){w.navigate(url);return w.focus()}return clients.openWindow(url)}))});
`;

export function mountPwa(app) {
  app.use("/icons", express.static(path.join(config.root, "public", "icons"), { maxAge: "7d" }));
  app.get("/manifest.webmanifest", (_req, res) => res.type("application/manifest+json").set("Cache-Control", "public, max-age=3600").send(JSON.stringify(MANIFEST)));
  app.get("/sw.js", (_req, res) => res.type("application/javascript").set({ "Cache-Control": "no-cache", "Service-Worker-Allowed": "/" }).send(SW));
  app.get("/offline", (_req, res) => res.send(page("Offline", `<span class="eyebrow">Offline</span><h1>You're offline</h1>
    <p class="mut">Kliva needs a connection to search songs and issue licences. Pages you opened recently still work. We'll be here when you're back.</p>
    <button class="btn" type="button" onclick="location.reload()">Try again</button>`)));
  app.get("/app", (_req, res) => res.send(page("Get the app", `<span class="eyebrow">Kliva on your phone</span><h1>Install <span class="holo">Kliva</span></h1>
    <p class="mut">No app store needed. Kliva installs straight from your browser, opens full screen, and can send you notifications when a licence is ready or a song sells.</p>
    <div class="row"><button class="btn" type="button" id="inst2" hidden>Install now</button><span class="ok" id="instok" hidden>✓ Kliva is installed. Open it from your home screen.</span></div>
    <div class="grid" style="margin-top:22px">
      <div class="card"><h3>Android (Chrome)</h3><ol class="mut" style="padding-left:20px;margin:8px 0 0"><li>Tap <b>Install now</b> above, or the ⋮ menu.</li><li>Choose <b>Install app</b> / <b>Add to Home screen</b>.</li><li>Open Kliva from your home screen.</li></ol></div>
      <div class="card"><h3>iPhone (Safari)</h3><ol class="mut" style="padding-left:20px;margin:8px 0 0"><li>Open kliva in <b>Safari</b>.</li><li>Tap the Share button <span aria-hidden="true">⬆︎</span>.</li><li>Choose <b>Add to Home Screen</b>, then <b>Add</b>.</li></ol></div>
      <div class="card"><h3>Notifications</h3><p class="mut" style="margin:8px 0 0">After installing, open <a href="/dashboard/notifications">notification settings</a> and tap <b>Turn on on this device</b>. You can also get updates on WhatsApp there.</p></div>
    </div>
    <script>if(matchMedia("(display-mode: standalone)").matches||navigator.standalone)document.getElementById("instok").hidden=false;
    addEventListener("beforeinstallprompt",e=>{e.preventDefault();const b=document.getElementById("inst2");b.hidden=false;b.onclick=async()=>{e.prompt();const c=await e.userChoice;if(c.outcome==="accepted"){b.hidden=true;document.getElementById("instok").hidden=false}}});</script>`)));
}
