import { describe, expect, it } from "vitest";
import {
  dueState,
  folderOf,
  formatClock,
  formatDue,
  formatGb,
  formatRate,
  formatSpan,
  hourLabel,
  exeName,
  isRunning,
  tileSize,
  monthGrid,
  parentPath,
  sortTasks,
  sameDay,
  splitTime,
} from "./widgetFacts";

describe("formatSpan", () => {
  it("reads in minutes for the first hour", () => {
    expect(formatSpan(0)).toBe("0m");
    expect(formatSpan(59)).toBe("0m");
    expect(formatSpan(42 * 60)).toBe("42m");
  });

  it("reads in hours and minutes up to a day", () => {
    expect(formatSpan(60 * 60)).toBe("1h 0m");
    expect(formatSpan(5 * 3600 + 7 * 60)).toBe("5h 7m");
  });

  it("reads in days and hours past that", () => {
    expect(formatSpan(24 * 3600)).toBe("1d 0h");
    expect(formatSpan(3 * 86400 + 4 * 3600 + 59 * 60)).toBe("3d 4h");
  });

  it("never prints a negative", () => {
    expect(formatSpan(-500)).toBe("0m");
  });
});

describe("formatGb", () => {
  it("keeps a tenth where a tenth is visible", () => {
    expect(formatGb(12.44)).toBe("12.4");
    expect(formatGb(0)).toBe("0.0");
  });

  it("drops it once the number is big enough not to care", () => {
    expect(formatGb(412.6)).toBe("413");
    expect(formatGb(100)).toBe("100");
  });

  it("says nothing rather than NaN", () => {
    expect(formatGb(Number.NaN)).toBe("—");
  });
});

describe("folderOf", () => {
  it("names the folder, not the path", () => {
    expect(folderOf("C:\\Users\\me\\Downloads\\invoice.pdf")).toBe("Downloads");
  });

  it("handles forward slashes too", () => {
    expect(folderOf("C:/Users/me/Documents/notes.md")).toBe("Documents");
  });

  it("falls back to the drive at the root", () => {
    expect(folderOf("C:\\readme.txt")).toBe("C:");
  });

  it("says nothing for a bare name", () => {
    expect(folderOf("readme.txt")).toBe("");
  });
});

describe("hourLabel", () => {
  it("reads the hour off the string, not off a Date", () => {
    expect(hourLabel("2026-08-22T15:00")).toBe("3pm");
    expect(hourLabel("2026-08-22T09:00")).toBe("9am");
  });

  it("gets both ends of the twelve-hour clock right", () => {
    expect(hourLabel("2026-08-22T00:00")).toBe("12am");
    expect(hourLabel("2026-08-22T12:00")).toBe("12pm");
    expect(hourLabel("2026-08-22T23:00")).toBe("11pm");
  });

  it("says nothing for a timestamp it cannot read", () => {
    expect(hourLabel("not a time")).toBe("—");
    expect(hourLabel("")).toBe("—");
  });
});

/** The dates of a month grid, as the calendar prints them. */
const dates = (d: Date) => monthGrid(d).map((day) => day.getDate());

