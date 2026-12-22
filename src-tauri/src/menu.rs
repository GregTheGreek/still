//! The menu bar (ARCHITECTURE.md section 6). Items that act on a document
//! send a `menu-action` event to the document window the writer used last;
//! the rest are handled here.

use tauri::menu::{
    CheckMenuItem, CheckMenuItemBuilder, Menu, MenuEvent, MenuItem, MenuItemBuilder,
    PredefinedMenuItem, Submenu, SubmenuBuilder,
};
use tauri::{AppHandle, Emitter, Manager, Runtime, Wry};

use crate::state::{AppState, WindowDoc};
use crate::windows;

const HELP_URL: &str = "https://github.com/gregthegreek/writer#readme";

fn item<R: Runtime>(
    app: &AppHandle<R>,
    id: &str,
    text: &str,
    accelerator: Option<&str>,
) -> tauri::Result<MenuItem<R>> {
    let mut b = MenuItemBuilder::with_id(id, text);
    if let Some(a) = accelerator {
        b = b.accelerator(a);
    }
    b.build(app)
}

/// A View item that shows a checkmark while its mode is on. The focused
/// window reports its state with `set_menu_checks`.
fn check<R: Runtime>(
    app: &AppHandle<R>,
    id: &str,
    text: &str,
    accelerator: Option<&str>,
) -> tauri::Result<CheckMenuItem<R>> {
    let mut b = CheckMenuItemBuilder::with_id(id, text).checked(false);
    if let Some(a) = accelerator {
        b = b.accelerator(a);
    }
    b.build(app)
}

/// Sets the checkmarks of the View menu's check items, by id.
pub fn set_checks(app: &AppHandle, checks: &std::collections::HashMap<String, bool>) {
    let Some(menu) = app.menu() else { return };
    let Ok(items) = menu.items() else { return };
    for sub in items.iter().filter_map(|i| i.as_submenu()) {
        for (id, on) in checks {
            if let Some(c) = sub
                .get(id.as_str())
                .and_then(|i| i.as_check_menuitem().cloned())
            {
                let _ = c.set_checked(*on);
            }
        }
    }
}

/// True once the writer has turned AI on (a provider is set up).
fn ai_enabled(app: &AppHandle) -> bool {
    app.try_state::<AppState>()
        .map(|s| s.settings.get()["ai"]["enabled"].as_bool().unwrap_or(false))
        .unwrap_or(false)
}

/// Rebuilds the menu bar, for example after AI is turned on or off.
pub fn refresh(app: &AppHandle) -> tauri::Result<()> {
    app.set_menu(build(app)?)?;
    Ok(())
}

