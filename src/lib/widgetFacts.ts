/**
 * The readings an expanded widget card prints, as pure functions.
 *
 * A card is opened for a second and closed again, so everything here answers in
 * the shortest form that is still true — "3d 4h", not "3 days, 4 hours, 12
 * minutes". They live outside the components because a formatter with an
 * off-by-one is invisible on screen until the one day of the year it is wrong.
 *
 * They were once the only part of the widget layer a test could reach. That is
 * no longer true — `dragRegion` renders the cards themselves under jsdom — but
 * it is still the cheapest part, and a formatter has no business needing a DOM.
 */

/**
 * A stretch of time, at the coarsest useful grain — how long the machine has
 * been up, how much of today is left.
 *
 * Two units at most: past a day, the minutes are noise, and past an hour the
 * seconds are. Under a minute reads "0m" rather than seconds, because none of
 * the things this measures is a stopwatch.
 */
export function formatSpan(seconds: number): string {
  const minutes = Math.max(0, Math.floor(seconds / 60));
  if (minutes < 60) return `${minutes}m`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;

  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

/**
 * A storage figure, with the precision the size deserves.
 *
 * A tenth of a gigabyte matters at 12 GB of memory and is noise at 900 GB of
 * disk, and a row of numbers reads better when none of them carries a decimal
 * nobody needed.
 */
export function formatGb(gb: number): string {
  if (!Number.isFinite(gb)) return "—";
  return gb >= 100 ? String(Math.round(gb)) : gb.toFixed(1);
}

/** Either path separator: Windows hands back both, depending on which API
 *  the path came from. */
const SEPARATOR = /[\\/]/;

/**
 * The folder a file sits in, as a path that can be opened.
 *
 * The separators are normalised only to find the last one — the slice comes off
 * the original string, so the path handed back is spelled the way Windows gave
 * it. A file with no folder in front of it has no parent, which is an empty
 * string rather than a guess at the current directory.
 */
export function parentPath(path: string): string {
  const cut = path.replace(new RegExp(SEPARATOR.source, "g"), "/").lastIndexOf("/");
  return cut > 0 ? path.slice(0, cut) : "";
}

/**
 * The name of the folder a file sits in — not its path.
 *
 * A widget row has room for a word, and "Downloads" tells you which of the
 * three files called `invoice.pdf` this is as well as the full path would.
 * Handles both separators, because a recent-files entry can arrive with either.
 */
export function folderOf(path: string): string {
  const parts = path.split(SEPARATOR).filter(Boolean);
  parts.pop();
  return parts.pop() ?? "";
}

/**
 * The hour out of an ISO local timestamp, as a forecast column's label.
 *
 * Read straight off the string rather than through `Date`, because the
 * timestamps a weather API returns for a place carry no zone: parsing them
 * would silently re-interpret them in *this* machine's zone and mislabel every
 * column of a forecast for another continent.
 */
export function hourLabel(iso: string): string {
  // Two digits exactly. A shorter string slices to `""`, which `Number` reads
  // as 0 — so a malformed timestamp would have printed a confident "12am".
  const digits = iso.slice(11, 13);
  if (!/^\d{2}$/.test(digits)) return "—";

  const hour = Number(digits);
  if (hour > 23) return "—";
  return `${hour % 12 || 12}${hour < 12 ? "am" : "pm"}`;
}

/**
 * The six weeks a month calendar draws, Monday first — forty-two days, always.
 *
 * Always six rows, even for a month that would fit in five: a grid that changed
 * height as you paged through the year would resize the window under the
 * pointer on every press of an arrow.
 *
 * Monday first, which is the week this machine's own locale starts on and the
 * one the ISO calendar counts.
 *
 * The leading and trailing cells are real dates from the neighbouring months,
 * not blanks — the caller dims them — so nothing downstream has to reason about
 * holes in a grid.
 *
 * Every day is built from the first of the month rather than by adding
 * twenty-four hours forty-one times, so a month containing a clock change still
 * has one cell per date.
 */
export function monthGrid(date: Date): Date[] {
  const first = new Date(date.getFullYear(), date.getMonth(), 1);
  // getDay() is Sunday 0 to Saturday 6; this is how far back the Monday on or
  // before the 1st lies.
  const lead = (first.getDay() + 6) % 7;

  return Array.from(
    { length: 42 },
    (_, i) => new Date(first.getFullYear(), first.getMonth(), 1 - lead + i),
  );
}

/**
 * Whether two dates are the same calendar day.
 *
 * By its three parts, not by timestamp: a calendar cell is midnight and the
 * clock beside it is not, so any comparison of instants would say today is not
 * today for all but the first moment of it.
 */
export function sameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/**
 * A formatted time split into the clock and its meridiem.
 *
 * The clock face draws the two at very different sizes, and there is no
 * `toLocaleTimeString` option that returns them apart. Splitting what the
 * locale produced — rather than assembling the string by hand from `getHours()`
 * — keeps the separator, the digit order and the 12-or-24-hour choice the
 * user's own, and a 24-hour locale simply comes back with no meridiem at all.
 *
 * The space before AM/PM is not always a space: current ICU builds emit a
 * narrow no-break U+202F there, which is why this matches on `\s` rather than
 * on a literal.
 *
 * Only a trailing marker is recognised, which is where every Latin locale puts
 * it. A locale that leads with one keeps it on the clock, where it is at least
 * still legible.
 */
export function splitTime(stamp: string): { clock: string; meridiem: string } {
  const marker = stamp.match(/\s*([AP]\.?M\.?)$/i);
  if (!marker || marker.index === undefined) return { clock: stamp, meridiem: "" };

  return {
    clock: stamp.slice(0, marker.index),
    meridiem: marker[1].toLowerCase().replace(/\./g, ""),
  };
}

/**
 * An executable's file name, lowercased — the key a pinned app and a running
 * window are matched on.
 *
 * Lowercased because Windows paths are case-insensitive and the two sides
 * arrive from different APIs, which do not agree on case even for the same
 * file. The name rather than the whole path because a shortcut resolves to one
 * spelling of a path and a running process reports another — a redirected
 * Program Files, a junction, a drive substitution — and the file name survives
 * all three.
 *
 * Anything that is not an executable comes back empty, which is a deliberate
 * "no answer" rather than a wrong one: a packaged app is pinned by its
 * AppUserModelID, which shares nothing with the exe its windows belong to, so
 * a Store app is simply never matched instead of being matched by accident.
 */
export function exeName(path: string): string {
  const name = (path.split(SEPARATOR).pop() ?? "").toLowerCase();
  return name.endsWith(".exe") ? name : "";
}

/**
 * Whether a pinned app is one of the ones currently running.
 *
 * Two kinds of pin, matched two ways, because they name their app in two
 * different languages.
 *
 * An ordinary app is pinned by a path, and matched on the executable's file
 * name — a shortcut resolves to one spelling of a path and a running process
 * reports another, and the file name is the part that survives both.
 *
 * A packaged app is pinned by its AppUserModelID, which shares nothing with any
 * executable: `Claude_pzs8sxrjxfjjc!Claude`. But Windows installs the package
 * under a folder built from the same two halves —
 * `…/WindowsApps/Claude_0.13.0.0_x64__pzs8sxrjxfjjc/Claude.exe` — so the family
 * name and the publisher id are both there in the running process's own path.
 * That is what this looks for, and it is why a Store app can be told apart from
 * another app of the same name: the publisher id is unique to the signer.
 *
 * The one case this cannot see is a true UWP app whose window belongs to
 * `ApplicationFrameHost.exe` rather than to the package — the window and the
 * process genuinely are different programs there, and nothing in a path can
 * bridge that.
 */
export function isRunning(target: string, running: readonly string[]): boolean {
  const exe = exeName(target);
  if (exe) return running.some((path) => exeName(path) === exe);

  const family = target.split("!")[0].toLowerCase();
  const cut = family.lastIndexOf("_");
  // No underscore, or nothing either side of it: not an AppUserModelID.
  if (cut < 1 || cut === family.length - 1) return false;

  const name = family.slice(0, cut);
  const publisher = family.slice(cut + 1);

  return running.some((path) =>
    path
      .toLowerCase()
      .split(SEPARATOR)
      .some((segment) => segment.startsWith(`${name}_`) && segment.endsWith(`__${publisher}`)),
  );
}

/**
 * How big each launch tile is, for a row of `columns` of them across
 * `available` pixels.
 *
 * The row length is a density control, not just a count: asking for more tiles
 * makes each one smaller rather than pushing the extras onto a second row. So
 * the width is divided, the gaps are taken out, and the result is floored to a
 * whole pixel — a fractional tile leaves a seam down one edge of a rounded
 * square at these sizes.
 *
 * Capped at both ends. Three tiles across a 360px card would otherwise be a
 * hundred pixels each — a launch strip is a strip, and a tile bigger than its
 * own icon has room for is just a large empty square. Fifteen would be fourteen
 * pixels each, which is smaller than the icon inside it; past the floor the
 * caller is expected to give the strip more room rather than draw tiles nobody
 * can hit. A row that does not fill the width is the honest outcome of asking
 * for very few.
 */
export function tileSize(
  columns: number,
  available: number,
  gap: number,
  max: number,
  min = 1,
): number {
  const across = Math.max(1, Math.floor(columns));
  const each = (available - gap * (across - 1)) / across;
  return Math.max(min, Math.min(max, Math.floor(each)));
}

/**
 * A network rate, in the unit that makes it readable.
 *
 * Kilobytes below a megabyte and megabytes above, both binary — the same 1024
 * `formatGb` counts in, because two units in one card that disagree about what
 * a kilo is would be worse than either choice on its own.
 *
 * Anything under a kilobyte a second reads as zero. A widget's answer here is
 * "is anything moving", and four hundred bytes a second is a machine at rest
 * talking to itself.
 */
export function formatRate(bytesPerSecond: number): string {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond < 1024) return "0 KB/s";

  const kb = bytesPerSecond / 1024;
  if (kb < 1024) return `${Math.round(kb)} KB/s`;

  const mb = kb / 1024;
  // One decimal up to a hundred, none past it — the same rule storage follows.
  return mb >= 100 ? `${Math.round(mb)} MB/s` : `${mb.toFixed(1)} MB/s`;
}


