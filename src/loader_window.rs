use eframe::egui;
use std::sync::{
    atomic::{AtomicU8, Ordering},
    Arc,
};
use std::time::{Duration, Instant};
use winit::platform::windows::EventLoopBuilderExtWindows;

pub struct GenerationLoader {
    state: Arc<AtomicU8>,
}

impl GenerationLoader {
    pub fn start() -> Self {
        let state = Arc::new(AtomicU8::new(0));
        let window_state = state.clone();
        std::thread::spawn(move || show_loader(window_state));
        Self { state }
    }

    pub fn ready(&self) {
        self.state.store(1, Ordering::SeqCst);
    }

    pub fn error(&self) {
        self.state.store(2, Ordering::SeqCst);
    }
}

struct LoaderApp {
    state: Arc<AtomicU8>,
    completed_at: Option<Instant>,
}

impl eframe::App for LoaderApp {
    fn update(&mut self, ctx: &egui::Context, frame: &mut eframe::Frame) {
        let state = self.state.load(Ordering::SeqCst);
        egui::CentralPanel::default().show(ctx, |ui| {
            ui.vertical_centered(|ui| {
                ui.add_space(12.0);
                match state {
                    0 => {
                        ui.spinner();
                        ui.label("Génération de la réponse…");
                    }
                    1 => {
                        ui.heading("✓ Réponse prête");
                        ui.label("Utilisez votre raccourci de frappe pour la rédiger.");
                    }
                    _ => {
                        ui.heading("Échec de la génération");
                        ui.label("Vérifiez votre connexion puis réessayez.");
                    }
                }
            });
        });

        if state != 0 {
            let completed_at = self.completed_at.get_or_insert_with(Instant::now);
            if completed_at.elapsed() >= Duration::from_millis(if state == 1 { 1800 } else { 2800 }) {
                crate::window_utils::close(frame, ctx);
            }
        }
        ctx.request_repaint_after(Duration::from_millis(40));
    }
}

fn show_loader(state: Arc<AtomicU8>) {
    let mut options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_inner_size([320.0, 115.0])
            .with_always_on_top()
            .with_decorations(false)
            .with_resizable(false)
            .with_title("EyAy — Génération"),
        ..Default::default()
    };
    options.event_loop_builder = Some(Box::new(|builder| {
        builder.with_any_thread(true);
    }));

    if let Err(error) = eframe::run_native(
        "EyAy — Génération",
        options,
        Box::new(move |_cc| Ok(Box::new(LoaderApp { state, completed_at: None }))),
    ) {
        log::error!("Unable to open loader: {error}");
    }
}
