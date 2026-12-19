const $app = document.getElementById("app");
function h(tag, attrs, ...kids) { const el = document.createElement(tag); for (const [k, v] of Object.entries(attrs || {})) { if (v == null || v === false) continue; if (k.startsWith("on")) el.addEventListener(k.slice(2), v); else if (k === "class") el.className = v; else if (k === "value") el.value = v; else el.setAttribute(k, v === true ? "" : v); } for (const c of kids.flat()) if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(c)); return el; }
async function api(method, url, body) { const r = await fetch(url, { method, headers: { "content-type": "application/json", "x-requested-with": "fetch" }, body: body ? JSON.stringify(body) : undefined }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || "Request failed"); return j; }
const show = (...n) => $app.replaceChildren(...n.flat());
const toLocal = (d) => { if (!d) return ""; const x = new Date(d); x.setMinutes(x.getMinutes() - x.getTimezoneOffset()); return x.toISOString().slice(0, 16); };
const STATUSES = ["PENDING", "CONFIRMED", "WAITLISTED", "REJECTED", "CANCELLED"];

function loginView() {
  const err = h("div", { class: "err" }), em = h("input", { type: "email", required: true }), pw = h("input", { type: "password", required: true });
  show(h("h2", {}, "Staff sign in"), h("form", { onsubmit: async (e) => { e.preventDefault(); try { const r = await api("POST", "/api/auth/login", { email: em.value, password: pw.value }); if (r.user.role === "STUDENT") { await api("POST", "/api/auth/logout"); throw new Error("This account is not staff"); } route(); } catch (x) { err.textContent = x.message; } } },
    h("label", {}, "Email", em), h("label", {}, "Password", pw), err, h("button", { class: "btn", type: "submit" }, "Sign in")));
}

async function regsView() {
  const [{ events }, stats] = await Promise.all([api("GET", "/api/admin/events"), api("GET", "/api/admin/stats").catch(() => null)]);
  const ev = h("select", {}, h("option", { value: "" }, "All events"), events.map((e) => h("option", { value: e.id }, e.title)));
  const st = h("select", {}, h("option", { value: "" }, "All statuses"), STATUSES.map((s) => h("option", {}, s)));
  const q = h("input", { placeholder: "Search name, roll no, email, ID" });
  const out = h("div"), csv = h("a", { class: "btn ghost" }, "Export CSV");
  const qstr = () => new URLSearchParams(Object.entries({ eventId: ev.value, status: st.value, search: q.value }).filter(([, v]) => v)).toString();
  const load = async () => {
    csv.href = "/api/admin/registrations.csv?" + qstr();
    const { registrations } = await api("GET", "/api/admin/registrations?" + qstr());
    out.replaceChildren(registrations.length ? h("div", { class: "scroll" }, h("table", {}, h("tr", {}, ["ID", "Name", "Roll no", "Dept", "Phone", "Event", "Team", "Status"].map((t) => h("th", {}, t))),
      registrations.map((r) => h("tr", {}, h("td", {}, r.regCode), h("td", {}, r.name, h("br"), h("span", { style: "color:var(--muted)" }, r.email)), h("td", {}, r.rollNo), h("td", {}, r.department + " Y" + r.year), h("td", {}, r.phone), h("td", {}, r.event), h("td", {}, r.team || "—"),
        h("td", {}, h("select", { "aria-label": "Status for " + r.regCode, onchange: async (e) => { try { await api("PATCH", "/api/admin/registrations/" + r.id, { status: e.target.value }); load(); } catch (x) { alert(x.message); e.target.value = r.status; } } }, STATUSES.map((s) => h("option", { selected: s === r.status }, s)))))))) : h("div", { class: "empty" }, "No registrations match."));
  };
  [ev, st].forEach((el) => el.addEventListener("change", load)); q.addEventListener("input", () => { clearTimeout(q.t); q.t = setTimeout(load, 300); });
  const total = stats ? stats.byEvent.reduce((a, b) => a + b.n, 0) : 0;
  show(h("h2", {}, "Registrations"), stats && h("div", { class: "grid", style: "margin-bottom:20px" }, h("div", { class: "stat" }, h("b", {}, total), "Registrations"), h("div", { class: "stat" }, h("b", {}, stats.teams), "Teams"), h("div", { class: "stat" }, h("b", {}, stats.byEvent.filter((x) => x.status === "PENDING").reduce((a, b) => a + b.n, 0)), "Awaiting approval")),
    h("div", { class: "grid", style: "margin-bottom:16px;align-items:end" }, ev, st, q, csv), out); load();
}

