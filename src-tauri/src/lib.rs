mod ai;
mod chunk;
mod commands;
mod config;
mod db;
mod models;
mod parser;
mod prompts;
mod scan;

use tauri::image::Image;
use tauri::menu::MenuBuilder;
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Theme, WindowEvent};

/// 托盘图标：浅色系统主题用黑形（-light），深色系统主题用白形（-dark）；
/// 200% 缩放 / 大托盘槽位取 32px 资产，常规托盘取 16px 资产。
fn tray_icon_image(theme: Theme, scale: f64) -> tauri::Result<Image<'static>> {
    let large = scale >= 1.5;
    let bytes: &'static [u8] = match (matches!(theme, Theme::Dark), large) {
        (true, true) => &include_bytes!("../icons/tray-32-dark.png")[..],
        (true, false) => &include_bytes!("../icons/tray-16-dark.png")[..],
        (false, true) => &include_bytes!("../icons/tray-32-light.png")[..],
        (false, false) => &include_bytes!("../icons/tray-16-light.png")[..],
    };
    Image::from_bytes(bytes)
}

fn apply_tray_icon(app: &AppHandle, theme: Theme, scale: f64) {
    if let Some(tray) = app.tray_by_id("main") {
        if let Ok(icon) = tray_icon_image(theme, scale) {
            let _ = tray.set_icon(Some(icon));
        }
    }
}

/// Windows 11：让系统为无边框窗口绘制圆角与阴影；最大化时由系统自动切换为直角铺满，避免直角露底。
#[cfg(windows)]
fn apply_window_chrome(win: &tauri::WebviewWindow) {
    use windows::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND,
    };
    if let Ok(hwnd) = win.hwnd() {
        let pref = DWMWCP_ROUND;
        unsafe {
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                &pref as *const _ as *const core::ffi::c_void,
                std::mem::size_of_val(&pref) as u32,
            );
        }
    }
}

fn show_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
    }
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(commands::AppState::new())
        .setup(|app| {
            let menu = MenuBuilder::new(app)
                .text("show", "显示主窗口")
                .separator()
                .text("quit", "退出")
                .build()?;

            let main_win = app.get_webview_window("main");
            #[cfg(windows)]
            if let Some(w) = main_win.as_ref() {
                apply_window_chrome(w);
            }
            let theme = main_win
                .as_ref()
                .and_then(|w| w.theme().ok())
                .unwrap_or(Theme::Light);
            let scale = main_win
                .as_ref()
                .and_then(|w| w.scale_factor().ok())
                .unwrap_or(1.0);
            let icon = tray_icon_image(theme, scale)?;

            TrayIconBuilder::with_id("main")
                .icon(icon)
                .menu(&menu)
                .tooltip("AXONCODE STUDIO")
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id().0.as_str() {
                    "show" => show_main_window(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| match event {
                    TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } => show_main_window(tray.app_handle()),
                    TrayIconEvent::DoubleClick {
                        button: MouseButton::Left,
                        ..
                    } => show_main_window(tray.app_handle()),
                    _ => {}
                })
                .build(app)?;

            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::ThemeChanged(theme) => {
                let scale = window.scale_factor().unwrap_or(1.0);
                apply_tray_icon(window.app_handle(), *theme, scale);
            }
            WindowEvent::ScaleFactorChanged { scale_factor, .. } => {
                let theme = window.theme().unwrap_or(Theme::Light);
                apply_tray_icon(window.app_handle(), theme, *scale_factor);
            }
            WindowEvent::CloseRequested { api, .. } => {
                let state = window.app_handle().state::<commands::AppState>();
                if state.scan.active.load(std::sync::atomic::Ordering::SeqCst) {
                    // 扫描进行中关闭窗口：先走同一套取消逻辑，等任务落库/回滚完成再退出，避免写坏 cache.db
                    api.prevent_close();
                    state.scan.cancel.store(true, std::sync::atomic::Ordering::Relaxed);
                    state.scan.pause.store(false, std::sync::atomic::Ordering::Relaxed);
                    let scan = state.scan.clone();
                    let win = window.clone();
                    std::thread::spawn(move || {
                        let deadline = std::time::Instant::now() + std::time::Duration::from_millis(2500);
                        while scan.active.load(std::sync::atomic::Ordering::SeqCst)
                            && std::time::Instant::now() < deadline
                        {
                            std::thread::sleep(std::time::Duration::from_millis(40));
                        }
                        let _ = win.close();
                    });
                }
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_providers,
            commands::get_settings,
            commands::update_settings,
            commands::save_api_key,
            commands::has_api_key,
            commands::delete_api_key,
            commands::verify_provider,
            commands::estimate_project,
            commands::open_project,
            commands::get_project_snapshot,
            commands::project_exists,
            commands::start_scan,
            commands::pause_scan,
            commands::cancel_scan,
            commands::get_scan_status,
            commands::get_files,
            commands::read_file,
            commands::get_pseudocode,
            commands::get_file_detail,
            commands::get_graph,
            commands::get_glossary,
            commands::save_line_note,
            commands::delete_line_note,
            commands::explain_line,
            commands::explain_range,
            commands::chat,
            commands::generate_pseudocode,
            commands::clear_cache,
            commands::get_data_dir,
            commands::get_cycle_files,
            commands::get_model_catalog,
            commands::add_models,
            commands::set_current_model,
            commands::remove_model,
            commands::get_roadmap,
            commands::get_guide,
            commands::generate_guide
        ])
        .run(tauri::generate_context!())
        .expect("error while running AXONCODE STUDIO");
}
