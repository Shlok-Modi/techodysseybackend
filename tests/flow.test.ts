import "./setup.js";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { app } from "../src/app.js";
import { db, pool } from "../src/db/index.js";
import { outbox } from "../src/mail.js";
import http from "node:http";
import { hashPassword, verifyPassword } from "../src/password.js";
import bcrypt from "bcryptjs";

const server = app.listen(0);
const base = `http://localhost:${(server.address() as any).port}`;
let pass = 0;
const ok = (name: string) => { pass++; console.log("  ✓", name); };

class Client {
  cookie = "";
  async call(method: string, url: string, body?: unknown, headers: Record<string, string> = { "x-requested-with": "fetch" }) {
    const r = await fetch(base + url, { method, headers: { "content-type": "application/json", cookie: this.cookie, ...headers }, body: body ? JSON.stringify(body) : undefined });
    const sc = r.headers.get("set-cookie"); if (sc) this.cookie = sc.split(";")[0];
    const text = await r.text();
    let json: any = null; try { json = JSON.parse(text); } catch {}
    return { status: r.status, json, text };
  }
}
const PW = "Tr0ub4dor-Test-91", ADMIN_PW = "Vx7!qLm2#Rt9-Zp4";
const student = (i: number, extra: Record<string, unknown> = {}) => ({ name: `Student ${i}`, email: `s${i}@nitdelhi.ac.in`, password: PW, rollNo: `231${String(i).padStart(3, "0")}`, department: "CSE 1", year: 2, phone: "9876543210", ...extra });
const tokenFor = (email: string, kind: "verify" | "reset" = "verify") => {
  const m = [...outbox].reverse().find((x) => x.to === email && x.subject.toLowerCase().includes(kind));
  assert.ok(m, `no ${kind} mail for ${email}`); return /token=([\w-]+)/.exec(m!.text)![1];
};
const verifyEmail = async (email: string) => { const r = await new Client().call("POST", "/api/auth/verify", { token: tokenFor(email) }); assert.equal(r.status, 200, JSON.stringify(r.json)); };
async function signup(i: number, extra = {}, verify = true) { const c = new Client(); const r = await c.call("POST", "/api/auth/signup", student(i, extra)); assert.equal(r.status, 201, JSON.stringify(r.json)); if (verify) await verifyEmail(r.json.user.email); return c; }

// clean slate (keeps factions, seeded events and the admin)
await db.execute(sql`truncate sessions, rate_limits, check_ins, registrations, team_invites, team_members, teams, audit_logs restart identity cascade`);
await db.execute(sql`delete from users where role = 'STUDENT'`);
await db.execute(sql`delete from events where code like 'T%'`);

console.log("Auth");
{
  const c = new Client();
  let r = await c.call("POST", "/api/auth/signup", student(1, { email: "x@gmail.com" }));
  assert.equal(r.status, 400); ok("rejects non-college email");
  r = await c.call("POST", "/api/auth/signup", student(1, { password: "short" })); assert.equal(r.status, 400); ok("rejects weak password");
  r = await c.call("POST", "/api/auth/signup", student(1, { department: "Hogwarts" })); assert.equal(r.status, 400); ok("rejects unknown department");
  r = await c.call("POST", "/api/auth/signup", student(1)); assert.equal(r.status, 201); ok("signs up a student");
  assert.equal((await c.call("GET", "/api/me")).json.user.email, "s1@nitdelhi.ac.in"); ok("session cookie works");
  await verifyEmail("s1@nitdelhi.ac.in");
  r = await new Client().call("POST", "/api/auth/signup", student(1, { rollNo: "999999" })); assert.equal(r.status, 409); ok("duplicate email blocked");
  r = await new Client().call("POST", "/api/auth/signup", student(99, { rollNo: "231001" })); assert.equal(r.status, 409); ok("duplicate roll number blocked");
  r = await new Client().call("POST", "/api/auth/login", { email: "s1@nitdelhi.ac.in", password: "wrongpass1" }); assert.equal(r.status, 401); ok("wrong password rejected");
  r = await new Client().call("POST", "/api/auth/login", { email: "s1@nitdelhi.ac.in", password: PW }); assert.equal(r.status, 200); ok("login works");
  r = await new Client().call("POST", "/api/auth/login", { email: "s1@nitdelhi.ac.in", password: PW }, {}); assert.equal(r.status, 403); ok("CSRF header required");
}

