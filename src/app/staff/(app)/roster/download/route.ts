import { writeAudit } from "@/lib/audit/log";
import { rosterList } from "@/lib/families/download";
import { listAudit, listFile, staffForList } from "../../list-download";

export const dynamic = "force-dynamic";

/**
 * Download this list on the roster (issue #341): a line for each active student, with their family and its guardians,
 * and for each active family with no students. The staff session and Roster.Read are checked first; the download is
 * audited before a line is sent.
 */
export async function GET(req: Request): Promise<Response> {
  const s = await staffForList(req, "Roster.Read");
  if (s instanceof Response) return s;
  const list = await rosterList(s.find, s.may);
  await writeAudit({ actor: s.actor, action: "roster.list.downloaded", permission: "Roster.Read", targetType: "roster", ip: s.ip, after: listAudit(list, s) });
  return listFile("roster", list);
}