describe("monthGrid", () => {
  it("always draws six weeks, so paging cannot change the card's height", () => {
    for (const month of [0, 1, 5, 8, 11]) {
      expect(monthGrid(new Date(2026, month, 15))).toHaveLength(42);
    }
  });

  it("always starts on a Monday", () => {
    for (const month of [0, 1, 5, 8, 11]) {
      expect(monthGrid(new Date(2026, month, 15))[0].getDay()).toBe(1);
    }
  });

  it("leads with the tail of the month before", () => {
    // 1 August 2026 is a Saturday, so the grid opens on Monday 27 July.
    expect(dates(new Date(2026, 7, 22)).slice(0, 7)).toEqual([27, 28, 29, 30, 31, 1, 2]);
    expect(monthGrid(new Date(2026, 7, 22))[0].getMonth()).toBe(6);
  });

  it("runs on into the month after", () => {
    const grid = monthGrid(new Date(2026, 7, 22));
    const last = grid[41];
    expect(last.getMonth()).toBe(8);
    expect(last.getDate()).toBe(6);
  });

  it("needs no leading days when a month opens on a Monday", () => {
    // June 2026 starts on a Monday.
    expect(monthGrid(new Date(2026, 5, 10))[0].getDate()).toBe(1);
    expect(monthGrid(new Date(2026, 5, 10))[0].getMonth()).toBe(5);
  });

  it("leads with a full week when a month opens on a Sunday", () => {
    // February 2026 starts on a Sunday — the longest lead there is.
    expect(dates(new Date(2026, 1, 10)).slice(0, 7)).toEqual([26, 27, 28, 29, 30, 31, 1]);
  });

  it("crosses a year boundary in both directions", () => {
    expect(monthGrid(new Date(2026, 0, 15))[0].getFullYear()).toBe(2025);
    expect(monthGrid(new Date(2026, 11, 15))[41].getFullYear()).toBe(2027);
  });

  it("holds every day of the month it is for", () => {
    const august = monthGrid(new Date(2026, 7, 1)).filter((d) => d.getMonth() === 7);
    expect(august).toHaveLength(31);
    expect(august[0].getDate()).toBe(1);
  });

  it("counts a leap February", () => {
    const february = monthGrid(new Date(2024, 1, 1)).filter((d) => d.getMonth() === 1);
    expect(february).toHaveLength(29);
  });
});

describe("sameDay", () => {
  it("ignores the time of day", () => {
    expect(sameDay(new Date(2026, 7, 22, 0, 0, 0), new Date(2026, 7, 22, 23, 59, 59))).toBe(true);
  });

  it("does not confuse the same date in another month or year", () => {
    expect(sameDay(new Date(2026, 7, 22), new Date(2026, 8, 22))).toBe(false);
    expect(sameDay(new Date(2026, 7, 22), new Date(2025, 7, 22))).toBe(false);
  });
});

describe("splitTime", () => {
  it("takes the meridiem off a twelve-hour time", () => {
    expect(splitTime("7:18 PM")).toEqual({ clock: "7:18", meridiem: "pm" });
    expect(splitTime("11:04 AM")).toEqual({ clock: "11:04", meridiem: "am" });
  });

  it("handles the narrow no-break space ICU actually emits", () => {
    // U+202F, not a plain space — what Chrome returns today.
    expect(splitTime("7:18 PM")).toEqual({ clock: "7:18", meridiem: "pm" });
  });

  it("leaves a twenty-four-hour time whole", () => {
    expect(splitTime("19:18")).toEqual({ clock: "19:18", meridiem: "" });
    expect(splitTime("07:04")).toEqual({ clock: "07:04", meridiem: "" });
  });

  it("copes with the dotted spelling", () => {
    expect(splitTime("7:18 p.m.")).toEqual({ clock: "7:18", meridiem: "pm" });
  });

  it("is not fooled by a stray M in the digits", () => {
    expect(splitTime("7:18")).toEqual({ clock: "7:18", meridiem: "" });
  });
});

describe("exeName", () => {
  it("takes the file name off a full path", () => {
    expect(exeName("C:\\Program Files\\VideoLAN\\VLC\\vlc.exe")).toBe("vlc.exe");
  });

  it("ignores the case the two sides disagree on", () => {
    expect(exeName("C:\\Windows\\NOTEPAD.EXE")).toBe("notepad.exe");
  });

  it("matches the same app through two spellings of its path", () => {
    // A shortcut resolves one way and a running process reports another.
    expect(exeName("C:\\Program Files\\App\\app.exe")).toBe(
      exeName("D:\\ProgramFiles\\App\\app.exe"),
    );
  });

  it("reads a forward-slash path too", () => {
    expect(exeName("C:/Users/me/tools/rg.exe")).toBe("rg.exe");
  });

  it("gives no answer for a packaged app's id", () => {
    expect(exeName("5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App")).toBe("");
  });

  it("gives no answer for anything that is not an executable", () => {
    expect(exeName("C:\\Users\\me\\notes.txt")).toBe("");
    expect(exeName("")).toBe("");
  });
});

