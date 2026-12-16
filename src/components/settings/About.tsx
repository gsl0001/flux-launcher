import { useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { appDataDir, join } from "@tauri-apps/api/path";

import Card from "../Card";
import KEYS from "../../lib/keys.json";
import type { UseConfig } from "../../lib/useConfig";

/** Must match `CONFIG_FILE` in `src-tauri/src/config.rs`. */
const CONFIG_FILE = "flux.config.json";

interface AboutProps {
  update: UseConfig["update"];
}

/** A key chip, in the data face, drawn the way the overlay's footer draws one:
 *  no border, because a bordered chip in a row of prose reads as a button. */
function Chord({ label }: { label: string }) {
  return (
    <kbd data-lpart="kbd" className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-xs text-[var(--text-primary)]">
      {label}
    </kbd>
  );
}

/**
 * KB-12: "Keys and what they do", rendered from `lib/keys.json`.
 *
 * It is a group on this page rather than a rail entry of its own because ST-1
 * is a list of ten pages and an eleventh would amend it — and a page of
 * shortcuts is reference material for the thing About already is: what this
 * build is and where it keeps its things.
 *
 * The file it renders is the same file the keyboard tests import, which is the
 * whole point of the requirement: help that is written by hand drifts from the
 * bindings within one release, and a test diffs the two
 * (`SearchBar.keys.test.tsx`).
 */
export function KeysHelp() {
  return (
    <Card title="Keys and what they do">
      <p className="mb-4 text-xs text-[var(--text-tertiary)]">
        Every key Flux binds, by where you are when you press it.
      </p>
      <div className="flex flex-col gap-5">
        {KEYS.sections.map((section) => (
          <section key={section.id}>
            <h3 data-lpart="eyebrow" data-tone="quiet" className="flux-eyebrow-quiet mb-2">{section.title}</h3>
            <dl className="flex flex-col gap-1.5">
              {section.keys.map((key) => (
                <div key={`${key.chord}-${key.effect}`} className="flex items-baseline gap-3">
                  <dt className="w-40 shrink-0">
                    <Chord label={key.label} />
                  </dt>
                  <dd className="min-w-0 text-xs text-[var(--text-secondary)]">{key.effect}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}

        <section>
          <h3 data-lpart="eyebrow" data-tone="quiet" className="flux-eyebrow-quiet mb-2">{KEYS.enter.title}</h3>
          {/* A real table: this is a grid of four related facts per row, and a
              list of definitions would lose the column headings that say which
              modifier each cell is about. It scrolls inside itself rather than
              pushing the pane sideways. */}
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="text-[var(--text-tertiary)]">
                <tr>
                  <th scope="col" className="py-1 pr-3 font-medium">
                    Row
                  </th>
                  <th scope="col" className="py-1 pr-3 font-medium">
                    Enter
                  </th>
                  <th scope="col" className="py-1 pr-3 font-medium">
                    Shift+Enter
                  </th>
                  <th scope="col" className="py-1 font-medium">
                    Ctrl+Enter
                  </th>
                </tr>
              </thead>
              <tbody className="text-[var(--text-secondary)]">
                {KEYS.enter.rows.map((row) => (
                  <tr key={row.kind} className="border-t border-[var(--rule)]">
                    <th scope="row" className="py-1.5 pr-3 font-normal text-[var(--text-primary)]">
                      {row.kind}
                    </th>
                    <td className="py-1.5 pr-3">{row.enter}</td>
                    <td className="py-1.5 pr-3">{row.shift}</td>
                    <td className="py-1.5">{row.ctrl}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section>
          <h3 data-lpart="eyebrow" data-tone="quiet" className="flux-eyebrow-quiet mb-2">{KEYS.escape.title}</h3>
          <ol className="flex list-decimal flex-col gap-1 pl-5 text-xs text-[var(--text-secondary)]">
            {KEYS.escape.layers.map((layer) => (
              <li key={layer}>{layer}</li>
            ))}
          </ol>
        </section>
      </div>
    </Card>
  );
}

export function About({ update }: AboutProps) {
  const [version, setVersion] = useState("");
  const [path, setPath] = useState("");

  useEffect(() => {
    let live = true;
    // Outside a Tauri window (plain `npm run dev`) both reject; the rows then
    // read "unavailable" rather than breaking the pane.
    getVersion().then(
      (v) => live && setVersion(v),
      () => {},
    );
    appDataDir()
      .then((dir) => join(dir, CONFIG_FILE))
      .then(
        (full) => live && setPath(full),
        () => {},
      );
    return () => {
      live = false;
    };
  }, []);

  return (
    <div className="flex flex-col gap-4">
      <Card title="About Flux">
        <dl className="flex flex-col gap-3 text-sm">
          <div className="flex items-baseline gap-3">
            <dt data-lpart="eyebrow" data-tone="quiet" className="flux-eyebrow-quiet w-24 shrink-0">Version</dt>
            <dd className="font-mono text-[var(--text-primary)]">{version || "unavailable"}</dd>
          </div>
          <div className="flex items-baseline gap-3">
            <dt data-lpart="eyebrow" data-tone="quiet" className="flux-eyebrow-quiet w-24 shrink-0">Settings</dt>
            {/* `break-all`: a Windows path has no spaces to wrap at, and letting
                it overflow would push the whole pane sideways.

                Secondary, not tertiary: this is a path the user came here to
                read and copy, so it is the reason the pane is open rather than
                background detail. */}
            <dd className="min-w-0 break-all font-mono text-xs text-[var(--text-secondary)]">
              {path || "unavailable"}
            </dd>
          </div>
        </dl>
        {/* PR-9. There is no updater to turn off, so the requirement's "says
            how to check for updates manually" has to be said somewhere the user
            looks, and the version it refers to is the row above.

            The number is the one `getVersion` just returned, not a literal: a
            sentence that names 0.2 in a 0.3 build is a sentence the reader
            stops believing, and nothing would have failed when it drifted.
            Before the fetch answers — and outside a Tauri window, where it
            never does — the name stands on its own rather than carrying a
            blank. */}
        <p className="mt-4 text-xs text-[var(--text-secondary)]">
          {version ? `Flux ${version}` : "Flux"} does not check for updates. To
          see whether a newer version exists, open the project&apos;s releases
          page and compare it with the version above.
        </p>
      </Card>

      <Card title="Onboarding">
        <p className="text-sm text-[var(--text-secondary)]">
          Walk through the first-run setup again. Nothing is erased, and this
          window stays as it is — the tour appears the next time you open Flux.
        </p>
        <button
          type="button"
          onClick={() => void update({ onboarded: false })}
          className="mt-3 rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-[var(--text-secondary)] transition hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
        >
          Re-run onboarding
        </button>
      </Card>

      <KeysHelp />
    </div>
  );
}

export default About;
