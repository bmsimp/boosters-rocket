/** "/" and "/staff" are section roots, so only an exact match marks them current; others match by prefix. */
const EXACT = new Set(["/", "/staff"]);

/** Whether `href` is the page at `path`, or a section it is in. */
export function isCurrent(path: string, href: string): boolean {
  return path === href || (!EXACT.has(href) && path.startsWith(`${href}/`));
}
