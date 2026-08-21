import { useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { appDataDir, join } from "@tauri-apps/api/path";

import Card from "../Card";
import type { UseConfig } from "../../lib/useConfig";

/** Must match `CONFIG_FILE` in `src-tauri/src/config.rs`. */
const CONFIG_FILE = "flux.config.json";

interface AboutProps {
  update: UseConfig["update"];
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
            <dt className="flux-eyebrow-quiet w-24 shrink-0">Version</dt>
            <dd className="font-mono text-[var(--text-primary)]">{version || "unavailable"}</dd>
          </div>
          <div className="flex items-baseline gap-3">
            <dt className="flux-eyebrow-quiet w-24 shrink-0">Settings</dt>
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
      </Card>

      <Card title="Onboarding">
        <p className="text-sm text-[var(--text-secondary)]">
          Walk through the first-run setup again. Nothing is erased, and this
          window stays as it is — the tour appears the next time you open Flux.
        </p>
        <button
          type="button"
          onClick={() => void update({ onboarded: false })}
          className="mt-3 rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-[var(--text-secondary)] transition hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        >
          Re-run onboarding
        </button>
      </Card>
    </div>
  );
}

export default About;
