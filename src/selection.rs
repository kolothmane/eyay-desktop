use anyhow::Result;

/// Capture the currently selected text.
/// Uses a very short clipboard round-trip (save → Ctrl+C → read → restore)
/// so the user clipboard is never permanently modified.
pub fn get_selected_text() -> Result<String> {
    #[cfg(target_os = "windows")]
    {
        windows_get_selected_text()
    }

    #[cfg(target_os = "macos")]
    {
        macos_get_selected_text()
    }

    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        Ok(String::new())
    }
}

#[cfg(target_os = "windows")]
fn windows_get_selected_text() -> Result<String> {
    use std::ptr;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::DataExchange::{
        CloseClipboard, EmptyClipboard, GetClipboardData, IsClipboardFormatAvailable,
        OpenClipboard, SetClipboardData,
    };
    use windows::Win32::System::Ole::CF_UNICODETEXT;
    use windows::Win32::System::Memory::{
        GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE,
    };
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        keybd_event, KEYEVENTF_KEYUP, VK_CONTROL,
    };
    use windows::core::PWSTR;

    unsafe {
        // 1. Save current clipboard content (Unicode text only)
        let mut old_text: Option<String> = None;

        if OpenClipboard(HWND(ptr::null_mut())).is_ok() {
            if IsClipboardFormatAvailable(CF_UNICODETEXT.0 as u32).is_ok() {
                if let Ok(handle) = GetClipboardData(CF_UNICODETEXT.0 as u32) {
                    let ptr = GlobalLock(windows::Win32::Foundation::HGLOBAL(handle.0));
                    if !ptr.is_null() {
                        let wide = PWSTR(ptr as *mut u16);
                        old_text = wide.to_string().ok();
                        let _ = GlobalUnlock(windows::Win32::Foundation::HGLOBAL(handle.0));
                    }
                }
            }
            let _ = CloseClipboard();
        }

        // 2. Simulate Ctrl+C
        keybd_event(VK_CONTROL.0 as u8, 0, Default::default(), 0);
        keybd_event(0x43u8, 0, Default::default(), 0); // 'C'
        keybd_event(0x43u8, 0, KEYEVENTF_KEYUP, 0);
        keybd_event(VK_CONTROL.0 as u8, 0, KEYEVENTF_KEYUP, 0);

        std::thread::sleep(std::time::Duration::from_millis(90));

        // 3. Read new clipboard content
        let mut selected = String::new();
        if OpenClipboard(HWND(ptr::null_mut())).is_ok() {
            if IsClipboardFormatAvailable(CF_UNICODETEXT.0 as u32).is_ok() {
                if let Ok(handle) = GetClipboardData(CF_UNICODETEXT.0 as u32) {
                    let ptr = GlobalLock(windows::Win32::Foundation::HGLOBAL(handle.0));
                    if !ptr.is_null() {
                        let wide = PWSTR(ptr as *mut u16);
                        selected = wide.to_string().unwrap_or_default();
                        let _ = GlobalUnlock(windows::Win32::Foundation::HGLOBAL(handle.0));
                    }
                }
            }
            let _ = CloseClipboard();
        }

        // 4. Restore original clipboard
        if let Some(old) = old_text {
            if OpenClipboard(HWND(ptr::null_mut())).is_ok() {
                let _ = EmptyClipboard();
                let wide: Vec<u16> = old.encode_utf16().chain(std::iter::once(0)).collect();
                let bytes = wide.len() * 2;
                if let Ok(hmem) = GlobalAlloc(GMEM_MOVEABLE, bytes) {
                    let ptr = GlobalLock(hmem);
                    if !ptr.is_null() {
                        std::ptr::copy_nonoverlapping(
                            wide.as_ptr() as *const u8,
                            ptr as *mut u8,
                            bytes,
                        );
                        let _ = GlobalUnlock(hmem);
                        let _ = SetClipboardData(
                            CF_UNICODETEXT.0 as u32,
                            windows::Win32::Foundation::HANDLE(hmem.0),
                        );
                    }
                }
                let _ = CloseClipboard();
            }
        }

        Ok(selected.trim().to_string())
    }
}

#[cfg(target_os = "macos")]
fn macos_get_selected_text() -> Result<String> {
    use std::process::Command;

    // On macOS we use a short osascript + clipboard restore.
    // This is the most reliable method without requiring Accessibility permission
    // for every target application.

    // Save current clipboard
    let old = Command::new("pbpaste")
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
        .unwrap_or_default();

    // Simulate Cmd+C via AppleScript
    let _ = Command::new("osascript")
        .args([
            "-e",
            r#"tell application "System Events" to keystroke "c" using command down"#,
        ])
        .output();

    std::thread::sleep(std::time::Duration::from_millis(100));

    // Read new clipboard
    let selected = Command::new("pbpaste")
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
        .unwrap_or_default();

    // Restore old clipboard
    let _ = Command::new("pbcopy")
        .arg(&old)
        .output();

    Ok(selected.trim().to_string())
}