pub fn build(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let sep = || PredefinedMenuItem::separator(app);
    let ai = ai_enabled(app);

    let writer = SubmenuBuilder::new(app, "Writer")
        .item(&item(app, "about", "About Writer", None)?)
        .item(&sep()?)
        .item(&item(app, "settings", "Settings…", Some("CmdOrCtrl+,"))?)
        .item(&sep()?)
        .item(&PredefinedMenuItem::services(app, None)?)
        .item(&sep()?)
        .item(&PredefinedMenuItem::hide(app, None)?)
        .item(&PredefinedMenuItem::hide_others(app, None)?)
        .item(&PredefinedMenuItem::show_all(app, None)?)
        .item(&sep()?)
        .item(&item(app, "quit", "Quit Writer", Some("CmdOrCtrl+Q"))?)
        .build()?;

    let file = SubmenuBuilder::new(app, "File")
        .item(&item(app, "new", "New", Some("CmdOrCtrl+N"))?)
        .item(&item(app, "new-folder", "New Folder…", None)?)
        .item(&item(app, "import", "Import…", Some("CmdOrCtrl+Shift+I"))?)
        .item(&sep()?)
        .item(&PredefinedMenuItem::close_window(app, None)?)
        .item(&item(app, "save", "Save", Some("CmdOrCtrl+S"))?)
        .item(&item(app, "rename", "Rename…", None)?)
        .item(&item(app, "move", "Move To…", None)?)
        .item(&item(app, "trash", "Move to Trash", None)?)
        .item(&sep()?)
        .item(&item(app, "print", "Print…", Some("CmdOrCtrl+P"))?)
        .build()?;

    let edit = SubmenuBuilder::new(app, "Edit")
        .item(&PredefinedMenuItem::undo(app, None)?)
        .item(&PredefinedMenuItem::redo(app, None)?)
        .item(&sep()?)
        .item(&PredefinedMenuItem::cut(app, None)?)
        .item(&PredefinedMenuItem::copy(app, None)?)
        .item(&PredefinedMenuItem::paste(app, None)?)
        .item(&PredefinedMenuItem::select_all(app, None)?)
        .item(&sep()?)
        .item(&item(
            app,
            "search-library",
            "Search Library",
            Some("CmdOrCtrl+Shift+O"),
        )?)
        .build()?;

    let format = SubmenuBuilder::new(app, "Format")
        .item(&item(app, "format:bold", "Bold", Some("CmdOrCtrl+B"))?)
        .item(&item(app, "format:italic", "Italic", Some("CmdOrCtrl+I"))?)
        .item(&item(
            app,
            "format:strike",
            "Strikethrough",
            Some("CmdOrCtrl+Shift+X"),
        )?)
        .item(&item(app, "format:code", "Code", Some("CmdOrCtrl+E"))?)
        .item(&item(app, "format:link", "Link…", Some("CmdOrCtrl+K"))?)
        .item(&sep()?)
        .item(&headings(app)?)
        .item(&item(
            app,
            "format:paragraph",
            "Paragraph",
            Some("CmdOrCtrl+0"),
        )?)
        .item(&sep()?)
        .item(&item(
            app,
            "format:bullet-list",
            "Bulleted List",
            Some("CmdOrCtrl+Shift+8"),
        )?)
        .item(&item(
            app,
            "format:ordered-list",
            "Numbered List",
            Some("CmdOrCtrl+Shift+7"),
        )?)
        .item(&item(
            app,
            "format:task-list",
            "Task List",
            Some("CmdOrCtrl+Shift+9"),
        )?)
        .item(&item(
            app,
            "format:quote",
            "Quote",
            Some("CmdOrCtrl+Shift+."),
        )?)
        .build()?;

    let mut view = SubmenuBuilder::new(app, "View").item(&check(
        app,
        "toggle-library",
        "Library",
        Some("CmdOrCtrl+Shift+L"),
    )?);
    if ai {
        view = view.item(&item(
            app,
            "ai-toggle-margin",
            "Show/Hide Margin",
            Some("CmdOrCtrl+Shift+M"),
        )?);
    }
    let view = view
        .item(&sep()?)
        .item(&check(
            app,
            "focus-mode",
            "Focus Mode",
            Some("CmdOrCtrl+Shift+F"),
        )?)
        .item(&check(
            app,
            "typewriter-mode",
            "Typewriter Mode",
            Some("CmdOrCtrl+Shift+T"),
        )?)
        .item(&check(app, "style-check", "Style Check", None)?)
        .item(&sep()?)
        .item(&item(
            app,
            "text-bigger",
            "Bigger Text",
            Some("CmdOrCtrl+="),
        )?)
        .item(&item(
            app,
            "text-smaller",
            "Smaller Text",
            Some("CmdOrCtrl+-"),
        )?)
        .item(&sep()?)
        .item(&PredefinedMenuItem::fullscreen(app, None)?)
        .build()?;

    let window = SubmenuBuilder::new(app, "Window")
        .item(&PredefinedMenuItem::minimize(app, None)?)
        .item(&PredefinedMenuItem::maximize(app, None)?)
        .build()?;

    let help = SubmenuBuilder::new(app, "Help")
        .item(&item(app, "help", "Writer Help", None)?)
        .build()?;

    if !ai {
        return Menu::with_items(
            app,
            &[&writer, &file, &edit, &format, &view, &window, &help],
        );
    }
    // Section 6: the AI menu appears only once a provider is set up. Its
    // items go to the focused window as `menu-action` (src/app/useReview.ts).
    let ai_menu = SubmenuBuilder::new(app, "AI")
        .item(&item(
            app,
            "ai-review",
            "Review This Paragraph",
            Some("CmdOrCtrl+Shift+R"),
        )?)
        .item(&item(
            app,
            "ai-propose",
            "Edit Selection…",
            Some("CmdOrCtrl+J"),
        )?)
        .item(&sep()?)
        .item(&item(
            app,
            "ai-research",
            "Research…",
            Some("CmdOrCtrl+Shift+E"),
        )?)
        .item(&item(app, "ai-past-research", "Past Research", None)?)
        .build()?;
    Menu::with_items(
        app,
        &[
            &writer, &file, &edit, &format, &view, &ai_menu, &window, &help,
        ],
    )
}

fn headings(app: &AppHandle) -> tauri::Result<Submenu<Wry>> {
    let mut b = SubmenuBuilder::new(app, "Heading");
    for level in 1..=6 {
        b = b.item(&item(
            app,
            &format!("format:heading-{level}"),
            &format!("Heading {level}"),
            Some(&format!("CmdOrCtrl+{level}")),
        )?);
    }
    b.build()
}

pub fn handle(app: &AppHandle, event: MenuEvent) {
    let id = event.id().as_ref();
    let result = match id {
        "about" => windows::open_settings(app, Some("about")),
        "settings" => windows::open_settings(app, None),
        "quit" => {
            windows::request_quit(app);
            Ok(())
        }
        "new" => {
            // New documents go to the folder the current window has selected.
            let folder = windows::focused_document_window(app).and_then(|l| {
                app.state::<AppState>()
                    .windows
                    .lock()
                    .unwrap()
                    .get(&l)
                    .and_then(|d| d.folder.clone())
            });
            windows::open_window(
                app,
                WindowDoc {
                    folder,
                    ..WindowDoc::default()
                },
            )
            .map(|_| ())
        }
        "print" => {
            match windows::focused_document_window(app).and_then(|l| app.get_webview_window(&l)) {
                Some(w) => w.print(),
                None => Ok(()),
            }
        }
        "help" => {
            let _ = std::process::Command::new("/usr/bin/open")
                .arg(HELP_URL)
                .spawn();
            Ok(())
        }
        action => {
            if let Some(label) = windows::focused_document_window(app) {
                let _ = app.emit_to(label.as_str(), "menu-action", action);
            }
            Ok(())
        }
    };
    if let Err(e) = result {
        eprintln!("Writer: menu item {id} failed: {e}");
    }
}
