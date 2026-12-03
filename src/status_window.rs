use anyhow::Result;
use crate::{
    hotkeys::{AppCommand, HotkeyManager},
    selection,
    storage::Storage,
    typer::HumanTyper,
};
use eframe::egui;
use serde::Deserialize;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    mpsc, Arc,
};
use tray_icon::{
    menu::{Menu, MenuEvent, MenuItem},
    Icon, TrayIcon, TrayIconBuilder,
};

const LICENSE_API_URL: &str = "https://eyay-desktop.vercel.app/api/validate";

pub struct TrayState {
    _tray: TrayIcon,
    quit_requested: Arc<AtomicBool>,
}

impl TrayState {
    pub fn quit_flag(&self) -> Arc<AtomicBool> {
        self.quit_requested.clone()
    }
}

pub fn create_tray() -> Result<TrayState> {
    let menu = Menu::new();
    let quit = MenuItem::new("Quitter EyAy", true, None);
    let quit_id = quit.id().clone();
    menu.append(&quit)?;

    let mut rgba = vec![0u8; 32 * 32 * 4];
    for y in 0..32 {
        for x in 0..32 {
            let i = (y * 32 + x) * 4;
            let dx = x as i32 - 16;
            let dy = y as i32 - 16;
            if dx * dx + dy * dy <= 13 * 13 {
                rgba[i] = 0;
                rgba[i + 1] = 220;
                rgba[i + 2] = 255;
                rgba[i + 3] = 255;
            }
        }
    }

    let tray = TrayIconBuilder::new()
        .with_menu(Box::new(menu))
        .with_tooltip("EyAy")
        .with_icon(Icon::from_rgba(rgba, 32, 32)?)
        .build()?;

    let quit_requested = Arc::new(AtomicBool::new(false));
    let listener_flag = quit_requested.clone();
    std::thread::spawn(move || {
        while let Ok(event) = MenuEvent::receiver().recv() {
            if event.id == quit_id {
                listener_flag.store(true, Ordering::SeqCst);
                break;
            }
        }
    });

    Ok(TrayState { _tray: tray, quit_requested })
}

enum GenerationStatus {
    Idle,
    Loading,
    Ready,
    Error(String),
}

#[derive(Deserialize)]
struct GenerateResponse {
    valid: bool,
    response: Option<String>,
    error: Option<String>,
}

struct ActiveWindow {
    storage: Storage,
    device_id: String,
    typer: Arc<HumanTyper>,
    hotkeys: Option<HotkeyManager>,
    quit_requested: Arc<AtomicBool>,
    prompt_open: bool,
    prompt_text: String,
    generation_rx: Option<mpsc::Receiver<Result<String, String>>>,
    generation_status: GenerationStatus,
    status_since: Option<std::time::Instant>,
    wake_context: egui::Context,
}

impl ActiveWindow {
    fn new(
        storage: Storage,
        device_id: String,
        typer: Arc<HumanTyper>,
        quit_requested: Arc<AtomicBool>,
        wake_context: egui::Context,
    ) -> Result<Self> {
        let hotkeys = HotkeyManager::new(
            &storage.config.prompt_key,
            &storage.config.selection_key,
            &storage.config.type_key,
            Some(wake_context.clone()),
        )?;
        Ok(Self {
            storage,
            device_id,
            typer,
            hotkeys: Some(hotkeys),
            quit_requested,
            prompt_open: false,
            prompt_text: String::new(),
            generation_rx: None,
            generation_status: GenerationStatus::Idle,
            status_since: None,
            wake_context,
        })
    }

    fn start_generation(&mut self, prompt: String) {
        if matches!(self.generation_status, GenerationStatus::Loading) {
            return;
        }
        let Some(key) = self.storage.config.license_key.clone() else {
            self.generation_status = GenerationStatus::Error("Aucune licence active".to_string());
            return;
        };

        let device_id = self.device_id.clone();
        let (tx, rx) = mpsc::channel();
        self.generation_rx = Some(rx);
        self.generation_status = GenerationStatus::Loading;
        self.status_since = None;

        std::thread::spawn(move || {
            let result = reqwest::blocking::Client::builder()
                .timeout(std::time::Duration::from_secs(20))
                .build()
                .map_err(|e| e.to_string())
                .and_then(|client| {
                    client
                        .post(LICENSE_API_URL)
                        .json(&serde_json::json!({
                            "key": key,
                            "device_id": device_id,
                            "action": "generate",
                            "prompt": prompt,
                        }))
                        .send()
                        .map_err(|e| format!("Serveur injoignable : {e}"))
                })
                .and_then(|response| {
                    response
                        .json::<GenerateResponse>()
                        .map_err(|e| format!("Réponse illisible : {e}"))
                })
                .and_then(|response| {
                    if response.valid {
                        response.response.ok_or_else(|| "Réponse OpenAI vide".to_string())
                    } else {
                        Err(response.error.unwrap_or_else(|| "Génération refusée".to_string()))
                    }
                });
            let _ = tx.send(result);
        });
    }

