# The privacy statement, clause by clause

PR-1 says the statement Flux ships is testable clause by clause, and that a
clause which cannot be tested is removed rather than kept as marketing. This is
the table its acceptance asks for: every sentence of the shipped copy, and the
requirement that makes it true.

The shipped copy is `PRIVACY_STATEMENT` in
`src/components/settings/Privacy.tsx`, rendered verbatim on Settings → Privacy.
`Privacy.clauses.test.ts` asserts that every sentence of it appears in the
first column below, so the page and this table cannot drift apart: a sentence
edited in one and not the other fails the test.

The requirement ids are section 05's (`docs/superpowers/specs/production/05-`
`product-surface-quality-release.md`) unless the row says otherwise.

| Sentence | Requirement | How it is checked |
| --- | --- | --- |
| Flux runs entirely on your computer. | PR-8, PA-52 | `netpolicy.rs` fails the build on an HTTP client crate outside the updater's subtree, on a hardcoded host outside the allow-list, and on an analytics package in the npm tree. |
| There is no account, no sign-in, and no server. | PR-8 | Same gates: there is no endpoint to sign in to. No command in `lib.rs`'s handler takes a credential. |
| Flux does not send your searches, your files, your clipboard, your window titles, or anything about how you use it to anyone — including us. | PR-6, PR-8 | PR-6's fuzz test seeds distinctive path and query strings and asserts none reach a diagnostics export; PR-8's release gate records zero outbound connections over 24 hours of scripted use. |
| There is no telemetry, and there is no setting to turn telemetry on, because none was built. | PA-52 | `no_analytics_package_is_in_the_npm_tree` and `no_http_client_is_in_the_dependency_tree`. There is no config field to find because there is no code behind one. |
| Flux makes three kinds of network request, and you ask for two of them yourself. | PR-8 | `netpolicy::OUTBOUND` is the list, and `the_network_line_lists_every_kind_of_outbound_request` pins it at three. `only_the_updater_is_not_user_initiated` pins which two the user asks for. |
| It checks for updates, and only if you leave update checks on. | PR-9, PA-30 | PR-9: with checks off and the network blocked there is no error strip, no retry storm and no startup delay. The origin is `netpolicy::UPDATER_ORIGIN`, asserted to be on the allow-list. |
| When you press Enter on a “search the web” result, it opens that search in your browser — because you asked it to. | PR-8, ST-4 §4.2 | It is an `open` call, not a socket Flux holds. ST-4's switch turns the row off entirely, and `buildResults` offers it only when every source returned nothing. |
| And once you have turned the weather card on, set a place and pressed Connect, Flux asks Open-Meteo where that place is and what the weather there is; turn the card off, clear the place or disconnect and it stops. | PR-8 (c) | `WeatherCard` returns before its effect when `weather_place` is empty or `weather_connect` is false (`WidgetCards.weather.test.tsx`), `weather_connect` defaults to false, and the card is not in the shipped `widget_cards` default. The two hosts are `netpolicy::OUTBOUND`'s weather row and are on the PA-52 allow-list. |
| What Flux keeps, it keeps in one folder on this machine, and you can look inside it, export it, or delete all of it from this page. | PR-2, PR-3, PR-7 | PR-2's `every_path_on_disk_has_a_row` walks the real data roots and fails on anything `INVENTORY` does not claim. PR-3's wipe removes every row but the config, which is rewritten with defaults. PR-7's export is written to a path the user picked and never uploaded. |
| Flux honours the markers apps use to say “don’t record this”. | CL-4 (section 04) | The excluded-format check runs before any payload is read, and its test copies with each marker set and asserts nothing is stored. |
| Password managers set them on copied passwords, and Flux never stores that content. | CL-4, CL-9 (section 04) | The same check, plus the exclusion list pre-filled with the password managers found on the machine. |

## Themes

Themes were added after the statement was written. The statement says Flux
makes three kinds of network request; a theme file is not a fourth, because it
cannot make one. The clause below is kept outside the table above on purpose:
`Privacy.clauses.test.ts` requires every table row to be a sentence of the
shipped copy, and this one is not yet on the Privacy page.

> Themes cannot reach the network.

It is true for two reasons, each of which has a test.

- The content security policy blocks every route a stylesheet has to a remote
  host. `default-src`, `style-src`, `img-src`, `font-src` and `media-src` name
  only local sources, and `src/lib/csp.test.ts` fails if a remote one is added.
  `e2e/theme-network.spec.ts` loads each way of writing a URL in CSS under that
  policy and asserts that no request is made. The weather card's two hosts are
  in `connect-src`, which CSS cannot use.
- A theme file that tries is refused before it loads. A `url()`, `src()` or
  `image-set()` that is not a `data:image/…` URI, any `@import`, and any URL in
  an `@font-face` make the file refused, and Settings lists it with the reason.
  The Rust validator in `src-tauri/src/themes.rs` and the TypeScript validator
  in `src/lib/themeValidate.ts` agree on the fixtures in
  `src/lib/__fixtures__/theme-import`.

Requirement: the theme builder's validation and guardrails piece (spec
`2026-12-14-theme-builder-design.md`, section 3). It has no id in section 05.

## What this table is not

It is not the residual-risk list. PR-4 requires Flux not to claim a protection
it does not have, and the four things this build explicitly does **not** protect
against are published on the same Settings page, under "What this does not
protect you from": another program running as you can decrypt what DPAPI
encrypted; DPAPI is not disk encryption; an app that sets no marker and is not
on the exclusion list will have its copies stored; and the overlay is not
hidden from screen recording by default.

## History

- **2026-09-04, T13 final review.** Created, with PR-1's acceptance finally
  met. The third row of the statement said Flux made "exactly two kinds of
  network request" while the weather card had been asking Open-Meteo for a
  place and a forecast since before that sentence was written. The statement,
  PR-8, the "What Flux talks to" card, the README and this table were all
  rewritten to say three, and `netpolicy::OUTBOUND` became the one list they
  read from.
