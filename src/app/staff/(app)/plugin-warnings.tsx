import type { HomeWarning } from "@/plugins/types";
import { Notice } from "@/app/components/notice";
import { LinkButton } from "@/app/components/ui";

/**
 * The staff home's warnings from the plugins that are on (the `staff.homeLines` slot, stage 5's slice P3), each drawn as
 * the core draws its own: a warning notice, each problem with its fix, and the way to the plugin's settings. Today only
 * QuickBooks', "QuickBooks needs attention" (spec §5 The staff warning), for Admins.
 */
export function PluginWarnings({ warnings }: { warnings: HomeWarning[] }) {
  return warnings.map((w) => (
    <Notice key={w.key} tone="warning" title={w.title} titleId={`${w.key}-warn-h`}>
      <ul className="notice-list">{w.problems.map((p) => <li key={p.key}>{p.text}{p.fix && <> <LinkButton plain variant="tonal" size="sm" href={p.fix.href}>{p.fix.label}</LinkButton></>}</li>)}</ul>
      <p className="box-foot"><LinkButton plain variant="outlined" href={w.fix.href}>{w.fix.label}</LinkButton></p>
    </Notice>
  ));
}
