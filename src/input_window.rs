use eframe::egui;
use std::sync::{Arc, Mutex};

/// Very small, discreet, always-on-top input window for manual prompts.
pub struct InputWindow {
    prompt: String,
    pub result: Arc<Mutex<Option<String>>>,
    open: bool,
}

impl InputWindow {
    pub fn new(result: Arc<Mutex<Option<String>>>) -> Self {
        Self {
            prompt: String::new(),
            result,
            open: true,
        }
    }
}

impl eframe::App for InputWindow {
    fn update(&mut self, ctx: &egui::Context, frame: &mut eframe::Frame) {
        if !self.open {
            crate::window_utils::close(frame, ctx);
            return;
        }

        let mut send_requested = false;
        let mut cancel_requested = false;

        egui::CentralPanel::default().show(ctx, |ui| {
            ui.vertical_centered(|ui| {
                ui.add_space(6.0);
                ui.label("Prompt OpenAI");
                ui.add_space(4.0);

                let response = ui.add(
                    egui::TextEdit::multiline(&mut self.prompt)
                        .desired_width(280.0)
                        .desired_rows(4)
                        .hint_text("Écris ta question…"),
                );

                // Auto-focus
                if response.gained_focus() == false && self.prompt.is_empty() {
                    response.request_focus();
                }

                if response.has_focus()
                    && ctx.input(|i| i.key_pressed(egui::Key::Enter) && !i.modifiers.shift)
                {
                    send_requested = true;
                }

                ui.add_space(6.0);

                ui.horizontal(|ui| {
                    if ui.button("Envoyer").clicked() {
                        send_requested = true;
                    }
                    if ui.button("Annuler").clicked() {
                        cancel_requested = true;
                    }
                });
            });
        });

        if send_requested && !self.prompt.trim().is_empty() {
            *self.result.lock().unwrap() = Some(self.prompt.trim().to_string());
            self.open = false;
            crate::window_utils::close(frame, ctx);
            return;
        }

        if cancel_requested {
            self.open = false;
            crate::window_utils::close(frame, ctx);
            return;
        }

        // Close on Escape
        if ctx.input(|i| i.key_pressed(egui::Key::Escape)) {
            self.open = false;
            crate::window_utils::close(frame, ctx);
        }
    }
}

/// Open the small input window and block until it closes.
/// Returns the prompt if the user confirmed.
pub fn ask_prompt() -> Option<String> {
    let result = Arc::new(Mutex::new(None));

    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_inner_size([320.0, 180.0])
            .with_always_on_top()
            .with_decorations(false)
            .with_transparent(false)
            .with_resizable(false)
            .with_title("EyAy"),
        ..Default::default()
    };

    let result_clone = result.clone();

    let _ = eframe::run_native(
        "EyAy Prompt",
        options,
        Box::new(|_cc| Ok(Box::new(InputWindow::new(result_clone)))),
    );

    let prompt = result.lock().unwrap().take();
    prompt
}
