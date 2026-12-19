import "dotenv/config";
import express from "express";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import { rateLimit } from "express-rate-limit";
import { limiter, emailKey, userKey } from "./ratelimit.js";
import { hashPassword, verifyPassword, passwordProblem, dummyHash } from "./password.js";
import { z } from "zod";
import { and, desc, eq, ilike, isNull, or, sql, inArray } from "drizzle-orm";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { db, schema } from "./db/index.js";
import { DEPARTMENTS, ALLOWED_EMAIL_DOMAIN } from "./config.js";
import { HttpError, wrap, isUnique, publicBase, uuid, noControl } from "./util.js";
import { isProd, isTest } from "./config.js";
import { issueToken, consumeToken, peekToken, sentRecently } from "./tokens.js";
import { sendMail, mailSafely, verifyMail, resetMail, registrationMail, statusMail, inviteMail, inviteReplyMail, cancelMail, teamCancelledMail } from "./mail.js";
import { loadUser, requireUser, requireRole, setSession, clearSession, revokeAllSessions, csrfGuard } from "./auth.js";
import { passRouter } from "./pass.js";
import { inviteToTeam, revokeInvite, resendInvite, respondToInvite, myInvites } from "./invites.js";
import { registerForEvent, cancelRegistration, openState } from "./registration.js";

const { users, factions, events, registrations, teams, teamMembers, teamInvites, auditLogs } = schema;
export const app = express();
// Behind exactly one reverse proxy (Render, Railway, Vercel, Fly) the client IP is the last X-Forwarded-For entry.
// Without a proxy that header is attacker-controlled and would let anyone dodge rate limits, so it is trusted only when told to.
app.set("trust proxy", process.env.TRUST_PROXY ? Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY : isProd ? 1 : false);
app.disable("x-powered-by");
app.use(helmet({
  contentSecurityPolicy: { useDefaults: false, directives: {
    defaultSrc: ["'self'"],
    scriptSrc: ["'self'"],                 // no inline scripts: injected markup cannot run code
    scriptSrcAttr: ["'none'"],
    styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
    fontSrc: ["'self'", "https://fonts.gstatic.com"],
    imgSrc: ["'self'", "data:"],
    mediaSrc: ["'self'", "data:"],
    connectSrc: ["'self'"],
    objectSrc: ["'none'"], baseUri: ["'self'"], formAction: ["'self'"], frameAncestors: ["'none'"],
    ...(isProd ? { upgradeInsecureRequests: [] } : {}),
  } },
  hsts: { maxAge: 31536000, includeSubDomains: true },
  referrerPolicy: { policy: "no-referrer" },
}));
app.use((_req, res, next) => { res.setHeader("Permissions-Policy", "camera=(self), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()"); next(); });
app.use(express.json({ limit: "20kb", type: "application/json" }));
app.use(cookieParser());
app.use("/api", (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); }); // never cache personal data or pass tokens
app.use("/api", loadUser);                      // sessions are only looked up for API calls, not for every static file
app.use("/api", csrfGuard);
const authLimiter = limiter({ name: "auth", windowMs: 15 * 60_000, limit: 30 });
const loginAccountLimiter = limiter({ name: "login-acct", windowMs: 15 * 60_000, limit: 12, key: emailKey, failuresOnly: true, message: "Too many failed attempts for this account. Try again in 15 minutes or reset your password." });
const mailPerAddress = limiter({ name: "mail-addr", windowMs: 3600_000, limit: 4, key: emailKey, message: "Too many emails requested for this address. Try again later." });
const perUserWrites = limiter({ name: "user-writes", windowMs: 3600_000, limit: 40, key: userKey, message: "You are doing that too often. Try again later." });
const perUserInvites = limiter({ name: "user-invites", windowMs: 3600_000, limit: 20, key: userKey, message: "Too many invites sent. Try again later." });
const apiLimiter = rateLimit({ windowMs: 60_000, limit: isTest ? 100_000 : 240, standardHeaders: true, legacyHeaders: false });
app.use("/api", apiLimiter);

