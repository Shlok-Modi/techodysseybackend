import { Router } from "express";
import crypto from "node:crypto";
import QRCode from "qrcode";
import { and, eq } from "drizzle-orm";
import { db, schema } from "./db/index.js";
import { HttpError, wrap, isUnique } from "./util.js";
import { requireUser, requireRole } from "./auth.js";
import { deriveKey } from "./config.js";
import { uuid, publicBase } from "./util.js";

const { registrations, events, users, teams, teamMembers, checkIns, auditLogs } = schema;
export const passRouter = Router();

// A pass token is base64url("REGCODE|ROLLNO") + "." + HMAC. The HMAC uses the server secret,
// so nobody can invent a valid pass by guessing registration IDs.
const PASS_KEY = deriveKey("pass-token-v1");
const sign = (regCode: string, rollNo: string) =>
  crypto.createHmac("sha256", PASS_KEY).update(`pass|${regCode}|${rollNo}`).digest("base64url").slice(0, 20);
export const makeToken = (regCode: string, rollNo: string) =>
  Buffer.from(`${regCode}|${rollNo}`).toString("base64url") + "." + sign(regCode, rollNo);

function parseToken(token: string) {
  const i = token.lastIndexOf(".");
  const bad = () => new HttpError(400, "This QR code is not a valid Tech Odyssey pass");
  if (i < 1) throw bad();
  const [regCode, rollNo] = Buffer.from(token.slice(0, i), "base64url").toString().split("|");
  if (!regCode || !rollNo) throw bad();
  const want = Buffer.from(sign(regCode, rollNo)), got = Buffer.from(token.slice(i + 1));
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) throw bad();
  return { regCode, rollNo };
}

async function loadHolder(token: string) {
  const { regCode, rollNo } = parseToken(token);
  const [reg] = await db.select().from(registrations).where(eq(registrations.regCode, regCode));
  const [holder] = await db.select().from(users).where(eq(users.rollNo, rollNo));
  if (!reg || !holder) throw new HttpError(404, "Pass not found");
  const isLeader = reg.userId === holder.id;
  const [member] = reg.teamId ? await db.select().from(teamMembers).where(and(eq(teamMembers.teamId, reg.teamId), eq(teamMembers.userId, holder.id))) : [];
  if (!isLeader && !member) throw new HttpError(404, "Pass not found");
  const [ev] = await db.select().from(events).where(eq(events.id, reg.eventId));
  const [team] = reg.teamId ? await db.select().from(teams).where(eq(teams.id, reg.teamId)) : [];
  return { reg, holder, ev, team };
}

// The student's own pass (each team member opens their own)
passRouter.get("/registrations/:id/pass", requireUser, wrap(async (req, res) => {
  const me = req.user!;
  const [reg] = await db.select().from(registrations).where(eq(registrations.id, uuid(req.params.id)));
  const [member] = reg?.teamId ? await db.select().from(teamMembers).where(and(eq(teamMembers.teamId, reg.teamId), eq(teamMembers.userId, me.id))) : [];
  if (!reg || (reg.userId !== me.id && !member)) throw new HttpError(404, "Registration not found");
  if (reg.status !== "CONFIRMED") {
    const why: Record<string, string> = { PENDING: "Your pass is issued once the organizers approve your registration", WAITLISTED: "You are on the waitlist. A pass is issued if a seat opens up", REJECTED: "This registration was rejected", CANCELLED: "This registration was cancelled" };
    throw new HttpError(409, why[reg.status] ?? "No pass available");
  }
  const [ev] = await db.select().from(events).where(eq(events.id, reg.eventId));
  const [team] = reg.teamId ? await db.select().from(teams).where(eq(teams.id, reg.teamId)) : [];
  const token = makeToken(reg.regCode, me.rollNo);
  const base = publicBase();
  const svg = await QRCode.toString(`${base}/verify.html?t=${token}`, { type: "svg", margin: 1, errorCorrectionLevel: "M" });
  res.json({ pass: { regCode: reg.regCode, token, qr: "data:image/svg+xml;base64," + Buffer.from(svg).toString("base64"),
    event: { title: ev.title, startsAt: ev.startsAt, venue: ev.venue }, holder: { name: me.name, rollNo: me.rollNo, department: me.department }, team: team?.name ?? null } });
}));

// Gate staff: look up a scanned pass, then check the person in
const gate = requireRole("EVENT_COORDINATOR", "REGISTRATION_MANAGER");
passRouter.get("/verify/:token", gate, wrap(async (req, res) => {
  const { reg, holder, ev, team } = await loadHolder(req.params.token as string);
  const [ci] = await db.select().from(checkIns).where(and(eq(checkIns.registrationId, reg.id), eq(checkIns.userId, holder.id)));
  res.json({ valid: reg.status === "CONFIRMED", status: reg.status, regCode: reg.regCode, holder: { name: holder.name, rollNo: holder.rollNo, department: holder.department, year: holder.year },
    event: { title: ev.title, startsAt: ev.startsAt, venue: ev.venue }, team: team?.name ?? null, checkedInAt: ci?.at ?? null });
}));
passRouter.post("/verify/:token/check-in", gate, wrap(async (req, res) => {
  const { reg, holder } = await loadHolder(req.params.token as string);
  if (reg.status !== "CONFIRMED") throw new HttpError(409, `Registration is ${reg.status}, not confirmed`);
  try {
    await db.transaction(async (tx) => {
      await tx.insert(checkIns).values({ registrationId: reg.id, userId: holder.id, byId: req.user!.id });
      await tx.insert(auditLogs).values({ actorId: req.user!.id, action: "CHECK_IN", entity: "registration", entityId: reg.id, detail: { regCode: reg.regCode, rollNo: holder.rollNo } });
    });
  } catch (e) {
    if (!isUnique(e)) throw e;
    const [ci] = await db.select().from(checkIns).where(and(eq(checkIns.registrationId, reg.id), eq(checkIns.userId, holder.id)));
    throw new HttpError(409, `Already checked in at ${ci.at.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}`);
  }
  res.json({ ok: true });
}));