console.log("Admin + events");
const admin = new Client();
assert.equal((await admin.call("POST", "/api/auth/login", { email: "admin@nitdelhi.ac.in", password: ADMIN_PW })).status, 200);
const mk = async (b: Record<string, unknown>) => { const r = await admin.call("POST", "/api/admin/events", b); assert.equal(r.status, 201, JSON.stringify(r.json)); return r.json.event; };
const cap = await mk({ slug: "test-cap", code: "TCAP", title: "Capacity test", capacity: 3, registrationOpen: true });
const team = await mk({ slug: "test-team", code: "TTEAM", title: "Team test", participation: "TEAM", minTeam: 2, maxTeam: 3, registrationOpen: true, questions: [{ id: "track", label: "Preferred track", required: true }] });
const closed = await mk({ slug: "test-closed", code: "TCLOSE", title: "Closed test" });
{
  const s = await signup(50);
  assert.equal((await s.call("POST", "/api/admin/events", { slug: "nope", code: "NOPE", title: "nope" })).status, 403); ok("student cannot create events");
  assert.equal((await new Client().call("GET", "/api/admin/registrations")).status, 401); ok("admin API needs login");
  assert.equal((await admin.call("POST", "/api/admin/events", { slug: "test-cap", code: "ZZZ", title: "dup" })).status, 409); ok("duplicate event slug blocked");
}

console.log("Registration");
const reg = (c: Client, slug: string, body: any = {}) => c.call("POST", `/api/events/${slug}/register`, { declaration: true, ...body });
{
  const anon = await reg(new Client(), "test-cap"); assert.equal(anon.status, 401); ok("must be signed in");
  const s = await signup(51);
  assert.equal((await reg(s, "test-closed")).status, 409); ok("closed event refuses registration");
  assert.equal((await s.call("POST", "/api/events/test-cap/register", { declaration: false })).status, 400); ok("declaration required");
  assert.equal((await reg(s, "nope-event")).status, 404); ok("unknown event is 404");

  // 8 people try for 3 seats at the same instant
  const crowd = await Promise.all([1, 2, 3, 4, 5, 6, 7, 8].map((i) => signup(100 + i)));
  const results = await Promise.all(crowd.map((c) => reg(c, "test-cap")));
  assert.ok(results.every((r) => r.status === 201));
  const statuses = results.map((r) => r.json.registration.status);
  assert.equal(statuses.filter((x) => x === "CONFIRMED").length, 3, JSON.stringify(statuses));
  assert.equal(statuses.filter((x) => x === "WAITLISTED").length, 5);
  const codes = results.map((r) => r.json.registration.regCode);
  assert.equal(new Set(codes).size, 8); assert.ok(codes.every((c) => /^TO27-TCAP-\d{4}$/.test(c)));
  ok("8 simultaneous registrations for 3 seats: exactly 3 confirmed, 5 waitlisted, 8 unique IDs");

  assert.equal((await reg(crowd[0], "test-cap")).status, 409); ok("duplicate registration blocked");
  const my = await crowd[0].call("GET", "/api/my/registrations");
  assert.equal(my.json.registrations.length, 1); ok("My registrations lists it");
}

