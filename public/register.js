const $app = document.getElementById("app");
let ME = null, META = null;
// DOM builder: text is always set with textContent, so student-entered data can never inject markup
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v); else if (k === "class") el.className = v; else if (k === "value") el.value = v; else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(c));
  return el;
}
async function api(method, url, body) {
  const r = await fetch(url, { method, headers: { "content-type": "application/json", "x-requested-with": "fetch" }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || "Request failed (" + r.status + ")");
  return j;
}
const fmt = (d) => d ? new Date(d).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : "To be announced";
const show = (...n) => { $app.replaceChildren(...n.flat()); window.scrollTo(0, 0); };
const field = (label, input) => h("label", {}, label, input);

function renderBanner() {
  const b = document.getElementById("banner"); b.replaceChildren();
  if (!ME || ME.emailVerified) return;
  const msg = h("span", {}, "Verify your email to register. We sent a link to " + ME.email + ". Check spam too. ");
  const btn = h("button", { class: "link", style: "color:var(--warn);text-decoration:underline;font:inherit;background:none;border:0;cursor:pointer", onclick: async () => {
    btn.disabled = true; try { await api("POST", "/api/auth/resend-verification"); msg.textContent = "A new link is on its way to " + ME.email + ". "; btn.remove(); } catch (x) { msg.textContent = x.message + " "; btn.disabled = false; } } }, "Resend email");
  b.append(h("div", { style: "background:#2a2108;border-bottom:1px solid var(--warn);color:var(--warn);padding:10px 24px;font-size:14px", role: "status" }, msg, btn));
}
function renderWho() {
  renderBanner();
  const w = document.getElementById("who"); w.replaceChildren();
  if (ME) { w.append(h("span", { style: "color:var(--muted);font-size:14px;margin-right:12px" }, ME.name + " "), h("button", { class: "link", onclick: async () => { await api("POST", "/api/auth/logout"); ME = null; renderWho(); location.hash = "#events"; route(); } }, "Log out")); }
  else w.append(h("a", { href: "#login" }, "Log in"));
  if (ME) { const f = META.factions.find((x) => x.id === ME.factionId); if (f) document.documentElement.style.setProperty("--a", f.color); }
  if (ME && ME.role !== "STUDENT") w.prepend(h("a", { href: "/admin.html", style: "margin-right:14px" }, "Admin"));
}

function authView(mode, next) {
  const err = h("div", { class: "err", role: "alert" });
  const f = {};
  const mk = (id, label, type, extra) => (f[id] = h("input", { id, type: type || "text", required: true, autocomplete: extra || "off" }));
  const signup = mode === "signup";
  const dept = (f.department = h("select", { required: true }, h("option", { value: "" }, "Choose…"), META.departments.map((d) => h("option", { value: d }, d))));
  const year = (f.year = h("select", { required: true }, [1, 2, 3, 4, 5, 6].map((y) => h("option", { value: y }, "Year " + y))));
  const form = h("form", { onsubmit: async (e) => {
    e.preventDefault(); err.textContent = ""; const btn = form.querySelector("button[type=submit]"); btn.disabled = true;
    try {
      const body = Object.fromEntries(Object.entries(f).map(([k, el]) => [k, el.value]));
      const r = await api("POST", signup ? "/api/auth/signup" : "/api/auth/login", signup ? body : { email: body.email, password: body.password });
      ME = r.user; renderWho(); location.hash = /^#[\w\/?=&%.-]*$/.test(next || "") ? next : "#events"; route();
    } catch (x) { err.textContent = x.message; btn.disabled = false; }
  } },
    signup && field("Full name", mk("name", "Full name", "text", "name")),
    field("College email" + (signup ? " (@" + META.emailDomain + ")" : ""), mk("email", "", "email", "email")),
    field("Password" + (signup ? " (8+ characters)" : ""), mk("password", "", "password", signup ? "new-password" : "current-password")),
    signup && field("Roll number", mk("rollNo")), signup && field("Department", dept), signup && field("Year of study", year),
    signup && field("Phone (WhatsApp preferred)", mk("phone", "", "tel", "tel")),
    err, h("button", { class: "btn", type: "submit" }, signup ? "Create account" : "Log in"));
  if (!signup) { delete f.name; delete f.rollNo; delete f.department; delete f.year; delete f.phone; }
  show(h("h2", {}, signup ? "Join the universe" : "Welcome back"), h("p", { class: "lead" }, signup ? "Your department decides your faction. You only fill this once." : "Log in to register for missions."), form,
    h("p", { class: "lead" }, signup ? "Already have an account? " : "New here? ", h("a", { href: "#" + (signup ? "login" : "signup") + (next ? "?next=" + encodeURIComponent(next) : "") }, signup ? "Log in" : "Create an account")),
    !signup && h("p", { class: "lead" }, h("a", { href: "#forgot" }, "Forgot your password?")));
}

async function eventsView() {
  show(h("div", { class: "empty" }, "Loading missions…"));
  const { events } = await api("GET", "/api/events");
  let filter = "all";
  const list = h("div"), chips = h("div", { class: "chips" });
  const filters = { all: "All", TECHNICAL: "Technical", NON_TECHNICAL: "Non-technical", INDIVIDUAL: "Individual", TEAM: "Team", open: "Registration open", closed: "Registration closed" };
  const test = (e) => filter === "all" || e.category === filter || e.participation === filter || (filter === "open" && e.registrationOpen) || (filter === "closed" && !e.registrationOpen);
  const draw = () => {
    chips.replaceChildren(...Object.entries(filters).map(([k, v]) => h("button", { class: "chip", "aria-pressed": String(filter === k), onclick: () => { filter = k; draw(); } }, v)));
    const shown = events.filter(test);
    list.replaceChildren(...(shown.length ? shown.map(card) : [h("div", { class: "empty" }, "No missions match this filter.")]));
  };
  const card = (e) => h("div", { class: "card" }, h("div", { class: "row" },
    h("div", {}, h("h3", {}, e.title), h("p", { class: "lead", style: "margin:0 0 8px" }, e.tagline || ""),
      h("span", { class: "tag" }, e.category === "TECHNICAL" ? "Technical" : "Non-technical"), h("span", { class: "tag" }, e.participation === "TEAM" ? "Team of " + e.minTeam + "–" + e.maxTeam : "Individual"),
      e.spotsLeft != null && h("span", { class: "tag" }, e.spotsLeft + " seats left")),
    h("div", { style: "text-align:right" }, h("div", { class: "st " + (e.registrationOpen ? "open" : "shut"), style: "margin-bottom:10px;display:inline-block" }, e.registrationOpen ? "Open" : "Closed"), h("br"),
      h("a", { class: "btn", href: "#event/" + e.slug }, e.registrationOpen ? "View and register" : "View details"))));
  show(h("h2", {}, "Missions"), h("p", { class: "lead" }, "Pick a mission, check the rules and register. Details marked “To be announced” are set by the organizers."), chips, list); draw();
}

async function eventView(slug) {
  const { event: e } = await api("GET", "/api/events/" + slug);
  const sec = (t, v) => h("div", { class: "sec" }, h("h3", {}, t), h("p", {}, v || "To be announced"));
  const parts = [h("a", { href: "#events", class: "lead" }, "← All missions"), h("h2", { style: "margin-top:12px" }, e.title), h("p", { class: "lead" }, e.tagline || ""),
    sec("About", e.description), sec("Rules", e.rules), sec("Prizes", e.prizes), sec("When", fmt(e.startsAt)), sec("Where", e.venue), sec("Registration closes", e.closesAt ? fmt(e.closesAt) : null)];
  if (!e.registrationOpen) parts.push(h("div", { class: "empty" }, e.closedReason || "Registration is closed"));
  else if (!ME) parts.push(h("a", { class: "btn", href: "#login?next=" + encodeURIComponent("#event/" + slug) }, "Log in to register"));
  else if (!ME.emailVerified) parts.push(h("div", { class: "empty" }, "Verify your email to register. Open the link we emailed to " + ME.email + ", then refresh this page."));
  else parts.push(regForm(e));
  show(...parts);
}

function regForm(e) {
  const err = h("div", { class: "err", role: "alert" });
  const team = e.participation === "TEAM";
  const name = h("input", { required: true, maxlength: 40 });
  const emails = h("div", { style: "display:grid;gap:8px" });
  const addMember = () => emails.children.length < e.maxTeam - 1 && emails.append(h("input", { type: "email", placeholder: "teammate college email", "aria-label": "Teammate email" }));
  for (let i = 0; i < Math.max(1, e.minTeam - 1); i++) addMember();
  const qs = e.questions.map((q) => ({ q, el: h("input", { required: q.required, maxlength: 500 }) }));
  const decl = h("input", { type: "checkbox", required: true, style: "width:auto;min-height:0" });
  const form = h("form", { class: "card", style: "max-width:none", onsubmit: async (ev) => {
    ev.preventDefault(); err.textContent = ""; const btn = form.querySelector("button[type=submit]"); btn.disabled = true;
    try {
      const body = { declaration: decl.checked, answers: Object.fromEntries(qs.map(({ q, el }) => [q.id, el.value])) };
      if (team) { body.teamName = name.value; body.memberEmails = [...emails.children].map((i) => i.value).filter(Boolean); }
      const { registration } = await api("POST", "/api/events/" + e.slug + "/register", body); // success is only shown after the server has saved it
      successView(registration, team ? name.value : null);
    } catch (x) { err.textContent = x.message; btn.disabled = false; }
  } },
    h("h3", {}, "Register for " + e.title),
    h("p", { class: "lead" }, "Registering as " + ME.name + " (" + ME.rollNo + ")."),
    team && field("Team name", name),
    team && h("div", {}, h("p", { class: "lead", style: "margin:0 0 8px" }, "You are the team leader. Each teammate gets an email invite and joins when they accept (they can sign up first if they have no account). Total size " + e.minTeam + "–" + e.maxTeam + " including you."), emails,
      h("button", { type: "button", class: "btn ghost", style: "margin-top:8px", onclick: addMember }, "Add teammate")),
    qs.map(({ q, el }) => field(q.label + (q.required ? "" : " (optional)"), el)),
    h("label", { style: "display:flex;gap:10px;align-items:flex-start" }, decl, "I have read the rules and the details I entered are correct."),
    err, h("button", { class: "btn", type: "submit" }, "Register now"));
  return form;
}

function successView(r, teamName) {
  const msg = { CONFIRMED: "Your seat is confirmed.", PENDING: "Your registration is recorded and waiting for organizer approval.", WAITLISTED: "The event is full, so you are on the waitlist. You will be moved up if a seat opens." }[r.status];
  show(h("div", { class: "card" }, h("div", { class: "big" }, "MISSION ACCEPTED."), h("p", { class: "lead" }, msg), h("div", { class: "code" }, r.regCode),
    h("p", {}, h("b", {}, "Event: "), r.event.title), teamName && h("p", {}, h("b", {}, "Team: "), teamName), r.invited && r.invited.length > 0 && h("p", {}, h("b", {}, "Invites sent to: "), r.invited.join(", "), h("br"), h("span", { class: "lead" }, "They show up on your team once they accept. Manage invites under My registrations.")), h("p", {}, h("b", {}, "Status: "), h("span", { class: "st " + r.status }, r.status)),
    h("p", {}, h("b", {}, "When: "), fmt(r.event.startsAt), " · ", r.event.venue || "Venue to be announced"),
    h("p", { class: "lead" }, "Keep this registration ID. You can find it anytime under My registrations.")),
    h("div", { class: "noprint" }, r.status === "CONFIRMED" && h("a", { class: "btn", href: "#pass/" + r.id, style: "margin-right:8px" }, "Get event pass"),  h("button", { class: "btn ghost", onclick: () => print() }, "Print receipt"), " ", h("a", { class: "btn", href: "#mine" }, "My registrations")));
}

async function mineView() {
  if (!ME) return authView("login", "#mine");
  const [{ registrations }, { invites }] = await Promise.all([api("GET", "/api/my/registrations"), api("GET", "/api/my/invites")]);
  const inviteCards = invites.map((i) => h("div", { class: "card", style: "border-color:var(--accent,#e0344a)" }, h("h3", {}, "Team invite: " + i.event.title),
    h("p", {}, h("b", {}, i.leader), " invited you to join team ", h("b", {}, i.team), "."),
    h("p", { class: "lead" }, fmt(i.event.startsAt), " · ", i.event.venue || "Venue to be announced"),
    h("button", { class: "btn", style: "margin-right:8px", onclick: () => respond(i.id, "accept") }, "Accept"), h("button", { class: "btn ghost", onclick: () => respond(i.id, "decline") }, "Decline")));
  const respond = async (id, verb) => { try { await api("POST", "/api/invites/" + id + "/" + verb); mineView(); } catch (x) { alert(x.message); } };
  const inviteManager = (r) => r.asLeader && r.team && r.status !== "CANCELLED" && h("div", {},
    r.team.invites.length > 0 && h("p", {}, h("b", {}, "Pending invites: ")),
    r.team.invites.map((i) => h("div", { class: "row", style: "margin:4px 0" }, h("span", {}, i.email),
      h("span", {}, h("button", { class: "link", onclick: async () => { try { await api("POST", "/api/teams/" + r.team.id + "/invites/" + i.id + "/resend"); alert("Invite resent"); } catch (x) { alert(x.message); } } }, "Resend"), " ",
        h("button", { class: "link", onclick: async () => { try { await api("DELETE", "/api/teams/" + r.team.id + "/invites/" + i.id); mineView(); } catch (x) { alert(x.message); } } }, "Revoke")))),
    r.team.members.length + r.team.invites.length < r.team.maxTeam && (() => { const inp = h("input", { type: "email", placeholder: "teammate college email", "aria-label": "Invite email" });
      return h("div", { style: "display:flex;gap:8px;margin:8px 0" }, inp, h("button", { class: "btn ghost", onclick: async () => { try { await api("POST", "/api/teams/" + r.team.id + "/invites", { email: inp.value }); mineView(); } catch (x) { alert(x.message); } } }, "Invite")); })());
  const cards = registrations.map((r) => h("div", { class: "card" }, h("div", { class: "row" }, h("div", {}, h("h3", {}, r.event.title), h("div", { class: "code", style: "font-size:16px;padding:6px 10px;margin:4px 0;border-color:var(--line);color:var(--text)" }, r.regCode)), h("span", { class: "st " + r.status }, r.status)),
    h("p", { class: "lead" }, fmt(r.event.startsAt), " · ", r.event.venue || "Venue to be announced"),
    r.team && h("p", {}, h("b", {}, "Team " + r.team.name + ": "), r.team.members.map((m) => m.name + (m.isLeader ? " (leader)" : "")).join(", ")),
    inviteManager(r),
    r.status === "CONFIRMED" && h("a", { class: "btn", href: "#pass/" + r.id, style: "margin-right:8px" }, "View event pass"),
    r.asLeader && r.status !== "CANCELLED" && r.event.allowCancel && h("button", { class: "btn ghost", onclick: async (ev) => { if (!confirm("Cancel this registration? " + (r.team ? "Your team will be dissolved." : ""))) return; try { await api("POST", "/api/registrations/" + r.id + "/cancel"); mineView(); } catch (x) { alert(x.message); } } }, "Cancel registration")));
  show(h("h2", {}, "My registrations"), inviteCards, cards.length ? cards : h("div", { class: "empty" }, "You have not registered for anything yet. ", h("a", { href: "#events" }, "Browse missions")));
}


async function passView(id) {
  let pass;
  try { pass = (await api("GET", "/api/registrations/" + id + "/pass")).pass; }
  catch (x) { return show(h("a", { href: "#mine", class: "lead" }, "← My registrations"), h("div", { class: "empty", style: "margin-top:14px" }, x.message)); }
  const accent = getComputedStyle(document.documentElement).getPropertyValue("--a").trim() || "#e0344a";
  const row = (k, v) => h("p", { style: "margin:0 0 10px" }, h("small", { style: "color:var(--muted);display:block;font-size:12px" }, k), v);
  show(h("a", { href: "#mine", class: "lead noprint" }, "← My registrations"),
    h("div", { class: "pass", style: "margin-top:14px" },
      h("div", { class: "pass-info" }, h("small", { class: "pass-brand" }, "TECH ODYSSEY 2027 · EVENT PASS"), h("h2", { style: "font-size:clamp(24px,5vw,38px)" }, pass.event.title),
        row("Participant", pass.holder.name + " · " + pass.holder.rollNo), pass.team && row("Team", pass.team),
        row("When", fmt(pass.event.startsAt)), row("Where", pass.event.venue || "Venue to be announced"), row("Registration ID", pass.regCode)),
      h("div", { class: "pass-qr" }, h("img", { src: pass.qr, alt: "QR code for pass " + pass.regCode, width: 220, height: 220 }), h("small", {}, "Show this at the gate"))),
    h("div", { class: "noprint", style: "margin-top:16px;display:flex;gap:10px;flex-wrap:wrap" },
      h("button", { class: "btn", onclick: () => downloadPass(pass, accent) }, "Download as image"), h("button", { class: "btn ghost", onclick: () => print() }, "Print / save as PDF")),
    h("p", { class: "lead noprint", style: "margin-top:14px" }, "Each person on a team gets their own pass. This one only works for you."));
}
function downloadPass(p, accent) {
  const c = document.createElement("canvas"); c.width = 1000; c.height = 520; const x = c.getContext("2d");
  x.fillStyle = "#070918"; x.fillRect(0, 0, 1000, 520); x.fillStyle = accent; x.fillRect(0, 0, 14, 520);
  x.fillStyle = "#a3a8c8"; x.font = "600 18px sans-serif"; x.fillText("TECH ODYSSEY 2027 · EVENT PASS", 54, 66);
  x.fillStyle = "#fff"; x.font = "900 46px sans-serif"; x.fillText(p.event.title.slice(0, 22), 54, 130);
  const lines = [["PARTICIPANT", p.holder.name + " · " + p.holder.rollNo], p.team ? ["TEAM", p.team] : null, ["WHEN", fmt(p.event.startsAt)], ["WHERE", p.event.venue || "Venue to be announced"], ["REGISTRATION ID", p.regCode]].filter(Boolean);
  lines.forEach(([k, v], i) => { const y = 200 + i * 62; x.fillStyle = "#a3a8c8"; x.font = "600 14px sans-serif"; x.fillText(k, 54, y); x.fillStyle = "#fff"; x.font = "500 24px sans-serif"; x.fillText(String(v).slice(0, 34), 54, y + 28); });
  const img = new Image();
  img.onload = () => { x.fillStyle = "#fff"; x.fillRect(660, 110, 300, 300); x.drawImage(img, 670, 120, 280, 280); x.fillStyle = "#a3a8c8"; x.font = "500 16px sans-serif"; x.fillText("Show this at the gate", 720, 445);
    c.toBlob((b) => { const a = document.createElement("a"); a.href = URL.createObjectURL(b); a.download = p.regCode + "-pass.png"; a.click(); }); };
  img.src = p.qr;
}

async function verifyView(token) {
  show(h("div", { class: "empty" }, "Verifying your email…"));
  try {
    await api("POST", "/api/auth/verify", { token });
    ME = (await api("GET", "/api/me")).user; renderWho();
    show(h("div", { class: "card" }, h("div", { class: "big" }, "EMAIL VERIFIED."), h("p", { class: "lead" }, "You can now register for missions."), h("a", { class: "btn", href: "#events" }, "Browse missions")));
  } catch (x) { show(h("div", { class: "card" }, h("h3", {}, "Could not verify"), h("p", { class: "lead" }, x.message), ME && !ME.emailVerified ? h("p", { class: "lead" }, "Use “Resend email” in the yellow bar at the top for a fresh link.") : h("a", { class: "btn", href: "#login" }, "Log in"))); }
}
function forgotView() {
  const err = h("div", { class: "err", role: "alert" }), em = h("input", { type: "email", required: true, autocomplete: "email" });
  const form = h("form", { onsubmit: async (e) => { e.preventDefault(); err.textContent = ""; const b = form.querySelector("button"); b.disabled = true;
    try { const r = await api("POST", "/api/auth/forgot", { email: em.value }); form.replaceChildren(h("p", { class: "lead" }, r.message + " The link works for 1 hour.")); } catch (x) { err.textContent = x.message; b.disabled = false; } } },
    h("label", {}, "College email", em), err, h("button", { class: "btn", type: "submit" }, "Send reset link"));
  show(h("h2", {}, "Forgot your password?"), h("p", { class: "lead" }, "Enter your college email and we will send you a link to choose a new one."), form, h("p", { class: "lead" }, h("a", { href: "#login" }, "Back to log in")));
}
function resetView(token) {
  const err = h("div", { class: "err", role: "alert" }), pw = h("input", { type: "password", required: true, minlength: 8, autocomplete: "new-password" });
  const form = h("form", { onsubmit: async (e) => { e.preventDefault(); err.textContent = ""; const b = form.querySelector("button"); b.disabled = true;
    try { await api("POST", "/api/auth/reset", { token, password: pw.value }); show(h("div", { class: "card" }, h("div", { class: "big" }, "PASSWORD UPDATED."), h("p", { class: "lead" }, "Log in with your new password."), h("a", { class: "btn", href: "#login" }, "Log in"))); }
    catch (x) { err.textContent = x.message; b.disabled = false; } } },
    h("label", {}, "New password (8+ characters)", pw), err, h("button", { class: "btn", type: "submit" }, "Update password"));
  show(h("h2", {}, "Choose a new password"), form);
}

async function route() {
  try {
    if (!META) { const [m, me] = await Promise.all([api("GET", "/api/meta"), api("GET", "/api/me")]); META = m; ME = me.user; renderWho(); }
    const [path, qs] = location.hash.slice(1).split("?"); const next = new URLSearchParams(qs || "").get("next");
    const tk = new URLSearchParams(qs || "").get("token");
    if (path === "verify") return verifyView(tk || "");
    if (path === "forgot") return forgotView();
    if (path === "reset") return resetView(tk || "");
    if (path === "login") return authView("login", next);
    if (path === "signup") return authView("signup", next);
    if (path === "mine" || path === "invites") return mineView();
    if (path.startsWith("pass/")) return ME ? await passView(path.slice(5)) : authView("login", "#" + path);
    if (path.startsWith("event/")) return await eventView(path.slice(6));
    return await eventsView();
  } catch (x) { show(h("div", { class: "empty" }, "Could not load this page: " + x.message)); }
}
addEventListener("hashchange", route); route();
