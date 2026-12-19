import "dotenv/config";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "./schema.js";

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 5, keepAlive: true, idleTimeoutMillis: 20_000, connectionTimeoutMillis: 10_000, query_timeout: 15_000 });
export const db = drizzle(pool, { schema });
export { schema };
