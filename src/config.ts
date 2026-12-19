import "dotenv/config";
import crypto from "node:crypto";

export const isProd = process.env.NODE_ENV === "production";
export const isTest = process.env.NODE_ENV === "test";

// ---- startup checks: refuse to run with an unsafe configuration ----
const SECRET = process.env.JWT_SECRET || "";
if (SECRET.length < 32 || /change-?me|secret|password/i.test(SECRET))
  throw new Error("JWT_SECRET must be a random string of 32+ characters (not a placeholder). Generate one: node -e \"console.log(require('crypto').randomBytes(48).toString('base64url'))\"");
if (isProd) {
  const u = process.env.PUBLIC_URL || "";
  if (!/^https:\/\/[^/\s]+$/.test(u.replace(/\/$/, ""))) throw new Error("PUBLIC_URL must be set to your https site address in production (e.g. https://odyssey.example.com). It is used in emailed links and QR codes.");
  if (!process.env.SMTP_HOST) console.warn("WARNING: SMTP_HOST is empty in production, so verification and reset emails cannot be delivered.");
}
// Separate keys for separate jobs, all derived from the one secret.
export const deriveKey = (purpose: string) => Buffer.from(crypto.hkdfSync("sha256", SECRET, "tech-odyssey", purpose, 32));

// Department -> faction mapping, taken from the brief. Edit here if the grouping changes.
export const DEPARTMENTS: Record<string, string> = {
  "CSE 1": "aether", "AI & DS": "aether",
  "CSE 2": "sentinel",
  "ECE": "tempest", "VLSI": "tempest",
  "Electrical Engineering": "phantom",
  "Mechanical": "titan", "Applied Sciences": "titan", "Civil": "titan",
  "M.Tech": "oracle", "MCA": "oracle",
};
export const FACTIONS = [
  { slug: "aether", name: "Aether", color: "#e0344a" },
  { slug: "sentinel", name: "Sentinel", color: "#2f6df6" },
  { slug: "tempest", name: "Tempest", color: "#2bb5ff" },
  { slug: "phantom", name: "Phantom", color: "#9b5cff" },
  { slug: "titan", name: "Titan", color: "#22c58b" },
  { slug: "oracle", name: "Oracle", color: "#a55bff" },
];
export const ALLOWED_EMAIL_DOMAIN = (process.env.ALLOWED_EMAIL_DOMAIN || "nitdelhi.ac.in").toLowerCase();
