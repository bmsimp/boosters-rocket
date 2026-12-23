import { readDuesAgain } from "@/lib/dues/read-back";
import { storeWhere } from "@/lib/store/where";
import { readOrdersAgain } from "@/lib/store/read-back";
import { duesProvider } from "@/plugins/index";

export const dynamic = "force-dynamic";

/** The largest notice a store service sends, and more than any needs. */
const BODY_MAX = 64 * 1024;

const answer = (status: number, ok: boolean) => new Response(ok ? '{"ok":true}' : '{"ok":false}', { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

/**
 * Where the club's store service sends its notices that orders changed (docs/superpowers/specs/2026-11-29-store-plugin-design.md,
 * section 5), and its dues payments (docs/superpowers/specs/2026-12-21-online-dues-payment-design.md, section 4: a service holds one
 * address for both). One route for every store plugin, by its key; it answers a bare 404 unless that plugin is on and
 * the club's store, or the service its dues are paid on, so nothing tells a caller which exist. What guards it is the plugin's own check of the service's
 * signature on the raw body (`store.webhook`), made before anything else is read. A notice is only a hint: the plugin
 * names what to read again; both readers get the ids, each passes over any that isn't its own, and the core asks the
 * plugin where each stands before it changes a row (readOrdersAgain(), readDuesAgain()), so a forged, repeated or out-of-order notice changes nothing. Nothing of the body is logged,
 * stored or echoed.
 */
export async function POST(req: Request, { params }: { params: Promise<{ key: string }> }): Promise<Response> {
  const { key } = await params;
  const w = await storeWhere();
  const plugin = w.kind === "provider" && w.plugin.key === key ? w.plugin : await duesProvider();
  const hook = plugin?.key === key ? plugin.slots["store.webhook"] : undefined;
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (!hook || !Number.isFinite(declared) || declared > BODY_MAX) return answer(404, false);
  const body = await readCapped(req);
  if (body === null) return answer(404, false);
  let refs: string[] | null;
  try { refs = await hook.verify(body, req.headers); } catch { refs = null; }
  if (refs === null) return answer(404, false);
  // The service is told it was heard whether or not it could be asked just now: the worker reads what is waiting back
  // every 15 minutes, so a notice lost here is only late.
  try { await readOrdersAgain(key, refs); } catch { /* read again by the worker */ }
  try { await readDuesAgain(key, refs); } catch { /* the same */ }
  return answer(200, true);
}

/**
 * The body as text, read a chunk at a time and given up past BODY_MAX, so a notice sent with no length (or a false one)
 * can't make the portal hold more than that. Null when it is too big or can't be read.
 */
async function readCapped(req: Request): Promise<string | null> {
  if (!req.body) return "";
  const reader = req.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > BODY_MAX) { await reader.cancel().catch(() => {}); return null; }
      parts.push(value);
    }
  } catch {
    return null;
  }
  return new TextDecoder().decode(Buffer.concat(parts));
}

/** Only a POST is a notice. */
export async function GET(): Promise<Response> {
  return answer(404, false);
}
