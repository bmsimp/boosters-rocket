// Group as sizes' suggestion (the store spec, section 9.3): pure, for the staff page's own form.

/** The size names Group as sizes offers: what follows the names' common start ("Youth M" of "T-shirt Youth M"), else the whole name. */
export function sizeNamesOf(names: readonly string[]): { name: string; sizes: string[] } {
  if (names.length === 0) return { name: "", sizes: [] };
  let common = names[0]!;
  for (const n of names) while (!n.startsWith(common)) common = common.slice(0, -1);
  // Only a common start that ends between words, so "Shirt S" and "Shirt Small" don't share "Shirt S".
  const cut = common.length && names.every((n) => n.length === common.length || /[\s\-–,(/]/.test(n[common.length] ?? "") || /[\s\-–,(/]$/.test(common)) ? common : common.replace(/\S*$/, "");
  const head = cut.replace(/[\s\-–,(/]+$/, "").trim();
  const sizes = names.map((n) => n.slice(cut.length).replace(/^[\s\-–,(/]+/, "").replace(/\)$/, "").trim() || n);
  return { name: head || names[0]!, sizes };
}