describe("isRunning", () => {
  // Paths and ids copied verbatim off a real machine, because the shape of a
  // package folder is the whole basis of the packaged match.
  const running = [
    "C:\\Program Files\\VideoLAN\\VLC\\vlc.exe",
    "C:\\Program Files\\WindowsApps\\Claude_1.34493.1.0_x64__pzs8sxrjxfjjc\\app\\claude.exe",
    "C:\\Program Files\\WindowsApps\\OpenAI.ChatGPT-Desktop_1.2026.190.0_x64__2p2nqsd0c76g0\\app\\ChatGPT Classic.exe",
    "C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.818.5229.0_x64__2p2nqsd0c76g0\\app\\ChatGPT.exe"
  ];

  it("matches an ordinary app through two spellings of its path", () => {
    expect(isRunning("C:\\p\\VLC\\VLC.EXE", running)).toBe(true);
    expect(isRunning("C:\\p\\Firefox\\firefox.exe", running)).toBe(false);
  });

  it("matches a packaged app by its family name and publisher", () => {
    // The pin is an AppUserModelID and the process is a path; the package
    // folder is the only thing the two have in common.
    expect(isRunning("Claude_pzs8sxrjxfjjc!Claude", running)).toBe(true);
    expect(isRunning("OpenAI.ChatGPT-Desktop_2p2nqsd0c76g0!ChatGPT", running)).toBe(true);
  });

  it("does not confuse two packages from the same publisher", () => {
    // Codex ships under the same signer as ChatGPT and is running here; only
    // the family name tells them apart.
    expect(isRunning("OpenAI.Codex_2p2nqsd0c76g0!Codex", running)).toBe(true);
    expect(isRunning("OpenAI.Sora_2p2nqsd0c76g0!Sora", running)).toBe(false);
  });

  it("does not match a package from another publisher", () => {
    // Same name, different signer — which is exactly what the publisher id is
    // there to tell apart.
    expect(isRunning("Claude_zzzzzzzzzzzzz!Claude", running)).toBe(false);
  });

  it("does not match a package that is not running", () => {
    expect(isRunning("Microsoft.BingWeather_8wekyb3d8bbwe!App", running)).toBe(false);
  });

  it("is not fooled by a family name that merely starts the same way", () => {
    expect(isRunning("Claud_pzs8sxrjxfjjc!Claud", running)).toBe(false);
  });

  it("says no rather than guessing at something that is neither", () => {
    expect(isRunning("", running)).toBe(false);
    expect(isRunning("nonsense", running)).toBe(false);
    expect(isRunning("Claude_pzs8sxrjxfjjc!Claude", [])).toBe(false);
  });
});

describe("tileSize", () => {
  // The launch card as it really is: 360px wide, 16px of padding each side,
  // 8px between tiles, and a tile that never grows past 60.
  const across = (columns: number) => tileSize(columns, 328, 8, 60);

  it("divides the width, gaps and all", () => {
    // Five tiles and four gaps: (328 - 32) / 5 = 59.2, floored.
    expect(across(5)).toBe(59);
    // Six and five gaps: (328 - 40) / 6 = 48.
    expect(across(6)).toBe(48);
    // Eight and seven: (328 - 56) / 8 = 34.
    expect(across(8)).toBe(34);
  });

  it("never lets a row overflow the space it was given", () => {
    for (let columns = 3; columns <= 8; columns++) {
      const total = across(columns) * columns + 8 * (columns - 1);
      expect(total).toBeLessThanOrEqual(328);
    }
  });

  it("caps a short row rather than drawing enormous tiles", () => {
    // Three across would be 104px each, which is a square, not an icon.
    expect(across(3)).toBe(60);
    expect(across(4)).toBe(60);
  });

  it("stops shrinking at the floor, and leaves the overflow to the caller", () => {
    // Fifteen across a 360px card would be 14px each. The floor holds them at
    // a size worth aiming at; the strip is expected to widen instead.
    expect(tileSize(15, 328, 8, 60, 34)).toBe(34);
    expect(tileSize(15, 328, 8, 60, 34) * 15 + 8 * 14).toBeGreaterThan(328);
  });

  it("stays a whole positive number whatever it is asked", () => {
    expect(across(0)).toBe(60);
    expect(across(-2)).toBe(60);
    expect(tileSize(40, 328, 8, 60)).toBeGreaterThan(0);
    expect(Number.isInteger(across(7))).toBe(true);
  });
});

