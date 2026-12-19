import { rateLimit, type Store, type Options, type IncrementResponse } from "express-rate-limit";
import type { Request } from "express";
import { sql } from "drizzle-orm";
import { db } from "./db/index.js";
import { isTest } from "./config.js";

// Counters live in Postgres, so the limits are shared by every server instance and survive restarts.
class PgStore implements Store {
  windowMs = 60_000;
  constructor(private ns: string) {}
  init(o: Options) { this.windowMs = o.windowMs; }
  async increment(key: string): Promise<IncrementResponse> {
    const k = `${this.ns}:${key}`;
    const r = await db.execute(sql`
      insert into rate_limits (key, hits, reset_at) values (${k}, 1, now() + ${this.windowMs + " milliseconds"}::interval)
      on conflict (key) do update set
        hits = case when rate_limits.reset_at <= now() then 1 else rate_limits.hits + 1 end,
        reset_at = case when rate_limits.reset_at <= now() then now() + ${this.windowMs + " milliseconds"}::interval else rate_limits.reset_at end
      returning hits, reset_at`);
    const row = (r as any).rows[0];
    return { totalHits: Number(row.hits), resetTime: new Date(row.reset_at) };
  }
  async decrement(key: string) { await db.execute(sql`update rate_limits set hits = greatest(hits - 1, 0) where key = ${`${this.ns}:${key}`}`); }
  async resetKey(key: string) { await db.execute(sql`delete from rate_limits where key = ${`${this.ns}:${key}`}`); }
}

type Opts = { name: string; windowMs: number; limit: number; key?: (req: Request) => string; failuresOnly?: boolean; message?: string; shared?: boolean };
export const limiter = (o: Opts) => rateLimit({
  windowMs: o.windowMs, limit: isTest ? 100_000 : o.limit, standardHeaders: true, legacyHeaders: false,
  store: isTest || o.shared === false ? undefined : new PgStore(o.name),
  keyGenerator: o.key ?? ((req) => req.ip ?? "unknown"),
  skipSuccessfulRequests: !!o.failuresOnly,
  passOnStoreError: true, // a database hiccup must not lock everyone out
  validate: { keyGeneratorIpFallback: false },
  message: { error: o.message ?? "Too many attempts. Please wait a while and try again." },
});
export const emailKey = (req: Request) => String(req.body?.email ?? "").trim().toLowerCase().slice(0, 120) || (req.ip ?? "unknown");
export const userKey = (req: Request) => req.user?.id ?? req.ip ?? "unknown";
