import { NextResponse } from "next/server";
import { env } from "@/env";
import { getStaffIdentity, hasStaffSession } from "@/lib/auth/identity";
import { effectivePermissions, can } from "@/lib/permissions/effective";
import type { Permission } from "@/lib/permissions/registry";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { listReader, type DownloadList, type ListReader } from "@/lib/families/download";
import { clubToday } from "@/lib/settings/club";
import { clientIpFrom } from "@/lib/request";

// What the three Download this list routes share (issue #341): the roster's, a group's and a requirement's. A route
// handler has no page guard, so each calls staffForList() first, with its page's own permission, and audits the
// download itself before listFile() makes the answer.

export type ListStaff = { actor: Actor & { door: "staff" }; ip: string | null; may: ListReader; /** The page's own search, `?q=`, as the page reads it. */ find: string };

/** The staff member asking, or the answer for anyone else: a redirect with no rows, as the Store orders download gives. */
export async function staffForList(req: Request, permission: Permission): Promise<ListStaff | Response> {
  const to = (p: string) => NextResponse.redirect(new URL(p, env.APP_URL), { headers: { "cache-control": "no-store" } });
  const who = await getStaffIdentity();
  if (!who) return to((await hasStaffSession()) ? "/refused" : "/staff/sign-in");
  const actor = { door: "staff" as const, id: who.staffUserId, label: who.email }, ip = clientIpFrom(req.headers);
  const effective = await effectivePermissions(who.staffUserId);
  if (!can(effective, permission)) {
    await writeAudit({ actor, action: "access.refused", permission, ip });
    return to("/refused");
  }
  return { actor, ip, may: listReader(effective), find: (new URL(req.url).searchParams.get("q") ?? "").trim().slice(0, 100) };
}

/**
 * What a download's audit row says of the file: how many lines, whether a search narrowed it, and whether it held
 * guardians and phones. Never a name: what was typed in the search may be one, so it is left out.
 */
export const listAudit = (list: DownloadList, s: ListStaff) => ({ lines: list.lines.length, searched: s.find !== "", guardians: s.may.guardians, phones: s.may.phones });

/** Nothing by that id. */
export const noSuchList = () => new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });

/** The file: never cached, its name fixed words and the club's date. The mark at the start tells a spreadsheet it is UTF-8. */
export async function listFile(name: "roster" | "group" | "requirement-progress", list: DownloadList): Promise<Response> {
  return new Response(`\uFEFF${list.header}${list.lines.join("")}`, { status: 200, headers: {
    "content-type": "text/csv; charset=utf-8",
    "content-disposition": `attachment; filename="${name}-${await clubToday()}.csv"`,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  } });
}
