//! What is playing, wherever it is playing from.
//!
//! Windows keeps one list of media sessions for the whole machine — the same
//! one behind the flyout the volume keys raise — and any app that registers
//! transport controls appears in it: Spotify, a browser tab, a video player,
//! the Music app. So this asks the OS rather than any particular program, and
//! a card built on it needs no integration with anything.
//!
//! The awkward part is threading, and it is worth stating once. These are WinRT
//! calls, so they need a COM apartment; an apartment belongs to a *thread*. They
//! are also asynchronous, and `windows-future` 0.3 dropped the blocking `get()`
//! in favour of `.await`. Awaiting them on Tauri's runtime would put the two
//! facts in conflict: a future may resume on a different worker than it started
//! on, and the calls after the await would then run on a thread that was never
//! initialised. So everything here happens on one blocking thread that takes an
//! apartment and drives the operations to completion itself.

use std::future::{Future, IntoFuture};
use std::pin::pin;
use std::sync::Arc;
use std::task::{Context, Poll, Wake, Waker};

use serde::Serialize;
use windows::Media::Control::{
    GlobalSystemMediaTransportControlsSession as Session,
    GlobalSystemMediaTransportControlsSessionManager as Manager,
    GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
};

use crate::actions::ComGuard;

/// Wakes the one thread that is waiting on a future.
struct ThreadWaker(std::thread::Thread);

impl Wake for ThreadWaker {
    fn wake(self: Arc<Self>) {
        self.0.unpark();
    }
    fn wake_by_ref(self: &Arc<Self>) {
        self.0.unpark();
    }
}

/// Drives `future` to completion on the calling thread and nowhere else.
///
/// A dozen lines rather than a dependency, and rather than a runtime's own
/// `block_on`, because the point is *which* thread runs the rest of the work —
/// see the note at the top of this file. Parking is the whole mechanism: the
/// completion callback wakes this thread, and nothing else ever polls.
#[cfg(test)]
pub(crate) fn block_on<F: Future>(future: F) -> F::Output {
    block_on_until(future, None).expect("no deadline, so it only returns when ready")
}

/// `block_on` with an optional deadline; `None` once it has passed.
fn block_on_until<F: Future>(future: F, deadline: Option<std::time::Instant>) -> Option<F::Output> {
    let mut future = pin!(future);
    let waker = Waker::from(Arc::new(ThreadWaker(std::thread::current())));
    let mut context = Context::from_waker(&waker);
    loop {
        match future.as_mut().poll(&mut context) {
            Poll::Ready(value) => return Some(value),
            // A spurious unpark only costs one extra poll, which is why this is
            // a loop and not a single park.
            Poll::Pending => match deadline {
                None => std::thread::park(),
                Some(deadline) => {
                    let left = deadline.saturating_duration_since(std::time::Instant::now());
                    if left.is_zero() {
                        return None;
                    }
                    std::thread::park_timeout(left);
                }
            },
        }
    }
}

/// How long one WinRT answer is waited for.
///
/// These operations are answered by a system service, and a service that has
/// hung never answers. The cards that ask poll every few seconds, so an
/// unbounded wait parked one pool thread per poll until the pool was gone and
/// every other command queued behind it.
const WINRT_DEADLINE: std::time::Duration = std::time::Duration::from_secs(3);

/// Drives one WinRT operation to completion on the calling thread, or gives up
/// at `WINRT_DEADLINE` with an error the caller already handles as "no answer".
pub(crate) fn wait<T, F>(future: F) -> windows::core::Result<T>
where
    F: Future<Output = windows::core::Result<T>>,
{
    wait_until(future, std::time::Instant::now() + WINRT_DEADLINE)
}

fn wait_until<T, F>(future: F, deadline: std::time::Instant) -> windows::core::Result<T>
where
    F: Future<Output = windows::core::Result<T>>,
{
    block_on_until(future, Some(deadline)).unwrap_or_else(|| {
        // ERROR_TIMEOUT as an HRESULT.
        Err(windows::core::Error::new(
            windows::core::HRESULT(0x8007_05B4_u32 as i32),
            "the system did not answer in time",
        ))
    })
}

