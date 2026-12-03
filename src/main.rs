#![cfg_attr(all(target_os = "windows", not(debug_assertions)), windows_subsystem = "windows")]

mod activation;
mod hotkeys;
mod license;
mod selection;
mod storage;
#[cfg(target_os = "windows")]
mod status_window;
mod typer;
mod window_utils;

use anyhow::Result;
use license::LicenseClient;
use std::sync::Arc;
use storage::Storage;
use typer::HumanTyper;

/// ← Remplace par l’URL de ta page de paiement
const PAYMENT_URL: &str = "https://eyay-desktop.vercel.app";

/// ← Remplace par l’URL de ton API Vercel
const LICENSE_API_URL: &str = "https://eyay-desktop.vercel.app/api/validate";

#[tokio::main]
async fn main() -> Result<()> {
    env_logger::Builder::from_env(env_logger::Env::default().default_filter_or("info")).init();

    log::info!("EyAy starting…");

    let mut storage = Storage::load()?;
    let device_id = storage.ensure_device_id()?;
    log::info!("Device ID: {}", device_id);

    let license_client = LicenseClient::new(Some(LICENSE_API_URL.to_string()));

    // ─── First-run / Activation ───────────────────────────────────────
    let needs_activation = match &storage.config.license_key {
        Some(key) => {
            match license_client.validate(key, &device_id).await {
                Ok(resp) if resp.valid => false,
                _ => true,
            }
        }
        None => true,
    };

    if needs_activation {
        log::info!("Activation required");
        loop {
            let Some(key) = activation::show_activation_window(PAYMENT_URL, LICENSE_API_URL, &device_id) else {
                log::warn!("Activation window closed without key – exiting");
                return Ok(());
            };

            match license_client.validate(&key, &device_id).await {
                Ok(resp) if resp.valid => {
                    storage.set_license_key(key)?;
                    log::info!("License activated successfully");
                    break;
                }
                Ok(resp) => {
                    log::warn!("Invalid key: {:?}", resp.error);
                }
                Err(e) => {
                    log::error!("Validation error: {}", e);
                }
            }
        }
    }

    // ─── Restore previous response if any ─────────────────────────────
    let typer = Arc::new(HumanTyper::new(90, 140));

    if let Some(text) = &storage.config.pending_response {
        typer.set_text(text.clone());
        typer.progress.store(
            storage.config.typing_progress,
            std::sync::atomic::Ordering::SeqCst,
        );
        log::info!(
            "Restored pending response ({} chars, progress {})",
            text.len(),
            storage.config.typing_progress
        );
    }

    #[cfg(target_os = "windows")]
    let tray = status_window::create_tray()?;

    #[cfg(target_os = "windows")]
    status_window::run_active_window(
        storage,
        device_id,
        typer,
        tray.quit_flag(),
    )?;

    Ok(())
}
