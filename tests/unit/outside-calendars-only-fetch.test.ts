import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";

// ./fetch.ts makes every request of the outside calendars plugin, and node-ical, which can fetch by itself, is never
// asked to (docs/superpowers/specs/2026-12-21-outside-calendars-design.md, sections 5 and 6).

const FOLDER = "src/plugins/outside-calendars";
const files = (dir: string) => readdirSync(dir, { recursive: true }).map(String).filter((f) => /\.(ts|tsx|mts|mjs|js)$/.test(f)).map((f) => `${dir}/${f.replaceAll("\\", "/")}`);
/** A source without its comments, which may name what they forbid. */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

/** Ways out of the server: Node's network modules, the global fetch and sockets, and node-ical's own fetching and file reading. */
const WAYS_OUT = /["'](?:node:)?(?:https?|http2|net|tls|dgram|dns|dns\/promises|child_process)["']|["']undici["']|\bfetch\s*\(|\bWebSocket\b|\bEventSource\b|\bXMLHttpRequest\b/;
const ICAL_WAYS_OUT = /\bfromURL\b|\bparseFile\b|\bautodetect\b|\basync\s*\.\s*from/;

const problems = (file: string, text: string): string[] => {
  const c = code(text), out: string[] = [];
  if (file.startsWith(`${FOLDER}/`) && file !== `${FOLDER}/fetch.ts`) {
    // ./address.ts takes the pure address checks from node:net, and nothing that connects.
    const rest = file === `${FOLDER}/address.ts` ? c.replace('import { BlockList, isIP, isIPv4, isIPv6 } from "node:net";', "") : c;
    if (WAYS_OUT.test(rest)) out.push(`${file} can make a request: only fetch.ts may`);
  }
  if (/node-ical/.test(c) && file !== `${FOLDER}/parse-thread.ts`) out.push(`${file} names node-ical: only parse-thread.ts may`);
  if (/node-ical/.test(c) && ICAL_WAYS_OUT.test(c)) out.push(`${file} uses node-ical's own fetching`);
  return out;
};

describe("the outside calendars' requests", () => {
  it("are all fetch.ts's, and node-ical makes none", () => {
    const all = files("src");
    expect(all).toContain(`${FOLDER}/fetch.ts`);
    expect(all).toContain(`${FOLDER}/parse-thread.ts`);
    expect(all.flatMap((f) => problems(f, readFileSync(f, "utf8")))).toEqual([]);
  });

  it("would be refused anywhere else", () => {
    for (const bad of ['import { request } from "node:https";', 'import https from "https"', 'await fetch("https://x")', 'import { connect } from "node:net";', 'import("undici")']) expect(problems(`${FOLDER}/job.ts`, bad), bad).toHaveLength(1);
    for (const bad of ['import ical from "node-ical"; ical.async.fromURL(u)', 'import { fromURL } from "node-ical";', 'import ical from "node-ical"; ical.fromURL(u, {}, cb)']) expect(problems(`${FOLDER}/parse-thread.ts`, bad), bad).toHaveLength(1);
    expect(problems("src/lib/x.ts", 'import ical from "node-ical";')).toHaveLength(1);
    expect(problems(`${FOLDER}/address.ts`, 'import { connect } from "node:net";')).toHaveLength(1);
  });
});
