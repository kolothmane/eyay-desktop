use eframe::egui;

#[cfg(target_os = "windows")]
pub fn close(frame: &eframe::Frame, ctx: &egui::Context) {
    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
    use windows::Win32::{
        Foundation::HWND,
        UI::WindowsAndMessaging::DestroyWindow,
    };

    if let Ok(handle) = frame.window_handle() {
        if let RawWindowHandle::Win32(window) = handle.as_raw() {
            let hwnd = HWND(window.hwnd.get() as *mut core::ffi::c_void);
            unsafe {
                let _ = DestroyWindow(hwnd);
            }
            return;
        }
    }

    ctx.send_viewport_cmd(egui::ViewportCommand::Close);
}

#[cfg(target_os = "windows")]
pub fn set_capture_excluded(frame: &eframe::Frame, excluded: bool) {
    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
    use windows::Win32::{
        Foundation::HWND,
        UI::WindowsAndMessaging::{
            SetWindowDisplayAffinity, WDA_EXCLUDEFROMCAPTURE, WDA_NONE,
        },
    };

    if let Ok(handle) = frame.window_handle() {
        if let RawWindowHandle::Win32(window) = handle.as_raw() {
            let hwnd = HWND(window.hwnd.get() as *mut core::ffi::c_void);
            unsafe {
                let _ = SetWindowDisplayAffinity(
                    hwnd,
                    if excluded { WDA_EXCLUDEFROMCAPTURE } else { WDA_NONE },
                );
            }
        }
    }
}

#[cfg(not(target_os = "windows"))]
pub fn close(_frame: &eframe::Frame, ctx: &egui::Context) {
    ctx.send_viewport_cmd(egui::ViewportCommand::Close);
}

#[cfg(not(target_os = "windows"))]
pub fn set_capture_excluded(_frame: &eframe::Frame, _excluded: bool) {}
