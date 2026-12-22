// For scripts/smoke-image.sh alone; never in the image. The proof that the built app reads an outside calendar in a
// separate thread, with a memory limit and a 10 second end, while it goes on answering.
//   --import       in the app's process: node:https answers with a made-up file in place of the internet
//   node … seed    prints the SQL that turns the plugin on and adds the three calendars
//   node … wake n  wakes the worker's jobs once and times /api/health meanwhile
import { createCipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import { Readable } from "node:stream";
import threads from "node:worker_threads";

const NAMES = ["good", "memory", "slow"];

const event = (id, ...lines) => ["BEGIN:VEVENT", `UID:${id}`, ...lines, "END:VEVENT"].join("\r\n");
const file = (...events) => ["BEGIN:VCALENDAR", "VERSION:2.0", ...events, "END:VCALENDAR", ""].join("\r\n");
function textOf(name) {
  const day = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10).replaceAll("-", "");
  const weekly = event("a", "SUMMARY:Winter concert", `DTSTART;TZID=Eastern Standard Time:${day}T190000`, "RRULE:FREQ=WEEKLY;COUNT=3");
  // 5,000 events, each with a repeat that has to be counted out from 1930: minutes of work, on any machine.
  return name === "slow" ? file(...Array.from({ length: 5000 }, (_, i) => event(i, "DTSTART;TZID=America/Chicago:19300101T180000", "RRULE:FREQ=DAILY;BYSETPOS=1;BYDAY=SU,MO,TU,WE,TH,FR,SA;COUNT=39000"))) : file(weekly);
}

function stubTheInternet() {
  let asked = "";
  https.request = (o) => {
    asked = o.path.slice(1);
    const req = new EventEmitter();
    req.end = () => setImmediate(() => req.emit("response", Object.assign(Readable.from([Buffer.from(textOf(asked))]), { statusCode: 200, headers: {} })));
    return req;
  };
  // No file under 2 MB fills the thread's real limit, so "memory" is read under a tiny one: what is shown is that the
  // app's thread has a limit of its own, and that passing it ends the thread and not the app.
  threads.Worker = class extends threads.Worker {
    constructor(from, o) {
      if (asked === "memory" && !(o && o.resourceLimits && o.resourceLimits.maxOldGenerationSizeMb)) throw new Error("the thread has no memory limit");
      super(from, asked === "memory" ? { ...o, resourceLimits: { ...o.resourceLimits, maxOldGenerationSizeMb: 6, maxYoungGenerationSizeMb: 1 } } : o);
    }
  };
  syncBuiltinESMExports();
}

/** The address sealed as the app seals one (src/lib/crypto/secret-box.ts). */
function sealed(id, address) {
  const key = Buffer.from(process.env.SETTINGS_ENCRYPTION_KEY, "base64"), nonce = randomBytes(12), c = createCipheriv("aes-256-gcm", key, nonce);
  c.setAAD(Buffer.from(`outside-calendar:${id}`));
  const body = Buffer.concat([c.update(address, "utf8"), c.final()]);
  return `'${Buffer.concat([nonce, body, c.getAuthTag()]).toString("base64")}', '${createHash("sha256").update(key).digest("hex").slice(0, 8)}'`;
}

function seed() {
  const staff = "5a1e7a2e-0000-4000-8000-000000000001";
  console.log(`insert into staff_user (id, email, name) values ('${staff}', 'smoke@example.org', 'Smoke');`);
  console.log(`insert into setting (key, value) values ('plugins.on', '["outside-calendars"]') on conflict (key) do update set value = excluded.value;`);
  NAMES.forEach((name, i) => {
    const id = `0b5e4d1c-0000-4000-8000-00000000000${i}`;
    console.log(`insert into outside_calendar (id, name, address_ciphertext, address_key_id, host, added_by, created_at) values ('${id}', '${name}', ${sealed(id, `https://calendar.example.org/${name}`)}, 'calendar.example.org', '${staff}', now() + interval '${i} seconds');`);
  });
}

async function wake(name) {
  const token = createHmac("sha256", process.env.BETTER_AUTH_SECRET).update("booster-rocket-worker:v1").digest("hex");
  const began = performance.now();
  let over = false, answers = 0, slowest = 0;
  const woke = fetch("http://127.0.0.1:3000/api/internal/worker", { method: "POST", headers: { authorization: `Bearer ${token}` } }).then((r) => r.json()).finally(() => { over = true; });
  while (!over) {
    const at = performance.now();
    if ((await (await fetch("http://127.0.0.1:3000/api/health")).text()) !== '{"ok":true}') throw new Error("the app stopped answering");
    answers += 1;
    slowest = Math.max(slowest, performance.now() - at);
    await new Promise((r) => setTimeout(r, 100));
  }
  const ran = (await woke).ran.find((r) => r.job === "outside_calendars.read"), took = performance.now() - began;
  const fine = ran && ran.ok === (name === "good") && slowest < 2000 && (name !== "slow" || (took >= 10_000 && took < 20_000 && answers > 20));
  console.log(`${JSON.stringify(ran)} in ${Math.round(took)} ms, ${answers} health answers, the slowest ${Math.round(slowest)} ms: ${fine ? "fine" : "not fine"}`);
}

if (!process.argv[1]?.endsWith("smoke-outside-calendar.mjs")) stubTheInternet();
else if (process.argv[2] === "seed") seed();
else await wake(process.argv[3]);
