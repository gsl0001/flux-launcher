import Card from "../Card";
import { SwitchRow } from "./controls";
import type { FluxConfig } from "../../lib/commands";
import type { UseConfig } from "../../lib/useConfig";

/**
 * Settings → Windows (05, §4.3).
 *
 * The page carries the window-behaviour settings this build actually has, and
 * says plainly what is not built rather than drawing a control that writes
 * nowhere. Placement chords, the placement gap, the zone outline and layout
 * profiles are section 03's, and none of them registers a shortcut or stores a
 * profile in this build — a switch for them here would be a setting whose only
 * effect is to be remembered, which is worse than an honest absence.
 */

interface WindowsProps {
  config: FluxConfig;
  update: UseConfig["update"];
}

export function Windows({ config, update }: WindowsProps) {
  return (
    <div className="flex flex-col gap-4">
      <Card title="Previews">
        <SwitchRow
          title="Live window previews"
          // PA-24, verbatim in substance: the yellow border is a Windows
          // behaviour Flux cannot suppress on a Graphics.Capture session
          // before Windows 11 21H2, and a user who turns this on and then sees
          // every previewed window grow a yellow frame has to be able to find
          // out why from the control that did it.
          description="Keeps refreshing each window's thumbnail about once a second instead of taking one still per showing. Windows draws a yellow border around any window while it is being captured, so leaving this off is the quiet default."
          checked={config.live_window_previews}
          onToggle={() => void update({ live_window_previews: !config.live_window_previews })}
        />
      </Card>

      <Card title="Placement">
        <div className="flex flex-col gap-2">
          <p className="text-sm text-[var(--text-primary)]">Not in this build</p>
          {/* ST-6 and ST-7's controls and their acceptance criteria belong to
              section 03's placement work. Named rather than hidden, because a
              page that silently omits half its section reads as a page that
              lost them. */}
          <p className="text-xs text-[var(--text-secondary)]">
            Placement chords, the placement gap, the zone outline and saved layout profiles arrive
            with window placement. Flux cannot move a window owned by a program running as
            administrator, and it says so rather than failing quietly when it tries.
          </p>
        </div>
      </Card>
    </div>
  );
}

export default Windows;
