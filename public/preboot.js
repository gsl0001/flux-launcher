// PA-32's pre-hydration keystroke buffer.
//
// A file rather than an inline script, and a *classic* script rather than a
// module, for two reasons that are both load-bearing:
//
//   - PA-53's CSP is `script-src 'self'` with no inline concession. Tauri's
//     nonce injection only reaches `script[src^='http']` (see
//     `tauri_utils::html::inject_nonce_token`), so an inline script here would
//     be blocked outright — silently, at runtime, and only in the real build.
//   - A classic script blocks parsing and runs where it sits, which is before
//     the deferred module that boots React. That gap is the whole point: it is
//     where the dropped keystrokes go.
//
// `src/lib/preboot.ts` drains this into the real search field on mount and
// removes the element. Both sides agree on the id and on `window.__fluxPreboot`.
(function () {
  // AX-6's forced-colours attribute, before the first paint.
  //
  // `App` writes it from the config, which does not arrive until `get_config`
  // resolves — so a user who asked for system colours saw one frame of glass
  // every time the overlay opened. The last value is kept in `localStorage`
  // (`applyHighContrast` writes it; the key is repeated here because a classic
  // script cannot import) and applied synchronously here. The config is still
  // the authority: whatever it says overwrites this a moment later.
  try {
    if (window.localStorage.getItem("flux.high-contrast") === "always") {
      document.documentElement.setAttribute("data-high-contrast", "always");
    }
  } catch (e) {
    // No storage in this window; the attribute arrives with the config.
  }

  var buffer = { value: "", drained: false };
  window.__fluxPreboot = buffer;

  var el = document.getElementById("flux-preboot");
  if (!el) return;

  // `input` rather than `keydown`: it already accounts for the dead keys, IME
  // composition and pastes that a raw key event would either miss or
  // double-count.
  el.addEventListener("input", function () {
    buffer.value = el.value;
  });

  try {
    el.focus({ preventScroll: true });
  } catch (e) {
    el.focus();
  }

  // If React never mounts — a bundle that failed to load, a crash during
  // hydration — nothing ever calls `drain()`, and this off-screen input keeps
  // the keyboard focus for the life of the window. Every keystroke would then
  // land in an invisible field the user cannot see and cannot escape, which
  // reads as "the launcher is frozen". Five seconds is an order of magnitude
  // past a healthy mount, so reaching it means the app is not coming.
  setTimeout(function () {
    if (buffer.drained) return;
    if (el.isConnected) el.remove();
  }, 5000);
})();