console.log("Teams + invites");
{
  const lead = await signup(60), m1 = await signup(61), m2 = await signup(62), m3 = await signup(63), m4 = await signup(64);
  const a = { track: "AI" };
  const E = (i: number) => `s${i}@nitdelhi.ac.in`;
  const invites = async (c: Client) => (await c.call("GET", "/api/my/invites")).json.invites as any[];
  let r = await reg(lead, "test-team", { teamName: "Alpha", memberEmails: [], answers: a }); assert.equal(r.status, 400); ok("too-small team refused");
  r = await reg(lead, "test-team", { teamName: "Alpha", memberEmails: [E(61), E(62), E(63)], answers: a }); assert.equal(r.status, 400); ok("too-large team refused");
  r = await reg(lead, "test-team", { teamName: "Alpha", memberEmails: ["x@gmail.com"], answers: a }); assert.equal(r.status, 400); assert.match(r.json.error, /nitdelhi/); ok("invite outside the college domain refused");
  r = await reg(lead, "test-team", { teamName: "Alpha", memberEmails: [E(61)] }); assert.equal(r.status, 400); ok("required event question enforced");
  r = await reg(lead, "test-team", { teamName: "Alpha", memberEmails: [E(61), "ghost@nitdelhi.ac.in"], answers: a });
  assert.equal(r.status, 201, JSON.stringify(r.json)); assert.equal(r.json.registration.status, "CONFIRMED"); const leadReg = r.json.registration; ok("team registers with invites, even for emails without an account");
  assert.equal(outbox.filter((m) => /invited you/.test(m.subject) && m.to === E(61)).length, 1); ok("invite email sent");
  let mine = (await lead.call("GET", "/api/my/registrations")).json.registrations[0];
  assert.equal(mine.team.members.length, 1); assert.equal(mine.team.invites.length, 2); ok("leader is the only member until invitees accept; pending invites listed");

  const inv1 = (await invites(m1))[0]; assert.equal((await invites(m1)).length, 1); assert.equal(inv1.leader, "Student 60"); ok("invitee sees the invite");
  assert.equal((await invites(m2)).length, 0); assert.equal((await m2.call("POST", `/api/invites/${inv1.id}/accept`)).status, 404); ok("someone else cannot see or accept the invite");
  assert.equal((await new Client().call("POST", `/api/invites/${inv1.id}/accept`)).status, 401); ok("accepting requires sign-in");
  r = await m1.call("POST", `/api/invites/${inv1.id}/accept`); assert.equal(r.status, 200, JSON.stringify(r.json)); ok("invitee accepts");
  assert.equal((await m1.call("POST", `/api/invites/${inv1.id}/accept`)).status, 409); ok("invite cannot be accepted twice");
  mine = (await m1.call("GET", "/api/my/registrations")).json.registrations[0]; assert.equal(mine.team.members.length, 2); assert.equal(mine.asLeader, false); assert.equal(mine.team.invites.length, 0); ok("teammate sees the team in their dashboard");
  assert.ok(outbox.some((m) => m.to === E(60) && /joined/.test(m.subject))); ok("leader is told when someone joins");
  r = await m1.call("POST", `/api/registrations/${leadReg.id}/cancel`); assert.equal(r.status, 404); ok("teammate cannot cancel the leader's registration");

  const tid = (await lead.call("GET", "/api/my/registrations")).json.registrations[0].team.id;
  r = await lead.call("POST", `/api/teams/${tid}/invites`, { email: E(62) }); assert.equal(r.status, 409); assert.match(r.json.error, /full/); ok("team size cap counts pending invites");
  const ghost = (await lead.call("GET", "/api/my/registrations")).json.registrations[0].team.invites[0];
  r = await m1.call("DELETE", `/api/teams/${tid}/invites/${ghost.id}`); assert.equal(r.status, 404); ok("only the leader can revoke");
  r = await lead.call("POST", `/api/teams/${tid}/invites/${ghost.id}/resend`); assert.equal(r.status, 429); ok("resend is rate limited");
  r = await lead.call("DELETE", `/api/teams/${tid}/invites/${ghost.id}`); assert.equal(r.status, 200); ok("leader revokes an invite");
  r = await lead.call("POST", `/api/teams/${tid}/invites`, { email: lead ? E(60) : "" }); assert.equal(r.status, 400); ok("cannot invite yourself");
  r = await lead.call("POST", `/api/teams/${tid}/invites`, { email: E(61) }); assert.equal(r.status, 409); assert.match(r.json.error, /already/); ok("cannot invite an existing member");
  r = await lead.call("POST", `/api/teams/${tid}/invites`, { email: E(62) }); assert.equal(r.status, 201); ok("leader invites another teammate (team now 2 + 1 pending of max 3)");
  r = await lead.call("POST", `/api/teams/${tid}/invites`, { email: E(62) }); assert.equal(r.status, 409); ok("duplicate pending invite refused");
  r = await m1.call("POST", `/api/teams/${tid}/invites`, { email: E(63) }); assert.equal(r.status, 404); ok("non-leader cannot invite");

  r = await reg(m3, "test-team", { teamName: "alpha", memberEmails: [E(64)], answers: a }); assert.equal(r.status, 409); assert.match(r.json.error, /taken/); ok("team names are unique per event (case-insensitive)");
  const inv2 = (await invites(m2))[0];
  r = await reg(m2, "test-team", { teamName: "Beta", memberEmails: [E(63)], answers: a }); assert.equal(r.status, 201); ok("invitee may start their own team instead");
  r = await m2.call("POST", `/api/invites/${inv2.id}/accept`); assert.equal(r.status, 409); ok("accepting is refused if already registered for the event");
  r = await m2.call("POST", `/api/invites/${inv2.id}/decline`); assert.equal(r.status, 200); assert.equal((await invites(m2)).length, 0); ok("invitee declines");
  r = await lead.call("POST", `/api/teams/${tid}/invites`, { email: E(62) }); assert.equal(r.status, 409); assert.match(r.json.error, /cannot be invited/); ok("cannot invite someone already in another team (vague on purpose)");
  const inv3 = (await invites(m3))[0]; // Beta's invite to s63
  r = await m3.call("POST", `/api/invites/${inv3.id}/accept`); assert.equal(r.status, 200); ok("second team gets its member");
  r = await m2.call("POST", `/api/registrations/${(await m2.call("GET", "/api/my/registrations")).json.registrations[0].id}/cancel`); assert.equal(r.status, 200);
  r = await lead.call("POST", `/api/teams/${tid}/invites`, { email: E(62) }); assert.equal(r.status, 201); ok("declined invitee can be invited again once free");
  const invLead = (await invites(m2))[0];
  r = await m2.call("POST", `/api/invites/${invLead.id}/accept`); assert.equal(r.status, 200); ok("after cancelling own registration, invitee can join the team that invited them");

  const before = outbox.length;
  r = await lead.call("POST", `/api/registrations/${leadReg.id}/cancel`); assert.equal(r.status, 200); ok("leader cancels");
  const sent = outbox.slice(before);
  assert.ok(sent.some((m) => m.to === E(60) && /Registration cancelled/.test(m.subject))); ok("canceller gets a confirmation email");
  assert.ok(sent.some((m) => m.to === E(61) && /was cancelled/.test(m.subject)) && sent.some((m) => m.to === E(62) && /was cancelled/.test(m.subject))); ok("teammates and pending invitees are told the team was cancelled");
  assert.equal(sent.filter((m) => m.to === E(63)).length, 0); ok("unrelated people get nothing");
  assert.equal((await lead.call("POST", `/api/registrations/${leadReg.id}/cancel`)).status, 409); ok("double cancel refused");
  r = await m1.call("POST", `/api/invites/${inv1.id}/decline`); assert.equal(r.status, 404); // invite rows are deleted with the team
  r = await reg(m1, "test-team", { teamName: "Delta", memberEmails: [E(62)], answers: a }); assert.equal(r.status, 201); ok("cancelling frees teammates to re-form teams");
  r = await reg(lead, "test-team", { teamName: "Alpha", memberEmails: [E(64)], answers: a }); assert.equal(r.status, 201); ok("cancelled leader can register again");
  const inv4 = (await invites(m4))[0]; assert.ok(inv4);
}

