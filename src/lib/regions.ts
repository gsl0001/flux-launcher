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
  if (!areas || areas === "none") {
    delete grid.dataset.templated;
    for (const r of regions) delete r.dataset.unplaced;
    return;
  }
  const names = new Set(areas.replace(/"/g, " ").split(/\s+/).filter((n) => n && !/^\.+$/.test(n)));
  grid.dataset.templated = "";
  for (const r of regions) {
    if (names.has(r.dataset.region!)) delete r.dataset.unplaced;
    else r.dataset.unplaced = "";
  }
}

/** A widget window's layout grid: the clock's face, any other card's root. */
export function widgetGrid(root: ParentNode): HTMLElement | null {
  return (
    root.querySelector<HTMLElement>('[data-card="clock"] [data-part~="face"]') ??
    root.querySelector<HTMLElement>('[data-part~="card"]')
  );
}
