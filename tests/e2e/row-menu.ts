import type { Locator } from "@playwright/test";

/** A row's one button with a menu (src/app/components/row-menu.tsx). A row has one. */
export const menuButton = (row: Locator) => row.locator('.row-menu button[aria-haspopup="menu"]');
/** One of its entries by its words, whether the menu is open or shut. */
export const menuEntry = (row: Locator, words: string) => row.locator('.row-menu [role="menuitem"]').filter({ hasText: new RegExp(`^${words.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`) });
/** Opens the row's menu and presses an entry. */
export async function pick(row: Locator, words: string) {
  await menuButton(row).click();
  await menuEntry(row, words).click();
}
