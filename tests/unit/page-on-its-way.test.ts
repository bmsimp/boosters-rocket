import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import nextConfig from "../../next.config";
import { stayForPress } from "@/app/components/page-on-its-way";
import { safely } from "@/app/components/action-error";

/** A press goes ahead of a link's page still loading (issue #199). What Next.js does with it is in tests/e2e/pending-page.spec.ts. */
const HERE = "https://portal.example/staff/here", THERE = "https://portal.example/staff/there";
const replaceState = vi.fn(), addEventListener = vi.fn();
const location = { href: HERE };
vi.stubGlobal("window", { location, history: { replaceState }, addEventListener });
const { onRouterTransitionStart } = await import("@/instrumentation-client");
const onSubmit = addEventListener.mock.calls.find(([type]) => type === "submit")![1] as () => void;
beforeEach(() => { location.href = HERE; replaceState.mockClear(); vi.stubGlobal("window", { location, history: { replaceState } }); stayForPress(); replaceState.mockClear(); });
afterEach(() => { vi.unstubAllGlobals(); });
const press = () => safely(async () => { order.push("sent"); return "answer"; }, "failed");
let order: string[] = [];
beforeEach(() => { order = []; replaceState.mockImplementation(() => { order.push("stayed"); }); });

describe("a press while a link's page is loading", () => {
  it("drops that page first, then is sent, once", async () => {
    onRouterTransitionStart("/staff/there", "push");
    expect(await press()).toBe("answer");
    expect(order).toEqual(["stayed", "sent"]);
    expect(replaceState).toHaveBeenCalledWith(null, "", HERE);
    await press(); // nothing is on its way now: a second press leaves the first one alone
    expect(order).toEqual(["stayed", "sent", "sent"]);
  });
  it("does nothing with no page on its way, once it has landed, or for Back and Forward", async () => {
    await press();
    onRouterTransitionStart("/staff/there", "replace");
    location.href = THERE;
    await press();
    onRouterTransitionStart(HERE, "traverse");
    await press();
    expect(order).toEqual(["sent", "sent", "sent"]);
  });
  it("a form sent straight to its action drops that page too", () => {
    onRouterTransitionStart("/staff/there", "push");
    onSubmit();
    expect(order).toEqual(["stayed"]);
  });
  it("a check the page makes by itself leaves the link alone", async () => {
    onRouterTransitionStart("/staff/there", "push");
    expect(await safely(async () => "checked", "failed", { press: false })).toBe("checked");
    expect(replaceState).not.toHaveBeenCalled();
  });
});

it("every page waits for its title, whatever the browser (issue #197)", () => {
  const all = nextConfig.htmlLimitedBots!;
  for (const ua of ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0 Safari/537.36", "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) Safari/604.1"]) expect(all.test(ua)).toBe(true);
});