/// Runs `work` on a blocking thread that owns a COM apartment.
///
/// The guard is taken and dropped inside that one thread, so the apartment
/// exists for exactly as long as the calls that need it and belongs to the
/// thread making them.
async fn on_apartment<T, F>(work: F) -> Result<T, String>
where
    F: FnOnce() -> Result<T, String> + Send + 'static,
    T: Send + 'static,
{
    tauri::async_runtime::spawn_blocking(move || {
        let com = ComGuard::new();
        // Refused rather than attempted. `block_on` below waits by parking the
        // thread, which is correct in the multithreaded apartment — the
        // completion arrives on a pool thread and unparks this one — and a trap
        // in a single-threaded one, where completions are delivered through a
        // message pump that a parked thread is not running. It would wait for a
        // wake that cannot come, forever, holding a thread from a pool that
        // does not get it back. One failed reading is the cheaper answer.
        if !com.multithreaded() {
            return Err("this thread is not in the multithreaded apartment".into());
        }
        work()
    })
    .await
    .unwrap_or_else(|e| Err(format!("the media worker went away: {e}")))
}

/// One line of "this is playing", and what may be done about it.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct NowPlaying {
    pub title: String,
    /// Empty rather than absent: plenty of sessions carry a title and no
    /// artist — a video, a podcast episode, a browser tab — and the card
    /// simply draws one line instead of two.
    pub artist: String,
    pub playing: bool,
    /// Whether the session says each transport is usable right now. A live
    /// stream has no previous track, and a card that draws a live-looking
    /// button for one is a card that lies about what it can do.
    pub can_next: bool,
    pub can_previous: bool,
    /// Which app it is coming from, as the shell knows it. Shown so "Paused"
    /// is attributable — three things can be paused at once and only one of
    /// them is the one you meant.
    pub source: String,
    /// Where the track is and how long it runs, in seconds. Both zero when the
    /// session publishes no timeline — plenty do not, and a progress line drawn
    /// from nothing would be a bar that never moves rather than an absent one.
    pub position_s: f64,
    pub duration_s: f64,
}

/// WinRT counts in hundred-nanosecond ticks; a card counts in seconds.
fn seconds(span: windows::Foundation::TimeSpan) -> f64 {
    span.Duration as f64 / 10_000_000.0
}

/// The session Windows considers current, or `None` when nothing is playing.
///
/// Nothing playing is the ordinary case, not a failure: `GetCurrentSession`
/// errors when the list is empty, and so does asking for the manager at all on
/// a machine with the feature switched off. Both mean the card draws its quiet
/// state rather than a complaint.
fn current() -> Option<Session> {
    let manager = wait(Manager::RequestAsync().ok()?.into_future()).ok()?;
    manager.GetCurrentSession().ok()
}

/// A WinRT string that came back empty or failed to read is the same answer
/// here — nothing to print — so both collapse to an empty `String`.
fn text(value: windows::core::Result<windows::core::HSTRING>) -> String {
    value.map(|s| s.to_string()).unwrap_or_default()
}

fn read() -> Result<Option<NowPlaying>, String> {
    let Some(session) = current() else {
        return Ok(None);
    };

    // Properties and playback state are separate round trips and either can
    // fail on a session that ended between them; a half-read session is
    // "nothing playing" rather than an error the card would have to explain.
    let Ok(props) = session
        .TryGetMediaPropertiesAsync()
        .map(IntoFuture::into_future)
        .map(wait)
        .and_then(|r| r)
    else {
        return Ok(None);
    };
    let Ok(info) = session.GetPlaybackInfo() else {
        return Ok(None);
    };

    let title = text(props.Title());
    // A session with no title is one there is nothing to say about — some apps
    // hold a registration open while idle — so it reads as nothing playing.
    if title.trim().is_empty() {
        return Ok(None);
    }

    // The controls sit one level below the playback info, and a session that
    // will not report them is one whose buttons are all drawn dead.
    let controls = info.Controls().ok();
    let timeline = session.GetTimelineProperties().ok().and_then(|t| {
        let (position, end) = (t.Position().ok()?, t.EndTime().ok()?);
        Some((seconds(position), seconds(end)))
    });
    Ok(Some(NowPlaying {
        title,
        artist: text(props.Artist()),
        playing: info
            .PlaybackStatus()
            .map(|status| status == Status::Playing)
            .unwrap_or(false),
        can_next: controls
            .as_ref()
            .and_then(|c| c.IsNextEnabled().ok())
            .unwrap_or(false),
        can_previous: controls
            .as_ref()
            .and_then(|c| c.IsPreviousEnabled().ok())
            .unwrap_or(false),
        source: text(session.SourceAppUserModelId()),
        // A session that will not report a timeline is not an error: live
        // streams have no length, and some apps simply never publish one.
        position_s: timeline.as_ref().map_or(0.0, |t| t.0),
        duration_s: timeline.as_ref().map_or(0.0, |t| t.1),
    }))
}

