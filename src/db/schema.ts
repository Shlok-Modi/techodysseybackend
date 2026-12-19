import { sql } from "drizzle-orm";
import { pgTable, pgEnum, serial, text, integer, boolean, timestamp, uuid, jsonb, uniqueIndex, index } from "drizzle-orm/pg-core";

export const roleEnum = pgEnum("role", ["STUDENT","EVENT_COORDINATOR","REGISTRATION_MANAGER","SCORE_MANAGER","CONTENT_MANAGER","SUPER_ADMIN"]);
export const regStatusEnum = pgEnum("reg_status", ["PENDING","CONFIRMED","WAITLISTED","REJECTED","CANCELLED"]);
export const participationEnum = pgEnum("participation", ["INDIVIDUAL","TEAM"]);
export const categoryEnum = pgEnum("category", ["TECHNICAL","NON_TECHNICAL"]);

export const factions = pgTable("factions", {
  id: serial("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  color: text("color").notNull(),
});

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),          // always stored lower-case
  name: text("name").notNull(),
  passwordHash: text("password_hash").notNull(),
  rollNo: text("roll_no").notNull().unique(),       // always stored upper-case
  department: text("department").notNull(),
  factionId: integer("faction_id").notNull().references(() => factions.id),
  year: integer("year").notNull(),
  phone: text("phone").notNull(),
  role: roleEnum("role").notNull().default("STUDENT"),
  emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true }),
  passwordChangedAt: timestamp("password_changed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const events = pgTable("events", {
  id: serial("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  code: text("code").notNull().unique(),            // used in registration IDs, e.g. HACK
  title: text("title").notNull(),
  tagline: text("tagline"),
  description: text("description"),
  rules: text("rules"),
  prizes: text("prizes"),
  category: categoryEnum("category").notNull().default("TECHNICAL"),
  participation: participationEnum("participation").notNull().default("INDIVIDUAL"),
  minTeam: integer("min_team").notNull().default(1),
  maxTeam: integer("max_team").notNull().default(1),
  capacity: integer("capacity"),                    // null = unlimited
  requiresApproval: boolean("requires_approval").notNull().default(false),
  allowCancel: boolean("allow_cancel").notNull().default(true),
  registrationOpen: boolean("registration_open").notNull().default(false),
  opensAt: timestamp("opens_at", { withTimezone: true }),
  closesAt: timestamp("closes_at", { withTimezone: true }),
  startsAt: timestamp("starts_at", { withTimezone: true }),
  venue: text("venue"),
  questions: jsonb("questions").$type<{ id: string; label: string; required: boolean }[]>().notNull().default([]),
  regSeq: integer("reg_seq").notNull().default(0),  // per-event counter for registration IDs
  archived: boolean("archived").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const teams = pgTable("teams", {
  id: uuid("id").primaryKey().defaultRandom(),
  eventId: integer("event_id").notNull().references(() => events.id),
  name: text("name").notNull(),
  nameKey: text("name_key").notNull(),
  leaderId: uuid("leader_id").notNull().references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex("teams_event_name_uq").on(t.eventId, t.nameKey)]);

export const teamMembers = pgTable("team_members", {
  id: serial("id").primaryKey(),
  teamId: uuid("team_id").notNull().references(() => teams.id, { onDelete: "cascade" }),
  eventId: integer("event_id").notNull().references(() => events.id),
  userId: uuid("user_id").notNull().references(() => users.id),
  isLeader: boolean("is_leader").notNull().default(false),
}, (t) => [uniqueIndex("team_members_event_user_uq").on(t.eventId, t.userId), index("team_members_team_idx").on(t.teamId)]);

export const registrations = pgTable("registrations", {
  id: uuid("id").primaryKey().defaultRandom(),
  regCode: text("reg_code").notNull().unique(),
  eventId: integer("event_id").notNull().references(() => events.id),
  userId: uuid("user_id").notNull().references(() => users.id),  // registrant, or team leader
  teamId: uuid("team_id").references(() => teams.id),
  status: regStatusEnum("status").notNull(),
  answers: jsonb("answers").$type<Record<string, string>>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex("registrations_event_user_uq").on(t.eventId, t.userId), index("registrations_event_status_idx").on(t.eventId, t.status)]);

export const auditLogs = pgTable("audit_logs", {
  id: serial("id").primaryKey(),
  actorId: uuid("actor_id").references(() => users.id),
  action: text("action").notNull(),
  entity: text("entity").notNull(),
  entityId: text("entity_id").notNull(),
  detail: jsonb("detail").notNull().default({}),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("audit_entity_idx").on(t.entity, t.entityId)]);

// One row per person who has been scanned in at the gate (team members are checked in individually).
export const checkIns = pgTable("check_ins", {
  id: serial("id").primaryKey(),
  registrationId: uuid("registration_id").notNull().references(() => registrations.id),
  userId: uuid("user_id").notNull().references(() => users.id),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  byId: uuid("by_id").notNull().references(() => users.id),
}, (t) => [uniqueIndex("check_ins_reg_user_uq").on(t.registrationId, t.userId)]);

export const tokenTypeEnum = pgEnum("token_type", ["VERIFY_EMAIL", "RESET_PASSWORD"]);
// Single-use links sent by email. Only a SHA-256 hash is stored, so a database leak cannot be used to take over accounts.
export const authTokens = pgTable("auth_tokens", {
  id: serial("id").primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  type: tokenTypeEnum("type").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("auth_tokens_user_idx").on(t.userId, t.type)]);

export const inviteStatusEnum = pgEnum("invite_status", ["PENDING","ACCEPTED","DECLINED","REVOKED"]);
// A team leader invites teammates by college email. The invitee accepts or declines after signing in;
// only an ACCEPTED invite adds them to team_members. The email need not have an account yet.
export const teamInvites = pgTable("team_invites", {
  id: uuid("id").primaryKey().defaultRandom(),
  teamId: uuid("team_id").notNull().references(() => teams.id, { onDelete: "cascade" }),
  eventId: integer("event_id").notNull().references(() => events.id),
  email: text("email").notNull(),                   // always stored lower-case
  invitedById: uuid("invited_by_id").notNull().references(() => users.id),
  status: inviteStatusEnum("status").notNull().default("PENDING"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  lastSentAt: timestamp("last_sent_at", { withTimezone: true }).notNull().defaultNow(),
  respondedAt: timestamp("responded_at", { withTimezone: true }),
}, (t) => [
  uniqueIndex("team_invites_pending_uq").on(t.teamId, t.email).where(sql`${t.status} = 'PENDING'`),
  index("team_invites_email_idx").on(t.email, t.status),
]);

// Server-side sessions: the cookie holds a random token, only its SHA-256 hash is stored.
// Logging out, resetting a password or deleting a user revokes sessions immediately.
export const sessions = pgTable("sessions", {
  id: serial("id").primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("sessions_user_idx").on(t.userId), index("sessions_expires_idx").on(t.expiresAt)]);

// Shared rate-limit counters, so limits hold across several server instances (Vercel/Render) and restarts.
export const rateLimits = pgTable("rate_limits", {
  key: text("key").primaryKey(),
  hits: integer("hits").notNull(),
  resetAt: timestamp("reset_at", { withTimezone: true }).notNull(),
}, (t) => [index("rate_limits_reset_idx").on(t.resetAt)]);
