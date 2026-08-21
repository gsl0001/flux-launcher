import AppIcon from "./AppIcon";
import Card from "./Card";
import hide from "../lib/hide";
import { focusWindow, type ActiveApp } from "../lib/commands";

/**
 * The windows that are open right now, as a strip you can switch to.
 *
 * The list is polled in Overlay, because WorkspaceBar reads it too and one walk
 * of every top-level window per tick is enough. No DWM thumbnails: an icon and
 * a title identify a window well enough to click, and live previews would mean
 * a second render target per window for a strip this size.
 */

interface ActiveAppsProps {
  apps: ActiveApp[];
  /** Re-reads the list; used when a handle turns out to be stale. */
  onRefresh: () => void;
  /** Puts the caret in the search bar, so "+ Add app" starts a search. */
  onFocusSearch: () => void;
}

export function ActiveApps({ apps, onRefresh, onFocusSearch }: ActiveAppsProps) {
  const focus = async (app: ActiveApp) => {
    try {
      await focusWindow(app.hwnd);
    } catch (e) {
      // The window closed between the last poll and this click. Hiding would
      // dismiss Flux for nothing, so the strip is refreshed instead and the
      // dead card disappears under the cursor.
      console.error("flux: could not focus window", app.title, e);
      onRefresh();
      return;
    }
    hide();
  };

  return (
    <Card
      title="Active Apps"
      action={
        apps.length > 0 && <span className="text-xs text-white/30">{apps.length}</span>
      }
    >
      <div className="flex items-center gap-2 overflow-x-auto pb-1">
        {apps.map((app) => (
          <button
            key={app.hwnd}
            type="button"
            title={app.title}
            aria-label={`Switch to ${app.title}`}
            onClick={() => void focus(app)}
            className="flex h-10 min-w-0 max-w-[11rem] shrink-0 items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-3 text-left transition hover:border-white/20 hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
          >
            <AppIcon name={app.title} icon={app.icon} size={20} />
            <span className="truncate text-xs text-white/70">{app.title}</span>
          </button>
        ))}

        {apps.length === 0 && <span className="text-xs text-white/30">No open windows.</span>}

        <button
          type="button"
          aria-label="Search for an app to open"
          title="Search for an app"
          onClick={onFocusSearch}
          className="flex h-10 shrink-0 items-center gap-1 rounded-xl border border-dashed border-white/15 px-3 text-xs text-white/35 transition hover:border-white/30 hover:text-white/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        >
          <span className="text-lg leading-none">+</span>
          Add app
        </button>
      </div>
    </Card>
  );
}

export default ActiveApps;