    fn poll_generation(&mut self) {
        let outcome = self.generation_rx.as_ref().and_then(|rx| rx.try_recv().ok());
        if let Some(outcome) = outcome {
            self.generation_rx = None;
            match outcome {
                Ok(text) => {
                    let _ = self.storage.set_pending_response(text.clone());
                    self.typer.set_text(text);
                    self.generation_status = GenerationStatus::Ready;
                    self.status_since = Some(std::time::Instant::now());
                }
                Err(error) => {
                    self.generation_status = GenerationStatus::Error(error);
                    self.status_since = Some(std::time::Instant::now());
                }
            }
        }
    }

    fn reconfigure_hotkeys(&mut self) {
        self.hotkeys = None;
        self.hotkeys = HotkeyManager::new(
            &self.storage.config.prompt_key,
            &self.storage.config.selection_key,
            &self.storage.config.type_key,
            Some(self.wake_context.clone()),
        )
        .ok();
    }
}

impl eframe::App for ActiveWindow {
    fn update(&mut self, ctx: &egui::Context, frame: &mut eframe::Frame) {
        crate::window_utils::set_capture_excluded(frame, self.prompt_open);

        if self.quit_requested.load(Ordering::SeqCst) {
            crate::window_utils::close(frame, ctx);
            return;
        }

        if ctx.input(|i| i.viewport().close_requested()) {
            ctx.send_viewport_cmd(egui::ViewportCommand::CancelClose);
            ctx.send_viewport_cmd(egui::ViewportCommand::Minimized(true));
        }

        if let Some(command) = self.hotkeys.as_ref().and_then(|manager| manager.try_recv()) {
            match command {
                AppCommand::ManualPrompt => {
                    self.prompt_open = true;
                    ctx.send_viewport_cmd(egui::ViewportCommand::Visible(true));
                    ctx.send_viewport_cmd(egui::ViewportCommand::Minimized(false));
                    ctx.send_viewport_cmd(egui::ViewportCommand::Focus);
                }
                AppCommand::SelectionPrompt => {
                    ctx.send_viewport_cmd(egui::ViewportCommand::Visible(true));
                    ctx.send_viewport_cmd(egui::ViewportCommand::Minimized(false));
                    ctx.send_viewport_cmd(egui::ViewportCommand::Focus);
                    match selection::get_selected_text() {
                        Ok(text) if !text.trim().is_empty() => self.start_generation(text),
                        _ => {
                            self.generation_status = GenerationStatus::Error("Aucun texte sélectionné".to_string());
                            self.status_since = Some(std::time::Instant::now());
                        }
                    }
                }
                AppCommand::ToggleType => {
                    self.typer.toggle();
                    let progress = self.typer.progress.load(Ordering::SeqCst);
                    let _ = self.storage.set_progress(progress);
                    if matches!(self.generation_status, GenerationStatus::Ready) {
                        self.generation_status = GenerationStatus::Idle;
                    }
                }
            }
        }

        self.poll_generation();
        ctx.request_repaint_after(std::time::Duration::from_millis(40));

        let compact_status = !matches!(self.generation_status, GenerationStatus::Idle);
        if self.prompt_open || compact_status {
            let height = if self.prompt_open { 245.0 } else { 125.0 };
            ctx.send_viewport_cmd(egui::ViewportCommand::InnerSize(egui::vec2(400.0, height)));

            let mut send_requested = false;
            let mut cancel_requested = false;
            egui::CentralPanel::default().show(ctx, |ui| {
                ui.vertical_centered(|ui| {
                    ui.add_space(10.0);
                    if self.prompt_open {
                        ui.heading("Prompt OpenAI");
                        let response = ui.add(
                            egui::TextEdit::multiline(&mut self.prompt_text)
                                .desired_width(360.0)
                                .desired_rows(6)
                                .hint_text("Écrivez votre question…"),
                        );
                        response.request_focus();
                        if response.has_focus() && ctx.input(|i| i.key_pressed(egui::Key::Enter) && !i.modifiers.shift) {
                            send_requested = true;
                        }
                        ui.horizontal(|ui| {
                            send_requested |= ui.button("Envoyer").clicked();
                            cancel_requested |= ui.button("Annuler").clicked();
                        });
                    } else {
                        match &self.generation_status {
                            GenerationStatus::Loading => {
                                ui.spinner();
                                ui.label("Génération de la réponse…");
                            }
                            GenerationStatus::Ready => {
                                ui.colored_label(egui::Color32::from_rgb(74, 222, 128), "✓ Réponse prête");
                                ui.label("Utilisez le raccourci de frappe.");
                            }
                            GenerationStatus::Error(error) => {
                                ui.colored_label(egui::Color32::from_rgb(248, 113, 113), error);
                            }
                            GenerationStatus::Idle => {}
                        }
                    }
                });
            });

            if send_requested && !self.prompt_text.trim().is_empty() {
                let prompt = self.prompt_text.trim().to_string();
                self.prompt_text.clear();
                self.prompt_open = false;
                self.start_generation(prompt);
            } else if cancel_requested || (self.prompt_open && ctx.input(|i| i.key_pressed(egui::Key::Escape))) {
                self.prompt_open = false;
                self.prompt_text.clear();
                ctx.send_viewport_cmd(egui::ViewportCommand::Minimized(true));
            }

            if !self.prompt_open {
                if let Some(since) = self.status_since {
                    let delay = if matches!(self.generation_status, GenerationStatus::Ready) { 2 } else { 4 };
                    if since.elapsed() >= std::time::Duration::from_secs(delay) {
                        self.generation_status = GenerationStatus::Idle;
                        self.status_since = None;
                        ctx.send_viewport_cmd(egui::ViewportCommand::Minimized(true));
                    }
                }
            }
            return;
        }

        let mut shortcuts_changed = false;
        egui::CentralPanel::default().show(ctx, |ui| {
            ui.vertical_centered(|ui| {
                ui.add_space(10.0);
                ui.heading("EyAy est actif");
                match &self.generation_status {
                    GenerationStatus::Idle => { ui.label("L'application est prête."); }
                    GenerationStatus::Loading => {
                        ui.horizontal(|ui| { ui.spinner(); ui.label("Génération de la réponse…"); });
                    }
                    GenerationStatus::Ready => {
                        ui.colored_label(egui::Color32::from_rgb(74, 222, 128), "✓ Réponse prête — utilisez le raccourci de frappe");
                    }
                    GenerationStatus::Error(error) => {
                        ui.colored_label(egui::Color32::from_rgb(248, 113, 113), error);
                    }
                }
                ui.add_space(10.0);
            });

            ui.group(|ui| {
                ui.heading("Raccourcis");
                shortcuts_changed |= shortcut_row(ui, "Ouvrir un prompt", "prompt-key", &mut self.storage.config.prompt_key);
                shortcuts_changed |= shortcut_row(ui, "Texte sélectionné", "selection-key", &mut self.storage.config.selection_key);
                shortcuts_changed |= shortcut_row(ui, "Démarrer / pause frappe", "typing-key", &mut self.storage.config.type_key);
            });

            ui.add_space(10.0);
            ui.group(|ui| {
                ui.heading("Tutoriel rapide");
                ui.label("1. Ouvrez le prompt avec son raccourci.");
                ui.label("2. Écrivez la demande puis appuyez sur Entrée.");
                ui.label("3. Attendez l'indication « Réponse prête ».");
                ui.label("4. Placez le curseur dans votre texte puis lancez la frappe.");
                ui.label("Maj + Entrée ajoute une nouvelle ligne dans le prompt.");
            });

            ui.add_space(10.0);
            ui.vertical_centered(|ui| {
                if ui.button("Réduire dans les icônes Windows").clicked() {
                    ctx.send_viewport_cmd(egui::ViewportCommand::Minimized(true));
                }
            });
        });

        if shortcuts_changed {
            let mut prompt = self.storage.config.prompt_key.clone();
            let mut selection = self.storage.config.selection_key.clone();
            let mut typing = self.storage.config.type_key.clone();
            if selection == prompt { selection = "I".to_string(); }
            if typing == prompt || typing == selection { typing = "N".to_string(); }
            if prompt.is_empty() { prompt = "P".to_string(); }
            let _ = self.storage.set_shortcuts(prompt, selection, typing);
            self.reconfigure_hotkeys();
        }

    }
}

