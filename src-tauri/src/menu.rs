//! The menu bar (ARCHITECTURE.md section 6). Items that act on a document
//! send a `menu-action` event to the document window the writer used last;
//! the rest are handled here. Linux has no app menu, so there Settings ends
//! the Edit menu, Quit the File menu and About the Help menu.

use tauri::menu::{
    CheckMenuItem, CheckMenuItemBuilder, Menu, MenuEvent, MenuItem, MenuItemBuilder,
    PredefinedMenuItem, Submenu, SubmenuBuilder,
};
use tauri::{AppHandle, Emitter, Manager, Runtime, Wry};

use crate::state::{AppState, WindowDoc};
use crate::windows;

/// The key that shows and hides the library sidebar. One place to change it.
const LIBRARY_KEY: &str = "CmdOrCtrl+Shift+L";
/// The key that opens and closes the Practice panel (section 20).
const PRACTICE_KEY: &str = "CmdOrCtrl+Shift+P";

const HELP_URL: &str = "https://github.com/GregTheGreek/still#readme";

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

const MAC: bool = cfg!(target_os = "macos");

/// View › Highlighted Words: what Syntax Highlight colors, saved in settings.
/// Parts of speech come from Apple's tagger, so Linux offers only repeats.
fn highlighted_words<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Submenu<R>> {
    let mut sub = SubmenuBuilder::new(app, "Highlighted Words");
    if !MAC {
        return sub
            .item(&check(
                app,
                "syntax-part:repetition",
                "Repeated Words",
                None,
            )?)
            .build();
    }
    for (part, text) in [
        ("adjectives", "Adjectives"),
        ("nouns", "Nouns"),
        ("adverbs", "Adverbs"),
        ("verbs", "Verbs"),
        ("conjunctions", "Conjunctions"),
    ] {
        sub = sub.item(&check(app, &format!("syntax-part:{part}"), text, None)?);
    }
    sub.separator()
        .item(&check(
            app,
            "syntax-part:repetition",
            "Repeated Words",
            None,
        )?)
        .build()
}