const safeUser = (u: typeof users.$inferSelect) => ({ id: u.id, name: u.name, email: u.email, rollNo: u.rollNo, department: u.department, year: u.year, phone: u.phone, role: u.role, factionId: u.factionId, emailVerified: !!u.emailVerifiedAt });
const parse = <T extends z.ZodTypeAny>(s: T, v: unknown): z.infer<T> => {
  const r = s.safeParse(v);
  if (!r.success) throw new HttpError(400, r.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; "));
  return r.data;
};

// ---------- auth ----------
const signupSchema = z.object({
  name: z.string().trim().regex(/^[\p{L}\p{M}\p{N} .'’-]{2,80}$/u, "use letters, numbers, spaces, . ' and - only"),
  email: z.string().trim().toLowerCase().email().max(120),
  password: z.string().max(128),
  rollNo: z.string().trim().regex(/^[A-Za-z0-9-]{3,20}$/, "letters, numbers and - only").transform((s) => s.toUpperCase()),
  department: z.string().refine((d) => d in DEPARTMENTS, "choose a listed department"),
  year: z.coerce.number().int().min(1).max(6),
  phone: z.string().trim().regex(/^[0-9+\- ]{10,15}$/, "enter a valid phone number"),
});
app.get("/api/meta", wrap(async (_req, res) => {
  publicCache(res);
  res.json({ departments: Object.keys(DEPARTMENTS), emailDomain: ALLOWED_EMAIL_DOMAIN, factions: await db.select().from(factions) });
}));
app.post("/api/auth/signup", authLimiter, mailPerAddress, wrap(async (req, res) => {
  const d = parse(signupSchema, req.body);
  const pwProblem = passwordProblem(d.password, d); if (pwProblem) throw new HttpError(400, "password: " + pwProblem);
  if (!d.email.endsWith("@" + ALLOWED_EMAIL_DOMAIN)) throw new HttpError(400, `Use your college email (@${ALLOWED_EMAIL_DOMAIN})`);
  const [f] = await db.select().from(factions).where(eq(factions.slug, DEPARTMENTS[d.department]));
  try {
    // An unverified student account may be replaced by a new sign-up with the same email or roll number.
    // This stops someone from blocking a classmate by signing up with their email first (unverified accounts cannot register for anything).
    const passwordHash = await hashPassword(d.password);
    const u = await db.transaction(async (tx) => {
      await tx.delete(users).where(and(isNull(users.emailVerifiedAt), eq(users.role, "STUDENT"), or(eq(users.email, d.email), eq(users.rollNo, d.rollNo))));
      const [x] = await tx.insert(users).values({ ...d, passwordHash, factionId: f.id }).returning();
      return x;
    });
    await mailSafely(async () => sendMail(verifyMail(u, `${publicBase(req)}/register.html#verify?token=${await issueToken(u.id, "VERIFY_EMAIL", 24 * 3600_000)}`)));
    await setSession(res, u.id);
    res.status(201).json({ user: safeUser(u) });
  } catch (e: any) {
    if (isUnique(e)) throw new HttpError(409, "That email or roll number is already registered");
    throw e;
  }
}));
app.post("/api/auth/login", authLimiter, loginAccountLimiter, wrap(async (req, res) => {
  const { email, password } = parse(z.object({ email: z.string().trim().toLowerCase().max(120), password: z.string().max(128) }), req.body);
  const [u] = await db.select().from(users).where(eq(users.email, email));
  const check = await verifyPassword(password, u ? u.passwordHash : await dummyHash()); // same work whether or not the account exists
  if (!u || !check.ok) throw new HttpError(401, "Wrong email or password");
  if (check.rehash) await db.update(users).set({ passwordHash: await hashPassword(password) }).where(eq(users.id, u.id)); // upgrade old bcrypt hashes
  if (u.role !== "STUDENT") await db.insert(auditLogs).values({ actorId: u.id, action: "STAFF_LOGIN", entity: "user", entityId: u.id, detail: { ip: req.ip } });
  await setSession(res, u.id);
  res.json({ user: safeUser(u) });
}));
app.post("/api/auth/logout", wrap(async (req, res) => { await clearSession(req, res); res.json({ ok: true }); }));
app.post("/api/auth/verify", authLimiter, wrap(async (req, res) => {
  const { token } = parse(z.object({ token: z.string().min(20).max(100) }), req.body);
  const userId = await consumeToken(token, "VERIFY_EMAIL");
  await db.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, userId));
  res.json({ ok: true });
}));
app.post("/api/auth/resend-verification", authLimiter, requireUser, wrap(async (req, res) => {
  const u = req.user!;
  if (u.emailVerifiedAt) throw new HttpError(409, "Your email is already verified");
  if (await sentRecently(u.id, "VERIFY_EMAIL")) throw new HttpError(429, "A link was just sent. Check your inbox (and spam), or wait a minute to resend.");
  await mailSafely(async () => sendMail(verifyMail(u, `${publicBase(req)}/register.html#verify?token=${await issueToken(u.id, "VERIFY_EMAIL", 24 * 3600_000)}`)));
  res.json({ ok: true });
}));
// Always answers the same way, so nobody can use this to find out which emails have accounts.
app.post("/api/auth/forgot", authLimiter, mailPerAddress, wrap(async (req, res) => {
  const { email } = parse(z.object({ email: z.string().trim().toLowerCase().email().max(120) }), req.body);
  const [u] = await db.select().from(users).where(eq(users.email, email));
  if (u && !(await sentRecently(u.id, "RESET_PASSWORD"))) await mailSafely(async () => sendMail(resetMail(u, `${publicBase(req)}/register.html#reset?token=${await issueToken(u.id, "RESET_PASSWORD", 3600_000)}`)));
  res.json({ ok: true, message: "If that email has an account, a reset link is on its way." });
}));
app.post("/api/auth/reset", authLimiter, wrap(async (req, res) => {
  const { token, password } = parse(z.object({ token: z.string().min(20).max(100), password: z.string().max(128) }), req.body);
  const [target] = await db.select().from(users).where(eq(users.id, await peekToken(token, "RESET_PASSWORD")));
  const pwProblem = target && passwordProblem(password, target); if (pwProblem) throw new HttpError(400, "password: " + pwProblem);
  const userId = await consumeToken(token, "RESET_PASSWORD");
  await db.update(users).set({ passwordHash: await hashPassword(password), passwordChangedAt: new Date(), emailVerifiedAt: sql`coalesce(${users.emailVerifiedAt}, now())` }).where(eq(users.id, userId));
  await revokeAllSessions(userId); // whoever had the old password is signed out everywhere
  await db.insert(auditLogs).values({ actorId: userId, action: "PASSWORD_RESET", entity: "user", entityId: userId, detail: {} });
  res.json({ ok: true });
}));
app.get("/api/me", (req, res) => res.json({ user: req.user ? safeUser(req.user) : null }));

// ---------- events (public) ----------
const takenSeats = (eventIds?: number[]) => db.select({ eventId: registrations.eventId, n: sql<number>`count(*)::int` }).from(registrations)
  .where(and(inArray(registrations.status, ["PENDING", "CONFIRMED"]), eventIds ? inArray(registrations.eventId, eventIds) : undefined)).groupBy(registrations.eventId);
function eventView(e: typeof events.$inferSelect, n: number) {
  const st = openState(e);
  return { id: e.id, slug: e.slug, code: e.code, title: e.title, tagline: e.tagline, description: e.description, rules: e.rules, prizes: e.prizes, category: e.category, participation: e.participation, minTeam: e.minTeam, maxTeam: e.maxTeam, capacity: e.capacity, spotsLeft: e.capacity == null ? null : Math.max(0, e.capacity - n), requiresApproval: e.requiresApproval, allowCancel: e.allowCancel, opensAt: e.opensAt, closesAt: e.closesAt, startsAt: e.startsAt, venue: e.venue, questions: e.questions, registrationOpen: st.open, closedReason: st.reason ?? null };
}
// Public, user-independent data: let the CDN keep it for a few seconds so a rush of visitors does not hit the database each time.
const publicCache = (res: express.Response) => res.setHeader("Cache-Control", "public, max-age=0, s-maxage=15, stale-while-revalidate=60");
app.get("/api/events", wrap(async (_req, res) => {
  const [rows, counts] = await Promise.all([db.select().from(events).where(eq(events.archived, false)).orderBy(events.id), takenSeats()]); // 2 queries, however many events
  const taken = new Map(counts.map((c) => [c.eventId, c.n]));
  publicCache(res);
  res.json({ events: rows.map((e) => eventView(e, taken.get(e.id) ?? 0)) });
}));
app.get("/api/events/:slug", wrap(async (req, res) => {
  const [e] = await db.select().from(events).where(eq(events.slug, req.params.slug as string));
  if (!e || e.archived) throw new HttpError(404, "Event not found");
  const [c] = await takenSeats([e.id]);
  publicCache(res);
  res.json({ event: eventView(e, c?.n ?? 0) });
}));

// ---------- registration ----------
app.post("/api/events/:slug/register", requireUser, perUserWrites, wrap(async (req, res) => {
  const body = parse(z.object({ teamName: z.string().max(60).optional(), memberEmails: z.array(z.string().max(120)).max(10).optional(), answers: z.record(z.string().max(40), z.string().max(500)).optional(), declaration: z.literal(true, { message: "accept the declaration" }) }), req.body);
  try {
    const r = await registerForEvent(req.user!, req.params.slug as string, body);
    const { inviteEmails, ...reg } = r;
    await mailSafely(async () => {
      await sendMail(registrationMail(req.user!, reg as any, body.teamName?.trim() || null, publicBase(req)));
      for (const to of inviteEmails) await sendMail(inviteMail(to, req.user!.name, body.teamName!.trim(), reg.event.title, publicBase(req)));
    });
    res.status(201).json({ registration: { ...reg, invited: inviteEmails } }); // only sent after the transaction has committed
  } catch (e: any) {
    if (isUnique(e)) throw new HttpError(409, "Duplicate registration");
    throw e;
  }
}));
app.get("/api/my/registrations", requireUser, wrap(async (req, res) => {
  const [rows, mine] = await Promise.all([
    db.select({ r: registrations, e: events, t: teams }).from(registrations)
      .innerJoin(events, eq(events.id, registrations.eventId)).leftJoin(teams, eq(teams.id, registrations.teamId))
      .where(eq(registrations.userId, req.user!.id)).orderBy(desc(registrations.createdAt)),
    // also show events where I am a team member but not the leader
    db.select({ r: registrations, e: events, t: teams }).from(teamMembers)
      .innerJoin(teams, eq(teams.id, teamMembers.teamId)).innerJoin(registrations, eq(registrations.teamId, teams.id)).innerJoin(events, eq(events.id, registrations.eventId))
      .where(and(eq(teamMembers.userId, req.user!.id), eq(teamMembers.isLeader, false))),
  ]);
  const teamIds = rows.map((x) => x.t?.id).filter(Boolean) as string[];
  const mTeamIds = mine.map((x) => x.t.id);
  const memberRows = (ids: string[]) => ids.length ? db.select({ teamId: teamMembers.teamId, name: users.name, email: users.email, isLeader: teamMembers.isLeader }).from(teamMembers).innerJoin(users, eq(users.id, teamMembers.userId)).where(inArray(teamMembers.teamId, ids)) : Promise.resolve([]);
  const [members, mMembers, pend] = await Promise.all([
    memberRows(teamIds), memberRows(mTeamIds),
    teamIds.length ? db.select({ id: teamInvites.id, teamId: teamInvites.teamId, email: teamInvites.email, lastSentAt: teamInvites.lastSentAt }).from(teamInvites).where(and(inArray(teamInvites.teamId, teamIds), eq(teamInvites.status, "PENDING"))) : Promise.resolve([]),
  ]);
  const shape = (x: typeof rows[number], mem: typeof members, asLeader: boolean) => ({ id: x.r.id, regCode: x.r.regCode, status: x.r.status, createdAt: x.r.createdAt, asLeader, event: { slug: x.e.slug, title: x.e.title, startsAt: x.e.startsAt, venue: x.e.venue, allowCancel: x.e.allowCancel }, team: x.t ? { id: x.t.id, name: x.t.name, maxTeam: x.e.maxTeam, members: mem.filter((m) => m.teamId === x.t!.id), invites: asLeader ? pend.filter((p) => p.teamId === x.t!.id) : [] } : null });
  res.json({ registrations: [...rows.map((x) => shape(x, members, true)), ...mine.map((x) => shape(x as any, mMembers, false))] });
}));
// ---------- team invites ----------
const emailBody = z.object({ email: z.string().email() });
app.get("/api/my/invites", requireUser, wrap(async (req, res) => res.json({ invites: await myInvites(req.user!) })));
app.post("/api/teams/:id/invites", requireUser, perUserInvites, wrap(async (req, res) => {
  const { email } = parse(emailBody, req.body);
  const r = await inviteToTeam(req.user!, uuid(req.params.id), email).catch((e) => { throw isUnique(e) ? new HttpError(409, "That person already has a pending invite") : e; });
  await mailSafely(async () => sendMail(inviteMail(r.invite.email, req.user!.name, r.team.name, r.event.title, publicBase(req))));
  res.status(201).json({ ok: true, inviteId: r.invite.id });
}));
app.post("/api/teams/:id/invites/:inviteId/resend", requireUser, perUserInvites, wrap(async (req, res) => {
  const r = await resendInvite(req.user!, uuid(req.params.id), uuid(req.params.inviteId));
  await mailSafely(async () => sendMail(inviteMail(r.invite.email, req.user!.name, r.team.name, r.event.title, publicBase(req))));
  res.json({ ok: true });
}));
app.delete("/api/teams/:id/invites/:inviteId", requireUser, wrap(async (req, res) => res.json(await revokeInvite(req.user!, uuid(req.params.id), uuid(req.params.inviteId)))));
for (const [verb, accept] of [["accept", true], ["decline", false]] as const) {
  app.post(`/api/invites/:id/${verb}`, requireUser, wrap(async (req, res) => {
    const r = await respondToInvite(req.user!, uuid(req.params.id), accept);
    await mailSafely(async () => sendMail(inviteReplyMail(r.leader.email, r.leader.name, req.user!.name, accept, r.team.name, r.event.title, publicBase(req))));
    res.json({ ok: true, status: r.status });
  }));
}
app.post("/api/registrations/:id/cancel", requireUser, wrap(async (req, res) => {
  const r = await cancelRegistration(req.user!, uuid(req.params.id));
  await mailSafely(async () => {
    const base = publicBase(req);
    await sendMail(cancelMail(req.user!, r.regCode, r.eventTitle, "you", base));
    if (r.team) {
      for (const m of r.team.members) await sendMail(teamCancelledMail(m.email, m.name, req.user!.name, r.team.name, r.eventTitle, base));
      for (const e of r.team.pendingEmails) await sendMail(teamCancelledMail(e, null, req.user!.name, r.team.name, r.eventTitle, base));
    }
  });
  res.json({ ok: true });
}));

// ---------- admin ----------
const staff = requireRole("EVENT_COORDINATOR", "REGISTRATION_MANAGER");
const eventSchema = z.object({
  slug: z.string().regex(/^[a-z0-9-]{3,60}$/), code: z.string().regex(/^[A-Z0-9]{2,6}$/), title: z.string().min(2).max(100),
  tagline: z.string().max(200).nullish(), description: z.string().max(5000).nullish(), rules: z.string().max(5000).nullish(), prizes: z.string().max(2000).nullish(),
  category: z.enum(["TECHNICAL", "NON_TECHNICAL"]), participation: z.enum(["INDIVIDUAL", "TEAM"]),
  minTeam: z.number().int().min(1).max(20), maxTeam: z.number().int().min(1).max(20), capacity: z.number().int().min(1).nullish(),
  requiresApproval: z.boolean(), allowCancel: z.boolean(), registrationOpen: z.boolean(),
  opensAt: z.coerce.date().nullish(), closesAt: z.coerce.date().nullish(), startsAt: z.coerce.date().nullish(), venue: z.string().max(200).nullish(),
  questions: z.array(z.object({ id: z.string().regex(/^[a-z0-9_]{1,30}$/), label: z.string().min(1).max(200), required: z.boolean() })).max(10), archived: z.boolean(),
});
const checkTeam = (e: { minTeam?: number; maxTeam?: number }) => { if (e.minTeam != null && e.maxTeam != null && e.minTeam > e.maxTeam) throw new HttpError(400, "minTeam cannot exceed maxTeam"); };
const evWriter = requireRole("EVENT_COORDINATOR");
app.get("/api/admin/events", evWriter, wrap(async (_req, res) => res.json({ events: await db.select().from(events).orderBy(events.id) })));
app.post("/api/admin/events", evWriter, wrap(async (req, res) => {
  const d = parse(eventSchema.partial({ category: true, participation: true, minTeam: true, maxTeam: true, requiresApproval: true, allowCancel: true, registrationOpen: true, questions: true, archived: true }), req.body);
  checkTeam(d);
  try {
    const [e] = await db.insert(events).values(d as any).returning();
    await db.insert(auditLogs).values({ actorId: req.user!.id, action: "EVENT_CREATE", entity: "event", entityId: String(e.id), detail: d });
    res.status(201).json({ event: e });
  } catch (err: any) { if (isUnique(err)) throw new HttpError(409, "Slug or code already used"); throw err; }
}));
app.patch("/api/admin/events/:id", evWriter, wrap(async (req, res) => {
  const d = parse(eventSchema.partial(), req.body);
  checkTeam(d);
  if (!/^\d{1,9}$/.test(String(req.params.id))) throw new HttpError(404, "Event not found");
  const id = Number(req.params.id);
  const [e] = await db.update(events).set(d as any).where(eq(events.id, id)).returning();
  if (!e) throw new HttpError(404, "Event not found");
  await db.insert(auditLogs).values({ actorId: req.user!.id, action: "EVENT_UPDATE", entity: "event", entityId: String(id), detail: d });
  res.json({ event: e });
}));

const blank = (v: unknown) => (v === "" ? undefined : v);
const regQuery = z.object({
  eventId: z.preprocess(blank, z.coerce.number().int().positive().max(1e9).optional()),
  status: z.preprocess(blank, z.enum(["PENDING", "CONFIRMED", "WAITLISTED", "REJECTED", "CANCELLED"]).optional()),
  search: z.preprocess(blank, z.string().max(100).optional()),
});
async function regRows(rawQuery: unknown) {
  const q = parse(regQuery, rawQuery);
  const conds = [];
  if (q.eventId) conds.push(eq(registrations.eventId, q.eventId));
  if (q.status) conds.push(eq(registrations.status, q.status));
  if (q.search) { const s = `%${q.search.replace(/[\\%_]/g, "\\$&")}%`; conds.push(or(ilike(users.name, s), ilike(users.rollNo, s), ilike(users.email, s), ilike(registrations.regCode, s))!); }
  return db.select({ id: registrations.id, regCode: registrations.regCode, status: registrations.status, createdAt: registrations.createdAt, event: events.title, name: users.name, email: users.email, rollNo: users.rollNo, department: users.department, year: users.year, phone: users.phone, team: teams.name, answers: registrations.answers })
    .from(registrations).innerJoin(users, eq(users.id, registrations.userId)).innerJoin(events, eq(events.id, registrations.eventId)).leftJoin(teams, eq(teams.id, registrations.teamId))
    .where(conds.length ? and(...conds) : undefined).orderBy(desc(registrations.createdAt)).limit(2000);
}
app.get("/api/admin/registrations", staff, wrap(async (req, res) => res.json({ registrations: await regRows(req.query) })));
const cell = (v: unknown) => { let s = v == null ? "" : String(v); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return `"${s.replace(/"/g, '""')}"`; }; // blocks spreadsheet formula injection
app.get("/api/admin/registrations.csv", staff, wrap(async (req, res) => {
  const rows = await regRows(req.query);
  const head = ["regCode", "status", "event", "name", "email", "rollNo", "department", "year", "phone", "team", "createdAt"];
  res.type("text/csv").set("Content-Disposition", "attachment; filename=registrations.csv")
    .send([head.join(","), ...rows.map((r: any) => head.map((h) => cell(r[h])).join(","))].join("\n"));
}));
app.patch("/api/admin/registrations/:id", staff, wrap(async (req, res) => {
  const { status } = parse(z.object({ status: z.enum(["PENDING", "CONFIRMED", "WAITLISTED", "REJECTED", "CANCELLED"]) }), req.body);
  const id = uuid(req.params.id);
  const out = await db.transaction(async (tx) => {
    const [before] = await tx.select().from(registrations).where(eq(registrations.id, id));
    if (!before) throw new HttpError(404, "Registration not found");
    await tx.execute(sql`select id from events where id = ${before.eventId} for update`);
    const [ev] = await tx.select().from(events).where(eq(events.id, before.eventId));
    if (ev.capacity != null && ["PENDING", "CONFIRMED"].includes(status) && !["PENDING", "CONFIRMED"].includes(before.status)) {
      const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(registrations).where(and(eq(registrations.eventId, ev.id), inArray(registrations.status, ["PENDING", "CONFIRMED"])));
      if (n >= ev.capacity) throw new HttpError(409, "Event is full; cannot move this registration into a seat");
    }
    const [after] = await tx.update(registrations).set({ status, updatedAt: new Date() }).where(eq(registrations.id, id)).returning();
    await tx.insert(auditLogs).values({ actorId: req.user!.id, action: "REG_STATUS", entity: "registration", entityId: id, detail: { from: before.status, to: status, regCode: before.regCode } });
    return { after, before };
  });
  if (["CONFIRMED", "REJECTED"].includes(status) && out.before.status !== status) {
    const [owner] = await db.select().from(users).where(eq(users.id, out.after.userId));
    const [ev] = await db.select().from(events).where(eq(events.id, out.after.eventId));
    await mailSafely(async () => sendMail(statusMail(owner, out.after.regCode, ev.title, status, publicBase(req))));
  }
  res.json({ registration: out.after });
}));
app.get("/api/admin/stats", staff, wrap(async (_req, res) => {
  const byEvent = await db.select({ event: events.title, status: registrations.status, n: sql<number>`count(*)::int` }).from(registrations).innerJoin(events, eq(events.id, registrations.eventId)).groupBy(events.title, registrations.status);
  const [{ teamsN }] = await db.select({ teamsN: sql<number>`count(*)::int` }).from(teams);
  res.json({ byEvent, teams: teamsN });
}));
app.get("/api/admin/audit", requireRole("SUPER_ADMIN"), wrap(async (_req, res) => res.json({ logs: await db.select().from(auditLogs).orderBy(desc(auditLogs.id)).limit(200) })));

app.use("/api", passRouter);

// ---------- static site + errors ----------
const here = path.dirname(fileURLToPath(import.meta.url));
app.use(express.static(path.join(here, "..", "public"), { dotfiles: "ignore", index: "index.html", maxAge: 0,
  setHeaders: (res, file) => {
    if (file.includes(`${path.sep}media${path.sep}`)) res.setHeader("Cache-Control", "public, max-age=31536000, immutable"); // file names carry a version
    else if (/\.(js|css)$/.test(file)) res.setHeader("Cache-Control", "public, max-age=300, stale-while-revalidate=86400");
  } }));
app.use("/api", (_req, _res, next) => next(new HttpError(404, "Not found")));
app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (err?.type === "entity.too.large") return res.status(413).json({ error: "Request body is too large" });
  if (err?.type === "entity.parse.failed" || err?.type === "encoding.unsupported" || err?.type === "charset.unsupported") return res.status(400).json({ error: "Malformed request body" });
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  console.error(err);
  res.status(500).json({ error: "Something went wrong on our side. Try again." });
});
export default app; // Vercel looks for the Express app as the default export
