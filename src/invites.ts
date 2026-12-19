import { and, desc, eq, sql } from "drizzle-orm";
import { db, schema } from "./db/index.js";
import { HttpError } from "./util.js";
import { ALLOWED_EMAIL_DOMAIN } from "./config.js";
import type { AuthUser } from "./auth.js";

const { events, registrations, teams, teamMembers, teamInvites, users, auditLogs } = schema;
const RESEND_MS = 60_000;

// Locks the event row (same lock registration uses) so seat/size checks cannot race.
async function lockEvent(tx: any, eventId: number) {
  await tx.execute(sql`select id from events where id = ${eventId} for update`);
  const [ev] = await tx.select().from(events).where(eq(events.id, eventId));
  return ev as typeof events.$inferSelect;
}
async function liveTeamReg(tx: any, teamId: string) {
  const [reg] = await tx.select().from(registrations).where(eq(registrations.teamId, teamId));
  if (!reg || reg.status === "CANCELLED" || reg.status === "REJECTED") throw new HttpError(409, "This team is no longer registered");
  return reg as typeof registrations.$inferSelect;
}
async function leaderTeam(tx: any, user: AuthUser, teamId: string) {
  const [team] = await tx.select().from(teams).where(eq(teams.id, teamId));
  if (!team || team.leaderId !== user.id) throw new HttpError(404, "Team not found"); // 404, not 403: do not reveal other teams
  return team as typeof teams.$inferSelect;
}

export async function inviteToTeam(user: AuthUser, teamId: string, rawEmail: string) {
  const email = rawEmail.trim().toLowerCase();
  if (!email.endsWith("@" + ALLOWED_EMAIL_DOMAIN)) throw new HttpError(400, `Only @${ALLOWED_EMAIL_DOMAIN} emails can be invited`);
  if (email === user.email) throw new HttpError(400, "You are the leader, so you cannot invite yourself");
  return db.transaction(async (tx) => {
    const team = await leaderTeam(tx, user, teamId);
    const ev = await lockEvent(tx, team.eventId);
    await liveTeamReg(tx, team.id);
    if (ev.archived) throw new HttpError(409, "This event is archived");
    if (ev.closesAt && new Date() > ev.closesAt) throw new HttpError(409, "Registration has closed, so the team can no longer change");
    const [{ n: members }] = await tx.select({ n: sql<number>`count(*)::int` }).from(teamMembers).where(eq(teamMembers.teamId, team.id));
    const [{ n: pending }] = await tx.select({ n: sql<number>`count(*)::int` }).from(teamInvites).where(and(eq(teamInvites.teamId, team.id), eq(teamInvites.status, "PENDING")));
    if (members + pending >= ev.maxTeam) throw new HttpError(409, `The team is full (max ${ev.maxTeam} including pending invites). Revoke an invite first.`);
    const [existingUser] = await tx.select({ id: users.id }).from(users).where(eq(users.email, email));
    if (existingUser) {
      const [m] = await tx.select().from(teamMembers).where(and(eq(teamMembers.eventId, ev.id), eq(teamMembers.userId, existingUser.id)));
      if (m) throw new HttpError(409, m.teamId === team.id ? "They are already on your team" : "That person cannot be invited to this team right now"); // deliberately vague: do not reveal other teams
    }
    const [dup] = await tx.select().from(teamInvites).where(and(eq(teamInvites.teamId, team.id), eq(teamInvites.email, email), eq(teamInvites.status, "PENDING")));
    if (dup) throw new HttpError(409, "That person already has a pending invite");
    const [inv] = await tx.insert(teamInvites).values({ teamId: team.id, eventId: ev.id, email, invitedById: user.id }).returning();
    await tx.insert(auditLogs).values({ actorId: user.id, action: "INVITE", entity: "team", entityId: team.id, detail: { email } });
    return { invite: inv, team, event: ev };
  });
}

export async function revokeInvite(user: AuthUser, teamId: string, inviteId: string) {
  return db.transaction(async (tx) => {
    await leaderTeam(tx, user, teamId);
    const [inv] = await tx.update(teamInvites).set({ status: "REVOKED", respondedAt: new Date() })
      .where(and(eq(teamInvites.id, inviteId), eq(teamInvites.teamId, teamId), eq(teamInvites.status, "PENDING"))).returning();
    if (!inv) throw new HttpError(404, "No pending invite found");
    await tx.insert(auditLogs).values({ actorId: user.id, action: "INVITE_REVOKE", entity: "team", entityId: teamId, detail: { email: inv.email } });
    return { ok: true };
  });
}