/**
 * Where a task's due time stands relative to now.
 *
 * Three states rather than a number of minutes, because three is all the card
 * can draw: a colour for one that has passed, an emphasis for one due today,
 * and nothing at all for the rest. A task with no time on it is a to-do and has
 * no state — that is the whole difference between the two kinds.
 */
export type DueState = "overdue" | "today" | "upcoming";

export function dueState(dueMs: number | undefined, now: number): DueState | null {
  if (dueMs === undefined) return null;
  if (dueMs <= now) return "overdue";
  return sameDay(new Date(dueMs), new Date(now)) ? "today" : "upcoming";
}

/**
 * A due time, in the shortest form that still says which one it is.
 *
 * Today and tomorrow are named rather than dated, because "tomorrow" is what a
 * person would say and a date makes them count. Inside the coming week it is
 * the weekday, which is the same reasoning one step out. Past that a date is
 * the only thing that identifies the day, and the year is dropped unless it is
 * not this one — a reminder eleven months out is rare enough to be worth the
 * extra characters, and one three days out must not spend them.
 */
export function formatDue(dueMs: number, now: number): string {
  const due = new Date(dueMs);
  const today = new Date(now);
  const time = due.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

  if (sameDay(due, today)) return time;

  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);
  if (sameDay(due, tomorrow)) return `Tomorrow ${time}`;

  // Midnight to midnight, so "within a week" counts days rather than the 168
  // hours from now — a reminder at 9am next Monday set on Sunday evening is six
  // days away by the clock and five by the calendar, and the weekday is what
  // reads right for both.
  const midnight = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const dueMidnight = new Date(due.getFullYear(), due.getMonth(), due.getDate());
  const days = Math.round((dueMidnight.getTime() - midnight.getTime()) / 86_400_000);
  if (days > 0 && days < 7) return due.toLocaleDateString([], { weekday: "short" });

  return due.toLocaleDateString([], {
    day: "numeric",
    month: "short",
    ...(due.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }),
  });
}

