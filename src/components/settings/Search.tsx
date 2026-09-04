import { useEffect, useState } from "react";

import Card from "../Card";
import { Readout, SwitchRow } from "./controls";
import {
  getSettingsIndex,
  sourceEnabled,
  type FluxConfig,
  type SourceKind,
} from "../../lib/commands";
import type { UseConfig } from "../../lib/useConfig";

/**
 * ST-4 §4.2's switches, in the order the page draws them.
 *
 * Five rather than the table's seven: Files has no switch while the file index
 * is out of the build, and Clipboard has its own switch above — CL-16 keeps
 * clips out of the general pool entirely, so a "source" switch for it would be
 * a second control for the same flag.
 */
const SOURCE_SWITCHES: Array<{ kind: SourceKind; title: string; description: string }> = [
  {
    kind: "apps",
    title: "Apps",
    description: "Everything in your Start Menu, plus packaged apps. Off, typing a program's name finds nothing.",
  },
  {
    kind: "windows",
    title: "Open windows",
    description: "Switch to a window rather than launching a second copy of the app. Off, the overlay stops offering to switch.",
  },
  {
    kind: "settings",
    title: "Windows settings",
    description: "Settings pages and Control Panel items, opened straight from the query.",
  },
  {
    kind: "snippets",
    title: "Snippets",
    description: "Your own saved text, expanded from the overlay. The typed-trigger hook is a separate switch on the Snippets page.",
  },
  {
    kind: "web",
    title: "Web fallback",
    description: "The one row Flux offers when nothing on this machine matched: search the web for what you typed.",
  },
];

/**
 * Settings → Search (05, §4.2).
 *
 * §4.2's table is written against the file index, the Everything bridge and the
 * semantic model, none of which exists in this build. What does exist is the
 * pool and its sources, so the page carries the source switches that have a
 * backend behind them and reports the state of the one index that is built —
 * the settings catalogue — as a real read rather than a hardcoded number.
 *
 * The rows for what is not built are named and dated rather than drawn as
 * disabled controls: ST-4's whole point is that a source Flux cannot use
 * degrades to one it can, with no error, and a greyed switch invites the user
 * to keep trying it.
 */

interface SearchProps {
  config: FluxConfig;
  update: UseConfig["update"];
}

export function Search({ config, update }: SearchProps) {
  /** The catalogue's real size, read at render rather than written down. */
  const [settingsCount, setSettingsCount] = useState<number | null>(null);
  const [settingsError, setSettingsError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    getSettingsIndex().then(
      (entries) => live && setSettingsCount(entries.length),
      (e) => {
        if (!live) return;
        console.error("flux: could not read the settings catalogue", e);
        setSettingsError("The settings catalogue could not be read.");
      },
    );
    return () => {
      live = false;
    };
  }, []);

  return (
    <div className="flex flex-col gap-4">
      <Card title="Sources">
        <div className="flex flex-col gap-5">
          {/* CL-16: the clipboard switch governs capture and clipboard mode. It
              never puts clips in the general pool — that is the whole reason
              clipboard history has a prefix and a shortcut of its own — so the
              description says what it does rather than implying a seventh
              source alongside apps and files. */}
          <SwitchRow
            title="Clipboard"
            description="Records what you copy, reachable with the clipboard shortcut or by typing // — never mixed into ordinary results."
            checked={config.clipboard_enabled}
            // Written through the config here rather than through
            // `clipboard_set_capture`, because the Clipboard page owns the
            // listener side of this switch and its delete-everything offer; two
            // pages both owning the side effect is how the two drift.
            onToggle={() => void update({ clipboard_enabled: !config.clipboard_enabled })}
          />

          {/* ST-4 §4.2's per-source switches, for the sources that ship. A
              source turned off is not registered at all (SI-13), so it
              contributes no rows and no latency rather than being asked and
              returning nothing. Files has no switch because the file index is
              not in this build, and a switch over Windows Search would promise
              a granularity Flux does not have. */}
          <div className="flex flex-col gap-5 border-t border-white/10 pt-4">
            {SOURCE_SWITCHES.map(({ kind, title, description }) => (
              <SwitchRow
                key={kind}
                title={title}
                description={description}
                checked={sourceEnabled(config, kind)}
                onToggle={() =>
                  void update({
                    sources: { ...config.sources, [kind]: !sourceEnabled(config, kind) },
                  })
                }
              />
            ))}
          </div>

          <p className="border-t border-white/10 pt-4 text-xs text-[var(--text-secondary)]">
            Recent files come from the Windows Search index and have no switch here yet — Flux's own
            file index, the one that reads the NTFS master file table, is not in this build.
          </p>
        </div>
      </Card>

      {/* QL-1's opt-out from KB-9's space-bar rule. It lives on this page
          because Quick Look previews a *result*, and the rule it opts out of is
          about what the space bar does while you are typing a query. */}
      <Card title="Preview">
        <SwitchRow
          title="Space always previews"
          description="Normally the space bar types a space unless it cannot be part of what you are typing — at the end of a query that already ends in a space, or one that matches the highlighted row exactly. Turn this on and it always opens the preview instead."
          checked={config.quicklook_space_always}
          onToggle={() => void update({ quicklook_space_always: !config.quicklook_space_always })}
        />
      </Card>

      <Card title="Index health">
        <div className="flex flex-col">
          <Readout
            label="Windows settings and Control Panel"
            value={
              settingsError
                ? "unavailable"
                : settingsCount === null
                  ? "reading…"
                  : `${settingsCount.toLocaleString()} entries`
            }
          />
          <Readout label="Apps" value="rebuilt from the Start Menu each time Settings opens" mono={false} />
          <Readout label="Open windows" value="live, from the window store" mono={false} />
        </div>
        <p className="mt-3 text-xs text-[var(--text-secondary)]">
          File search uses the Windows Search index. Flux's own file index — the one that reads the
          NTFS master file table, needs the elevated helper and makes file search instant — is not
          in this build, and nothing here depends on it.
        </p>
      </Card>
    </div>
  );
}

export default Search;
