import type { WindowInfo } from "../commands";

/**
 * A `WindowInfo` for a test to override the two or three fields it cares about.
 *
 * `WindowInfo` has twenty-one fields (WS-1) and a test about z-order cares
 * about one of them; without this every such test carries eighteen lines of
 * noise, and adding a field to the model means editing every fixture in the
 * tree rather than this one function.
 */
export function windowFixture(over: Partial<WindowInfo> = {}): WindowInfo {
  const exe = over.exe ?? "C:\\Windows\\notepad.exe";
  return {
    hwnd: 0x1,
    pid: 1000,
    exe,
    exe_name: exe.split("\\").pop()?.replace(/\.exe$/i, "") ?? "",
    aumid: null,
    title: "Untitled",
    class_name: "Notepad",
    monitor_id: "\\\\.\\DISPLAY1",
    rect: [0, 0, 800, 600],
    window_rect: [-7, 0, 814, 607],
    monitor: [0, 0, 1920, 1080],
    off_screen: false,
    minimized: false,
    maximized: false,
    cloaked: false,
    on_current_desktop: true,
    desktop_id: null,
    restricted: false,
    last_focused_at: 0,
    z_order: 0,
    identity_key: `${exe.toLowerCase()}|Notepad`,
    icon: null,
    ...over,
  };
}

export default windowFixture;
