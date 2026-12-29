import { Fragment, type ReactNode } from "react";
import { HeaderCheck, RowCheck } from "./ui/bulk-select";
import { CurrentRow } from "./ui/current-row";

/**
 * The table primitive (docs/agents/ui.md): a real table at laptop widths, with a caption and header cells that have a
 * scope, and on a phone each row stacked as a small ruled block, every cell under the label of its column. The
 * stacking is CSS only, and CSS that changes how a table displays can take its table semantics away in some browsers,
 * so every element carries its role (table, rowgroup, row, columnheader, rowheader, cell) and a screen reader still
 * reads a table. The label in each cell is a copy of its column's header for sighted readers on a phone: hidden from
 * assistive technology, which has the header already. No sorting control: a column the rows are listed in the order
 * of says so with `sorted`. Cells are React nodes, so QuickBooks text stays text.
 */
export type Column<R> = {
  key: string;
  /** The header cell's words, and the label a cell carries when the rows stack on a phone. */
  header: string;
  /** A smaller, quiet line under the header, read out with it (the step a form is in). Not on a phone's stacked labels. */
  headerNote?: string;
  cell: (row: R) => ReactNode;
  /**
   * For a record with several of something, each with its own status (a person's families and their sign-in to each):
   * one cell for each, in place of `cell`. The columns with `lines` run side by side, a line of one level with the same
   * line of the other, and the row's other cells span them all. On a phone each line's cells stay together.
   */
  lines?: (row: R) => ReactNode[];
  /** Numbers and amounts: right-aligned, in tabular figures. */
  numeric?: boolean;
  /** The cell that names the row: a header cell with scope="row", drawn first and bold when rows stack. */
  rowHeader?: boolean;
  /** A column of buttons, whose header is for screen readers only and whose cells carry no label on a phone. */
  quiet?: boolean;
  /** The rows are listed in this column's order (no control is drawn: the page decides the order). */
  sorted?: "ascending" | "descending";
};

/** A heading row and the rows under it, such as a family and its students. */
export type RowGroup<R> = { key: string; heading: ReactNode; rows: R[] };

type Props<R> = {
  caption: ReactNode;
  /** The caption is still read out, but not drawn: the box's own heading already says it. */
  captionHidden?: boolean;
  columns: Column<R>[];
  rowKey: (row: R) => string;
  className?: string;
  /**
   * Bulk select (inside BulkSelect, src/app/components/ui/bulk-select.tsx): a tick box first in every row, labelled
   * "Select" and these words (the row's name), and one in the header. The row's id is its rowKey. `when`: only the rows
   * a bulk action can take get a box (the rest an empty cell); BulkSelect's `pageIds` are then those rows alone.
   * `word`: the column's own header ("Add") in place of the box that ticks every row, and the start of each box's
   * label, for tables that share one BulkSelect, where that box would tick another table's rows unseen.
   */
  select?: { label: (row: R) => string; when?: (row: R) => boolean; word?: string };
  /**
   * A row's expansion (the owner's one exception to "no fold-outs", 2026-11-27: two records compared side by side): a
   * second row under each, its one cell the table's full width, holding what a button in the row shows and hides
   * (`aria-expanded`, `aria-controls`). The row is drawn only while what it holds isn't `hidden`.
   */
  expand?: (row: R) => ReactNode;
  /**
   * The row a Drawer is open about: while the address's `param` (one of `params`) is the row's `value`, the row carries
   * `aria-current="true"` and is drawn as a ticked row is (Accounting links' Review and Pick drawers, docked or modal).
   */
  current?: { params: readonly string[]; value: (row: R) => string };
} & ({ rows: R[]; groups?: never } | { groups: RowGroup<R>[]; rows?: never });

function Row<R>({ row, columns, check, current }: { row: R; columns: Column<R>[]; check?: ReactNode; current?: Props<R>["current"] }) {
  const several = columns.map((c) => c.lines?.(row)), height = Math.max(1, ...several.map((l) => l?.length ?? 1));
  const span = height > 1 ? height : undefined;
  const line = (n: number) => (
    <>
      {check && n === 0 && <td role="cell" className="t-check" rowSpan={span}>{check}</td>}
      {columns.map((c, at) => {
        const own = several[at];
        if (!own && n > 0) return null;
        const drawn = own ? own[n] : c.cell(row), rowSpan = own ? undefined : span;
        const className = [c.numeric ? "t-num" : "", c.quiet ? "t-quiet" : ""].filter(Boolean).join(" ") || undefined;
        const label = c.rowHeader || c.quiet ? null : <span className="t-label" aria-hidden="true">{c.header}{c.headerNote && <> · {c.headerNote}</>}</span>;
        return c.rowHeader
          ? <th key={c.key} role="rowheader" scope="row" className={className} rowSpan={rowSpan}>{drawn}</th>
          : <td key={c.key} role="cell" className={className} rowSpan={rowSpan}>{label}<div className="t-value">{drawn}</div></td>;
      })}
    </>
  );
  const first = current ? <CurrentRow params={current.params} value={current.value(row)}>{line(0)}</CurrentRow> : <tr role="row" className={span ? "t-several" : undefined}>{line(0)}</tr>;
  if (!span) return first;
  return <>{first}{Array.from({ length: height - 1 }, (_, i) => <tr role="row" className="t-several t-line-on" key={i}>{line(i + 1)}</tr>)}</>;
}

export function DataTable<R>({ caption, captionHidden = false, columns, rowKey, className, rows, groups, select, expand, current }: Props<R>) {
  const check = (r: R) => (!select ? undefined : select.when && !select.when(r) ? <span /> : <RowCheck id={rowKey(r)} label={`${select.word ?? "Select"} ${select.label(r)}`} />);
  const span = columns.length + (select ? 1 : 0);
  const one = (r: R) => (expand === undefined ? <Row key={rowKey(r)} row={r} columns={columns} check={check(r)} current={current} />
    : <Fragment key={rowKey(r)}><Row row={r} columns={columns} check={check(r)} current={current} /><tr role="row" className="t-more"><td role="cell" colSpan={span}>{expand(r)}</td></tr></Fragment>);
  return (
    <table role="table" className={["table", className].filter(Boolean).join(" ")}>
      <caption className={captionHidden ? "visually-hidden" : undefined}>{caption}</caption>
      <thead role="rowgroup">
        <tr role="row">{select && (select.word ? <th role="columnheader" scope="col">{select.word}</th> : <th role="columnheader" scope="col" className="t-check"><HeaderCheck /></th>)}{columns.map((c) => (
          <th key={c.key} role="columnheader" scope="col" aria-sort={c.sorted} className={c.numeric ? "t-num" : undefined}>
            {c.quiet ? <span className="visually-hidden">{c.header}</span> : c.header}{c.headerNote && <>{" "}<span className="t-note">{c.headerNote}</span></>}
          </th>))}</tr>
      </thead>
      {groups ? groups.map((g) => (
        <tbody role="rowgroup" key={g.key}>
          <tr role="row" className="t-group"><th role="rowheader" scope="rowgroup" colSpan={span}>{g.heading}</th></tr>
          {g.rows.map(one)}
        </tbody>
      )) : (
        <tbody role="rowgroup">{rows.map(one)}</tbody>
      )}
    </table>
  );
}