describe("formatRate", () => {
  it("reads in kilobytes up to a megabyte", () => {
    expect(formatRate(1024)).toBe("1 KB/s");
    expect(formatRate(480 * 1024)).toBe("480 KB/s");
  });

  it("reads in megabytes past that", () => {
    expect(formatRate(1024 * 1024)).toBe("1.0 MB/s");
    expect(formatRate(2.4 * 1024 * 1024)).toBe("2.4 MB/s");
  });

  it("drops the decimal once the number is big enough not to care", () => {
    expect(formatRate(140 * 1024 * 1024)).toBe("140 MB/s");
  });

  it("calls a trickle nothing", () => {
    expect(formatRate(0)).toBe("0 KB/s");
    expect(formatRate(400)).toBe("0 KB/s");
  });

  it("says nothing rather than NaN", () => {
    expect(formatRate(Number.NaN)).toBe("0 KB/s");
    expect(formatRate(-5)).toBe("0 KB/s");
  });
});

describe("parentPath", () => {
  it("hands back the folder, spelled as it was given", () => {
    expect(parentPath("C:\\Users\\me\\Downloads\\invoice.pdf")).toBe("C:\\Users\\me\\Downloads");
    expect(parentPath("C:/Users/me/Documents/notes.md")).toBe("C:/Users/me/Documents");
  });

  it("keeps a mixed path exactly as it found it", () => {
    expect(parentPath("C:\\Users/me\\Docs\\a.txt")).toBe("C:\\Users/me\\Docs");
  });

  it("has nothing to hand back for a bare name", () => {
    expect(parentPath("readme.txt")).toBe("");
    expect(parentPath("")).toBe("");
  });
});


