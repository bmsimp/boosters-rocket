import type { Locator, Page } from "@playwright/test";

/** The parent's bar as a person meets it: the tab bar at the foot of a phone, the club bar's links from 840px, and More with the rest (issue #511). */
export const isPhone = (page: Page) => (page.viewportSize()?.width ?? 0) < 840;
export const mainNav = (page: Page): Locator => page.locator(isPhone(page) ? "nav.tabs" : "nav.top-nav");

/** More itself: the last tab on a phone, a menu's button in the top nav. Its name goes on with what it counts. */
export const moreControl = (page: Page): Locator => mainNav(page).getByRole(isPhone(page) ? "link" : "button", { name: /^More/ });

/** Opens More, a tap each: its page on a phone, its menu from 840px. Returns what holds its entries. */
export async function openMore(page: Page): Promise<Locator> {
  await moreControl(page).click();
  if (!isPhone(page)) return page.getByRole("menu", { name: /^More/ });
  await page.waitForURL(/\/more$/);
  return page.getByRole("main");
}
/** One of More's entries, in what openMore() returned. */
export const moreEntry = (page: Page, more: Locator, label: string): Locator => more.getByRole(isPhone(page) ? "link" : "menuitem", { name: new RegExp(`^${label}`) });

/** Goes to an area that is in More, in two presses. */
export async function goByMore(page: Page, label: string): Promise<void> {
  await moreEntry(page, await openMore(page), label).click();
}
