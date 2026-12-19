import nodemailer from "nodemailer";
export type Mail = { to: string; subject: string; text: string; html?: string };
export const outbox: Mail[] = []; // captured here when NODE_ENV=test
let transport: ReturnType<typeof nodemailer.createTransport> | null = null;

// Without SMTP settings, mails are printed in the server console (handy locally: you can click the link from there).
export async function sendMail(m: Mail) {
  if (process.env.NODE_ENV === "test") { outbox.push(m); return; }
  if (!process.env.SMTP_HOST) {
    if (process.env.NODE_ENV === "production") { console.error(`[mail not sent: SMTP not configured] To: ${m.to.replace(/^(.).*@/, "$1***@")} Subject: ${m.subject}`); return; } // never print login/reset links into production logs
    console.log(`\n[mail not configured, printing instead]\nTo: ${m.to}\nSubject: ${m.subject}\n${m.text}\n`); return;
  }
  const port = Number(process.env.SMTP_PORT) || 465;
  transport ??= nodemailer.createTransport({ host: process.env.SMTP_HOST, port, secure: port === 465, requireTLS: port !== 465, connectionTimeout: 10_000, socketTimeout: 15_000, auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } });
  await transport.sendMail({ from: process.env.MAIL_FROM || process.env.SMTP_USER, ...m });
}
// A failed email must never fail the action that triggered it (the registration is already saved).
export async function mailSafely(fn: () => Promise<void>) {
  await Promise.race([fn(), new Promise<void>((r) => setTimeout(r, 6000))]).catch((e) => console.error("Email failed:", e?.message || e));
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const wrap = (title: string, body: string) => `<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;padding:24px;background:#0d1024;color:#eef0ff;line-height:1.5"><h2 style="margin:0 0 14px;color:#ff5d6c">${esc(title)}</h2>${body}<p style="color:#a3a8c8;font-size:12px;margin-top:26px">UpVision Technical Club · NIT Delhi · Tech Odyssey 2027</p></div>`;
const btn = (href: string, label: string) => `<p><a href="${esc(href)}" style="background:#e0344a;color:#fff;padding:12px 22px;text-decoration:none;display:inline-block;font-weight:bold">${esc(label)}</a></p><p style="color:#a3a8c8;font-size:13px">Or paste this link into your browser:<br>${esc(href)}</p>`;
const fmt = (d?: Date | null) => d ? d.toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }) + " IST" : "To be announced";

export const verifyMail = (u: { name: string; email: string }, link: string): Mail => ({ to: u.email, subject: "Verify your email for Tech Odyssey 2027",
  text: `Hi ${u.name},\n\nConfirm your college email to start registering for Tech Odyssey 2027:\n${link}\n\nThis link works for 24 hours. If you did not sign up, ignore this email.`,
  html: wrap("Confirm your email", `<p>Hi ${esc(u.name)}, confirm your college email to start registering for Tech Odyssey 2027.</p>${btn(link, "Verify my email")}<p style="color:#a3a8c8;font-size:13px">Valid for 24 hours. Not you? Ignore this email.</p>`) });
export const resetMail = (u: { name: string; email: string }, link: string): Mail => ({ to: u.email, subject: "Reset your Tech Odyssey password",
  text: `Hi ${u.name},\n\nSomeone asked to reset your password. Set a new one here:\n${link}\n\nThis link works for 1 hour. If it was not you, ignore this email: your password stays the same.`,
  html: wrap("Reset your password", `<p>Hi ${esc(u.name)}, we got a request to reset your password.</p>${btn(link, "Choose a new password")}<p style="color:#a3a8c8;font-size:13px">Valid for 1 hour. If it was not you, ignore this email.</p>`) });
