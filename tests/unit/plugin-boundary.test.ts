import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

// The plugin boundary (docs/superpowers/specs/2026-11-28-accounting-plugin-design.md, section 3, "How the core finds
// plugins"): the core imports nothing under src/plugins/ but index.ts and types.ts. Slice P7 moved QuickBooks' code there
// and emptied the list of crossings this test began with: what the core needs from a plugin is a slot it fills.

const ROOT = path.resolve(__dirname, "../..");
const SRC_DIRS = ["src/lib", "src/app"];

/** The plugins' code. */
const PLUGIN_CODE = ["src/plugins/"];
/** The two files under src/plugins/ the core may import. */
const CORE_MAY_IMPORT = ["src/plugins/index.ts", "src/plugins/types.ts"];

/**
 * The plugin's own pages, route handlers and their parts under src/app (Next.js needs routes there): thin files the
 * plugin's code is reached from, so they may import it. They are its manifest's pages (src/plugins/quickbooks/plugin.ts).
 */
const PLUGIN_ROUTES = [
  "src/app/staff/(app)/settings/quickbooks/",
  "src/app/staff/(app)/balances/",
  "src/app/staff/(app)/bills/",
  "src/app/staff/(app)/reconciliation/",
  "src/app/staff/(app)/links/",
  "src/app/staff/(app)/money/",
  "src/app/staff/(app)/roster/[id]/buyouts/",
  "src/app/(parent)/payments/",
  "src/app/(parent)/volunteer/pay-instead/",
  "src/app/api/quickbooks/",
  // Square's (the store spec's slice P1): its settings page and its connect's callback.
  "src/app/staff/(app)/settings/square/",
  "src/app/api/square/",
  // Documenso's (the signing spec, section 5): its settings pages and its webhook.
  "src/app/staff/(app)/settings/forms/",
  "src/app/api/documenso/",
  // Outside calendars' (its spec, section 4): its settings pages and their presses.
  "src/app/staff/(app)/settings/outside-calendars/",
  // The Stripe store's (the store spec's slice P2): its stock page and presses.
  "src/app/staff/(app)/store/stripe/",
];

const under = (file: string, roots: readonly string[]) => roots.some((r) => (r.endsWith("/") ? file.startsWith(r) : file === r));

function filesIn(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(path.join(ROOT, dir))) {
    const rel = `${dir}/${name}`;
    if (statSync(path.join(ROOT, rel)).isDirectory()) out.push(...filesIn(rel));
    else if (/\.(ts|tsx)$/.test(name)) out.push(rel);
  }
  return out;
}

const code = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");

/** Every module a file names: `import ... from`, `export ... from`, a bare `import "m"`, and `import("m")`. */
function modulesOf(source: string): string[] {
  const src = code(source);
  return [
    ...[...src.matchAll(/\b(?:import|export)\s[^;"'`]*?\bfrom\s*["'`]([^"'`]+)["'`]/g)].map((m) => m[1]!),
    ...[...src.matchAll(/\bimport\s*["'`]([^"'`]+)["'`]/g)].map((m) => m[1]!),
    ...[...src.matchAll(/\bimport\s*\(\s*["'`]([^"'`]+)["'`]\s*\)/g)].map((m) => m[1]!),
  ];
}

const known = new Set([...SRC_DIRS.flatMap(filesIn), ...filesIn("src/plugins")]);

/** The source file a module names, or null for a package. */
function fileOf(module: string, importer: string): string | null {
  const base = module.startsWith("@/") ? `src/${module.slice(2)}` : module.startsWith(".") ? path.posix.join(path.posix.dirname(importer), module) : null;
  if (base === null) return null;
  const plain = path.posix.normalize(base);
  for (const f of [plain, `${plain}.ts`, `${plain}.tsx`, `${plain}/index.ts`, `${plain}/index.tsx`]) if (known.has(f)) return f;
  return plain;
}

/** Every module a core file reaches under src/plugins/, by file (the plugin's own pages and routes left out). */
function reachedFrom(files: readonly string[], allowed: readonly string[] = CORE_MAY_IMPORT): Record<string, string[]> {
  const found: Record<string, string[]> = {};
  for (const file of files) {
    if (under(file, PLUGIN_CODE) || under(file, PLUGIN_ROUTES)) continue;
    const reached = new Set<string>();
    for (const m of modulesOf(readFileSync(path.join(ROOT, file), "utf8"))) {
      const target = fileOf(m, file);
      if (target !== null && under(target, PLUGIN_CODE) && !allowed.includes(target)) reached.add(target);
    }
    if (reached.size) found[file] = [...reached].sort();
  }
  return found;
}

describe("the plugin boundary", () => {
  const core = SRC_DIRS.flatMap(filesIn);

  it("finds the files it scans, and reads their imports", () => {
    expect(known.has("src/plugins/index.ts")).toBe(true);
    expect(known.has("src/plugins/quickbooks/writes/writes.ts")).toBe(true);
    // The scan does see imports: a core page that reads the plugins through index.ts is found reaching it when index.ts isn't allowed.
    expect(reachedFrom(["src/app/staff/(app)/roster/page.tsx"], [])["src/app/staff/(app)/roster/page.tsx"]).toEqual(["src/plugins/index.ts"]);
  });

  it("has the core reach under src/plugins/ only through index.ts and types.ts", () => {
    const into = Object.entries(reachedFrom(core)).flatMap(([file, targets]) => targets.map((t) => `${file} imports ${t}`));
    expect(into, "The core imports a plugin's own files. Read the plugin through src/plugins/index.ts (pluginOn(), accountingOn(), recordLinks(), "
      + "recordSends()) and its types through src/plugins/types.ts; what the core needs from a plugin is a slot it fills.").toEqual([]);
  });
});
