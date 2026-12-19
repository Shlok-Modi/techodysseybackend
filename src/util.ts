import type { Request, Response, NextFunction } from "express";
export class HttpError extends Error { constructor(public status: number, message: string) { super(message); } }
export const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => fn(req, res).catch(next);
export const pad4 = (n: number) => String(n).padStart(4, "0");

// Drizzle wraps driver errors, so the Postgres code can sit on .cause
export const isUnique = (e: any) => e?.code === "23505" || e?.cause?.code === "23505";
// Links in emails and QR codes must NEVER be built from the request's Host header (an attacker can forge it and
// get reset links pointing at their own site). They come from PUBLIC_URL, or localhost when developing.
export const publicBase = (_req?: unknown) => (process.env.PUBLIC_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/$/, "");
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const uuid = (v: unknown) => { if (typeof v !== "string" || !UUID_RE.test(v)) throw new HttpError(404, "Not found"); return v; };
export const noControl = (s: string) => s.replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, " ");
