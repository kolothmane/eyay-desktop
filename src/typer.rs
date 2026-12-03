use enigo::{Enigo, Keyboard, Settings};
use rand::Rng;
use std::sync::{
    atomic::{AtomicBool, AtomicUsize, Ordering},
    Arc, Mutex,
};
use std::thread;
use std::time::Duration;

/// Human-like typing engine with pause / resume support via the same hotkey.
pub struct HumanTyper {
    /// Shared state
    pub is_typing: Arc<AtomicBool>,
    pub is_paused: Arc<AtomicBool>,
    pub progress: Arc<AtomicUsize>,
    text: Arc<Mutex<Option<String>>>,
    /// WPM range
    min_wpm: u32,
    max_wpm: u32,
}

impl HumanTyper {
    pub fn new(min_wpm: u32, max_wpm: u32) -> Self {
        Self {
            is_typing: Arc::new(AtomicBool::new(false)),
            is_paused: Arc::new(AtomicBool::new(false)),
            progress: Arc::new(AtomicUsize::new(0)),
            text: Arc::new(Mutex::new(None)),
            min_wpm,
            max_wpm,
        }
    }

    /// Load text to type (resets progress if new text)
    pub fn set_text(&self, text: String) {
        let mut guard = self.text.lock().unwrap();
        *guard = Some(text);
        self.progress.store(0, Ordering::SeqCst);
        self.is_paused.store(false, Ordering::SeqCst);
    }

    /// Toggle: start / pause / resume
    pub fn toggle(&self) {
        if !self.is_typing.load(Ordering::SeqCst) {
            // Start
            self.start();
        } else if self.is_paused.load(Ordering::SeqCst) {
            // Resume
            self.is_paused.store(false, Ordering::SeqCst);
            log::info!("Typer: resumed");
        } else {
            // Pause
            self.is_paused.store(true, Ordering::SeqCst);
            log::info!("Typer: paused");
        }
    }

    fn start(&self) {
        let text_guard = self.text.lock().unwrap();
        let Some(ref full_text) = *text_guard else {
            log::warn!("Typer: no text loaded");
            return;
        };
        if full_text.is_empty() {
            return;
        }

        let text = full_text.clone();
        drop(text_guard);

        self.is_typing.store(true, Ordering::SeqCst);
        self.is_paused.store(false, Ordering::SeqCst);

        let is_typing = self.is_typing.clone();
        let is_paused = self.is_paused.clone();
        let progress = self.progress.clone();
        let min_wpm = self.min_wpm;
        let max_wpm = self.max_wpm;

        thread::spawn(move || {
            let mut enigo = match Enigo::new(&Settings::default()) {
                Ok(e) => e,
                Err(e) => {
                    log::error!("Failed to init enigo: {}", e);
                    is_typing.store(false, Ordering::SeqCst);
                    return;
                }
            };

            let chars: Vec<char> = text.chars().collect();
            let total = chars.len();
            let mut idx = progress.load(Ordering::SeqCst);

            log::info!("Typer: starting at progress {}/{}", idx, total);

            while idx < total {
                // Pause handling
                while is_paused.load(Ordering::SeqCst) {
                    if !is_typing.load(Ordering::SeqCst) {
                        // Fully stopped
                        return;
                    }
                    thread::sleep(Duration::from_millis(50));
                }

                if !is_typing.load(Ordering::SeqCst) {
                    break;
                }

                let ch = chars[idx];

                // Type the character
                if let Err(e) = enigo.text(&ch.to_string()) {
                    log::error!("Type error: {}", e);
                }

                idx += 1;
                progress.store(idx, Ordering::SeqCst);

                // Human-like delay
                let delay_ms = human_delay_ms(min_wpm, max_wpm, ch);
                thread::sleep(Duration::from_millis(delay_ms));
            }

            is_typing.store(false, Ordering::SeqCst);
            is_paused.store(false, Ordering::SeqCst);
            log::info!("Typer: finished");
        });
    }

    pub fn stop(&self) {
        self.is_typing.store(false, Ordering::SeqCst);
        self.is_paused.store(false, Ordering::SeqCst);
    }

    pub fn is_active(&self) -> bool {
        self.is_typing.load(Ordering::SeqCst)
    }
}

/// Calculate a human-like delay in milliseconds for one character.
fn human_delay_ms(min_wpm: u32, max_wpm: u32, ch: char) -> u64 {
    let mut rng = rand::thread_rng();

    // Base WPM → ms per character (avg word = 5 chars)
    let wpm = rng.gen_range(min_wpm..=max_wpm) as f64;
    let cpm = wpm * 5.0; // characters per minute
    let base_ms = 60_000.0 / cpm;

    // Variance ±30%
    let variance = rng.gen_range(0.70..1.30);
    let mut delay = base_ms * variance;

    // Longer pauses on punctuation / spaces (human hesitation)
    match ch {
        '.' | '!' | '?' => delay *= rng.gen_range(2.5..4.5),
        ',' | ';' | ':' => delay *= rng.gen_range(1.6..2.8),
        ' ' => delay *= rng.gen_range(1.1..1.7),
        '\n' => delay *= rng.gen_range(3.0..6.0),
        _ => {}
    }

    // Occasional longer "thinking" pause (≈ 4% chance)
    if rng.gen_bool(0.04) {
        delay += rng.gen_range(180.0..520.0);
    }

    delay.clamp(18.0, 1200.0) as u64
}
