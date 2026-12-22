import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:https";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo, LookupFunction } from "node:net";
import { gzipSync, brotliCompressSync, deflateSync } from "node:zlib";
import { localhostCertificate } from "../helpers/tls";

// The one module that asks anything of an outside address (docs/superpowers/specs/2026-12-21-outside-calendars-design.md,
// section 5), against a real TLS server. Two things are replaced from outside: the name lookup, with the answers a test
// gives, and the last step of the connection, which goes to the local server once the module's own `lookup` has allowed
// an address. Whatever it refuses never reaches that step, and the server counts every connection it gets.

const net = vi.hoisted(() => ({
  names: new Map<string, () => { address: string; family: number }[]>(), asked: [] as string[], allowed: [] as string[], port: 0, ca: "",
}));
vi.mock("node:dns/promises", async (original) => ({
  ...(await original<typeof import("node:dns/promises")>()),
  lookup: async (name: string) => { net.asked.push(name); const a = net.names.get(name); if (!a) throw Object.assign(new Error("lookup"), { code: "ENOTFOUND" }); return a(); },
}));
vi.mock("node:https", async (original) => {
  const real = await original<typeof import("node:https")>();
  return { ...real, request: (o: import("node:https").RequestOptions) => {
    const own = o.lookup as LookupFunction;
    const lookup: LookupFunction = (host, opts, cb) => own(host, opts, (e, address, family) => {
      if (e) return cb(e, address, family);
      net.allowed.push(...(typeof address === "string" ? [address] : address.map((a) => a.address)));
      return opts.all ? cb(null, [{ address: "127.0.0.1", family: 4 }]) : cb(null, "127.0.0.1", 4);
    });
    // The test's own port in place of 443, but never a port the module chose otherwise.
    if (o.port !== 443) throw new Error(`port ${String(o.port)}`);
    return real.request({ ...o, port: net.port, defaultPort: net.port, ca: net.ca, lookup });
  } };
});

vi.mock("@/env", () => ({ env: { APP_URL: "https://portal.example.com" } }));

import { fetchCalendar, MAX_BYTES, MAX_MS } from "@/plugins/outside-calendars/fetch";
import { checkAddress, isPublicAddress } from "@/plugins/outside-calendars/address";

const PUBLIC = "93.184.215.14", HOST = "calendar.example.org", OTHER = "other.example.org";
let server: Server, connections = 0, requests: IncomingMessage[] = [];
let answer: (req: IncomingMessage, res: ServerResponse) => void;

beforeAll(async () => {
  const { key, cert } = await localhostCertificate([HOST, OTHER]);
  server = createServer({ key, cert }, (req, res) => { requests.push(req); answer(req, res); });
  server.on("connection", () => { connections += 1; });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  net.port = (server.address() as AddressInfo).port;
  net.ca = cert;
});
afterAll(() => new Promise((r) => { server.closeAllConnections(); server.close(r); }));
beforeEach(() => {
  connections = 0; requests = []; net.asked = []; net.allowed = []; net.names.clear();
  for (const n of [HOST, OTHER]) net.names.set(n, () => [{ address: PUBLIC, family: 4 }]);
  answer = (_req, res) => { res.end("BEGIN:VCALENDAR"); };
});
afterEach(() => { vi.restoreAllMocks(); });

const at = (path = "/school.ics") => fetchCalendar(`https://${HOST}${path}`);
const names = (...found: string[]) => net.names.set(HOST, () => found.map((address) => ({ address, family: address.includes(":") ? 6 : 4 })));

