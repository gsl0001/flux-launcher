import { useCallback, useEffect, useState } from "react";

import { useNotify } from "../../../lib/notify";
import useVisiblePoll from "../../../lib/useVisiblePoll";
import {
  getMediaArt,
  getNowPlaying,
  mediaControl,
  type MediaAction,
  type ModuleSize,
  type NowPlaying,
} from "../../../lib/commands";

/** Slower than the meters: a track changes in minutes, not seconds. */
const MEDIA_POLL_MS = 3000;

const PLAY_D = "M8 5.5v13l11-6.5z";
const PAUSE_D = "M8 5h3v14H8zM13 5h3v14h-3z";
const NEXT_D = "M6 5.5v13l9-6.5zM17 5v14";
const PREVIOUS_D = "M18 5.5v13l-9-6.5zM7 5v14";

/**
 * Now Playing. Wide is the track and play/pause; large adds the cover and the
 * skip buttons. The cover is fetched once per track, not once per poll.
 */
export function MediaModule({ size }: { size: ModuleSize }) {
  const notify = useNotify();
  const [now, setNow] = useState<NowPlaying | null>(null);
  const [art, setArt] = useState<string | null>(null);
  // False until the first poll has answered, so a showing does not open on
  // "Nothing playing" and then swap it for the track.
  const [loaded, setLoaded] = useState(false);

  const poll = useCallback(async () => {
    try {
      setNow(await getNowPlaying());
    } catch (e) {
      console.error("flux: now playing failed", e);
      setNow(null);
      throw e;
    } finally {
      setLoaded(true);
    }
  }, []);

  useVisiblePoll(poll, MEDIA_POLL_MS);

  const title = now?.title ?? "";
  const artist = now?.artist ?? "";
  useEffect(() => {
    // Cleared first, so a new track never shows the previous cover while its own
    // is fetched. The artist is a key too: two tracks can share a title.
    setArt(null);
    if (size !== "large" || !title) return;
    let live = true;
    getMediaArt().then(
      (cover) => {
        if (live) setArt(cover);
      },
      () => {
        if (live) setArt(null);
      },
    );
    return () => {
      live = false;
    };
  }, [title, artist, size]);

  const send = (action: MediaAction) =>
    mediaControl(action).then(
      () => poll().catch(() => {}),
      (e) => {
        console.error("flux: media control failed", action, e);
        notify("The player did not respond.");
      },
    );

  if (!now) {
    if (!loaded) return <div className="h-full w-full" />;
    return (
      <div className="flex h-full w-full items-center px-3 text-xs text-[var(--text-tertiary)]">
        Nothing playing
      </div>
    );
  }

  const track = (
    <div className="min-w-0 flex-1">
      <p className="truncate text-xs font-medium text-[var(--text-primary)]" title={now.title}>
        {now.title}
      </p>
      {now.artist && (
        <p className="truncate text-[11px] text-[var(--text-tertiary)]">{now.artist}</p>
      )}
    </div>
  );
  const playPause = (
    <MediaButton
      label={now.playing ? "Pause" : "Play"}
      d={now.playing ? PAUSE_D : PLAY_D}
      onClick={() => void send("playpause")}
    />
  );

  if (size !== "large") {
    return (
      <div className="flex h-full w-full items-center gap-2 px-3">
        {track}
        {playPause}
      </div>
    );
  }

  return (
    <div className="flex h-full w-full flex-col justify-center gap-2 p-3">
      <div className="flex items-center gap-2">
        <div className="h-10 w-10 shrink-0 overflow-hidden rounded-lg bg-white/5">
          {art && (
            <img src={art} alt="" draggable={false} className="h-full w-full object-cover" />
          )}
        </div>
        {track}
      </div>
      <div className="flex items-center justify-center gap-1">
        <MediaButton
          label="Previous"
          d={PREVIOUS_D}
          disabled={!now.can_previous}
          onClick={() => void send("previous")}
        />
        {playPause}
        <MediaButton
          label="Next"
          d={NEXT_D}
          disabled={!now.can_next}
          onClick={() => void send("next")}
        />
      </div>
    </div>
  );
}

function MediaButton({
  label,
  d,
  disabled = false,
  onClick,
}: {
  label: string;
  d: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      data-lpart="module-control"
      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[var(--text-secondary)] transition hover:bg-white/10 hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:text-[var(--text-tertiary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
    >
      <svg
        viewBox="0 0 24 24"
        fill="currentColor"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
        aria-hidden="true"
        className="h-3.5 w-3.5"
      >
        <path d={d} />
      </svg>
    </button>
  );
}
