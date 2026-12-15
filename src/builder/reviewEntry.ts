/**
 * The review page: the real app over the fake backend, configured from the
 * query string. ?theme=<widget theme>|surface, ?layout=workbench|sheet,
 * ?motion=<preset>, ?view=widget&card=<card>, ?query=<search text>, ?bg=<css>.
 */
import { installFakeBackend } from "./fakeBackend";

const q = new URLSearchParams(location.search);
// A fresh browser profile has never dismissed the one-time card.
localStorage.setItem("flux.whatsNew.v1", "1");
installFakeBackend({
  theme: q.get("theme") ?? "noir",
  layout: q.get("layout") === "sheet" ? "sheet" : "workbench",
  motion: q.get("motion") ?? "instant",
  hidden: q.has("hidden"),
});
const bg = q.get("bg");
if (bg) document.documentElement.style.background = bg;

void (async () => {
  // Imported only now, so the fake is in place before the app reads it.
  await import("../main");
  const query = q.get("query");
  if (!query) return;
  // The search field may mount late, so wait for it rather than guess a delay.
  const started = Date.now();
  const timer = setInterval(() => {
    const input = document.querySelector<HTMLInputElement>('input[role="combobox"]');
    if (!input) {
      if (Date.now() - started > 15000) clearInterval(timer);
      return;
    }
    clearInterval(timer);
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, query);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }, 200);
})();
