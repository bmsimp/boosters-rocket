import { answerFeed } from "@/lib/calendar/feed";
import { clientIpFrom } from "@/lib/request";

export const dynamic = "force-dynamic";

/** Headers every answer carries: never stored, never indexed, never read as anything but what it says, and no referrer. */
const COMMON = {
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-robots-tag": "noindex",
  "x-content-type-options": "nosniff",
} as const;

/** The one answer for every refusal (unknown, replaced, turned off, blocked, switched off, over a limit): the same status and bytes. */
const NOT_HERE = () => new Response("Not found", { status: 404, headers: { ...COMMON, "content-type": "text/plain; charset=utf-8" } });

/**
 * A family's private calendar link (the calendar spec, section 5): /api/calendar/<token>.ics, fetched by a calendar
 * service with no session. Its guard is its token, looked up by its keyed hash with every condition read again
 * (answerFeed(), src/lib/calendar/feed.ts), limited per link and, for misses, per IP address. Sent with a fixed file
 * name: no family's, student's or staff text goes into a header.
 */
export async function GET(req: Request, { params }: { params: Promise<{ file: string }> }): Promise<Response> {
  const { file } = await params;
  const answer = await answerFeed(file, clientIpFrom(req.headers));
  if (!answer.ok) return NOT_HERE();
  return new Response(answer.body, { status: 200, headers: {
    ...COMMON,
    "content-type": "text/calendar; charset=utf-8",
    "content-disposition": 'inline; filename="calendar.ics"',
  } });
}
