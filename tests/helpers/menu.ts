/**
 * Reading a row's menu (src/app/components/ui/menu.tsx) out of rendered markup, where it is drawn with the page, hidden.
 */

const words = (html: string) => html.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, "").replaceAll("&#x27;", "'").replaceAll("&quot;", '"').replaceAll("&amp;", "&").trim();

/** Every menu entry in the markup, in order, as its words; one that isn't available now is followed by "(not now)". */
export function menuIn(html: string): string[] {
  return [...html.matchAll(/<(a|button)\b([^>]*role="menuitem"[^>]*)>([\s\S]*?)<\/\1>/g)].map((m) => `${words(m[3]!)}${m[2]!.includes('aria-disabled="true"') ? " (not now)" : ""}`);
}

/** The menu of the row whose button names `context`: "Change this file: Handbook". Empty when the row has none. */
export function menuOf(html: string, context: string): string[] {
  const at = html.search(new RegExp(`<span class="visually-hidden">: ${context.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}</span></span><svg class="menu-arrow"`));
  if (at < 0) return [];
  const from = html.indexOf('role="menu"', at), next = html.indexOf('aria-haspopup="menu"', from);
  return menuIn(html.slice(from, next < 0 ? undefined : next));
}