export const registrationMail = (u: { name: string; email: string }, r: { regCode: string; status: string; event: { title: string; startsAt: Date | null; venue: string | null } }, team: string | null, base: string): Mail => {
  const msg = { CONFIRMED: "Your seat is confirmed. Your event pass is in My registrations.", PENDING: "Your registration is recorded and waiting for organizer approval.", WAITLISTED: "The event is full, so you are on the waitlist. We will email you if a seat opens." }[r.status] ?? "";
  return { to: u.email, subject: `MISSION ACCEPTED: ${r.event.title} (${r.regCode})`,
    text: `Hi ${u.name},\n\n${msg}\n\nRegistration ID: ${r.regCode}\nEvent: ${r.event.title}\n${team ? `Team: ${team}\n` : ""}When: ${fmt(r.event.startsAt)}\nWhere: ${r.event.venue || "To be announced"}\nStatus: ${r.status}\n\nMy registrations: ${base}/register.html#mine`,
    html: wrap("MISSION ACCEPTED.", `<p>Hi ${esc(u.name)}, ${esc(msg)}</p><p style="font-size:20px;letter-spacing:1px;border:1px dashed #2ee68f;padding:10px 14px;display:inline-block;color:#7dffc4">${esc(r.regCode)}</p><p><b>${esc(r.event.title)}</b>${team ? `<br>Team: ${esc(team)}` : ""}<br>When: ${esc(fmt(r.event.startsAt))}<br>Where: ${esc(r.event.venue || "To be announced")}<br>Status: ${esc(r.status)}</p>${btn(base + "/register.html#mine", "My registrations")}`) };
};
export const statusMail = (u: { name: string; email: string }, regCode: string, eventTitle: string, status: string, base: string): Mail => {
  const good = status === "CONFIRMED";
  if (status === "CANCELLED") return cancelMail(u, regCode, eventTitle, "an organizer", base);
  const msg = good ? "Good news: your registration is now confirmed. You can open your event pass from My registrations." : "Sorry, your registration was not accepted this time.";
  return { to: u.email, subject: good ? `Confirmed: ${eventTitle} (${regCode})` : `Update on your registration: ${eventTitle} (${regCode})`,
    text: `Hi ${u.name},\n\n${msg}\n\nEvent: ${eventTitle}\nRegistration ID: ${regCode}\n\n${base}/register.html#mine`,
    html: wrap(good ? "You are in." : "Registration update", `<p>Hi ${esc(u.name)}, ${esc(msg)}</p><p><b>${esc(eventTitle)}</b><br>${esc(regCode)}</p>${btn(base + "/register.html#mine", "My registrations")}`) };
};

export const inviteMail = (to: string, leaderName: string, team: string, eventTitle: string, base: string): Mail => ({ to, subject: `${leaderName} invited you to team ${team} for ${eventTitle}`,
  text: `Hi,\n\n${leaderName} invited you to join team "${team}" for ${eventTitle} at Tech Odyssey 2027.\n\nSign in (or sign up with this email first) and accept or decline here:\n${base}/register.html#invites\n\nIf you do not know this person, ignore this email.`,
  html: wrap("Team invite", `<p>${esc(leaderName)} invited you to join team <b>${esc(team)}</b> for <b>${esc(eventTitle)}</b>.</p><p style="color:#a3a8c8;font-size:13px">Sign in (or sign up with this email first), then accept or decline.</p>${btn(base + "/register.html#invites", "View invite")}`) });
export const inviteReplyMail = (to: string, leaderName: string, who: string, accepted: boolean, team: string, eventTitle: string, base: string): Mail => ({ to, subject: `${who} ${accepted ? "joined" : "declined"} team ${team}`,
  text: `Hi ${leaderName},\n\n${who} ${accepted ? "accepted your invite and joined" : "declined your invite to"} team "${team}" for ${eventTitle}.\n\n${base}/register.html#mine`,
  html: wrap(accepted ? "Teammate joined" : "Invite declined", `<p>Hi ${esc(leaderName)}, <b>${esc(who)}</b> ${accepted ? "accepted your invite and joined" : "declined your invite to"} team <b>${esc(team)}</b> for ${esc(eventTitle)}.</p>${btn(base + "/register.html#mine", "My registrations")}`) });

// Sent to the person who cancelled (by = "you") or whose registration an organizer cancelled.
export const cancelMail = (u: { name: string; email: string }, regCode: string, eventTitle: string, by: "you" | "an organizer", base: string): Mail => {
  const msg = by === "you" ? "You cancelled your registration. Your seat has been released." : "An organizer cancelled your registration. Contact the organizers if you think this is a mistake.";
  return { to: u.email, subject: `Registration cancelled: ${eventTitle} (${regCode})`,
    text: `Hi ${u.name},\n\n${msg}\n\nEvent: ${eventTitle}\nRegistration ID: ${regCode}\n\nChanged your mind? You can register again while registration is open:\n${base}/register.html#events`,
    html: wrap("Registration cancelled", `<p>Hi ${esc(u.name)}, ${esc(msg)}</p><p><b>${esc(eventTitle)}</b><br>${esc(regCode)}</p><p style="color:#a3a8c8;font-size:13px">Changed your mind? You can register again while registration is open.</p>${btn(base + "/register.html#events", "Browse events")}`) };
};
// Sent to teammates (and still-pending invitees) when the leader cancels the team's registration.
export const teamCancelledMail = (to: string, name: string | null, leaderName: string, team: string, eventTitle: string, base: string): Mail => ({ to, subject: `Team ${team} was cancelled: ${eventTitle}`,
  text: `Hi${name ? " " + name : ""},\n\n${leaderName} cancelled team "${team}" for ${eventTitle}, so the team no longer exists${name ? ". You are free to join or create another team for this event" : " and your invite is no longer valid"}.\n\n${base}/register.html#events`,
  html: wrap("Team cancelled", `<p>Hi${name ? " " + esc(name) : ""}, ${esc(leaderName)} cancelled team <b>${esc(team)}</b> for <b>${esc(eventTitle)}</b>${name ? ". You are free to join or create another team for this event." : ", so your invite is no longer valid."}</p>${btn(base + "/register.html#events", "Browse events")}`) });