console.log("Admin management");
{
  let r = await admin.call("GET", "/api/admin/registrations?eventId=" + cap.id); assert.equal(r.json.registrations.length, 8); ok("admin lists registrations with filters");
  const waitlisted = r.json.registrations.find((x: any) => x.status === "WAITLISTED");
  r = await admin.call("PATCH", `/api/admin/registrations/${waitlisted.id}`, { status: "CONFIRMED" }); assert.equal(r.status, 409); ok("cannot overfill a full event by approving");
  const confirmed = (await admin.call("GET", `/api/admin/registrations?eventId=${cap.id}&status=CONFIRMED`)).json.registrations[0];
  r = await admin.call("PATCH", `/api/admin/registrations/${confirmed.id}`, { status: "REJECTED" }); assert.equal(r.status, 200);
  r = await admin.call("PATCH", `/api/admin/registrations/${waitlisted.id}`, { status: "CONFIRMED" }); assert.equal(r.status, 200); ok("waitlisted student promoted after a seat frees");
  const evil = await signup(70, { name: "-Evil Name" }); await reg(evil, "test-closed");
  await admin.call("PATCH", `/api/admin/events/${closed.id}`, { registrationOpen: true }); r = await reg(evil, "test-closed"); assert.equal(r.status, 201); ok("admin can open registration without code changes");
  const csv = await admin.call("GET", "/api/admin/registrations.csv?eventId=" + closed.id); assert.ok(csv.text.includes(`"'-Evil`)); ok("CSV export neutralises formula injection");
  const audit = await admin.call("GET", "/api/admin/audit"); assert.ok(audit.json.logs.some((l: any) => l.action === "REG_STATUS") && audit.json.logs.some((l: any) => l.action === "REGISTER")); ok("audit trail recorded");
  const s = await signup(71); assert.equal((await s.call("GET", "/api/admin/audit")).status, 403); ok("audit log is Super Admin only");
}