const FIELDS = [["title", "Title", "text"], ["slug", "URL slug (a-z, 0-9, -)", "text"], ["code", "Code for IDs (e.g. HACK)", "text"], ["tagline", "Tagline", "text"], ["description", "Description", "area"], ["rules", "Rules", "area"], ["prizes", "Prizes", "area"], ["venue", "Venue", "text"],
  ["startsAt", "Event date and time", "dt"], ["opensAt", "Registration opens", "dt"], ["closesAt", "Registration closes", "dt"], ["capacity", "Capacity (blank = unlimited)", "num"], ["minTeam", "Min team size", "num1"], ["maxTeam", "Max team size", "num1"]];
function eventForm(e, done) {
  const err = h("div", { class: "err" }), els = {};
  const sel = (opts, v) => h("select", {}, opts.map(([val, l]) => h("option", { value: val, selected: val === v }, l)));
  els.category = sel([["TECHNICAL", "Technical"], ["NON_TECHNICAL", "Non-technical"]], e.category); els.participation = sel([["INDIVIDUAL", "Individual"], ["TEAM", "Team"]], e.participation);
  const chk = (k, l) => { els[k] = h("input", { type: "checkbox", style: "width:auto;min-height:0", checked: !!e[k] }); return h("label", { style: "display:flex;gap:10px" }, els[k], l); };
  const qbox = h("textarea", { placeholder: "One per line. Start with * if required.", value: (e.questions || []).map((q, i) => (q.required ? "*" : "") + q.label).join("\n") });
  const inputs = FIELDS.map(([k, l, t]) => { els[k] = t === "area" ? h("textarea", { value: e[k] || "" }) : h("input", { type: t === "dt" ? "datetime-local" : t.startsWith("num") ? "number" : "text", value: t === "dt" ? toLocal(e[k]) : e[k] ?? "", min: t === "num1" ? 1 : t === "num" ? 1 : null }); return h("label", {}, l, els[k]); });
  return h("form", { class: "card", onsubmit: async (ev) => {
    ev.preventDefault(); err.textContent = "";
    const g = (k, t) => { const v = els[k].value.trim(); if (t === "dt") return v ? new Date(v).toISOString() : null; if (t === "num") return v ? Number(v) : null; if (t === "num1") return Number(v) || 1; return v || null; };
    const body = Object.fromEntries(FIELDS.map(([k, , t]) => [k, g(k, t)]));
    body.title = body.title || ""; body.slug = body.slug || ""; body.code = (body.code || "").toUpperCase();
    body.category = els.category.value; body.participation = els.participation.value;
    ["requiresApproval", "allowCancel", "registrationOpen", "archived"].forEach((k) => (body[k] = els[k].checked));
    body.questions = qbox.value.split("\n").map((s) => s.trim()).filter(Boolean).map((s, i) => ({ id: "q" + (i + 1), label: s.replace(/^\*/, ""), required: s.startsWith("*") }));
    try { e.id ? await api("PATCH", "/api/admin/events/" + e.id, body) : await api("POST", "/api/admin/events", body); done(); } catch (x) { err.textContent = x.message; }
  } }, h("h3", {}, e.id ? "Edit: " + e.title : "New event"), h("div", { class: "grid" }, inputs, h("label", {}, "Category", els.category), h("label", {}, "Participation", els.participation)),
    h("label", {}, "Extra questions", qbox), h("div", { class: "row", style: "justify-content:flex-start;gap:24px" }, chk("registrationOpen", "Registration open"), chk("requiresApproval", "Needs admin approval"), chk("allowCancel", "Allow cancellation"), e.id && chk("archived", "Archived")),
    err, h("button", { class: "btn", type: "submit" }, "Save event"));
}
async function eventsView() {
  const { events } = await api("GET", "/api/admin/events"); const box = h("div");
  show(h("h2", {}, "Events"), h("button", { class: "btn", onclick: () => box.replaceChildren(eventForm({ participation: "INDIVIDUAL", category: "TECHNICAL", minTeam: 1, maxTeam: 1, allowCancel: true }, eventsView)) }, "New event"), box,
    events.map((e) => h("div", { class: "card" }, h("div", { class: "row" }, h("div", {}, h("h3", {}, e.title, " ", h("span", { class: "tag" }, e.code)), h("span", { class: "st " + (e.registrationOpen ? "open" : "shut") }, e.registrationOpen ? "Open" : "Closed"), e.archived && h("span", { class: "tag" }, "Archived")),
      h("button", { class: "btn ghost", onclick: () => box.replaceChildren(eventForm(e, eventsView)) }, "Edit")))));
}
async function route() {
  try { const { user } = await api("GET", "/api/me"); if (!user || user.role === "STUDENT") return loginView(); (location.hash === "#events" ? eventsView : regsView)(); } catch (x) { show(h("div", { class: "empty" }, x.message)); }
}
addEventListener("hashchange", route); route();
