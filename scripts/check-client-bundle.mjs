// Fails if any secret env value appears in client-delivered files (spec §12.5), or any of the code that opens or signs
// with the portal's Web Push private key (src/lib/push/keys.ts, sender.ts, the web-push library): that key is made at
// run time and kept sealed in the database, so no build can hold its value, but none of the code that touches it may
// reach the browser either. Only the public half reaches a page, as a prop.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const SECRET_KEYS = ["BETTER_AUTH_SECRET", "SETTINGS_ENCRYPTION_KEY", "DATABASE_URL"];
const secrets = SECRET_KEYS.map((k) => [k, process.env[k]]).filter(([, v]) => v && v.length >= 8);
if (secrets.length === 0) { console.error("No secrets set; run with fake secret values."); process.exit(2); }

const files = [];
(function walk(dir) {
  for (const f of readdirSync(dir)) {
    const p = path.join(dir, f);
    if (statSync(p).isDirectory()) walk(p); else files.push(p);
  }
})(".next/static");

const PUSH_SERVER_CODE = ["generateVAPIDKeys", "privateCiphertext", "setting:push.vapid", "vapidDetails"];

let bad = 0;
for (const f of files) {
  const text = readFileSync(f, "utf8");
  for (const [k, v] of secrets) if (text.includes(v)) { console.error(`${k} found in ${f}`); bad++; }
  for (const m of PUSH_SERVER_CODE) if (text.includes(m)) { console.error(`Web Push server code (${m}) found in ${f}`); bad++; }
}
if (bad) process.exit(1);
console.log(`checked ${files.length} client files; no secrets found`);