describe("due times", () => {
  // A fixed instant, so "today" and "tomorrow" mean something a test can check.
  // Local time deliberately, because that is the clock the card is read on.
  const now = new Date(2026, 2, 10, 14, 0).getTime(); // Tue 10 March 2026, 2pm
  const at = (...parts: [number, number, number, number?, number?]) =>
    new Date(parts[0], parts[1], parts[2], parts[3] ?? 9, parts[4] ?? 0).getTime();

  it("has no state for a task with no time on it", () => {
    // The whole difference between a to-do and a reminder: no due time, no
    // colour, no emphasis, nothing to be late for.
    expect(dueState(undefined, now)).toBeNull();
  });

  it("calls a passed time overdue, including this exact moment", () => {
    expect(dueState(at(2026, 2, 10, 9), now)).toBe("overdue");
    expect(dueState(at(2026, 1, 1), now)).toBe("overdue");
    // Due now is due, not upcoming — a reminder that has arrived should read
    // as arrived rather than sit one second short of saying so.
    expect(dueState(now, now)).toBe("overdue");
  });

  it("separates the rest of today from every later day", () => {
    expect(dueState(at(2026, 2, 10, 17), now)).toBe("today");
    // One minute past midnight is a different day, not a late tonight.
    expect(dueState(at(2026, 2, 11, 0, 1), now)).toBe("upcoming");
  });

  it("names today and tomorrow rather than dating them", () => {
    expect(formatDue(at(2026, 2, 10, 17, 30), now)).toMatch(/5:30/);
    expect(formatDue(at(2026, 2, 10, 17, 30), now)).not.toMatch(/Mar|Tomorrow/);
    expect(formatDue(at(2026, 2, 11, 9), now)).toMatch(/^Tomorrow /);
  });

  it("uses the weekday inside the coming week and a date past it", () => {
    // Fri 13 March: three days out, so the weekday identifies it.
    expect(formatDue(at(2026, 2, 13, 9), now)).toBe("Fri");
    // Seven days out is a week away, where a weekday would be ambiguous.
    expect(formatDue(at(2026, 2, 17, 9), now)).toMatch(/17/);
    expect(formatDue(at(2026, 2, 17, 9), now)).toMatch(/Mar/);
  });

  it("adds the year only when it is not this one", () => {
    expect(formatDue(at(2026, 11, 24, 9), now)).not.toMatch(/2026/);
    expect(formatDue(at(2027, 0, 4, 9), now)).toMatch(/2027/);
  });

  /// The weekday branch counts calendar days, not 24-hour blocks: a 9am
  /// reminder six sleeps away is five-and-a-bit days by the clock.
  it("counts days by the calendar, not by the hour", () => {
    // Mon 16 March at 9am is 5.8 days from Tue 2pm — inside the week either
    // way — and Tue 17 March at 9am is 6.8, which the calendar calls seven.
    expect(formatDue(at(2026, 2, 16, 9), now)).toBe("Mon");
    expect(formatDue(at(2026, 2, 17, 9), now)).toMatch(/Mar/);
  });
});

describe("task order", () => {
  const task = (id: string, done: boolean, due?: number) => ({ id, done, due_ms: due });

  it("puts what is open above what is finished", () => {
    const sorted = sortTasks([task("a", true), task("b", false)]);
    expect(sorted.map((t) => t.id)).toEqual(["b", "a"]);
  });

  it("puts the soonest deadline first and the undated last", () => {
    // A to-do has no deadline to be late for, so it cannot outrank one that
    // does however long it has been sitting there.
    const sorted = sortTasks([
      task("no-date", false),
      task("later", false, 3_000),
      task("sooner", false, 1_000),
    ]);
    expect(sorted.map((t) => t.id)).toEqual(["sooner", "later", "no-date"]);
  });

  it("leaves finished items in the order they were given", () => {
    // No completion time is recorded, so any reordering here would be invented.
    const sorted = sortTasks([task("x", true), task("y", true), task("z", true)]);
    expect(sorted.map((t) => t.id)).toEqual(["x", "y", "z"]);
  });

  it("does not mutate what it was handed", () => {
    const original = [task("a", true), task("b", false)];
    sortTasks(original);
    expect(original.map((t) => t.id)).toEqual(["a", "b"]);
  });
});

describe("track position", () => {
  it("prints m:ss under an hour", () => {
    expect(formatClock(0)).toBe("0:00");
    expect(formatClock(9)).toBe("0:09");
    expect(formatClock(72)).toBe("1:12");
    expect(formatClock(212)).toBe("3:32");
    expect(formatClock(3599)).toBe("59:59");
  });

  it("grows an hours field only when there is one", () => {
    expect(formatClock(3600)).toBe("1:00:00");
    expect(formatClock(7325)).toBe("2:02:05");
  });

  /// Floored, not rounded: a clock that reads 3:32 on a 3:32 track before it
  /// ends has counted past the end, beside a bar that has not filled either.
  it("floors rather than rounds", () => {
    expect(formatClock(71.9)).toBe("1:11");
    expect(formatClock(59.99)).toBe("0:59");
  });

  /// A session that reports nothing sends zeros, and a negative can only come
  /// from a clock that moved; neither should print a minus sign.
  it("never prints a negative", () => {
    expect(formatClock(-5)).toBe("0:00");
  });
});
