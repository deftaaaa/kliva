// /k.js: the one small script every page loads (landing page included). It sends page views,
// preview plays and button clicks to /api/e, and browser errors to /api/client-errors.
// ~1.5 KB, no cookies of its own (the server sets the "kv_vid" visitor id), respects Do Not Track.
export const CLIENT_JS = `(()=>{try{
if(navigator.doNotTrack==="1"||window.__kv)return;window.__kv=1;
const send=(u,d)=>{const b=JSON.stringify(d);if(navigator.sendBeacon&&navigator.sendBeacon(u,new Blob([b],{type:"application/json"})))return;fetch(u,{method:"POST",body:b,headers:{"Content-Type":"application/json"},keepalive:true}).catch(()=>{})};
const q=new URLSearchParams(location.search),ss=sessionStorage;
let sid=ss.getItem("kvs");if(!sid){sid=Math.random().toString(36).slice(2,12);ss.setItem("kvs",sid)}
const utm={source:q.get("utm_source")||q.get("ref"),medium:q.get("utm_medium"),campaign:q.get("utm_campaign")};
const track=(n,props,id)=>send("/api/e",{n,p:location.pathname,s:sid,r:document.referrer,u:utm,id,props});
window.kliva={track};
track("page_view");
const played=new Set();
const play=src=>{if(!src||played.has(src))return;played.add(src);track("preview_play",{src},(location.pathname.match(/^\\/songs\\/([^/]+)/)||[])[1])};
document.addEventListener("click",e=>{const p=e.target.closest&&e.target.closest(".play[data-src],[data-preview]");if(p)play(p.dataset.src||p.dataset.preview);
const b=e.target.closest&&e.target.closest("a.btn,button.btn,[data-track]");if(b)track("cta_click",{label:(b.dataset.track||b.textContent||"").trim().slice(0,60),href:b.getAttribute("href")||""})},true);
document.addEventListener("play",e=>{if(e.target&&e.target.tagName==="AUDIO")play(e.target.currentSrc||e.target.src)},true);
let errs=0;const report=(message,stack,source,line)=>{if(errs++>4||!message)return;send("/api/client-errors",{message:String(message).slice(0,500),stack:String(stack||"").slice(0,3000),source,line,path:location.pathname})};
addEventListener("error",e=>{if(e.message)report(e.message,e.error&&e.error.stack,e.filename,e.lineno)});
addEventListener("unhandledrejection",e=>{const r=e.reason;report(r&&r.message||String(r),r&&r.stack)});
}catch(_){}})();`;
