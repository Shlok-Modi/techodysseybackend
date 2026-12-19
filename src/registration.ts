import { and, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "./db/index.js";
import { HttpError, pad4, noControl } from "./util.js";
import type { AuthUser } from "./auth.js";
import { ALLOWED_EMAIL_DOMAIN } from "./config.js";

const { events, registrations, teams, teamMembers, teamInvites, users, auditLogs } = schema;
type Ev = typeof events.$inferSelect;

export function openState(e: Ev, now = new Date()): { open: boolean; reason?: string } {
  if (e.archived) return { open: false, reason: "This event is archived" };
  if (!e.registrationOpen) return { open: false, reason: "Registration is not open for this event" };
  if (e.opensAt && now < e.opensAt) return { open: false, reason: "Registration has not opened yet" };
  if (e.closesAt && now > e.closesAt) return { open: false, reason: "Registration has closed" };
  return { open: true };
}

export interface RegisterInput { teamName?: string; memberEmails?: string[]; answers?: Record<string, string> }

// Everything below runs in ONE transaction while holding a lock on the event row, so two people
// cannot take the last seat at the same time and registration IDs never repeat.
export async function registerForEvent(user: AuthUser, slug: string, input: RegisterInput) {
  if (!user.emailVerifiedAt) throw new HttpError(403, "Verify your email first. We sent you a link when you signed up.");
  return db.transaction(async (tx) => {
    const [found] = await tx.select({ id: events.id }).from(events).where(eq(events.slug, slug));
    if (!found) throw new HttpError(404, "Event not found");
    await tx.execute(sql`select id from events where id = ${found.id} for update`);
    const [ev] = await tx.select().from(events).where(eq(events.id, found.id));

    const st = openState(ev);
    if (!st.open) throw new HttpError(409, st.reason!);

    const [existing] = await tx.select().from(registrations).where(and(eq(registrations.eventId, ev.id), eq(registrations.userId, user.id)));
    if (existing && existing.status !== "CANCELLED") throw new HttpError(409, `You are already registered (${existing.regCode})`);
    const [asMember] = await tx.select().from(teamMembers).where(and(eq(teamMembers.eventId, ev.id), eq(teamMembers.userId, user.id)));
    if (asMember) throw new HttpError(409, "You are already part of a team for this event");

    // required event-specific questions
    const answers: Record<string, string> = {};
    for (const q of ev.questions) {
      const a = noControl((input.answers?.[q.id] ?? "").toString()).trim().slice(0, 500);
      if (q.required && !a) throw new HttpError(400, `Please answer: ${q.label}`);
      if (a) answers[q.id] = a;
    }

    let teamId: string | null = null;
    let inviteEmails: string[] = [];
    if (ev.participation === "TEAM") {
      const teamName = (input.teamName ?? "").trim();
      if (!/^[\p{L}\p{N} _.&'-]{2,40}$/u.test(teamName)) throw new HttpError(400, "Team name must be 2 to 40 characters: letters, numbers, spaces and . _ & ' - only");
      const emails = [...new Set((input.memberEmails ?? []).map((e) => e.trim().toLowerCase()).filter(Boolean))];
      if (emails.includes(user.email)) throw new HttpError(400, "You are the leader, so do not list yourself as a member");
      const size = emails.length + 1;
      if (size < ev.minTeam || size > ev.maxTeam) throw new HttpError(400, `Team size must be ${ev.minTeam} to ${ev.maxTeam} including you (you have ${size})`);
      const badDomain = emails.filter((e) => !e.endsWith("@" + ALLOWED_EMAIL_DOMAIN));
      if (badDomain.length) throw new HttpError(400, `Only @${ALLOWED_EMAIL_DOMAIN} emails can be invited: ${badDomain.join(", ")}`);
      const [dupName] = await tx.select().from(teams).where(and(eq(teams.eventId, ev.id), eq(teams.nameKey, teamName.toLowerCase())));
      if (dupName) throw new HttpError(409, "That team name is taken for this event");
      const [team] = await tx.insert(teams).values({ eventId: ev.id, name: teamName, nameKey: teamName.toLowerCase(), leaderId: user.id }).returning();
      teamId = team.id;
      await tx.insert(teamMembers).values({ teamId, eventId: ev.id, userId: user.id, isLeader: true });
      // teammates are invited, not added: they join when they accept (see invites.ts)
      if (emails.length) await tx.insert(teamInvites).values(emails.map((email) => ({ teamId: teamId!, eventId: ev.id, email, invitedById: user.id })));
      inviteEmails = emails;
    }

    // seats: only PENDING and CONFIRMED hold a seat
    let status: "CONFIRMED" | "PENDING" | "WAITLISTED" = ev.requiresApproval ? "PENDING" : "CONFIRMED";
    if (ev.capacity != null) {
      const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(registrations)
        .where(and(eq(registrations.eventId, ev.id), inArray(registrations.status, ["PENDING", "CONFIRMED"])));
      if (n >= ev.capacity) status = "WAITLISTED";
    }

    const seq = ev.regSeq + 1;
    await tx.update(events).set({ regSeq: seq }).where(eq(events.id, ev.id));
    const regCode = `TO27-${ev.code}-${pad4(seq)}`;

    const [reg] = existing
      ? await tx.update(registrations).set({ regCode, status, teamId, answers, updatedAt: new Date() }).where(eq(registrations.id, existing.id)).returning()
      : await tx.insert(registrations).values({ regCode, eventId: ev.id, userId: user.id, teamId, status, answers }).returning();
    await tx.insert(auditLogs).values({ actorId: user.id, action: "REGISTER", entity: "registration", entityId: reg.id, detail: { regCode, status, event: ev.slug } });
    return { id: reg.id, regCode, status, event: { slug: ev.slug, title: ev.title, startsAt: ev.startsAt, venue: ev.venue }, inviteEmails };
  });
}

export async function cancelRegistration(user: AuthUser, regId: string) {
  return db.transaction(async (tx) => {
    const [reg] = await tx.select().from(registrations).where(eq(registrations.id, regId));
    if (!reg || reg.userId !== user.id) throw new HttpError(404, "Registration not found");
    if (reg.status === "CANCELLED") throw new HttpError(409, "Already cancelled");
    const [ev] = await tx.select().from(events).where(eq(events.id, reg.eventId));
    if (!ev.allowCancel) throw new HttpError(409, "Cancellation is not allowed for this event");
    if (ev.closesAt && new Date() > ev.closesAt) throw new HttpError(409, "Cancellation window has closed");
    let teamInfo: { name: string; members: { name: string; email: string }[]; pendingEmails: string[] } | null = null;
    if (reg.teamId) {
      const [t] = await tx.select().from(teams).where(eq(teams.id, reg.teamId));
      const mem = await tx.select({ name: users.name, email: users.email, userId: users.id }).from(teamMembers).innerJoin(users, eq(users.id, teamMembers.userId)).where(eq(teamMembers.teamId, reg.teamId));
      const pend = await tx.select({ email: teamInvites.email }).from(teamInvites).where(and(eq(teamInvites.teamId, reg.teamId), eq(teamInvites.status, "PENDING")));
      teamInfo = { name: t.name, members: mem.filter((m) => m.userId !== user.id), pendingEmails: pend.map((p) => p.email) };
      await tx.update(registrations).set({ teamId: null }).where(eq(registrations.id, reg.id));
      await tx.delete(teamMembers).where(eq(teamMembers.teamId, reg.teamId));
      await tx.delete(teams).where(eq(teams.id, reg.teamId));
    }
    await tx.update(registrations).set({ status: "CANCELLED", updatedAt: new Date() }).where(eq(registrations.id, reg.id));
    await tx.insert(auditLogs).values({ actorId: user.id, action: "CANCEL", entity: "registration", entityId: reg.id, detail: { regCode: reg.regCode } });
    return { ok: true, regCode: reg.regCode, eventTitle: ev.title, team: teamInfo };
  });
}
