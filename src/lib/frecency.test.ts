import { describe, expect, it } from "vitest";

import { BOOST_CAP, boost, decay, rankByFrecency } from "./frecency";
import type { Usage } from "./frecency";

const DAY = 86_400_000;
const NOW = 1_700_000_000_000;

describe("decay", () => {
  it("weights by age bucket", () => {
    expect(decay(0)).toBe(1);
    expect(decay(DAY - 1)).toBe(1);
    expect(decay(DAY)).toBe(0.7);
    expect(decay(7 * DAY - 1)).toBe(0.7);
    expect(decay(7 * DAY)).toBe(0.4);
    expect(decay(30 * DAY - 1)).toBe(0.4);
    expect(decay(30 * DAY)).toBe(0.15);
    expect(decay(365 * DAY)).toBe(0.15);
  });
});

describe("boost", () => {
  it("is zero for something never launched", () => {
    expect(boost(undefined, NOW)).toBe(0);
  });

  it("grows with count and shrinks with age", () => {
    const fresh = boost({ count: 3, last_used_ms: NOW }, NOW);
    const stale = boost({ count: 3, last_used_ms: NOW - 60 * DAY }, NOW);
    expect(fresh).toBeGreaterThan(stale);
    expect(stale).toBeGreaterThan(0);
  });

  it("never exceeds the cap, however heavily used", () => {
    expect(boost({ count: 10_000, last_used_ms: NOW }, NOW)).toBe(BOOST_CAP);
  });

  it("treats a clock that ran backwards as brand new rather than ancient", () => {
    // A timestamp in the future would otherwise produce a negative age. The
    // expected value is one launch at full freshness under the log curve.
    expect(boost({ count: 1, last_used_ms: NOW + DAY }, NOW)).toBe(5 * Math.log2(2) * decay(0));
  });
});

describe("rankByFrecency", () => {
  const usage: Usage = { "app:b": { count: 5, last_used_ms: NOW } };

  it("breaks a tie in favour of what you actually launch", () => {
    const ranked = rankByFrecency(
      [
        { item: "app:a", score: 10 },
        { item: "app:b", score: 10 },
      ],
      (k) => k,
      usage,
      NOW,
    );
    expect(ranked).toEqual(["app:b", "app:a"]);
  });

  it("does not let usage overturn a clearly better match", () => {
    const ranked = rankByFrecency(
      [
        { item: "app:a", score: 40 },
        { item: "app:b", score: 10 },
      ],
      (k) => k,
      usage,
      NOW,
    );
    expect(ranked).toEqual(["app:a", "app:b"]);
  });

  it("lets a well-used entry beat a slightly better match", () => {
    const scored = [
      { item: "unused", score: 24 },
      { item: "daily", score: 20 },
    ];
    const usage = { daily: { count: 8, last_used_ms: 1_000 } };

    expect(rankByFrecency(scored, (s) => s, usage, 1_000)).toEqual(["daily", "unused"]);
  });

  it("is stable for entries with nothing to separate them", () => {
    const ranked = rankByFrecency(
      [
        { item: "app:x", score: 5 },
        { item: "app:y", score: 5 },
      ],
      (k) => k,
      {},
      NOW,
    );
    expect(ranked).toEqual(["app:x", "app:y"]);
  });
});