console.log("Email verification, reset, notifications");
{
  // unverified accounts cannot register
  const raw = new Client(); let r = await raw.call("POST", "/api/auth/signup", student(95)); assert.equal(r.status, 201); assert.equal(r.json.user.emailVerified, false);
  assert.ok(outbox.some((m) => m.to === "s95@nitdelhi.ac.in" && /verify/i.test(m.subject))); ok("signup sends a verification email");
  r = await reg(raw, "test-cap"); assert.equal(r.status, 403); assert.match(r.json.error, /Verify your email/); ok("unverified student cannot register");
  r = await raw.call("POST", "/api/auth/resend-verification"); assert.equal(r.status, 429); ok("resend is rate-limited (60s cooldown)");
  // squatting: someone else may re-take an unverified email/roll number; the old link dies
  const oldTok = tokenFor("s95@nitdelhi.ac.in");
  r = await new Client().call("POST", "/api/auth/signup", student(95, { password: "different-pass-1" })); assert.equal(r.status, 201); ok("unverified account can be replaced (anti-squatting)");
  r = await new Client().call("POST", "/api/auth/verify", { token: oldTok }); assert.equal(r.status, 400); ok("old verification link stops working");
  const newTok = tokenFor("s95@nitdelhi.ac.in");
  assert.notEqual(oldTok, newTok);
  r = await new Client().call("POST", "/api/auth/verify", { token: "x".repeat(43) }); assert.equal(r.status, 400); ok("random token rejected");
  r = await new Client().call("POST", "/api/auth/verify", { token: newTok }); assert.equal(r.status, 200); ok("verification link works");
  r = await new Client().call("POST", "/api/auth/verify", { token: newTok }); assert.equal(r.status, 400); ok("verification link is single-use");
  r = await new Client().call("POST", "/api/auth/signup", student(96, { email: "s95@nitdelhi.ac.in" })); assert.equal(r.status, 409); ok("verified email can no longer be taken");

  // teammates must be verified
  const lead = await signup(90); await new Client().call("POST", "/api/auth/signup", student(91));
  const unv = new Client(); await unv.call("POST", "/api/auth/login", { email: "s91@nitdelhi.ac.in", password: PW });
  r = await reg(lead, "test-team", { teamName: "VerTest", memberEmails: ["s91@nitdelhi.ac.in"], answers: { track: "AI" } }); assert.equal(r.status, 201);
  const uinv = (await unv.call("GET", "/api/my/invites")).json.invites[0]; r = await unv.call("POST", `/api/invites/${uinv.id}/accept`); assert.equal(r.status, 403); ok("unverified invitee cannot accept");

  // confirmation email
  const before = outbox.length; const s = await signup(92); const e0 = outbox.length;
  r = await reg(s, "test-closed"); assert.equal(r.status, 201);
  const conf = outbox.slice(e0).find((m) => m.to === "s92@nitdelhi.ac.in"); assert.ok(conf && conf.subject.includes(r.json.registration.regCode) && conf.text.includes("CONFIRMED")); ok("registration sends a confirmation email with the ID");

  // admin moves a waitlisted student up -> email
  const full = await mk({ slug: "test-one", code: "TONE", title: "One seat", capacity: 1, registrationOpen: true });
  const w1 = await signup(93), w2 = await signup(94); await reg(w1, "test-one"); const rw = (await reg(w2, "test-one")).json.registration; assert.equal(rw.status, "WAITLISTED");
  const first = (await admin.call("GET", `/api/admin/registrations?eventId=${full.id}&status=CONFIRMED`)).json.registrations[0];
  await admin.call("PATCH", `/api/admin/registrations/${first.id}`, { status: "CANCELLED" });
  const e1 = outbox.length; r = await admin.call("PATCH", `/api/admin/registrations/${rw.id}`, { status: "CONFIRMED" }); assert.equal(r.status, 200);
  assert.ok(outbox.slice(e1).some((m) => m.to === "s94@nitdelhi.ac.in" && /Confirmed/.test(m.subject))); ok("promotion from waitlist emails the student");

  // forgot / reset password
  const f = new Client(); const m0 = outbox.length;
  r = await f.call("POST", "/api/auth/forgot", { email: "nobody@nitdelhi.ac.in" }); assert.equal(r.status, 200); assert.equal(outbox.length, m0); ok("forgot-password for unknown email: same answer, no email");
  const victim = new Client(); await victim.call("POST", "/api/auth/login", { email: "s1@nitdelhi.ac.in", password: PW });
  assert.ok((await victim.call("GET", "/api/me")).json.user); await new Promise((res) => setTimeout(res, 1100));
  r = await f.call("POST", "/api/auth/forgot", { email: "s1@nitdelhi.ac.in" }); assert.equal(r.status, 200); const rt = tokenFor("s1@nitdelhi.ac.in", "reset"); ok("forgot-password emails a reset link");
  r = await f.call("POST", "/api/auth/reset", { token: rt, password: "short" }); assert.equal(r.status, 400); ok("reset enforces password length");
  r = await f.call("POST", "/api/auth/reset", { token: rt, password: "brand-new-pass-1" }); assert.equal(r.status, 200); ok("reset link sets a new password");
  assert.equal((await f.call("POST", "/api/auth/reset", { token: rt, password: "another-pass-123" })).status, 400); ok("reset link is single-use");
  assert.equal((await new Client().call("POST", "/api/auth/login", { email: "s1@nitdelhi.ac.in", password: PW })).status, 401); ok("old password no longer works");
  assert.equal((await new Client().call("POST", "/api/auth/login", { email: "s1@nitdelhi.ac.in", password: "brand-new-pass-1" })).status, 200); ok("new password works");
  assert.equal((await victim.call("GET", "/api/me")).json.user, null); ok("reset signs out sessions that existed before it");
  await f.call("POST", "/api/auth/forgot", { email: "s50@nitdelhi.ac.in" }); const old1 = tokenFor("s50@nitdelhi.ac.in", "reset");
  await db.execute(sql`update auth_tokens set expires_at = now() - interval '1 minute' where used_at is null`);
  r = await f.call("POST", "/api/auth/reset", { token: old1, password: "brand-new-pass-2" }); assert.equal(r.status, 400); ok("expired reset link is refused");
}

