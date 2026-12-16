/**
 * Marks a layout grid's regions against the template a theme gave it.
 *
 * A grid item whose `grid-area` names an area the template doesn't define is
 * put in an implicit cell, and every such item lands in the same one. So a
 * theme that leaves a region out of its template (or a region Flux adds after
 * the theme was written) would sit on top of another. Instead the grid gets
 * `data-templated` when it has a template, and each region missing from it gets
 * `data-unplaced`. The guard layer then gives those regions a full-width row
 * each, and widget-parts.css binds region names to areas only on a templated
 * grid. Spec: "Unplaced regions".
 */
export function markRegions(grid: HTMLElement): void {
  const areas = getComputedStyle(grid).gridTemplateAreas;
  const regions = [...grid.children].filter(
    (c): c is HTMLElement => c instanceof HTMLElement && c.dataset.region !== undefined,
  );
  const templated = !!areas && areas !== "none";
  const names = templated
    ? new Set(areas.replace(/"/g, " ").split(/\s+/).filter((n) => n && !/^\.+$/.test(n)))
    : null;
  flag(grid, "templated", templated);
  for (const r of regions) flag(r, "unplaced", names !== null && !names.has(r.dataset.region!));
}

/** Writes only a change: the observer that calls markRegions fires on every
 *  re-render, and an unchanged attribute rewritten is still a DOM mutation. */
function flag(el: HTMLElement, name: "templated" | "unplaced", on: boolean) {
  if (on && el.dataset[name] !== "") el.dataset[name] = "";
  else if (!on && el.dataset[name] !== undefined) delete el.dataset[name];
}

/** A widget window's layout grid: the clock's face, any other card's root. */
export function widgetGrid(root: ParentNode): HTMLElement | null {
  return (
    root.querySelector<HTMLElement>('[data-card="clock"] [data-part~="face"]') ??
    root.querySelector<HTMLElement>('[data-part~="card"]')
  );
}

/** The launcher's layout grid, in either layout. */
export function launcherGrid(root: ParentNode): HTMLElement | null {
  return root.querySelector<HTMLElement>("[data-layout]");
}