export async function resendInvite(user: AuthUser, teamId: string, inviteId: string) {
  return db.transaction(async (tx) => {
    const team = await leaderTeam(tx, user, teamId);
    await liveTeamReg(tx, team.id);
    const [inv] = await tx.select().from(teamInvites).where(and(eq(teamInvites.id, inviteId), eq(teamInvites.teamId, teamId), eq(teamInvites.status, "PENDING")));
    if (!inv) throw new HttpError(404, "No pending invite found");
    if (Date.now() - inv.lastSentAt.getTime() < RESEND_MS) throw new HttpError(429, "Please wait a minute before resending");
    await tx.update(teamInvites).set({ lastSentAt: new Date() }).where(eq(teamInvites.id, inv.id));
    const [ev] = await tx.select().from(events).where(eq(events.id, team.eventId));
    return { invite: inv, team, event: ev };
  });
}

export async function respondToInvite(user: AuthUser, inviteId: string, accept: boolean) {
  if (accept && !user.emailVerifiedAt) throw new HttpError(403, "Verify your email first. We sent you a link when you signed up.");
  return db.transaction(async (tx) => {
    const [pre] = await tx.select().from(teamInvites).where(eq(teamInvites.id, inviteId));
    // an invite addressed to someone else looks like it does not exist
    if (!pre || pre.email !== user.email) throw new HttpError(404, "Invite not found");
    const ev = await lockEvent(tx, pre.eventId);
    const [inv] = await tx.select().from(teamInvites).where(eq(teamInvites.id, inviteId));
    if (inv.status !== "PENDING") throw new HttpError(409, `This invite was already ${inv.status.toLowerCase()}`);
    const [team] = await tx.select().from(teams).where(eq(teams.id, inv.teamId));
    const [leader] = await tx.select().from(users).where(eq(users.id, team.leaderId));

    if (!accept) {
      await tx.update(teamInvites).set({ status: "DECLINED", respondedAt: new Date() }).where(eq(teamInvites.id, inv.id));
      await tx.insert(auditLogs).values({ actorId: user.id, action: "INVITE_DECLINE", entity: "team", entityId: team.id, detail: {} });
      return { status: "DECLINED" as const, team, event: ev, leader };
    }
    await liveTeamReg(tx, team.id);
    if (ev.archived) throw new HttpError(409, "This event is archived");
    if (ev.closesAt && new Date() > ev.closesAt) throw new HttpError(409, "Registration has closed, so this invite can no longer be accepted");
    const [inTeam] = await tx.select().from(teamMembers).where(and(eq(teamMembers.eventId, ev.id), eq(teamMembers.userId, user.id)));
    if (inTeam) throw new HttpError(409, "You are already in a team for this event");
    const [ownReg] = await tx.select().from(registrations).where(and(eq(registrations.eventId, ev.id), eq(registrations.userId, user.id)));
    if (ownReg && ownReg.status !== "CANCELLED") throw new HttpError(409, `You are already registered for this event (${ownReg.regCode}). Cancel that first to join a team.`);
    await tx.insert(teamMembers).values({ teamId: team.id, eventId: ev.id, userId: user.id });
    await tx.update(teamInvites).set({ status: "ACCEPTED", respondedAt: new Date() }).where(eq(teamInvites.id, inv.id));
    await tx.insert(auditLogs).values({ actorId: user.id, action: "INVITE_ACCEPT", entity: "team", entityId: team.id, detail: {} });
    return { status: "ACCEPTED" as const, team, event: ev, leader };
  });
}

export async function myInvites(user: AuthUser) {
  return db.select({ id: teamInvites.id, createdAt: teamInvites.createdAt, team: teams.name, leader: users.name, event: { slug: events.slug, title: events.title, startsAt: events.startsAt, venue: events.venue } })
    .from(teamInvites).innerJoin(teams, eq(teams.id, teamInvites.teamId)).innerJoin(users, eq(users.id, teams.leaderId)).innerJoin(events, eq(events.id, teamInvites.eventId))
    .where(and(eq(teamInvites.email, user.email), eq(teamInvites.status, "PENDING"))).orderBy(desc(teamInvites.createdAt));
}
