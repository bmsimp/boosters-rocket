import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import nextConfig from "../../next.config";
import { stayForPress } from "@/app/components/page-on-its-way";
import { safely } from "@/app/components/action-error";

/** A press goes ahead of a link's page still loading (issue #199). What Next.js does with it is in tests/e2e/pending-page.spec.ts. */
const HERE = "https://portal.example/staff/here", THERE = "https://portal.example/staff/there";
class FakeElement { constructor(private link: boolean) {} closest() { return this.link ? this : null; } }
const order: string[] = [];
const replaceState = vi.fn(() => { order.push("stayed"); }), addEventListener = vi.fn();
const page = { location: { href: HERE }, history: { replaceState }, addEventListener, event: undefined as unknown };
vi.stubGlobal("window", page);
vi.stubGlobal("Element", FakeElement);
const { onRouterTransitionStart } = await import("@/instrumentation-client");
const onSubmit = addEventListener.mock.calls.find(([type]) => type === "submit")![1] as (e: unknown) => void;
const submit = (busy: boolean) => onSubmit({ submitter: { getAttribute: () => (busy ? "true" : null) } });
/** Next.js starts going to a page while `event` is being handled. */
const goes = (event: unknown) => { page.event = event; onRouterTransitionStart(); page.event = undefined; };
const pressLink = () => goes({ type: "click", target: new FakeElement(true) });
const press = () => safely(async () => { order.push("sent"); return "answer"; }, "failed");
beforeEach(() => { page.location.href = HERE; stayForPress(); order.length = 0; replaceState.mockClear(); });
afterAll(() => { vi.unstubAllGlobals(); });

describe("a press while a link's page is loading", () => {
  it("drops that page first, then is sent, once", async () => {
    pressLink();
    expect(await press()).toBe("answer");
    expect(order).toEqual(["stayed", "sent"]);
    expect(replaceState).toHaveBeenCalledWith(null, "", HERE);
    await press(); // nothing is on its way now: a second press leaves the first one alone
    expect(order).toEqual(["stayed", "sent", "sent"]);
  });
  it("does nothing with no page on its way, or once it has landed", async () => {
    await press();
    pressLink();
    page.location.href = THERE;
    await press();
    expect(order).toEqual(["sent", "sent"]);
  });
  it("leaves a page the portal opens itself, after a press that worked, and Back and Forward", async () => {
    for (const event of [undefined, { type: "popstate", target: page }, { type: "click", target: new FakeElement(false) }]) {
      goes(event);
      submit(false);
      await press();
    }
    expect(order).toEqual(["sent", "sent", "sent"]);
  });
  it("a form sent straight to its action drops the link's page too, but not a second tap on a busy button", () => {
    pressLink();
    submit(true);
    expect(order).toEqual([]);
    submit(false);
    expect(order).toEqual(["stayed"]);
  });
  it("a check the page makes by itself leaves the link alone", async () => {
    pressLink();
    expect(await safely(async () => "checked", "failed", { press: false })).toBe("checked");
    expect(replaceState).not.toHaveBeenCalled();
  });
});

it("every page waits for its title, whatever the browser (issue #197)", () => {
  const all = nextConfig.htmlLimitedBots!;
  for (const ua of ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0 Safari/537.36", "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) Safari/604.1"]) expect(all.test(ua)).toBe(true);
});