/// The cover, as a data URL, or `None` when the session carries none.
///
/// Its own command rather than a field on the poll above, because the two move
/// at completely different rates: the position changes every second and the art
/// changes when the track does. Sending sixty kilobytes of base64 across the
/// bridge every three seconds to redraw a picture that has not changed would be
/// most of what this card costs.
#[tauri::command]
pub async fn get_media_art() -> Result<Option<String>, String> {
    on_apartment(read_art).await
}

fn read_art() -> Result<Option<String>, String> {
    use windows::Storage::Streams::DataReader;

    let Some(session) = current() else {
        return Ok(None);
    };
    let Ok(props) = session
        .TryGetMediaPropertiesAsync()
        .map(IntoFuture::into_future)
        .map(wait)
        .and_then(|r| r)
    else {
        return Ok(None);
    };

    // Every step here is allowed to come to nothing: a session may carry no
    // thumbnail at all, and the card simply draws its own placeholder.
    let Ok(reference) = props.Thumbnail() else {
        return Ok(None);
    };
    let Ok(stream) = reference
        .OpenReadAsync()
        .map(IntoFuture::into_future)
        .map(wait)
        .and_then(|r| r)
    else {
        return Ok(None);
    };

    let Ok(size) = stream.Size() else {
        return Ok(None);
    };
    // A cover is tens of kilobytes. Anything past a megabyte is not artwork,
    // and it would be crossing the IPC bridge base64-encoded.
    if size == 0 || size > 1_000_000 {
        return Ok(None);
    }

    let Ok(reader) = DataReader::CreateDataReader(&stream) else {
        return Ok(None);
    };
    // What `LoadAsync` actually buffered, which is not necessarily what it was
    // asked for: it is allowed to come back short, and it does at the end of a
    // stream. Sizing the buffer from `Size()` and reading the whole of it then
    // fails inside `ReadBytes` — the cover simply never appears and nothing
    // says why. Read what is there instead.
    let Ok(loaded) = reader
        .LoadAsync(size as u32)
        .map(IntoFuture::into_future)
        .map(wait)
        .and_then(|r| r)
    else {
        return Ok(None);
    };
    if loaded == 0 {
        return Ok(None);
    }

    let mut bytes = vec![0u8; loaded as usize];
    if reader.ReadBytes(&mut bytes).is_err() {
        return Ok(None);
    }

    // The stream knows what it is holding; falling back to JPEG rather than
    // guessing from the bytes, because every player tested serves one.
    let mime = stream
        .ContentType()
        .map(|t| t.to_string())
        .ok()
        .filter(|t| t.starts_with("image/"))
        .unwrap_or_else(|| "image/jpeg".to_string());

    use base64::Engine;
    let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(Some(format!("data:{mime};base64,{encoded}")))
}

/// What is playing now.
#[tauri::command]
pub async fn get_now_playing() -> Result<Option<NowPlaying>, String> {
    on_apartment(read).await
}

/// Which transport a request names. Resolved before anything else happens, so
/// a typo on this side of the bridge is refused the same way whether or not
/// something happens to be playing at the time.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Transport {
    PlayPause,
    Next,
    Previous,
}

fn transport(action: &str) -> Result<Transport, String> {
    match action {
        "playpause" => Ok(Transport::PlayPause),
        "next" => Ok(Transport::Next),
        "previous" => Ok(Transport::Previous),
        other => Err(format!("unknown media action: {other}")),
    }
}

