use eframe::egui;
use serde::Deserialize;
use std::sync::{Arc, Mutex};
use std::sync::mpsc::{self, Receiver};

/// Data returned by the activation window
pub struct ActivationResult {
    pub key: String,
}

/// First-run / activation window.
/// Shows payment information + license key input.
/// Disappears forever once a valid key is saved.
pub struct ActivationWindow {
    key_input: String,
    status: String,
    is_error: bool,
    is_loading: bool,
    payment_url: String,
    license_api_url: String,
    device_id: String,
    result: Arc<Mutex<Option<ActivationResult>>>,
    validation_rx: Option<Receiver<Result<String, String>>>,
}

impl ActivationWindow {
    pub fn new(
        payment_url: String,
        license_api_url: String,
        device_id: String,
        result: Arc<Mutex<Option<ActivationResult>>>,
    ) -> Self {
        Self {
            key_input: String::new(),
            status: String::new(),
            is_error: false,
            is_loading: false,
            payment_url,
            license_api_url,
            device_id,
            result,
            validation_rx: None,
        }
    }
}

#[derive(Deserialize)]
struct ActivationResponse {
    valid: bool,
    error: Option<String>,
}

impl eframe::App for ActivationWindow {
    fn update(&mut self, ctx: &egui::Context, frame: &mut eframe::Frame) {
        if let Some(rx) = &self.validation_rx {
            match rx.try_recv() {
                Ok(Ok(key)) => {
                    *self.result.lock().unwrap() = Some(ActivationResult { key });
                    self.status = "Licence activée".to_string();
                    self.is_error = false;
                    self.is_loading = false;
                    self.validation_rx = None;
                    crate::window_utils::close(frame, ctx);
                }
                Ok(Err(message)) => {
                    self.status = message;
                    self.is_error = true;
                    self.is_loading = false;
                    self.validation_rx = None;
                }
                Err(mpsc::TryRecvError::Empty) => ctx.request_repaint_after(std::time::Duration::from_millis(50)),
                Err(mpsc::TryRecvError::Disconnected) => {
                    self.status = "Validation interrompue".to_string();
                    self.is_error = true;
                    self.is_loading = false;
                    self.validation_rx = None;
                }
            }
        }

        egui::CentralPanel::default().show(ctx, |ui| {
            ui.vertical_centered(|ui| {
                ui.add_space(12.0);

                ui.heading("EyAy");
                ui.add_space(6.0);
                ui.label("Activation requise");
                ui.add_space(10.0);

                ui.label("1. Effectuez le paiement via le lien ci-dessous");
                ui.hyperlink_to("→ Page de paiement", &self.payment_url);
                ui.add_space(8.0);

                ui.label("2. Entrez la clé de licence reçue :");
                ui.add_space(4.0);

                ui.add(
                    egui::TextEdit::singleline(&mut self.key_input)
                        .desired_width(280.0)
                        .hint_text("XXXX-XXXX-XXXX-XXXX"),
                );

                ui.add_space(10.0);

                let btn = ui.add_enabled(
                    !self.is_loading && !self.key_input.trim().is_empty(),
                    egui::Button::new(if self.is_loading {
                        "Validation…"
                    } else {
                        "Activer la licence"
                    }),
                );

                if btn.clicked() {
                    let key = self.key_input.trim().to_string();
                    let url = self.license_api_url.clone();
                    let device_id = self.device_id.clone();
                    let (tx, rx) = mpsc::channel();
                    self.is_loading = true;
                    self.is_error = false;
                    self.status = "Validation en cours…".to_string();
                    self.validation_rx = Some(rx);

                    std::thread::spawn(move || {
                        let result = reqwest::blocking::Client::builder()
                            .timeout(std::time::Duration::from_secs(15))
                            .build()
                            .map_err(|e| e.to_string())
                            .and_then(|client| {
                                client
                                    .post(url)
                                    .json(&serde_json::json!({
                                        "key": &key,
                                        "device_id": device_id,
                                        "action": "validate"
                                    }))
                                    .send()
                                    .map_err(|e| format!("Serveur injoignable : {e}"))
                            })
                            .and_then(|response| {
                                response
                                    .json::<ActivationResponse>()
                                    .map_err(|e| format!("Réponse serveur illisible : {e}"))
                            })
                            .and_then(|response| {
                                if response.valid {
                                    Ok(key)
                                } else {
                                    Err(response.error.unwrap_or_else(|| "Clé invalide".to_string()))
                                }
                            });
                        let _ = tx.send(result);
                    });
                }

                ui.add_space(8.0);

                if !self.status.is_empty() {
                    let color = if self.is_error {
                        egui::Color32::from_rgb(248, 113, 113)
                    } else {
                        egui::Color32::from_rgb(74, 222, 128)
                    };
                    ui.colored_label(color, &self.status);
                }

                ui.add_space(6.0);
                ui.small("Cette fenêtre ne réapparaîtra plus après activation.");
            });
        });

        // Prevent closing with Escape on purpose (force activation or kill process)
    }
}

/// Open the activation window. Blocks until the user submits a key or closes.
/// Returns the entered key if any.
pub fn show_activation_window(payment_url: &str, license_api_url: &str, device_id: &str) -> Option<String> {
    let result = Arc::new(Mutex::new(None::<ActivationResult>));

    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_inner_size([360.0, 280.0])
            .with_always_on_top()
            .with_decorations(true)
            .with_resizable(false)
            .with_title("EyAy – Activation"),
        ..Default::default()
    };

    let result_clone = result.clone();
    let payment_url = payment_url.to_string();
    let license_api_url = license_api_url.to_string();
    let device_id = device_id.to_string();

    let _ = eframe::run_native(
        "EyAy Activation",
        options,
        Box::new(move |_cc| {
            Ok(Box::new(ActivationWindow::new(
                payment_url,
                license_api_url,
                device_id,
                result_clone,
            )))
        }),
    );

    let key = result
        .lock()
        .unwrap()
        .take()
        .map(|r| r.key);
    key
}
