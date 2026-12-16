// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { launcherGrid, markRegions } from "./regions";

function grid(areas: string, regions: string[]) {
  const el = document.createElement("div");
  for (const name of regions) {
    const child = document.createElement("div");
    child.dataset.region = name;
    el.append(child);
  }
  el.append(document.createElement("span")); // not a region: ignored
  document.body.append(el);
  vi.spyOn(window, "getComputedStyle").mockImplementation(
    (target) => ({ gridTemplateAreas: target === el ? areas : "none" }) as CSSStyleDeclaration,
  );
  return el;
}

const unplaced = (el: HTMLElement) =>
  [...el.querySelectorAll<HTMLElement>("[data-unplaced]")].map((r) => r.dataset.region);

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("markRegions", () => {
  it("marks nothing on a grid with no template", () => {
    const el = grid("none", ["heading", "apps"]);
    markRegions(el);
    expect(el.hasAttribute("data-templated")).toBe(false);
    expect(unplaced(el)).toEqual([]);
  });

  it("marks the regions a template leaves out", () => {
    const el = grid('"apps apps" "heading ."', ["heading", "apps", "folders", "detail"]);
    markRegions(el);
    expect(el.hasAttribute("data-templated")).toBe(true);
    expect(unplaced(el)).toEqual(["folders", "detail"]);
  });

  it("rewrites nothing when the template has not changed", async () => {
    const el = grid('"apps apps" "heading ."', ["heading", "apps", "folders"]);
    markRegions(el);
    const watch = new MutationObserver(() => {});
    watch.observe(el, { attributes: true, subtree: true });
    markRegions(el);
    const records = watch.takeRecords();
    watch.disconnect();
    expect(records).toEqual([]);
  });

  it("clears its marks when the template goes away", () => {
    const el = grid('"apps"', ["heading", "apps"]);
    markRegions(el);
    vi.restoreAllMocks();
    vi.spyOn(window, "getComputedStyle").mockReturnValue({ gridTemplateAreas: "none" } as CSSStyleDeclaration);
    markRegions(el);
    expect(el.hasAttribute("data-templated")).toBe(false);
    expect(unplaced(el)).toEqual([]);
  });
});

it("finds the launcher's layout grid", () => {
  document.body.innerHTML = '<div><div data-layout="sheet"><div data-region="search"></div></div></div>';
  expect(launcherGrid(document.body)?.dataset.layout).toBe("sheet");
  document.body.innerHTML = "<div></div>";
  expect(launcherGrid(document.body)).toBeNull();
});
