use global_hotkey::{
    hotkey::{Code, HotKey, Modifiers},
    GlobalHotKeyEvent, GlobalHotKeyManager, HotKeyState,
};
use std::sync::{mpsc, Arc, Mutex};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AppCommand {
    ManualPrompt,   // Alt + P
    SelectionPrompt, // Alt + I
    ToggleType,     // Alt + N
}

pub struct HotkeyManager {
    _manager: GlobalHotKeyManager,
    receiver: Arc<Mutex<mpsc::Receiver<AppCommand>>>,
}

impl HotkeyManager {
    pub fn new(
        prompt_key: &str,
        selection_key: &str,
        type_key: &str,
        wake_context: Option<egui::Context>,
    ) -> anyhow::Result<Self> {
        let manager = GlobalHotKeyManager::new()?;

        let hk_manual = HotKey::new(Some(Modifiers::ALT), code_from_letter(prompt_key));
        let hk_selection = HotKey::new(Some(Modifiers::ALT), code_from_letter(selection_key));
        let hk_type = HotKey::new(Some(Modifiers::ALT), code_from_letter(type_key));

        manager.register(hk_manual)?;
        manager.register(hk_selection)?;
        manager.register(hk_type)?;

        let (tx, rx) = mpsc::channel();

        // Listener thread
        std::thread::spawn(move || {
            for event in GlobalHotKeyEvent::receiver() {
                if event.state == HotKeyState::Pressed {
                    let cmd = match event.id {
                        id if id == hk_manual.id() => Some(AppCommand::ManualPrompt),
                        id if id == hk_selection.id() => Some(AppCommand::SelectionPrompt),
                        id if id == hk_type.id() => Some(AppCommand::ToggleType),
                        _ => None,
                    };
                    if let Some(c) = cmd {
                        let _ = tx.send(c);
                        if let Some(ctx) = &wake_context {
                            ctx.request_repaint();
                        }
                    }
                }
            }
        });

        Ok(Self {
            _manager: manager,
            receiver: Arc::new(Mutex::new(rx)),
        })
    }

    pub fn try_recv(&self) -> Option<AppCommand> {
        self.receiver.lock().unwrap().try_recv().ok()
    }

    pub fn receiver_handle(&self) -> Arc<Mutex<mpsc::Receiver<AppCommand>>> {
        self.receiver.clone()
    }
}

fn code_from_letter(value: &str) -> Code {
    match value.to_ascii_uppercase().as_str() {
        "A" => Code::KeyA, "B" => Code::KeyB, "C" => Code::KeyC, "D" => Code::KeyD,
        "E" => Code::KeyE, "F" => Code::KeyF, "G" => Code::KeyG, "H" => Code::KeyH,
        "I" => Code::KeyI, "J" => Code::KeyJ, "K" => Code::KeyK, "L" => Code::KeyL,
        "M" => Code::KeyM, "N" => Code::KeyN, "O" => Code::KeyO, "P" => Code::KeyP,
        "Q" => Code::KeyQ, "R" => Code::KeyR, "S" => Code::KeyS, "T" => Code::KeyT,
        "U" => Code::KeyU, "V" => Code::KeyV, "W" => Code::KeyW, "X" => Code::KeyX,
        "Y" => Code::KeyY, "Z" => Code::KeyZ,
        _ => Code::KeyP,
    }
}
