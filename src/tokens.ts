import crypto from "node:crypto";
import { and, desc, eq, gt, isNull } from "drizzle-orm";
import { db, schema } from "./db/index.js";
import { HttpError } from "./util.js";

const { authTokens } = schema;
type TokenType = "VERIFY_EMAIL" | "RESET_PASSWORD";
const hash = (raw: string) => crypto.createHash("sha256").update(raw).digest("hex");

export async function issueToken(userId: string, type: TokenType, ttlMs: number) {
  const raw = crypto.randomBytes(32).toString("base64url");
  await db.update(authTokens).set({ usedAt: new Date() }).where(and(eq(authTokens.userId, userId), eq(authTokens.type, type), isNull(authTokens.usedAt))); // older links stop working
  await db.insert(authTokens).values({ userId, type, tokenHash: hash(raw), expiresAt: new Date(Date.now() + ttlMs) });
  return raw;
}
// One atomic UPDATE: a link can be used exactly once, even if clicked twice at the same moment.
export async function consumeToken(raw: string, type: TokenType) {
  const [row] = await db.update(authTokens).set({ usedAt: new Date() })
    .where(and(eq(authTokens.tokenHash, hash(raw)), eq(authTokens.type, type), isNull(authTokens.usedAt), gt(authTokens.expiresAt, new Date())))
    .returning({ userId: authTokens.userId });
  if (!row) throw new HttpError(400, "This link is invalid or has expired. Request a new one.");
  return row.userId;
}
export async function sentRecently(userId: string, type: TokenType, ms = 60_000) {
  const [row] = await db.select({ at: authTokens.createdAt }).from(authTokens).where(and(eq(authTokens.userId, userId), eq(authTokens.type, type))).orderBy(desc(authTokens.createdAt)).limit(1);
  return !!row && Date.now() - row.at.getTime() < ms;
}
// Looks a link up WITHOUT using it up (so a too-weak new password does not burn the link).
export async function peekToken(raw: string, type: TokenType) {
  const [row] = await db.select({ userId: authTokens.userId }).from(authTokens)
    .where(and(eq(authTokens.tokenHash, hash(raw)), eq(authTokens.type, type), isNull(authTokens.usedAt), gt(authTokens.expiresAt, new Date())));
  if (!row) throw new HttpError(400, "This link is invalid or has expired. Request a new one.");
  return row.userId;
}
