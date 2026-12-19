import crypto from "node:crypto";
import { promisify } from "node:util";
import bcrypt from "bcryptjs";

const scrypt = promisify(crypto.scrypt) as (pw: string, salt: Buffer, len: number, opts: crypto.ScryptOptions) => Promise<Buffer>;
// OWASP-recommended scrypt cost (N=2^15, r=8, p=3). Runs on libuv's thread pool, so it does not block the server like pure-JS bcrypt does.
const LOG_N = 15, R = 8, P = 3, KEYLEN = 64, MAXMEM = 128 * 1024 * 1024;

export async function hashPassword(pw: string) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(pw.normalize("NFKC"), salt, KEYLEN, { N: 2 ** LOG_N, r: R, p: P, maxmem: MAXMEM });
  return `scrypt$${LOG_N}$${R}$${P}$${salt.toString("base64")}$${key.toString("base64")}`;
}
// Returns whether the password matches, and whether the stored hash should be upgraded.
export async function verifyPassword(pw: string, stored: string): Promise<{ ok: boolean; rehash: boolean }> {
  if (stored.startsWith("$2")) return { ok: await bcrypt.compare(pw, stored).catch(() => false), rehash: true }; // legacy accounts
  const [kind, n, r, p, salt, hash] = stored.split("$");
  if (kind !== "scrypt" || !hash) return { ok: false, rehash: false };
  const want = Buffer.from(hash, "base64");
  const got = await scrypt(pw.normalize("NFKC"), Buffer.from(salt, "base64"), want.length, { N: 2 ** Number(n), r: Number(r), p: Number(p), maxmem: MAXMEM });
  return { ok: crypto.timingSafeEqual(want, got), rehash: Number(n) < LOG_N };
}
// A real hash to compare against when the email is unknown, so "no such user" takes as long as "wrong password".
let dummy: Promise<string> | undefined;
export const dummyHash = () => (dummy ??= hashPassword(crypto.randomBytes(16).toString("hex")));

const COMMON = new Set(`password password1 password12 password123 password1234 passw0rd p@ssw0rd p@ssword 12345678 123456789 1234567890 0123456789 11111111 00000000 87654321 qwertyuiop qwerty123 qwerty1234 1q2w3e4r 1q2w3e4r5t 1qaz2wsx abc12345 abcd1234 abcdefgh iloveyou welcome welcome1 welcome123 admin123 administrator letmein123 monkey123 dragon123 football123 cricket123 india123 india@123 nitdelhi nitdelhi123 nitdelhi@123 student123 college123 techodyssey techodyssey27 techodyssey2027 changeme123 test1234 testtest123 google123 default123 master123 login123 pass1234 asdfghjkl zxcvbnm123 iloveyou123 sunshine1 princess1 superman1 batman123 ironman123 harrypotter`.split(/\s+/));
// Returns a human-readable problem, or null if the password is acceptable.
export function passwordProblem(pw: string, ctx: { email?: string; rollNo?: string; name?: string } = {}): string | null {
  if (pw.length < 10) return "use at least 10 characters";
  if (pw.length > 128) return "use at most 128 characters";
  const low = pw.toLowerCase();
  if (COMMON.has(low) || /^(.)\1+$/.test(pw) || /^(0123456789|1234567890|abcdefghij)/.test(low)) return "that password is too common, choose a less guessable one";
  const local = (ctx.email ?? "").split("@")[0].toLowerCase();
  if ((local.length >= 4 && low.includes(local)) || (ctx.rollNo && ctx.rollNo.length >= 4 && low.includes(ctx.rollNo.toLowerCase()))) return "do not include your email or roll number in your password";
  if (new Set(low).size < 5) return "use a more varied password";
  return null;
}