console.log("Event pass + gate check-in");
{
  await mk({ slug: "test-pass", code: "TPASS", title: "Pass test", capacity: 1, registrationOpen: true });
  const a = await signup(80), b = await signup(81);
  const ra = (await reg(a, "test-pass")).json.registration, rb = (await reg(b, "test-pass")).json.registration;
  let r = await a.call("GET", `/api/registrations/${ra.id}/pass`);
  assert.equal(r.status, 200); assert.ok(r.json.pass.qr.startsWith("data:image/svg+xml;base64,")); assert.equal(r.json.pass.holder.rollNo, "231080"); ok("confirmed student gets a pass with a QR code");
  const token = r.json.pass.token;
  r = await b.call("GET", `/api/registrations/${rb.id}/pass`); assert.equal(r.status, 409); assert.match(r.json.error, /waitlist/); ok("waitlisted student gets no pass");
  r = await b.call("GET", `/api/registrations/${ra.id}/pass`); assert.equal(r.status, 404); ok("cannot open someone else's pass");
  r = await a.call("GET", "/api/verify/" + token); assert.equal(r.status, 403); ok("students cannot use the gate scanner");
  r = await admin.call("GET", "/api/verify/" + token); assert.equal(r.status, 200); assert.equal(r.json.valid, true); assert.equal(r.json.holder.name, "Student 80"); assert.equal(r.json.checkedInAt, null); ok("staff scan shows the holder as valid");
  r = await admin.call("GET", "/api/verify/" + token.slice(0, -2) + "xx"); assert.equal(r.status, 400); ok("tampered QR rejected");
  r = await admin.call("GET", "/api/verify/" + Buffer.from("TO27-TPASS-0002|231081").toString("base64url") + ".AAAAAAAAAAAAAAAAAAAA"); assert.equal(r.status, 400); ok("forged QR rejected");
  r = await admin.call("POST", `/api/verify/${token}/check-in`); assert.equal(r.status, 200); ok("check-in works");
  r = await admin.call("POST", `/api/verify/${token}/check-in`); assert.equal(r.status, 409); assert.match(r.json.error, /Already checked in/); ok("second scan of the same pass is refused");
  assert.ok((await admin.call("GET", "/api/verify/" + token)).json.checkedInAt); ok("scan now shows checked-in time");

  await mk({ slug: "test-pt", code: "TPT", title: "Team pass", participation: "TEAM", minTeam: 2, maxTeam: 2, registrationOpen: true });
  const c = await signup(82), d = await signup(83);
  const rc = (await reg(c, "test-pt", { teamName: "Pass Squad", memberEmails: ["s83@nitdelhi.ac.in"] })).json.registration;
  const pinv = (await d.call("GET", "/api/my/invites")).json.invites[0]; assert.equal((await d.call("POST", `/api/invites/${pinv.id}/accept`)).status, 200);
  const pc = (await c.call("GET", `/api/registrations/${rc.id}/pass`)).json.pass, pd = (await d.call("GET", `/api/registrations/${rc.id}/pass`)).json.pass;
  assert.equal(pc.holder.name, "Student 82"); assert.equal(pd.holder.name, "Student 83"); assert.notEqual(pc.token, pd.token); assert.equal(pd.team, "Pass Squad"); ok("each team member gets their own pass");
  assert.equal((await admin.call("POST", `/api/verify/${pc.token}/check-in`)).status, 200); assert.equal((await admin.call("POST", `/api/verify/${pd.token}/check-in`)).status, 200); ok("team members are checked in individually");
  await admin.call("PATCH", `/api/admin/registrations/${rc.id}`, { status: "CANCELLED" });
  assert.equal((await d.call("GET", `/api/registrations/${rc.id}/pass`)).status, 409); assert.equal((await admin.call("GET", "/api/verify/" + pd.token)).json.valid, false); ok("cancelled registration: pass stops working");
}

