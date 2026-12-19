/**
 * The review page: the real app over the fake backend, configured from the
 * query string. ?theme=<widget theme>|surface, ?layout=workbench|sheet,
 * ?motion=<preset>, ?view=widget&card=<card>, ?query=<search text>, ?bg=<css>,
 * ?usercss=<css> (a user theme file with that CSS, picked as "user:review").
 * In the launcher: ?add=1 turns on the Pinned card's add mode,
 * ?tab=apps|workspaces|files opens that Workbench tab, and ?preview=1 (with
 * ?query=) opens Quick Look on the highlighted row, in that order.
 * ?builder=1 is the theme builder's launcher frame: the theme is "user:builder"
 * (an empty file until the shell posts one), `window.isTauri` and the window and
 * wallpaper stand-ins are on, the page listens for the shell's messages, and
 * once the app has mounted the select tool (`frameSelect.ts`) is installed.
 */
import { builderTheme, listenForTheme } from "./bridge";
import { installFakeBackend } from "./fakeBackend";

const q = new URLSearchParams(location.search);
// A fresh browser profile has never dismissed the one-time card.
localStorage.setItem("flux.whatsNew.v1", "1");
const usercss = q.get("usercss");
const builder = q.has("builder");
installFakeBackend({
  theme: builder ? "user:builder" : usercss !== null ? "user:review" : (q.get("theme") ?? "noir"),
  userThemes: builder
    ? [builderTheme("")]
    : usercss !== null
      ? [{ id: "user:review", name: "review", hint: "Your theme", base: "slate", css: usercss, format: 1, refused: null }]
      : undefined,
  layout: q.get("layout") === "sheet" ? "sheet" : "workbench",
  motion: q.get("motion") ?? "instant",
  hidden: q.has("hidden"),
  quicklookSpaceAlways: q.has("preview"),
  asTauri: builder,
});
if (builder) listenForTheme();
const bg = q.get("bg");
if (bg) document.documentElement.style.background = bg;

// The rail buttons' labels (RAIL in views/Overlay.tsx).
const TAB_LABELS: Record<string, string> = {
  apps: "All apps",
  workspaces: "Workspaces",
  files: "Files",
};

/** Resolves with what `find` returns once it returns something, or null after
 *  15 s: parts of the app mount late, so wait for them rather than guess a delay. */
function waitFor<T>(find: () => T | null | undefined): Promise<T | null> {
  const started = Date.now();
  return new Promise((resolve) => {
    const timer = setInterval(() => {
      const found = find();
      if (found) {
        clearInterval(timer);
        resolve(found);
      } else if (Date.now() - started > 15000) {
        clearInterval(timer);
        resolve(null);
      }
    }, 200);
  });
}

async function afterMount(params: URLSearchParams) {
  const input = await waitFor(() => document.querySelector<HTMLInputElement>('input[role="combobox"]'));
  if (!input) return;
  if (params.has("add")) {
    const add = await waitFor(() =>
      [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "+ Add"),
    );
    add?.click();
  }
  const tab = TAB_LABELS[params.get("tab") ?? ""];
  if (tab) document.querySelector<HTMLButtonElement>(`button[aria-label="${tab}"]`)?.click();
  const query = params.get("query");
  if (!query) return;
  input.focus();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, query);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  if (!params.has("preview")) return;
  await waitFor(() => document.querySelector('[role="option"]'));
  input.dispatchEvent(new KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true }));
}

void (async () => {
  // Imported only now, so the fake is in place before the app reads it.
  await import("../main");
  await afterMount(q);
  // Only after afterMount: Select mode swallows clicks, and afterMount clicks a
  // tab and "+ Add" itself. Imported here, so the plain review page never loads it.
  if (builder) (await import("./frameSelect")).installFrameSelect("launcher");
})();
