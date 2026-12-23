mod commands;
mod error;
mod files;
mod library;
mod menu;
mod settings;
mod state;
mod trash;
mod updater;
mod watch;
mod windows;

use std::fs;

use tauri::{AppHandle, Manager, RunEvent, WindowEvent};

use crate::settings::Settings;
use crate::state::{AppState, WindowDoc};

const WELCOME: &str = include_str!("welcome.md");

pub fn run() {
    #[cfg(target_os = "macos")]
    rename_writer_bundle();
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            setup(app.handle())?;
            Ok(())
        })
        .menu(menu::build)
        .on_menu_event(menu::handle)
        .on_window_event(|window, event| {
            let app = window.app_handle();
            match event {
                WindowEvent::Focused(true) => {
                    let state = app.state::<AppState>();
                    if state.windows.lock().unwrap().contains_key(window.label()) {
                        *state.last_focused.lock().unwrap() = Some(window.label().to_string());
                    }
                }
                WindowEvent::Destroyed => windows::forget(app, window.label()),
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            // Files, library, settings and windows (group B).
            commands::files::open_document,
            commands::files::save_document,
            commands::files::create_document,
            commands::files::retitle_document,
            commands::files::move_document,
            commands::files::trash_document,
            commands::files::copy_image,
            commands::library::list_library,
            commands::library::search_library,
            commands::library::import_files,
            commands::library::choose_import_files,
            commands::library::choose_folder,
            commands::library::create_folder,
            commands::library::reveal_in_finder,
            commands::library::set_library_folder,
            commands::settings::get_settings,
            commands::settings::set_settings,
            commands::settings::check_for_update,
            commands::settings::install_update,
            commands::windows::window_init,
            commands::windows::set_window_tabs,
            commands::windows::take_open_requests,
            commands::windows::set_window_chrome,
            commands::windows::open_window,
            commands::windows::open_settings,
            commands::windows::set_menu_checks,
            commands::windows::ready_to_quit,
            // The Style check (group A).
            commands::style::check_style,
            commands::links::open_url,
            // AI (group C).
            commands::ai::ai_submit,
            commands::ai::ai_cancel,
            commands::ai::ai_feedback,
            commands::ai::ai_adopt_feedback,
            commands::ai::ai_decide,
            commands::ai::ai_propose,
            commands::ai::ai_record,
            commands::ai::ai_decisions,
            commands::ai::ai_thresholds,
            commands::ai::ai_reset_threshold,
            commands::ai::ai_providers,
            commands::ai::ai_add_provider,
            commands::ai::ai_remove_provider,
            commands::ai::ai_test_provider,
            commands::ai::ai_sign_in_start,
            commands::ai::ai_sign_in_finish,
            commands::ai::ai_sign_in_cancel,
            commands::ai::ai_set_search_key,
            commands::ai::ai_memory_list,
            commands::ai::ai_memory_open,
            commands::ai::ai_memory_delete,
            commands::ai::ai_memory_add,
            commands::ai::ai_research_start,
            commands::ai::ai_research_cancel,
            commands::ai::ai_research_list,
            commands::ai::ai_research_get,
            commands::ai::ai_research_save,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Still");

    app.run(|app, event| match event {
        // Closing the last window keeps Still running, as Mac apps do;
        // quitting goes through `request_quit` so every window saves first.
        RunEvent::ExitRequested {
            code: None, api, ..
        } => {
            let state = app.state::<AppState>();
            if !state.quitting.load(std::sync::atomic::Ordering::SeqCst) {
                api.prevent_exit();
                if !state.windows.lock().unwrap().is_empty() {
                    windows::request_quit(app);
                }
            }
        }
        // Files dropped on the Dock icon (section 5).
        #[cfg(target_os = "macos")]
        RunEvent::Opened { urls } => {
            let paths = urls.iter().filter_map(|u| u.to_file_path().ok()).collect();
            commands::library::open_dropped(app, paths);
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen {
            has_visible_windows: false,
            ..
        } => {
            let _ = windows::open_window(app, WindowDoc::with_path(None, None));
        }
        _ => {}
    });
}

/// The app was called Writer until 0.1.1, and the updater replaces the bundle
/// where it is, so an updated copy still sits at `Writer.app` and Finder, the
/// Dock and Spotlight show the old name. Rename it to `Still.app` and start
/// again from there. Nothing happens when `Still.app` already exists next to
/// it or the folder can't be written (the app keeps running as `Writer.app`).
#[cfg(target_os = "macos")]
fn rename_writer_bundle() {
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    // .../Writer.app/Contents/MacOS/<binary>
    let Some(bundle) = exe.ancestors().nth(3) else {
        return;
    };
    if bundle.file_name() != Some("Writer.app".as_ref()) {
        return;
    }
    let renamed = bundle.with_file_name("Still.app");
    if renamed.exists() || fs::rename(bundle, &renamed).is_err() {
        return;
    }
    let relaunched = std::process::Command::new("/usr/bin/open")
        .arg("-n")
        .arg(&renamed)
        .status()
        .is_ok_and(|s| s.success());
    if relaunched {
        std::process::exit(0);
    }
}

/// WebKit underlines misspellings only when the app's defaults turn on
/// "check spelling while typing", which is off for a new app. Set it once,
/// before the first window, and keep any later choice the user makes.
#[cfg(target_os = "macos")]
fn enable_spell_check() {
    use objc2_foundation::{ns_string, NSUserDefaults};
    let defaults = NSUserDefaults::standardUserDefaults();
    let key = ns_string!("WebContinuousSpellCheckingEnabled");
    if defaults.objectForKey(key).is_none() {
        defaults.setBool_forKey(true, key);
    }
}

fn setup(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    #[cfg(target_os = "macos")]
    enable_spell_check();
    let data_dir = app.path().app_data_dir()?;
    let home = app.path().home_dir()?;
    fs::create_dir_all(&data_dir)?;
    let settings = Settings::load(&data_dir, &home);
    let first_launch = settings.first_launch;
    app.manage(AppState::new(settings, data_dir));
    let state = app.state::<AppState>();

    let library = state.library();
    fs::create_dir_all(&library)?;
    let library = library.canonicalize()?;
    commands::library::allow_assets(app, &library);
    if let Err(e) = watch::start(app) {
        eprintln!("Still: couldn't watch the library: {e}");
    }

    if first_launch {
        state.settings.save()?;
        let welcome = library.join("Welcome to Still.md");
        if !welcome.exists() {
            files::write_atomic(&welcome, WELCOME.as_bytes())?;
        }
        windows::open_window(
            app,
            WindowDoc::with_path(Some(welcome.to_string_lossy().into_owned()), None),
        )?;
        commands::library::open_launch_drops(app);
    } else {
        let restored = windows::restore(app);
        // Files dropped on the Dock icon to launch Still open as well.
        let dropped = commands::library::open_launch_drops(app);
        if restored == 0 && !dropped {
            windows::open_window(app, WindowDoc::with_path(None, None))?;
        }
    }
    // The first menu was built before settings loaded; show the AI menu if on.
    menu::refresh(app)?;
    // Starts AI if it's on, and follows settings changes (group C).
    commands::ai::init(app);
    updater::start_automatic(app);
    Ok(())
}
