// Outside calendars: which address the portal may ask (docs/superpowers/specs/2026-12-21-outside-calendars-design.md,
// section 5, "What it may reach"). Pure: it makes no request and looks nothing up. ./fetch.ts is the only caller that
// connects, and it checks every address again there.
import { BlockList, isIP, isIPv4, isIPv6 } from "node:net";

/** Why an address, a request or a file was refused: a short code for Health and the audit log, never shown to staff as it is. */
export type FetchFailure =
  | "bad_address" | "secret_address" | "own_address" | "no_such_name" | "not_public" | "too_many_redirects"
  | "bad_status" | "bad_encoding" | "too_big" | "too_slow" | "unreachable";

export const ADDRESS_MAX = 2000;

/** IPv4 that is not the public internet: IANA's special-purpose registry, multicast and reserved, and one cloud's own. */
const NOT_PUBLIC_V4 = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
  // Azure's own service for its virtual machines: in a public range, answered only from inside.
  ["168.63.129.16", 32],
] as const) NOT_PUBLIC_V4.addSubnet(net, bits, "ipv4");

/** The one IPv6 range handed out to the public internet. Loopback, private, link-local, multicast, mapped and NAT64 addresses are all outside it. */
const GLOBAL_V6 = new BlockList();
GLOBAL_V6.addSubnet("2000::", 3, "ipv6");
/** Inside that range and still not public: protocol assignments (Teredo among them), documentation, and 6to4, which wraps an IPv4 address. */
const NOT_PUBLIC_V6 = new BlockList();
for (const [net, bits] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const) NOT_PUBLIC_V6.addSubnet(net, bits, "ipv6");

/** Whether an IP address is on the public internet. Anything that isn't a plain IP address is not. */
export function isPublicAddress(ip: string): boolean {
  if (isIPv4(ip)) return !NOT_PUBLIC_V4.check(ip, "ipv4");
  if (isIPv6(ip) && !ip.includes("%")) return GLOBAL_V6.check(ip, "ipv6") && !NOT_PUBLIC_V6.check(ip, "ipv6");
  return false;
}

const bareHost = (host: string) => host.toLowerCase().replace(/\.$/, "");

/**
 * A whole name: labels that aren't empty, two at least, the last with a letter in it. "127.0.0.1..", which the URL parser
 * takes for a name, has an empty one: with a dot taken off and parsed again it would be the plain IP address, which is
 * never looked up, so never checked.
 */
const WHOLE_NAME = /^(?:[a-z0-9_-]{1,63}\.)+(?=[a-z0-9-]*[a-z])[a-z0-9-]{2,63}$/;

/** Google's private address of a calendar: whoever holds it reads the whole calendar, so it is refused (section 8). */
const isGoogleSecret = (url: URL) => /(^|\.)google\.com$/.test(bareHost(url.hostname)) && /\/private-/i.test(decodedPath(url));
function decodedPath(url: URL): string {
  try { return decodeURIComponent(url.pathname); } catch { return url.pathname; }
}

/**
 * The file behind a Google calendar's web page, which is what people often have: `embed?src=` holds the calendar's id,
 * plain or, in the code Google gives for a website, in base64. The first one, when the page shows several. Anything else
 * is handed back as it was typed. What comes out is checked by checkAddress() like any other address.
 */
export function googleFile(typed: string): string {
  let url: URL;
  try { url = new URL(typed.trim()); } catch { return typed; }
  if (url.protocol !== "https:" || !/^(calendar|www)\.google\.com$/.test(bareHost(url.hostname)) || !/^\/calendar\/(u\/\d+\/)?(b\/\d+\/)?embed\/?$/.test(url.pathname)) return typed;
  const src = url.searchParams.get("src")?.trim() ?? "";
  const decoded = src.includes("@") ? src : Buffer.from(src, "base64").toString("utf8");
  return /^[^\s@/\\]+@[a-z0-9.-]+$/i.test(decoded) ? `https://calendar.google.com/calendar/ical/${encodeURIComponent(decoded)}/public/basic.ics` : typed;
}

/**
 * One address, typed by an Admin or named by a redirect, checked before anything is looked up: https on its own port (webcal
 * is read as https), by name and never by number, with no user name or password, and never the portal itself (`own`,
 * APP_URL).
 */
export function checkAddress(typed: string, own: string): { ok: true; url: URL } | { ok: false; code: FetchFailure } {
  const text = typed.trim().replace(/^webcal:/i, "https:");
  if (text.length > ADDRESS_MAX || !/^https:\/\//i.test(text)) return { ok: false, code: "bad_address" };
  let url: URL;
  try { url = new URL(text); } catch { return { ok: false, code: "bad_address" }; }
  // The URL parser has already turned 0x7f.1, 2130706433 and the like into the plain IP address they stand for.
  const host = bareHost(url.hostname);
  if (url.protocol !== "https:" || url.port !== "" || url.username !== "" || url.password !== "") return { ok: false, code: "bad_address" };
  if (isIP(host) !== 0 || !WHOLE_NAME.test(host)) return { ok: false, code: "bad_address" };
  if (host === bareHost(new URL(own).hostname)) return { ok: false, code: "own_address" };
  if (isGoogleSecret(url)) return { ok: false, code: "secret_address" };
  url.hash = "";
  url.hostname = host;
  // What is handed on is what was checked, whatever the parser made of it the second time.
  if (url.hostname !== host) return { ok: false, code: "bad_address" };
  return { ok: true, url };
}
