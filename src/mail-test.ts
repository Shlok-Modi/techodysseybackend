// Usage: npm run mail:test -- you@example.com
// Checks your SMTP settings in .env and sends one test email, with a plain-language reason if it fails.
import "dotenv/config";
import nodemailer from "nodemailer";

const to = process.argv[2];
if (!to) { console.log("Usage: npm run mail:test -- you@example.com"); process.exit(1); }
const missing = ["SMTP_HOST", "SMTP_USER", "SMTP_PASS"].filter((k) => !process.env[k]);
if (missing.length) { console.log("These are empty in your .env:", missing.join(", "), "\nFill them in, save, and run this again."); process.exit(1); }

const port = Number(process.env.SMTP_PORT) || 465;
const t = nodemailer.createTransport({ host: process.env.SMTP_HOST, port, secure: port === 465, auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 15_000 });
try {
  console.log(`Connecting to ${process.env.SMTP_HOST}:${port} as ${process.env.SMTP_USER} ...`);
  await t.verify();
  console.log("Login OK. Sending a test email to", to, "...");
  const info = await t.sendMail({ from: process.env.MAIL_FROM || process.env.SMTP_USER, to, subject: "Tech Odyssey: test email", text: "If you can read this, email sending works. You can now use verification links, confirmations and password reset." });
  console.log("Sent. Server reply:", info.response, "\nNow check the inbox of", to, "(and the spam folder).");
} catch (e: any) {
  const code = e?.code, msg = String(e?.message || e);
  console.log("\nFAILED:", msg, "\n");
  if (code === "EAUTH" || /535|Invalid login|Username and Password/i.test(msg)) console.log("Why: the username or password was refused.\n- For Gmail you must use an App Password (16 letters, no spaces), NOT your normal password.\n- SMTP_USER must be the full Gmail address.\n- App passwords only appear after 2-Step Verification is on.");
  else if (code === "ECONNECTION" || code === "EDNS" || code === "ECONNREFUSED" || code === "ETIMEDOUT" || code === "ESOCKET" || code === "ENOTFOUND") console.log("Why: could not reach the mail server.\n- Check SMTP_HOST spelling (Gmail: smtp.gmail.com) and SMTP_PORT (465).\n- Some college/hostel Wi-Fi blocks mail ports. Try a phone hotspot.");
  else if (/self.signed|certificate/i.test(msg)) console.log("Why: a network or antivirus is intercepting secure connections. Try another network.");
  process.exit(1);
}