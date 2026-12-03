use anyhow::{Context, Result};
use directories::ProjectDirs;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppConfig {
    pub license_key: Option<String>,
    pub device_id: Option<String>,
    /// Last OpenAI response stored internally (never touches clipboard)
    pub pending_response: Option<String>,
    /// Current typing progress (character index) for pause/resume
    pub typing_progress: usize,
    #[serde(default = "default_prompt_key")]
    pub prompt_key: String,
    #[serde(default = "default_selection_key")]
    pub selection_key: String,
    #[serde(default = "default_type_key")]
    pub type_key: String,
}

fn default_prompt_key() -> String { "P".to_string() }
fn default_selection_key() -> String { "I".to_string() }
fn default_type_key() -> String { "N".to_string() }

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            license_key: None,
            device_id: None,
            pending_response: None,
            typing_progress: 0,
            prompt_key: default_prompt_key(),
            selection_key: default_selection_key(),
            type_key: default_type_key(),
        }
    }
}

pub struct Storage {
    path: PathBuf,
    pub config: AppConfig,
}

impl Storage {
    pub fn load() -> Result<Self> {
        let dirs = ProjectDirs::from("xyz", "eyay", "EyAy")
            .context("Impossible de déterminer le dossier de config")?;

        let dir = dirs.config_dir();
        fs::create_dir_all(dir)?;

        let path = dir.join("config.toml");

        let config = if path.exists() {
            let content = fs::read_to_string(&path)?;
            toml::from_str(&content).unwrap_or_default()
        } else {
            AppConfig::default()
        };

        Ok(Self { path, config })
    }

    pub fn save(&self) -> Result<()> {
        let content = toml::to_string_pretty(&self.config)?;
        fs::write(&self.path, content)?;
        Ok(())
    }

    pub fn set_license_key(&mut self, key: String) -> Result<()> {
        self.config.license_key = Some(key);
        self.save()
    }

    pub fn set_pending_response(&mut self, text: String) -> Result<()> {
        self.config.pending_response = Some(text);
        self.config.typing_progress = 0;
        self.save()
    }

    pub fn clear_pending(&mut self) -> Result<()> {
        self.config.pending_response = None;
        self.config.typing_progress = 0;
        self.save()
    }

    pub fn set_progress(&mut self, progress: usize) -> Result<()> {
        self.config.typing_progress = progress;
        self.save()
    }

    pub fn set_shortcuts(&mut self, prompt: String, selection: String, typing: String) -> Result<()> {
        self.config.prompt_key = prompt;
        self.config.selection_key = selection;
        self.config.type_key = typing;
        self.save()
    }

    pub fn ensure_device_id(&mut self) -> Result<String> {
        if let Some(id) = &self.config.device_id {
            return Ok(id.clone());
        }

        let id = machine_uid::get().unwrap_or_else(|_| {
            // Fallback UUID-like
            format!("{}", uuid_simple())
        });

        self.config.device_id = Some(id.clone());
        self.save()?;
        Ok(id)
    }
}

fn uuid_simple() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let t = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    format!("{:x}", t)
}
