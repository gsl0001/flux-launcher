import hide from "../../../lib/hide";
import { useNotify } from "../../../lib/notify";
import { runAction, type ActionId, type ModuleSize } from "../../../lib/commands";
import { ActionTile } from "../tiles";

interface Tool {
  label: string;
  /** `null` for the two tools that swap Flux's own view instead (CL-21). */
  action: ActionId | null;
  d: string;
}

/** The six utilities the old Tools card offered, keyed by the module id's
 *  suffix (`tool:<key>`). */
const TOOLS: Record<string, Tool> = {
  terminal: {
    label: "Terminal",
    action: "terminal",
    d: "M4 5h16v14H4zM7.5 9.5 10 12l-2.5 2.5M12.5 15H16",
  },
  snipping: {
    label: "Snipping",
    action: "snipping",
    d: "M6 4v11a3 3 0 1 0 3 3M18 4v11a3 3 0 1 1-3 3M8 12h8",
  },
  calculator: {
    label: "Calculator",
    action: "calculator",
    d: "M6 3h12v18H6zM9 7h6M9 12h.01M12 12h.01M15 12h.01M9 16h.01M12 16h.01M15 16h.01",
  },
  clipboard: {
    label: "Clipboard",
    action: null,
    d: "M9 4h6v3H9zM7 5H6a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1h-1M9 12h6M9 16h4",
  },
  screen_record: {
    label: "Record",
    action: "screen_record",
    d: "M3 7a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1zM14 10.5 21 7v10l-7-3.5z",
  },
  settings_app: {
    label: "Settings",
    action: null,
    d: "M12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Zm0-6 1.4 2.3 2.7-.4.5 2.7 2.3 1.4-1.4 2.5 1.4 2.5-2.3 1.4-.5 2.7-2.7-.4L12 20.5l-1.4-2.3-2.7.4-.5-2.7L5.1 14.5 6.5 12 5.1 9.5l2.3-1.4.5-2.7 2.7.4L12 3.5Z",
  },
};

/**
 * A tool launches something and gets out of the way, except Clipboard and
 * Settings, which swap the view in this same window. A failed launch keeps
 * the overlay up and says which tool failed: hiding would look like it worked.
 */
export function ToolModule({
  tool,
  size,
  onOpenSettings,
  onOpenClipboard,
}: {
  tool: string;
  size: ModuleSize;
  onOpenSettings: () => void;
  onOpenClipboard: () => void;
}) {
  const notify = useNotify();
  const def = TOOLS[tool];
  if (!def) return null;

  const launch = async (id: ActionId) => {
    try {
      await runAction(id);
    } catch (e) {
      console.error("flux: tool failed", id, e);
      notify(`${def.label} could not be opened.`);
      return;
    }
    hide();
  };

  // The two view-swapping tools name the view they open (CL-21).
  const name = def.action
    ? `Open ${def.label}`
    : tool === "clipboard"
      ? "Open Flux clipboard history"
      : "Open Flux settings";

  return (
    <ActionTile
      size={size}
      label={name}
      title={def.label}
      caption={def.label}
      d={def.d}
      onClick={() =>
        def.action
          ? void launch(def.action)
          : tool === "clipboard"
            ? onOpenClipboard()
            : onOpenSettings()
      }
    />
  );
}
