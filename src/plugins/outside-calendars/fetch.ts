// Outside calendars: the one module that asks anything of an outside address (docs/superpowers/specs/2026-12-21-outside-
// calendars-design.md, section 5). An Admin types any address on the internet and the server goes there, so the danger is
// an address that leads the server into its own private network. Nothing else in the plugin may make a request
// (tests/unit/outside-calendars-only-fetch.test.ts). Staff and worker only (STAFF_ONLY_IMPORTS).
import "server-only";
import { lookup as resolveName } from "node:dns/promises";
import type { IncomingMessage } from "node:http";
import { request } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import type { Readable } from "node:stream";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { env } from "@/env";
import { checkAddress, isPublicAddress, type FetchFailure } from "./address";

/** The most of a file that is read, counted as it arrives and again as it unpacks. */
export const MAX_BYTES = 2 * 1024 * 1024;
/** The whole read's time: name lookups, redirects and the body together. */
export const MAX_MS = 15_000;
export const MAX_REDIRECTS = 3;

/** Everything the request says of itself, beside the Host and Connection lines HTTP needs: no club, portal or family. */
const HEADERS = { "user-agent": "calendar-reader", accept: "text/calendar" } as const;

class Refused extends Error {
  constructor(readonly code: FetchFailure) { super(code); }
}

/**
 * The name looked up inside the connection itself, so the address checked is the address connected to, never a second
 * answer. One address that isn't public refuses them all.
 */
const publicOnly: LookupFunction = (hostname, options, callback) => {
  resolveName(hostname, { all: true, verbatim: true }).then((found) => {
    if (found.length === 0) throw new Refused("no_such_name");
    if (!found.every((a) => isPublicAddress(a.address))) throw new Refused("not_public");
    return found;
  }).then(
    (found) => { if (options.all) callback(null, found); else callback(null, found[0]!.address, found[0]!.family); },
    // Only an answer that there is no such name says so: with no answer, it may be this server that has lost the internet.
    (e: unknown) => callback(e instanceof Refused ? e : new Refused(["ENOTFOUND", "ENODATA"].includes((e as NodeJS.ErrnoException).code ?? "") ? "no_such_name" : "unreachable"), "", 0),
  );
};

/** One request, never following a redirect by itself. A new connection each time (`agent: false`), so nothing is kept from one read to the next. */
function ask(url: URL, signal: AbortSignal): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    // Node looks up names only: an IP address here would be connected to unchecked. checkAddress() refuses them first.
    if (isIP(url.hostname.replace(/^\[|\]$/g, "")) !== 0) { reject(new Refused("bad_address")); return; }
    const req = request({ protocol: "https:", hostname: url.hostname, port: 443, path: `${url.pathname}${url.search}`, method: "GET",
      headers: HEADERS, agent: false, lookup: publicOnly, signal });
    req.once("response", resolve);
    // "101 Switching Protocols" is no answer to this request, and Node hands its connection over without a word.
    req.once("upgrade", (_res, socket) => { socket.destroy(); reject(new Refused("bad_status")); });
    req.on("error", reject);
    req.once("close", () => reject(new Refused("unreachable")));
    req.end();
  });
}

/** The body as it unpacks: servers may pack it though the request doesn't ask for that. One packing at most. */
function unpacked(res: IncomingMessage): Readable {
  const how = (res.headers["content-encoding"] ?? "").trim().toLowerCase();
  if (how === "" || how === "identity") return res;
  const by = how === "gzip" || how === "x-gzip" ? createGunzip() : how === "deflate" ? createInflate() : how === "br" ? createBrotliDecompress() : null;
  if (!by) throw new Refused("bad_encoding");
  let arrived = 0;
  res.on("data", (chunk: Buffer) => { arrived += chunk.length; if (arrived > MAX_BYTES) by.destroy(new Refused("too_big")); });
  res.once("error", (e) => by.destroy(e));
  return res.pipe(by);
}

async function readBody(res: IncomingMessage): Promise<string> {
  if (Number(res.headers["content-length"]) > MAX_BYTES) throw new Refused("too_big");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of unpacked(res) as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new Refused("too_big");
    chunks.push(chunk);
  }
  return new TextDecoder("utf-8").decode(Buffer.concat(chunks));
}

export type FetchAnswer = { ok: true; text: string } | { ok: false; code: FetchFailure };

/**
 * Reads the file at an address, or says in a code why not. It never throws, and never says what came back instead. The
 * time is held here too, not only by the connection it ends: the worker waits for this answer before its other jobs.
 */
export async function fetchCalendar(address: string): Promise<FetchAnswer> {
  const signal = AbortSignal.timeout(MAX_MS);
  const over = new Promise<FetchAnswer>((resolve) => { signal.addEventListener("abort", () => resolve({ ok: false, code: "too_slow" }), { once: true }); });
  return Promise.race([readFrom(address, signal), over]);
}

async function readFrom(address: string, signal: AbortSignal): Promise<FetchAnswer> {
  let next = address;
  try {
    for (let followed = 0; ; followed += 1) {
      const checked = checkAddress(next, env.APP_URL);
      if (!checked.ok) return checked;
      const res = await ask(checked.url, signal);
      try {
        const status = res.statusCode ?? 0;
        if (status === 200) return { ok: true, text: await readBody(res) };
        const to = [301, 302, 303, 307, 308].includes(status) ? res.headers.location : undefined;
        if (!to) return { ok: false, code: "bad_status" };
        if (followed === MAX_REDIRECTS) return { ok: false, code: "too_many_redirects" };
        next = URL.canParse(to, checked.url) ? new URL(to, checked.url).href : "";
      } finally {
        // Whatever is left of an answer is never read, and its connection goes with it. A late error has nobody to tell.
        res.on("error", () => {});
        res.destroy();
      }
    }
  } catch (e) {
    if (e instanceof Refused) return { ok: false, code: e.code };
    if (signal.aborted) return { ok: false, code: "too_slow" };
    return { ok: false, code: "unreachable" };
  }
}
