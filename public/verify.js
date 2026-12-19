const $app = document.getElementById("app");
function h(tag, attrs, ...kids) { const el = document.createElement(tag); for (const [k, v] of Object.entries(attrs || {})) { if (v == null || v === false) continue; if (k.startsWith("on")) el.addEventListener(k.slice(2), v); else if (k === "class") el.className = v; else el.setAttribute(k, v === true ? "" : v); } for (const c of kids.flat()) if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(c)); return el; }
async function api(method, url, body) { const r = await fetch(url, { method, headers: { "content-type": "application/json", "x-requested-with": "fetch" }, body: body ? JSON.stringify(body) : undefined }); const j = await r.json().catch(() => ({})); if (!r.ok) { const e = new Error(j.error || "Request failed"); e.status = r.status; throw e; } return j; }
const show = (...n) => $app.replaceChildren(...n.flat());
const fmt = (d) => d ? new Date(d).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : "—";
const tokenFrom = (s) => { s = s.trim(); try { return new URL(s).searchParams.get("t") || s; } catch { return s; } };

function login() {
  const err = h("div", { class: "err" }), em = h("input", { type: "email", required: true }), pw = h("input", { type: "password", required: true });
  show(h("h2", {}, "Staff sign in"), h("p", { class: "lead" }, "Only organizers can check people in."), h("form", { onsubmit: async (e) => { e.preventDefault(); try { await api("POST", "/api/auth/login", { email: em.value, password: pw.value }); start(); } catch (x) { err.textContent = x.message; } } },
    h("label", {}, "Email", em), h("label", {}, "Password", pw), err, h("button", { class: "btn", type: "submit" }, "Sign in")));
}
async function lookup(token) {
  show(h("div", { class: "empty" }, "Checking pass…"));
  try {
    const d = await api("GET", "/api/verify/" + encodeURIComponent(token));
    const done = !!d.checkedInAt, cls = !d.valid ? "bad" : done ? "warn" : "good";
    const out = h("div");
    const info = h("div", { class: "res " + cls }, h("p", { class: "v", style: "color:var(--" + (cls === "good" ? "ok" : cls === "warn" ? "warn" : "bad") + ")" }, !d.valid ? "NOT VALID: " + d.status : done ? "ALREADY CHECKED IN" : "VALID PASS"),
      h("h3", {}, d.holder.name), h("p", { style: "margin:4px 0" }, d.holder.rollNo + " · " + d.holder.department + " · Year " + d.holder.year), d.team && h("p", { style: "margin:4px 0" }, "Team: " + d.team),
      h("p", { style: "margin:4px 0" }, d.event.title + " · " + d.regCode), done && h("p", { style: "margin:8px 0 0" }, "Checked in at " + fmt(d.checkedInAt)));
    const btn = h("button", { class: "btn", disabled: !d.valid || done, onclick: async () => { btn.disabled = true; try { await api("POST", "/api/verify/" + encodeURIComponent(token) + "/check-in"); lookup(token); } catch (x) { out.replaceChildren(h("div", { class: "err" }, x.message)); } } }, "Check in");
    show(info, out, h("div", { style: "display:flex;gap:10px;flex-wrap:wrap" }, btn, h("button", { class: "btn ghost", onclick: () => { history.replaceState(null, "", "/verify.html"); start(); } }, "Scan next")));
  } catch (x) {
    if (x.status === 401) return login();
    show(h("div", { class: "res bad" }, h("p", { class: "v", style: "color:var(--bad)" }, x.status === 403 ? "NOT ALLOWED" : "INVALID"), h("p", {}, x.message)), h("button", { class: "btn ghost", onclick: () => { history.replaceState(null, "", "/verify.html"); start(); } }, "Scan next"));
  }
}
async function scanner() {
  const input = h("input", { placeholder: "Paste pass link or code" });
  const box = h("div"); let stream;
  const go = () => { if (stream) stream.getTracks().forEach((t) => t.stop()); lookup(tokenFrom(input.value)); };
  const cam = h("button", { class: "btn", type: "button", onclick: async () => {
    if (!("BarcodeDetector" in window)) return box.replaceChildren(h("p", { class: "err" }, "In-page scanning is not supported in this browser. Use your phone's camera app to scan the pass, or paste the link above."));
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
      const v = h("video", { playsinline: true, muted: true, autoplay: true }); v.srcObject = stream; box.replaceChildren(v);
      const det = new BarcodeDetector({ formats: ["qr_code"] });
      const loop = async () => { if (!stream.active) return; try { const f = await det.detect(v); if (f[0]) { input.value = f[0].rawValue; return go(); } } catch {} setTimeout(loop, 250); }; loop();
    } catch { box.replaceChildren(h("p", { class: "err" }, "Camera permission was denied.")); }
  } }, "Scan with camera");
  show(h("h2", {}, "Scan a pass"), h("p", { class: "lead" }, "Point the camera at the participant's QR code."), cam, box, h("form", { style: "margin-top:20px", onsubmit: (e) => { e.preventDefault(); go(); } }, h("label", {}, "Or enter manually", input), h("button", { class: "btn ghost", type: "submit" }, "Look up")));
}
async function start() {
  const t = new URLSearchParams(location.search).get("t");
  const { user } = await api("GET", "/api/me");
  if (!user) return t ? login() : login();
  if (user.role === "STUDENT") return show(h("div", { class: "res bad" }, h("p", { class: "v", style: "color:var(--bad)" }, "STAFF ONLY"), h("p", {}, "This page is for organizers. Students can see their own pass under My registrations."), h("a", { class: "btn ghost", href: "/register.html#mine" }, "My registrations")));
  t ? lookup(t) : scanner();
}
start();