fn shortcut_row(ui: &mut egui::Ui, label: &str, id: &str, value: &mut String) -> bool {
    const LETTERS: [&str; 26] = [
        "A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K", "L", "M",
        "N", "O", "P", "Q", "R", "S", "T", "U", "V", "W", "X", "Y", "Z",
    ];
    let before = value.clone();
    ui.horizontal(|ui| {
        ui.label(label);
        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
            egui::ComboBox::from_id_salt(id)
                .selected_text(format!("Alt + {value}"))
                .show_ui(ui, |ui| {
                    for letter in LETTERS {
                        ui.selectable_value(value, letter.to_string(), format!("Alt + {letter}"));
                    }
                });
        });
    });
    *value != before
}

pub fn run_active_window(
    storage: Storage,
    device_id: String,
    typer: Arc<HumanTyper>,
    quit_requested: Arc<AtomicBool>,
) -> Result<()> {
    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_inner_size([540.0, 540.0])
            .with_min_inner_size([540.0, 540.0])
            .with_resizable(false)
            .with_taskbar(false)
            .with_title("EyAy"),
        ..Default::default()
    };

    eframe::run_native(
        "EyAy",
        options,
        Box::new(move |cc| {
            let app = ActiveWindow::new(
                storage,
                device_id,
                typer,
                quit_requested,
                cc.egui_ctx.clone(),
            )
            .map_err(|error| -> Box<dyn std::error::Error + Send + Sync> { error.into() })?;
            Ok(Box::new(app))
        }),
    )
    .map_err(|error| anyhow::anyhow!(error.to_string()))
}