/**
 * The list in the order the card draws it.
 *
 * Open before done, because a finished task is a record and an open one is a
 * question. Inside the open half, timed before untimed and soonest first: a
 * reminder is the thing with a deadline and a to-do is the thing without, so a
 * list that mixed them by insertion order would bury the only two entries that
 * are actually about to matter.
 *
 * Done items keep the order they were given, which is the order they were
 * added — there is no completion time recorded, and inventing one from the
 * order they happen to sit in would be a guess wearing a timestamp.
 */
export function sortTasks<T extends { done: boolean; due_ms?: number }>(tasks: readonly T[]): T[] {
  return [...tasks].sort((a, b) => {
    if (a.done !== b.done) return a.done ? 1 : -1;
    if (a.done) return 0;
    if (a.due_ms === undefined && b.due_ms === undefined) return 0;
    if (a.due_ms === undefined) return 1;
    if (b.due_ms === undefined) return -1;
    return a.due_ms - b.due_ms;
  });
}

/**
 * A position in a track, as a clock.
 *
 * `m:ss` under an hour and `h:mm:ss` over it, which is what every player prints
 * and therefore what a person reads without thinking. Seconds are floored, not
 * rounded: a clock that reaches 3:32 on a 3:32 track before the track ends has
 * counted past the end, and the one place this is read is beside a bar that has
 * not finished either.
 */
export function formatClock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const s = total % 60;
  const m = Math.floor(total / 60) % 60;
  const h = Math.floor(total / 3600);
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}
