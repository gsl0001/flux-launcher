// @vitest-environment jsdom
//
// PR-8: what the weather card asks Open-Meteo, and when.
//
// The place name is the user's approximate location, so the number of requests
// is not a performance detail — every one of them names where they live. A card
// that fetched on every value of `place` turned typing "Vancouver" into nine
// geocoding requests, eight of them for names the user was only passing through.

import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const setWeatherConnect = vi.fn((_on: boolean) => Promise.resolve());
vi.mock("../lib/commands", async (original) => ({
  ...(await original<typeof import("../lib/commands")>()),
  setWeatherConnect: (on: boolean) => setWeatherConnect(on),
}));

import { WeatherCard } from "./WidgetCards";

const GEOCODED = { results: [{ name: "Vancouver", latitude: 49.25, longitude: -123.1 }] };
const FORECAST = {
  current: {
    temperature_2m: 14,
    weather_code: 0,
    apparent_temperature: 13,
    wind_speed_10m: 9,
    relative_humidity_2m: 70,
  },
  daily: { temperature_2m_max: [17], temperature_2m_min: [9] },
  hourly: { time: [], temperature_2m: [] },
};

const fetched: string[] = [];

beforeEach(() => {
  fetched.length = 0;
  vi.useFakeTimers();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      fetched.push(url);
      return {
        json: async () => (url.includes("geocoding") ? GEOCODED : FORECAST),
      } as Response;
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the weather card", () => {
  it("asks about the name once, after the typing stops", async () => {
    const { rerender } = render(<WeatherCard place="" connected expanded={false} />);
    expect(fetched).toEqual([]);

    // Nine keystrokes, a tenth of a second apart: nobody types slower than the
    // debounce and nobody should be geocoded for the letters in between.
    for (const place of [
      "V",
      "Va",
      "Van",
      "Vanc",
      "Vanco",
      "Vancou",
      "Vancouv",
      "Vancouve",
      "Vancouver",
    ]) {
      rerender(<WeatherCard place={place} connected expanded={false} />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
    }
    expect(fetched).toEqual([]);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });

    const geocodes = fetched.filter((url) => url.includes("geocoding"));
    expect(geocodes.length).toBe(1);
    expect(geocodes[0]).toContain("name=Vancouver");
    expect(fetched.filter((url) => url.includes("forecast")).length).toBe(1);
  });

  /** The card that opens with a place already set does not wait half a second
   *  to show a temperature. */
  /** A place alone sends nothing: the card asks first, and the answer is the
   *  user's to give. */
  it("makes no request until the user has connected, and asks instead", async () => {
    const { getByText, rerender } = render(
      <WeatherCard place="Vancouver" connected={false} expanded={false} />,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fetched).toEqual([]);
    // The prompt is the consent, so it names what the request reveals: the
    // place, and the IP address every web request carries.
    expect(
      getByText(/asks Open-Meteo where Vancouver is.*shows Open-Meteo your IP address/),
    ).toBeTruthy();

    await act(async () => {
      getByText("Connect").click();
    });
    expect(setWeatherConnect).toHaveBeenCalledWith(true);
    // Still nothing: the request waits for the saved answer to come back.
    expect(fetched).toEqual([]);

    rerender(<WeatherCard place="Vancouver" connected expanded={false} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetched.filter((url) => url.includes("geocoding")).length).toBe(1);
  });

  it("stops asking once the user disconnects", async () => {
    const { rerender, getByText } = render(
      <WeatherCard place="Vancouver" connected expanded={false} />,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const before = fetched.length;
    expect(before).toBeGreaterThan(0);

    rerender(<WeatherCard place="Vancouver" connected={false} expanded={false} />);
    await act(async () => {
      // Well past the fifteen-minute refresh.
      await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    });
    expect(fetched.length).toBe(before);
    expect(getByText("Connect")).toBeTruthy();
  });

  it("asks straight away for a place it was mounted with", async () => {
    render(<WeatherCard place="Vancouver" connected expanded={false} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetched.filter((url) => url.includes("geocoding")).length).toBe(1);
  });
});
