//! How busy the graphics adapter is.
//!
//! There is no `sysinfo` for this and no vendor-neutral API that answers it
//! directly: NVML is NVIDIA's alone, and the D3DKMT statistics interface is
//! undocumented. What Windows does publish is a performance counter —
//! `\GPU Engine(*)\Utilization Percentage` — which is the same source Task
//! Manager's own graph reads, and it is there whatever silicon is underneath.
//!
//! Reading it means PDH, which is a two-call protocol with a two-pass buffer,
//! so it lives in its own file rather than in the middle of `stats`.

use windows::core::w;
use windows::Win32::Foundation::{ERROR_SUCCESS, WIN32_ERROR};
use windows::Win32::System::Performance::{
    PdhAddEnglishCounterW, PdhCloseQuery, PdhCollectQueryData, PdhGetFormattedCounterArrayW,
    PdhOpenQueryW, PDH_FMT_COUNTERVALUE_ITEM_W, PDH_FMT_DOUBLE, PDH_HCOUNTER, PDH_HQUERY,
};

/// PDH says "ask again with a bigger buffer" with this, which is the whole
/// point of the first call.
const PDH_MORE_DATA: WIN32_ERROR = WIN32_ERROR(0x800007D2);

/// An open PDH query and the one counter on it.
///
/// The handles are raw pointers, which is what makes this `!Send` by default.
/// The whole `Monitor` this sits in lives behind a `Mutex` in Tauri's state and
/// is only ever touched under that lock, so the promise below is one the lock
/// already keeps.
pub struct Gpu {
    query: PDH_HQUERY,
    counter: PDH_HCOUNTER,
}

unsafe impl Send for Gpu {}

impl Gpu {
    /// Opens the counter, or `None` on a machine that does not publish it.
    ///
    /// A missing counter is not an error worth failing a poll over — plenty of
    /// virtual machines and remote sessions have no GPU engine at all — so
    /// every failure here simply means the card will not draw a GPU row.
    pub fn new() -> Option<Self> {
        // SAFETY: both handles are closed in `Drop`, including on the early
        // return below, where the query is closed before it is dropped.
        unsafe {
            let mut query = PDH_HQUERY::default();
            if PdhOpenQueryW(None, 0, &mut query) != ERROR_SUCCESS.0 {
                return None;
            }

            // The English name explicitly: counter paths are localised, and a
            // German Windows publishes this one under a German name that a
            // hard-coded English path would never match.
            let mut counter = PDH_HCOUNTER::default();
            let path = w!("\\GPU Engine(*)\\Utilization Percentage");
            if PdhAddEnglishCounterW(query, path, 0, &mut counter) != ERROR_SUCCESS.0 {
                let _ = PdhCloseQuery(query);
                return None;
            }

            // The first collection is the baseline. Utilization is a rate, so
            // one sample on its own has nothing to be a rate against — this is
            // the same reason `sysinfo`'s first CPU reading is always zero.
            if PdhCollectQueryData(query) != ERROR_SUCCESS.0 {
                let _ = PdhCloseQuery(query);
                return None;
            }

            Some(Self { query, counter })
        }
    }

    /// The adapter's utilisation now, summed across its engines.
    ///
    /// Summed and then capped, which is an approximation: an adapter runs
    /// several engines (3D, copy, video decode) and a machine can have more
    /// than one adapter, so the honest total can exceed a hundred. Task
    /// Manager's headline number makes a similar choice. What matters for a
    /// widget is "is the GPU working", and this answers that.
    pub fn read(&mut self) -> Option<f32> {
        // SAFETY: the buffer is sized by PDH itself in the first call and only
        // read back as far as the item count PDH reports in the second.
        unsafe {
            if PdhCollectQueryData(self.query) != ERROR_SUCCESS.0 {
                return None;
            }

            let mut size = 0u32;
            let mut count = 0u32;
            let status = PdhGetFormattedCounterArrayW(
                self.counter,
                PDH_FMT_DOUBLE,
                &mut size,
                &mut count,
                None,
            );
            // No instances at all is a legitimate answer — an idle adapter can
            // report none — and it is zero, not a failure.
            if status == ERROR_SUCCESS.0 {
                return Some(0.0);
            }
            if status != PDH_MORE_DATA.0 || size == 0 {
                return None;
            }

            let mut buffer = vec![0u8; size as usize];
            let status = PdhGetFormattedCounterArrayW(
                self.counter,
                PDH_FMT_DOUBLE,
                &mut size,
                &mut count,
                Some(buffer.as_mut_ptr() as *mut PDH_FMT_COUNTERVALUE_ITEM_W),
            );
            if status != ERROR_SUCCESS.0 {
                return None;
            }

            let items = std::slice::from_raw_parts(
                buffer.as_ptr() as *const PDH_FMT_COUNTERVALUE_ITEM_W,
                count as usize,
            );

            let total: f64 = items
                .iter()
                .map(|item| item.FmtValue.Anonymous.doubleValue)
                // A counter that failed to format comes back as something that
                // is not a number; one bad engine must not poison the sum.
                .filter(|value| value.is_finite())
                .sum();

            Some(total.clamp(0.0, 100.0) as f32)
        }
    }
}

impl Drop for Gpu {
    fn drop(&mut self) {
        // SAFETY: the query is opened in `new` and closed exactly once here;
        // closing it releases the counter with it.
        unsafe {
            let _ = PdhCloseQuery(self.query);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Not a unit test — it asks the machine it runs on. Ignored by default so
    /// a build server with no adapter does not fail over it, and run by hand
    /// with `cargo test gpu -- --ignored --nocapture` to see a real number.
    #[test]
    #[ignore]
    fn reads_this_machine() {
        let Some(mut gpu) = Gpu::new() else {
            println!("no GPU counter on this machine — the card will draw no GPU row");
            return;
        };

        // The baseline is taken in `new`; a rate needs a gap to be a rate over.
        std::thread::sleep(std::time::Duration::from_millis(600));
        let reading = gpu.read();
        println!("GPU: {reading:?}");

        let value = reading.expect("a counter that opened should also read");
        assert!(
            (0.0..=100.0).contains(&value),
            "utilisation out of range: {value}"
        );
    }
}