console.log("Security hardening");
{
  let r = await new Client().call("POST", "/api/auth/signup", student(300, { password: "password123" })); assert.equal(r.status, 400); assert.match(r.json.error, /common/); ok("common password refused");
  r = await new Client().call("POST", "/api/auth/signup", student(301, { password: "short9" })); assert.equal(r.status, 400); ok("password under 10 characters refused");
  r = await new Client().call("POST", "/api/auth/signup", student(302, { password: "x231302-abcdef" })); assert.equal(r.status, 400); ok("password containing roll number refused");
  r = await new Client().call("POST", "/api/auth/signup", student(303, { name: "<img src=x onerror=alert(1)>" })); assert.equal(r.status, 400); ok("markup in name refused");
  r = await new Client().call("POST", "/api/auth/signup", student(304, { rollNo: "23<1>" })); assert.equal(r.status, 400); ok("odd characters in roll number refused");

  // sessions are server-side and revocable
  const u = await signup(310); const cookie = u.cookie;
  assert.ok((await u.call("GET", "/api/me")).json.user);
  await u.call("POST", "/api/auth/logout"); const replay = new Client(); replay.cookie = cookie;
  assert.equal((await replay.call("GET", "/api/me")).json.user, null); ok("a stolen session cookie stops working after logout");
  const forged = new Client(); forged.cookie = "to_session=" + "A".repeat(43); assert.equal((await forged.call("GET", "/api/me")).json.user, null); ok("forged session cookie rejected");

  // password hashing: scrypt for new accounts, old bcrypt hashes still work and are upgraded on login
  assert.match((await db.execute(sql`select password_hash h from users where email='s310@nitdelhi.ac.in'`) as any).rows[0].h, /^scrypt\$/); ok("new passwords are stored as scrypt");
  await db.execute(sql`update users set password_hash=${await bcrypt.hash(PW, 4)} where email='s310@nitdelhi.ac.in'`);
  r = await new Client().call("POST", "/api/auth/login", { email: "s310@nitdelhi.ac.in", password: PW }); assert.equal(r.status, 200);
  assert.match((await db.execute(sql`select password_hash h from users where email='s310@nitdelhi.ac.in'`) as any).rows[0].h, /^scrypt\$/); ok("legacy bcrypt hash accepted and upgraded");
  assert.equal((await verifyPassword("nope", await hashPassword(PW))).ok, false); ok("wrong password fails scrypt check");

  // Host-header poisoning: reset links must not follow a forged Host
  const forgedHost = await new Promise<number>((res, rej) => { const q = http.request(base + "/api/auth/forgot", { method: "POST", headers: { host: "evil.test", "content-type": "application/json", "x-requested-with": "fetch" } }, (x) => { x.resume(); res(x.statusCode!); }); q.on("error", rej); q.end(JSON.stringify({ email: "s310@nitdelhi.ac.in" })); });
  assert.equal(forgedHost, 200); const rm = [...outbox].reverse().find((m) => m.to === "s310@nitdelhi.ac.in" && /reset/i.test(m.subject))!;
  assert.ok(rm.text.includes("http://localhost:") && !rm.text.includes("evil.test")); ok("emailed links ignore a forged Host header");

  // CSRF
  r = await u.call("POST", "/api/auth/login", { email: "s310@nitdelhi.ac.in", password: PW }, { "x-requested-with": "fetch", origin: "https://evil.test" }); assert.equal(r.status, 403); ok("cross-site Origin refused");
  r = await u.call("POST", "/api/auth/login", { email: "s310@nitdelhi.ac.in", password: PW }, { "x-requested-with": "fetch", "sec-fetch-site": "cross-site" }); assert.equal(r.status, 403); ok("Sec-Fetch-Site: cross-site refused");

  // headers
  const h = await fetch(base + "/register.html"); const csp = h.headers.get("content-security-policy")!;
  assert.ok(/script-src 'self'(;|$)/.test(csp) && !/script-src[^;]*unsafe-inline/.test(csp) && /frame-ancestors 'none'/.test(csp) && /object-src 'none'/.test(csp)); ok("CSP: no inline scripts, no framing, no plugins");
  assert.ok(h.headers.get("permissions-policy")?.includes("camera=(self)") && h.headers.get("strict-transport-security") && h.headers.get("x-content-type-options") === "nosniff" && !h.headers.get("x-powered-by")); ok("security headers present");
  assert.equal((await fetch(base + "/api/me")).headers.get("cache-control"), "no-store"); ok("API responses are not cacheable");
  const html = await (await fetch(base + "/admin.html")).text(); assert.ok(!/<script>/.test(html) && !/ on\w+="/.test(html)); ok("pages contain no inline script or handlers");
  for (const f of ["/.env", "/src/app.ts", "/package.json", "/tests/flow.test.ts"]) assert.equal((await fetch(base + f)).status, 404); ok("source, config and secrets are not served");

  // input validation / access control
  const s2 = new Client(); await s2.call("POST", "/api/auth/login", { email: "s310@nitdelhi.ac.in", password: PW });
  assert.equal((await s2.call("GET", "/api/registrations/not-a-uuid/pass")).status, 404); assert.equal((await s2.call("POST", "/api/invites/xyz/accept")).status, 404); ok("malformed IDs give 404, not 500");
  assert.equal((await admin.call("GET", "/api/admin/registrations?status=EVIL")).status, 400); assert.equal((await admin.call("GET", "/api/admin/registrations?eventId=abc")).status, 400); ok("admin filters are validated");
  assert.equal((await admin.call("GET", "/api/admin/registrations?search=%25")).status, 200); ok("LIKE wildcards in search are escaped");
  for (const [m, url] of [["GET", "/api/admin/events"], ["GET", "/api/admin/registrations"], ["GET", "/api/admin/registrations.csv"], ["GET", "/api/admin/stats"], ["GET", "/api/admin/audit"], ["GET", "/api/verify/x.y"], ["PATCH", "/api/admin/events/1"]] as const) {
    assert.equal((await new Client().call(m, url, m === "GET" ? undefined : {})).status, 401);
  }
  ok("admin and gate endpoints refuse anonymous callers");
  for (const [m, url] of [["GET", "/api/admin/events"], ["GET", "/api/admin/registrations.csv"], ["GET", "/api/admin/audit"], ["GET", "/api/verify/x.y"], ["POST", "/api/admin/events"]] as const) assert.equal((await s2.call(m, url, m === "GET" ? undefined : {})).status, 403);
  ok("students cannot reach staff endpoints");
  r = await new Client().call("POST", "/api/auth/signup", student(311, { role: "SUPER_ADMIN" })); const roleRow = (await db.execute(sql`select role from users where email='s311@nitdelhi.ac.in'`) as any).rows[0]; assert.equal(roleRow.role, "STUDENT"); ok("role cannot be set through sign-up");
  r = await s2.call("POST", "/api/events/test-team/register", { declaration: true, teamName: "http://evil.test/x", memberEmails: ["s312@nitdelhi.ac.in"], answers: { track: "AI" } }); assert.equal(r.status, 400, JSON.stringify(r.json)); ok("links in team names refused (blocks phishing via invite emails)");
  r = await new Client().call("POST", "/api/auth/signup", "{bad json" as any, { "x-requested-with": "fetch" }); assert.ok(r.status === 400, String(r.status)); ok("malformed JSON gives 400");
}

console.log("Performance");
{
  const idx = await fetch(base + "/"); const html = await idx.text();
  assert.ok(html.length < 60_000 && !/base64,/.test(html) && html.includes("/media/story.v1.mp4")); ok("landing page HTML is small; videos are separate files");
  const vid = await fetch(base + "/media/story.v1.mp4", { headers: { range: "bytes=0-99" } });
  assert.equal(vid.status, 206); assert.equal(vid.headers.get("content-type"), "video/mp4"); assert.match(vid.headers.get("cache-control") || "", /immutable/); ok("videos stream with range requests and are cached for a year");
  assert.match((await fetch(base + "/register.js")).headers.get("cache-control") || "", /max-age=300/); ok("scripts and styles are cacheable");
  const ev = await fetch(base + "/api/events"); const evj = await ev.json();
  assert.match(ev.headers.get("cache-control") || "", /s-maxage=15/); assert.ok(evj.events.length > 0 && evj.events.every((e: any) => "spotsLeft" in e)); ok("public event list is edge-cacheable and still has seat counts");
  assert.match((await fetch(base + "/api/meta")).headers.get("cache-control") || "", /s-maxage/); assert.equal((await fetch(base + "/api/me")).headers.get("cache-control"), "no-store"); ok("personal endpoints are never cached");
  const t0 = Date.now(); await Promise.all(Array.from({ length: 20 }, () => fetch(base + "/api/events"))); assert.ok(Date.now() - t0 < 3000); ok("20 parallel event-list requests finish in " + (Date.now() - t0) + "ms");
}

console.log(`\nAll ${pass} checks passed`);
server.close(); await pool.end();
