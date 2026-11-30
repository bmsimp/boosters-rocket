import type { BrowserContext } from "@playwright/test";

/**
 * Keeps a spec's browser on the run's own portal, wherever a click lands: the footer's link goes to another site.
 *
 * `ONLY_THIS_PORTAL` (the spec's own `test.use`) stops service workers, whose requests could pass a route by, and gives
 * the browser no address for any host but this machine, which also stops what a route never sees: where an answer
 * redirects to. `watchOutside` covers every page of the context, new tabs too: it stops each request and WebSocket to
 * another host, and keeps it in the list it returns, a redirect's too. The spec expects that list to be empty after
 * each test, so a click that was stopped still fails it.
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
