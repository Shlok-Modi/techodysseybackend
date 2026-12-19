import crypto from "node:crypto";
import type { Request, Response, NextFunction } from "express";
import { and, eq, gt, lt, asc } from "drizzle-orm";
import { db, schema } from "./db/index.js";
import { HttpError } from "./util.js";
import { isProd } from "./config.js";

export type AuthUser = typeof schema.users.$inferSelect;
declare module "express-serve-static-core" { interface Request { user?: AuthUser } }

const { sessions, users } = schema;
// In production the "__Host-" prefix makes browsers refuse the cookie unless it is Secure, host-only and path "/".
export const COOKIE = isProd ? "__Host-to_session" : "to_session";
const TTL_MS = 7 * 864e5, MAX_SESSIONS = 8;
const hash = (raw: string) => crypto.createHash("sha256").update(raw).digest("hex");
const cookieOpts = { httpOnly: true, sameSite: "strict" as const, secure: isProd, path: "/" };

export async function setSession(res: Response, userId: string) {
  const raw = crypto.randomBytes(32).toString("base64url");
  await db.insert(sessions).values({ userId, tokenHash: hash(raw), expiresAt: new Date(Date.now() + TTL_MS) });
  // housekeeping (drop expired sessions, cap sessions per account) on about one login in eight, so most logins skip these queries
  if (Math.random() < 0.125) {
    await db.delete(sessions).where(lt(sessions.expiresAt, new Date()));
    const mine = await db.select({ id: sessions.id }).from(sessions).where(eq(sessions.userId, userId)).orderBy(asc(sessions.id));
    for (const old of mine.slice(0, Math.max(0, mine.length - MAX_SESSIONS))) await db.delete(sessions).where(eq(sessions.id, old.id));
  }
  res.cookie(COOKIE, raw, { ...cookieOpts, maxAge: TTL_MS });
}
export async function clearSession(req: Request, res: Response) {
  const raw = req.cookies?.[COOKIE];
  if (typeof raw === "string") await db.delete(sessions).where(eq(sessions.tokenHash, hash(raw)));
  res.clearCookie(COOKIE, cookieOpts);
}
export const revokeAllSessions = (userId: string) => db.delete(sessions).where(eq(sessions.userId, userId));

// Looks the session up on every API request, so logout, password reset and role changes take effect immediately.
const PUBLIC_GET = /^\/(events(\/[\w-]+)?|meta)$/; // these never use the signed-in user, so skip the session lookup
export async function loadUser(req: Request, _res: Response, next: NextFunction) {
  if (req.method === "GET" && PUBLIC_GET.test(req.path)) return next();
  try {
    const raw = req.cookies?.[COOKIE];
    if (typeof raw === "string" && raw.length >= 32 && raw.length <= 64) {
      const [row] = await db.select({ u: users }).from(sessions).innerJoin(users, eq(users.id, sessions.userId))
        .where(and(eq(sessions.tokenHash, hash(raw)), gt(sessions.expiresAt, new Date())));
      if (row) req.user = row.u;
    }
  } catch (e) { return next(e); }
  next();
}
export function requireUser(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) return next(new HttpError(401, "Sign in to continue"));
  next();
}
export const requireRole = (...roles: AuthUser["role"][]) => (req: Request, _res: Response, next: NextFunction) => {
  if (!req.user) return next(new HttpError(401, "Sign in to continue"));
  if (req.user.role !== "SUPER_ADMIN" && !roles.includes(req.user.role)) return next(new HttpError(403, "Your role cannot do this"));
  next();
};
// CSRF defence in depth. Cookies are SameSite=Strict; every state-changing call must also carry a custom header
// (a cross-site form cannot set it, and a cross-site fetch with it needs a CORS preflight we never allow),
// and a browser-supplied Origin / Sec-Fetch-Site that says "another site" is refused.
export function csrfGuard(req: Request, _res: Response, next: NextFunction) {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  if (req.get("x-requested-with") !== "fetch") return next(new HttpError(403, "Missing request header"));
  const site = req.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return next(new HttpError(403, "Cross-site request refused"));
  const origin = req.get("origin");
  if (origin) {
    let ok = false;
    try { const o = new URL(origin); ok = o.host === req.get("host") || (!!process.env.PUBLIC_URL && o.origin === new URL(process.env.PUBLIC_URL).origin); } catch { /* malformed Origin */ }
    if (!ok) return next(new HttpError(403, "Cross-site request refused"));
  }
  next();
}