/** Every kind of address that isn't the public internet: IPv4, IPv6, and IPv6 that wraps an IPv4 one. */
const NOT_PUBLIC = [
  "0.0.0.0", "10.0.0.5", "100.64.0.1", "100.100.100.200", "127.0.0.1", "127.8.8.8", "169.254.169.254", "172.16.0.1", "172.31.255.255", "192.0.0.192", "192.0.2.1",
  "192.88.99.1", "192.168.1.1", "198.18.0.1", "198.19.255.255", "198.51.100.7", "203.0.113.9", "224.0.0.1", "239.255.255.255", "240.0.0.1", "255.255.255.255", "168.63.129.16",
  "::", "::1", "fe80::1", "fe80::1%eth0", "fc00::1", "fd00:ec2::254", "fec0::1", "ff02::1", "100::1", "2001:db8::1", "3fff::1", "5f00::1",
  "::ffff:10.0.0.5", "::ffff:93.184.215.14", "::ffff:a9fe:a9fe", "::127.0.0.1", "64:ff9b::a00:5", "64:ff9b:1::a00:5", "2002:a00:5::1", "2001::1", "2001:20::1",
];

describe("what it may reach", () => {
  it.each(NOT_PUBLIC)("refuses a name that leads to %s, with no connection made", async (address) => {
    names(address);
    expect(isPublicAddress(address)).toBe(false);
    expect(await at()).toEqual({ ok: false, code: "not_public" });
    expect(connections).toBe(0);
    expect(net.allowed).toEqual([]);
  });

  it.each([PUBLIC, "8.8.8.8", "172.32.0.1", "100.128.0.1", "2606:4700::1111", "2a00:1450:4001::200e"])("knows %s as public", (address) => { expect(isPublicAddress(address)).toBe(true); });

  it.each([[PUBLIC, "10.0.0.5"], ["10.0.0.5", PUBLIC], [PUBLIC, "2606:4700::1111", "::1"]])("refuses a name with one address that isn't public: %s, %s", async (...found) => {
    names(...found);
    expect(await at()).toEqual({ ok: false, code: "not_public" });
    expect(connections).toBe(0);
  });

  it("connects only to the address it checked: a name that answers differently the second time is asked once", async () => {
    let n = 0;
    net.names.set(HOST, () => [{ address: (n += 1) === 1 ? PUBLIC : "127.0.0.1", family: 4 }]);
    expect(await at()).toEqual({ ok: true, text: "BEGIN:VCALENDAR" });
    expect(net.asked).toEqual([HOST]);
    expect(net.allowed).toEqual([PUBLIC]);
    // A second read asks again, and is refused by what it is told then.
    expect(await at()).toEqual({ ok: false, code: "not_public" });
    expect(connections).toBe(1);
  });

  it.each([
    ["another port", `https://${HOST}:8443/a.ics`], ["a user name", `https://me@${HOST}/a.ics`], ["a password", `https://me:secret@${HOST}/a.ics`],
    ["plain http", `http://${HOST}/a.ics`], ["a file", "file:///etc/passwd"], ["no address", "school calendar"], ["nothing", ""], ["too long", `https://${HOST}/${"a".repeat(2000)}`],
    ["an IP address", `https://${PUBLIC}/a.ics`], ["an IPv6 address", "https://[2606:4700::1111]/a.ics"], ["a mapped address", "https://[::ffff:10.0.0.5]/"],
    ["an IP address in hex", "https://0x7f.1/"], ["an IP address as one number", "https://2130706433/"], ["an IP address in octal", "https://0177.0.0.1/"], ["an IP address with a last dot", "https://127.0.0.1./"],
    ["an IP address with two last dots", "https://127.0.0.1../"], ["one in hex with two", "https://0x7f.1../"], ["one as a number with two", "https://2130706433../"], ["one with its dots escaped", "https://10.0.0.5%2e%2e/"],
    ["one with wide dots", "https://169.254.169.254\u3002\u3002/x"], ["a name with an empty part", `https://${HOST}../`], ["a one-word name with two last dots", "https://db../"],
    ["a name of the server's own network", "https://db/"], ["localhost", "https://localhost/"], ["webcal with a port", `webcal://${HOST}:5432/`],
  ])("refuses %s, with nothing looked up or connected to", async (_what, address) => {
    expect(await fetchCalendar(address)).toEqual({ ok: false, code: "bad_address" });
    expect(net.asked).toEqual([]);
    expect(connections).toBe(0);
  });

  it("refuses the portal's own name, however it is written, and Google's secret address", () => {
    for (const a of ["https://portal.example.com/", "https://portal.example.com./", "https://PORTAL.example.com./x", "webcal://portal.example.com/x"]) expect(checkAddress(a, "https://portal.example.com"), a).toEqual({ ok: false, code: "own_address" });
    for (const a of ["https://calendar.google.com/calendar/ical/x%40group.calendar.google.com/private-0a1b2c/basic.ics", "https://www.google.com/calendar/ical/x/%70rivate-0a/basic.ics"]) {
      expect(checkAddress(a, "https://portal.example.com"), a).toEqual({ ok: false, code: "secret_address" });
    }
    expect(checkAddress("https://calendar.google.com/calendar/ical/x/public/basic.ics", "https://portal.example.com").ok).toBe(true);
  });

  it("reads webcal as https", async () => { expect(await fetchCalendar(`webcal://${HOST}/a.ics`)).toEqual({ ok: true, text: "BEGIN:VCALENDAR" }); });

  it("still checks the certificate against the name", async () => {
    net.names.set("wrong.example.org", () => [{ address: PUBLIC, family: 4 }]);
    expect(await fetchCalendar("https://wrong.example.org/a.ics")).toEqual({ ok: false, code: "unreachable" });
    expect(requests).toEqual([]);
  });

  it("says no such name for one that isn't there, and not when the lookup itself fails", async () => {
    expect(await fetchCalendar("https://nobody.example.org/")).toEqual({ ok: false, code: "no_such_name" });
    net.names.set(HOST, () => { throw Object.assign(new Error("lookup"), { code: "EAI_AGAIN" }); });
    expect(await at()).toEqual({ ok: false, code: "unreachable" });
  });
});

