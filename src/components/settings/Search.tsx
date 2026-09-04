import { useEffect, useState } from "react";

import Card from "../Card";
import { Readout, SwitchRow } from "./controls";
import { getSettingsIndex, type FluxConfig } from "../../lib/commands";
import type { UseConfig } from "../../lib/useConfig";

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

          <div className="flex flex-col gap-1 border-t border-white/10 pt-4">
            <p className="text-sm text-[var(--text-primary)]">Always on</p>
            <p className="text-xs text-[var(--text-secondary)]">
              Apps, open windows, Windows settings, recent files, snippets, tools and the web
              fallback all contribute to the one ranked list. A per-source switch arrives with the
              file index, where turning a source off is the difference between a latency budget met
              and missed.
            </p>
          </div>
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