/// Sets the checkmarks of the menu's check items, by id, one submenu deep.
pub fn set_checks(app: &AppHandle, checks: &std::collections::HashMap<String, bool>) {
    let Some(menu) = app.menu() else { return };
    let Ok(items) = menu.items() else { return };
    let subs = items.iter().filter_map(|i| i.as_submenu().cloned());
    let nested: Vec<Submenu<Wry>> = subs
        .clone()
        .flat_map(|s| s.items().unwrap_or_default())
        .filter_map(|i| i.as_submenu().cloned())
        .collect();
    for sub in subs.chain(nested) {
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

    let writer = if MAC {
        Some(
            SubmenuBuilder::new(app, "Still")
                .item(&item(app, "about", "About Still", None)?)
                .item(&sep()?)
                .item(&item(app, "settings", "Settings…", Some("CmdOrCtrl+,"))?)
                .item(&sep()?)
                .item(&PredefinedMenuItem::services(app, None)?)
                .item(&sep()?)
                .item(&PredefinedMenuItem::hide(app, None)?)
                .item(&PredefinedMenuItem::hide_others(app, None)?)
                .item(&PredefinedMenuItem::show_all(app, None)?)
                .item(&sep()?)
                .item(&item(app, "quit", "Quit Still", Some("CmdOrCtrl+Q"))?)
                .build()?,
        )
    } else {
        None
    };

    let mut file = SubmenuBuilder::new(app, "File")
        .item(&item(app, "new-tab", "New Tab", Some("CmdOrCtrl+T"))?)
        .item(&item(app, "new-window", "New Window", None)?)
        .item(&item(app, "new-folder", "New Folder…", None)?)
        .item(&item(app, "import", "Import…", Some("CmdOrCtrl+Shift+I"))?)
        .item(&sep()?)
        .item(&item(app, "close", "Close Tab", Some("CmdOrCtrl+W"))?)
        .item(&item(app, "save", "Save", Some("CmdOrCtrl+S"))?)
        .item(&item(app, "move", "Move To…", None)?)
        .item(&item(app, "trash", "Move to Trash", None)?)
        .item(&sep()?)
        .item(&item(app, "print", "Print…", Some("CmdOrCtrl+P"))?);
    if !MAC {
        file = file
            .item(&sep()?)
            .item(&item(app, "quit", "Quit", Some("CmdOrCtrl+Q"))?);
    }
    let file = file.build()?;

    let mut edit = SubmenuBuilder::new(app, "Edit")
        .item(&PredefinedMenuItem::undo(app, None)?)
        .item(&PredefinedMenuItem::redo(app, None)?)
        .item(&sep()?)
        .item(&PredefinedMenuItem::cut(app, None)?)
        .item(&PredefinedMenuItem::copy(app, None)?)
        .item(&PredefinedMenuItem::paste(app, None)?)
        .item(&PredefinedMenuItem::select_all(app, None)?)
        .item(&sep()?)
        .item(&find(app)?)
        .item(&item(
            app,
            "search-library",
            "Search Library",
            Some("CmdOrCtrl+Shift+O"),
        )?);
    if !MAC {
        edit = edit
            .item(&sep()?)
            .item(&item(app, "settings", "Settings…", Some("CmdOrCtrl+,"))?);
    }
    let edit = edit.build()?;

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
        .item(&sep()?)
        .item(&table(app)?)
        .item(&item(
            app,
            "format:footnote",
            "Insert Footnote",
            Some("CmdOrCtrl+Alt+N"),
        )?)
        .build()?;

    let mut view = SubmenuBuilder::new(app, "View")
        .item(&check(app, "toggle-library", "Library", Some(LIBRARY_KEY))?)
        .item(&check(
            app,
            "toggle-outline",
            "Outline",
            Some("CmdOrCtrl+Alt+O"),
        )?)
        .item(&check(
            app,
            "toggle-practice",
            "Practice",
            Some(PRACTICE_KEY),
        )?);
    if ai {
        view = view
            .item(&item(
                app,
                "ai-toggle-margin",
                "Show/Hide Margin",
                Some("CmdOrCtrl+Shift+M"),
            )?)
            .item(&item(
                app,
                "ai-review-activity",
                "Review Activity",
                Some("CmdOrCtrl+Alt+Shift+A"),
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
        .item(&check(
            app,
            "syntax-highlight",
            "Syntax Highlight",
            Some("CmdOrCtrl+Shift+H"),
        )?)
        .item(&highlighted_words(app)?)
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
        .item(&item(
            app,
            "customize-still",
            "Customize Still…",
            Some("CmdOrCtrl+Alt+,"),
        )?)
        .item(&item(
            app,
            "reset-workspace",
            "Restore Default Workspace",
            None,
        )?)
        .item(&sep()?)
        .item(&PredefinedMenuItem::fullscreen(app, None)?)
        .build()?;

    let mut window = SubmenuBuilder::new(app, "Window");
    // GTK menus can't minimize or zoom; Linux windows have their own buttons.
    if MAC {
        window = window
            .item(&PredefinedMenuItem::minimize(app, None)?)
            .item(&PredefinedMenuItem::maximize(app, None)?)
            .item(&sep()?);
    }
    let mut window = window
        .item(&item(app, "next-tab", "Show Next Tab", Some("Ctrl+Tab"))?)
        .item(&item(
            app,
            "previous-tab",
            "Show Previous Tab",
            Some("Ctrl+Shift+Tab"),
        )?)
        .item(&sep()?);
    // ⌃1–⌃8 pick a tab by position and ⌃9 the last one, as ⌘1–⌘9 do in
    // browsers; ⌘1–⌘6 stay with the headings. macOS's "Switch to Desktop N"
    // shortcuts also use ⌃1–⌃9 but are off by default; when turned on they win.
    // On Linux the headings have Ctrl, so tabs take Alt as browsers do there.
    let tab_key = if MAC { "Ctrl" } else { "Alt" };
    for n in 1..=8 {
        window = window.item(&item(
            app,
            &format!("select-tab:{n}"),
            &format!("Tab {n}"),
            Some(&format!("{tab_key}+{n}")),
        )?);
    }
    let window = window
        .item(&item(
            app,
            "select-tab:last",
            "Last Tab",
            Some(&format!("{tab_key}+9")),
        )?)
        .build()?;

    let mut help = SubmenuBuilder::new(app, "Help").item(&item(app, "help", "Still Help", None)?);
    if !MAC {
        help = help
            .item(&sep()?)
            .item(&item(app, "about", "About Still", None)?);
    }
    let help = help.build()?;

    let mut menus: Vec<&dyn tauri::menu::IsMenuItem<Wry>> = Vec::new();
    if let Some(writer) = &writer {
        menus.push(writer);
    }
    menus.extend([
        &file as &dyn tauri::menu::IsMenuItem<Wry>,
        &edit,
        &format,
        &view,
    ]);
    if !ai {
        menus.extend([&window as &dyn tauri::menu::IsMenuItem<Wry>, &help]);
        return Menu::with_items(app, &menus);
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
    menus.extend([
        &ai_menu as &dyn tauri::menu::IsMenuItem<Wry>,
        &window,
        &help,
    ]);
    Menu::with_items(app, &menus)
}

/// Edit › Find. The items act on the window's document (src/app/FindBar.tsx).
fn find(app: &AppHandle) -> tauri::Result<Submenu<Wry>> {
    SubmenuBuilder::new(app, "Find")
        .item(&item(app, "find", "Find…", Some("CmdOrCtrl+F"))?)
        .item(&item(
            app,
            "find-replace",
            "Find and Replace…",
            Some("CmdOrCtrl+Alt+F"),
        )?)
        .item(&item(app, "find-next", "Find Next", Some("CmdOrCtrl+G"))?)
        .item(&item(
            app,
            "find-previous",
            "Find Previous",
            Some("CmdOrCtrl+Shift+G"),
        )?)
        .build()
}

/// Format › Table. The row and column items act on the table the caret is in.
fn table(app: &AppHandle) -> tauri::Result<Submenu<Wry>> {
    SubmenuBuilder::new(app, "Table")
        .item(&item(
            app,
            "format:table",
            "Insert Table",
            Some("CmdOrCtrl+Alt+T"),
        )?)
        .item(&PredefinedMenuItem::separator(app)?)
        .item(&item(app, "format:table-add-row", "Add Row", None)?)
        .item(&item(app, "format:table-add-column", "Add Column", None)?)
        .item(&PredefinedMenuItem::separator(app)?)
        .item(&item(app, "format:table-delete-row", "Delete Row", None)?)
        .item(&item(
            app,
            "format:table-delete-column",
            "Delete Column",
            None,
        )?)
        .item(&item(app, "format:table-delete", "Delete Table", None)?)
        .build()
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

/// A new window with an untitled tab, creating documents in the folder the
/// current window has selected.
fn new_window(app: &AppHandle) -> tauri::Result<()> {
    let folder = windows::focused_document_window(app).and_then(|l| {
        app.state::<AppState>()
            .windows
            .lock()
            .unwrap()
            .get(&l)
            .and_then(|d| d.folder.clone())
    });
    windows::open_window(app, WindowDoc::with_path(None, folder)).map(|_| ())
}

pub fn handle(app: &AppHandle, event: MenuEvent) {
    let id = event.id().as_ref();
    let result = match id {
        "about" => windows::open_settings(app, Some("about")),
        "settings" => windows::open_settings(app, None),
        "quit" => {
            windows::request_quit(app, false);
            Ok(())
        }
        "new-window" => new_window(app),
        // A new tab needs a document window; without one it opens a window.
        "new-tab" => match windows::focused_document_window(app) {
            Some(label) => app.emit_to(label.as_str(), "menu-action", id),
            None => new_window(app),
        },
        // ⌘W closes a tab in a document window (the window when its only tab
        // is empty) and closes any other window, such as Settings.
        "close" => {
            let other = app
                .webview_windows()
                .into_values()
                .find(|w| w.is_focused().unwrap_or(false))
                .filter(|w| {
                    !app.state::<AppState>()
                        .windows
                        .lock()
                        .unwrap()
                        .contains_key(w.label())
                });
            match other {
                Some(w) => w.close(),
                None => match windows::focused_document_window(app) {
                    Some(label) => app.emit_to(label.as_str(), "menu-action", "close-tab"),
                    None => Ok(()),
                },
            }
        }
        "print" => {
            match windows::focused_document_window(app).and_then(|l| app.get_webview_window(&l)) {
                Some(w) => w.print(),
                None => Ok(()),
            }
        }
        "help" => {
            let _ = crate::commands::links::system_open().arg(HELP_URL).spawn();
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
        eprintln!("Still: menu item {id} failed: {e}");
    }
}