fn send(transport: Transport) -> Result<(), String> {
    let Some(session) = current() else {
        return Err("nothing is playing".into());
    };

    // Each of these answers `false` when the app refused the request — a stream
    // with nothing before it, a session that closed while the pointer was
    // travelling — which is worth saying but is not a condition the user can
    // act on, so it reads as "that did not take".
    let asked = match transport {
        Transport::PlayPause => session.TryTogglePlayPauseAsync(),
        Transport::Next => session.TrySkipNextAsync(),
        Transport::Previous => session.TrySkipPreviousAsync(),
    };
    let took = asked
        .map(IntoFuture::into_future)
        .map(wait)
        .and_then(|r| r)
        .map_err(|e| format!("{transport:?} failed: {e}"))?;

    if took {
        Ok(())
    } else {
        Err(format!("the app that is playing refused {transport:?}"))
    }
}

/// The three transports, by name.
///
/// A string rather than three commands because they are one gesture with three
/// targets, and the frontend has one button row that maps to it.
#[tauri::command]
pub async fn media_control(action: String) -> Result<(), String> {
    let transport = transport(&action)?;
    on_apartment(move || send(transport)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The names the frontend's button row sends, and the refusal for anything
    /// else — checked before a session is asked for, so this holds on a machine
    /// with nothing playing, which is what a build server is.
    #[test]
    fn transports_resolve_by_name_and_nothing_else_does() {
        assert_eq!(transport("playpause"), Ok(Transport::PlayPause));
        assert_eq!(transport("next"), Ok(Transport::Next));
        assert_eq!(transport("previous"), Ok(Transport::Previous));

        for bad in ["", "PlayPause", "stop", "explode", "play pause"] {
            assert!(
                transport(bad).is_err(),
                "{bad:?} should not resolve to a transport"
            );
        }
    }

    /// A service that never answers costs one deadline, not a thread for the
    /// rest of the session.
    #[test]
    fn a_wait_that_is_never_answered_gives_up_at_its_deadline() {
        let started = std::time::Instant::now();
        let answer = wait_until(
            std::future::pending::<windows::core::Result<()>>(),
            started + std::time::Duration::from_millis(60),
        );
        assert!(answer.is_err());
        assert!(started.elapsed() >= std::time::Duration::from_millis(60));
        assert!(started.elapsed() < std::time::Duration::from_secs(2));
    }

    /// The parking executor, on the only case it exists for: a future that is
    /// not ready when it is first polled and is woken from another thread. A
    /// future that is ready immediately never parks and would test nothing.
    ///
    /// If this ever hangs, `block_on` has stopped waking the thread it parked —
    /// which in the app looks like the media card freezing its own window.
    #[test]
    fn block_on_parks_until_another_thread_wakes_it() {
        // The flag and the waker under one lock, not two: read separately, the
        // waking thread can set the flag between this future's check and its
        // store, take a `None` waker, and leave the parked thread there for
        // good. That race is the whole reason this is a single mutex.
        #[derive(Default)]
        struct Signal(std::sync::Mutex<(bool, Option<Waker>)>);

        struct Wait(Arc<Signal>);
        impl Future for Wait {
            type Output = ();
            fn poll(self: std::pin::Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<()> {
                let mut state = self.0 .0.lock().unwrap();
                if state.0 {
                    return Poll::Ready(());
                }
                state.1 = Some(cx.waker().clone());
                Poll::Pending
            }
        }

        let signal = Arc::new(Signal::default());
        let far = Arc::clone(&signal);
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(50));
            let waker = {
                let mut state = far.0.lock().unwrap();
                state.0 = true;
                state.1.take()
            };
            if let Some(waker) = waker {
                waker.wake();
            }
        });

        let started = std::time::Instant::now();
        block_on(Wait(signal));
        assert!(
            started.elapsed() >= std::time::Duration::from_millis(40),
            "it came back before the other thread had woken it, so it never parked"
        );
    }

    /// Asks the real machine, so it is opt-in: start something playing and run
    /// `cargo test media -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn reads_this_machine() {
        let _com = ComGuard::new();
        match read() {
            Ok(Some(now)) => println!(
                "{} — {} [{}] playing={} next={} prev={}",
                now.title, now.artist, now.source, now.playing, now.can_next, now.can_previous
            ),
            Ok(None) => println!("nothing playing — start something and run this again"),
            Err(e) => panic!("reading a session should not error outright: {e}"),
        }
    }
}