describe("redirects", () => {
  const to = (location: string, status = 302) => { answer = (_req, res) => { res.writeHead(status, { location }).end(); }; };

  it.each([
    ["a private address by name", "https://inside.example.org/", "not_public"], ["an IP address", "https://169.254.169.254/latest/meta-data/", "bad_address"],
    ["plain http", `http://${HOST}/`, "bad_address"], ["another port", `https://${HOST}:5432/`, "bad_address"], ["an IP address with two last dots", "https://127.0.0.1../in", "bad_address"], ["the portal", "https://portal.example.com/", "own_address"], ["nowhere", "https://", "bad_address"],
  ])("refuses one to %s, with no second connection", async (_what, location, code) => {
    net.names.set("inside.example.org", () => [{ address: "10.0.0.5", family: 4 }]);
    to(location);
    expect(await at()).toEqual({ ok: false, code });
    expect(connections).toBe(1);
  });

  it("follows three, checking each name, and refuses a fourth", async () => {
    let left = 3;
    answer = (_req, res) => { if (left-- > 0) res.writeHead(301, { location: `https://${left % 2 ? HOST : OTHER}/next` }).end(); else res.end("ok"); };
    expect(await at()).toEqual({ ok: true, text: "ok" });
    expect(net.asked).toHaveLength(4);
    left = 4; connections = 0;
    expect(await at()).toEqual({ ok: false, code: "too_many_redirects" });
    expect(connections).toBe(4);
  });

  it("refuses a change of protocol at once, and closes its connection", async () => {
    let closed = false;
    answer = (req) => { req.socket.on("close", () => { closed = true; }); req.socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: x\r\nConnection: Upgrade\r\n\r\n"); };
    expect(await at()).toEqual({ ok: false, code: "bad_status" });
    await vi.waitFor(() => expect(closed).toBe(true));
  });

  it("refuses any answer but the file", async () => {
    for (const status of [204, 206, 304, 401, 404, 500]) {
      answer = (_req, res) => { res.writeHead(status).end(); };
      expect(await at(), String(status)).toEqual({ ok: false, code: "bad_status" });
    }
  });
});

describe("how much, how long", () => {
  const big = Buffer.alloc(MAX_BYTES + 1, "a"), most = Buffer.alloc(MAX_BYTES, "a");

  it("reads a file of just the limit, and refuses one a byte over: said beforehand, or found as it arrives", async () => {
    answer = (_req, res) => { res.end(most); };
    expect(await at()).toMatchObject({ ok: true });
    answer = (_req, res) => { res.end(big); };
    expect(await at()).toEqual({ ok: false, code: "too_big" });
    answer = (_req, res) => { res.write(big.subarray(0, 1000)); res.end(big.subarray(1000)); };
    expect(await at()).toEqual({ ok: false, code: "too_big" });
  });

  it.each([["gzip", gzipSync], ["br", brotliCompressSync], ["deflate", deflateSync]] as const)("unpacks %s, and refuses one that unpacks to more than the limit", async (encoding, pack) => {
    answer = (_req, res) => { res.writeHead(200, { "content-encoding": encoding }).end(pack(Buffer.from("BEGIN:VCALENDAR"))); };
    expect(await at()).toEqual({ ok: true, text: "BEGIN:VCALENDAR" });
    const bomb = pack(Buffer.alloc(40 * 1024 * 1024));
    expect(bomb.length).toBeLessThan(MAX_BYTES);
    answer = (_req, res) => { res.writeHead(200, { "content-encoding": encoding }).end(bomb); };
    expect(await at()).toEqual({ ok: false, code: "too_big" });
  });

  it("refuses a packing it doesn't know, and one inside another", async () => {
    for (const encoding of ["zstd", "gzip, gzip"]) {
      answer = (_req, res) => { res.writeHead(200, { "content-encoding": encoding }).end("x"); };
      expect(await at(), encoding).toEqual({ ok: false, code: "bad_encoding" });
    }
  });

  it("refuses a body cut off part way", async () => {
    answer = (_req, res) => { res.writeHead(200, { "content-length": "100" }); res.write("BEGIN"); setTimeout(() => res.destroy(), 20); };
    expect(await at()).toEqual({ ok: false, code: "unreachable" });
  });

  it("ends a slow drip, a server that never answers and a name that never resolves, all within the one time limit", async () => {
    expect(MAX_MS).toBe(15_000);
    // The limit itself, shortened from outside: every one of them is held by the same signal.
    const real = AbortSignal.timeout.bind(AbortSignal), limits: number[] = [];
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => { limits.push(ms); return real(300); });
    let drip: NodeJS.Timeout | undefined;
    answer = (_req, res) => { res.writeHead(200); drip = setInterval(() => res.write("a"), 20); };
    expect(await at()).toEqual({ ok: false, code: "too_slow" });
    clearInterval(drip);
    answer = () => {};
    expect(await at()).toEqual({ ok: false, code: "too_slow" });
    answer = (_req, res) => { setTimeout(() => res.writeHead(302, { location: "/again" }).end(), 120); };
    expect(await at()).toEqual({ ok: false, code: "too_slow" });
    net.names.set(HOST, () => new Promise(() => {}) as never);
    expect(await at()).toEqual({ ok: false, code: "too_slow" });
    expect(limits).toEqual([MAX_MS, MAX_MS, MAX_MS, MAX_MS]);
  });
});

describe("what goes out", () => {
  it("is a plain GET that names nobody, byte for byte, the same after a redirect and with nothing kept from it", async () => {
    let n = 0;
    answer = (_req, res) => { if ((n += 1) === 1) res.writeHead(302, { location: `https://${OTHER}/b.ics?x=1#part`, "set-cookie": "who=you" }).end(); else res.end("ok"); };
    expect(await at("/a.ics?key=1#top")).toEqual({ ok: true, text: "ok" });
    const sent = requests.map((r) => ({ line: `${r.method} ${r.url} HTTP/${r.httpVersion}`, headers: r.rawHeaders }));
    const headers = (host: string) => ["user-agent", "calendar-reader", "accept", "text/calendar", "Host", host, "Connection", "close"];
    expect(sent).toEqual([{ line: "GET /a.ics?key=1 HTTP/1.1", headers: headers(HOST) }, { line: "GET /b.ics?x=1 HTTP/1.1", headers: headers(OTHER) }]);
    expect(connections).toBe(2);
  });
});
