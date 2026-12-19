import "dotenv/config";
import { hashPassword, passwordProblem } from "../password.js";
import { eq } from "drizzle-orm";
import { db, pool, schema } from "./index.js";
import { FACTIONS, DEPARTMENTS } from "../config.js";

// Events are proposals from the brief. They start CLOSED with no dates, fees or prizes:
// an admin fills in the confirmed details and opens registration.
const EVENTS = [
  { slug: "project-mind-stone", code: "KBC", title: "Project Mind Stone", tagline: "KBC-style quiz", category: "NON_TECHNICAL" as const },
  { slug: "starkforge", code: "HACK", title: "Starkforge", tagline: "12-hour hackathon", category: "TECHNICAL" as const, participation: "TEAM" as const, minTeam: 2, maxTeam: 4 },
  { slug: "innovation-council", code: "PITCH", title: "Innovation Council", tagline: "Mini Shark Tank", category: "NON_TECHNICAL" as const, participation: "TEAM" as const, minTeam: 1, maxTeam: 4 },
  { slug: "multiverse-glitch", code: "UIUX", title: "Multiverse Glitch", tagline: "Worst UI/UX challenge", category: "TECHNICAL" as const },
  { slug: "infinity-quest", code: "HUNT", title: "Infinity Quest", tagline: "Treasure hunt", category: "NON_TECHNICAL" as const, participation: "TEAM" as const, minTeam: 2, maxTeam: 4 },
  { slug: "age-of-machines", code: "ROBO", title: "Age of Machines", tagline: "Robo showcase", category: "TECHNICAL" as const, participation: "TEAM" as const, minTeam: 1, maxTeam: 5 },
];

for (const f of FACTIONS) await db.insert(schema.factions).values(f).onConflictDoUpdate({ target: schema.factions.slug, set: f });
for (const e of EVENTS) await db.insert(schema.events).values(e).onConflictDoNothing();

const email = process.env.SEED_ADMIN_EMAIL?.toLowerCase(), password = process.env.SEED_ADMIN_PASSWORD;
if (email && password) {
  const bad = passwordProblem(password, { email }) || (password.length < 12 ? "use at least 12 characters for the admin" : null);
  if (bad || /ChangeMe/i.test(password)) { console.error("SEED_ADMIN_PASSWORD refused:", bad || "do not use a placeholder password"); process.exit(1); }
  const [f] = await db.select().from(schema.factions).where(eq(schema.factions.slug, DEPARTMENTS["CSE 1"]));
  const passwordHash = await hashPassword(password);
  await db.insert(schema.users).values({ email, name: "Super Admin", passwordHash, rollNo: "ADMIN-0", department: "CSE 1", factionId: f.id, year: 4, phone: "0000000000", role: "SUPER_ADMIN", emailVerifiedAt: new Date() })
    .onConflictDoUpdate({ target: schema.users.email, set: { role: "SUPER_ADMIN", emailVerifiedAt: new Date() } });
  console.log("Super admin ready:", email);
}
console.log("Seed complete");
await pool.end();
