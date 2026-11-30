import type { BrowserContext } from "@playwright/test";

/**
 * Keeps a spec's browser on the run's own portal, wherever a click lands: the footer's link goes to another site.
 *
 * `ONLY_THIS_PORTAL` (the spec's own `test.use`) stops service workers, whose requests could pass a route by, and gives
 * the browser no address for any host name but this machine's own, which also stops an answer's redirect to one: a
 * route never sees where an answer redirects to. `watchOutside` covers every page of the context, new tabs too: it
 * stops each request, and each WebSocket a page opens, to another host or port, and keeps it in the list it returns. A
 * redirect to another port of this machine is kept but not stopped. The spec closes its pages, then expects that list
 * to be empty after each test, so a click that was stopped still fails it.
 *
 * It doesn't keep what is no request of a page: a worker's WebSocket, or a connection made ahead, WebRTC or
 * WebTransport. Those to another host name find no address, but it can't show that all of them are stopped.
 *
 * It is only the browser's: what the server sends is ./no-quickbooks-tokens.ts's to stop.
 */
export const ONLY_THIS_PORTAL = {
  serviceWorkers: "block" as const,
  launchOptions: { args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1"] },
};

export async function watchOutside(context: BrowserContext, baseURL: string): Promise<string[]> {
  const portal = new URL(baseURL).host, outside: string[] = [];
  const away = (u: URL) => /^(https?|wss?):$/.test(u.protocol) && u.host !== portal;
  context.on("request", (r) => { if (away(new URL(r.url()))) outside.push(`${r.method()} ${r.url()}`); });
  await context.route(away, (route) => route.abort());
  await context.routeWebSocket(away, (ws) => { outside.push(`WebSocket ${ws.url()}`); return ws.close(); });
  return outside;
}
