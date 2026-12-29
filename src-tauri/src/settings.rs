//! `settings.json` in the app data folder (ARCHITECTURE.md section 6).
//!
//! Settings are kept as JSON rather than a Rust struct so each part of the
//! app can own its own section (`writing`, `find`, `library`, `updates`, `ai`)
//! without the others knowing its fields. Missing fields take the defaults
//! below; unknown fields are kept as they are.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde_json::{json, Value};

use crate::error::{CmdResult, CommandError};
use crate::files::write_atomic;

pub const MAX_WORKSPACE_BYTES: usize = 64 * 1024;

pub struct Settings {
    file: PathBuf,
    value: Mutex<Value>,
    /// True when there was no settings file at start: Still's first launch.
    pub first_launch: bool,
}

pub fn defaults(home: &Path) -> Value {
    json!({
        "version": 1,
        "writing": {
            "font": "mono", "size": 18, "width": "medium", "smartPunctuation": true,
            "focus": true, "typewriter": true, "focusUnit": "sentence", "typewriterHeight": 0.4, "cursor": "line",
            "theme": "system", "syntaxParts": ["adjectives", "adverbs", "repetition"]
        },
        "find": { "matchCase": false, "wholeWord": false },
        "library": { "folder": home.join("Still").to_string_lossy() },
        "updates": { "automatic": false },
        "practice": { "feedback": false },
        "workspaces": { "revision": 0, "active": null, "items": [] }
    })
}

/// Merges `patch` into `base`: objects merge key by key, anything else
/// replaces the old value.
pub fn merge(base: &mut Value, patch: &Value) {
    match (base, patch) {
        (Value::Object(b), Value::Object(p)) => {
            for (k, v) in p {
                match b.get_mut(k) {
                    Some(existing) if existing.is_object() && v.is_object() => merge(existing, v),
                    _ => {
                        b.insert(k.clone(), v.clone());
                    }
                }
            }
        }
        (b, p) => *b = p.clone(),
    }
}

/// Check the collection here; the window owns the layout schema inside each
/// workspace. The built-in Still workspace is always present, selected by null.
fn validate_workspaces(active: &Value, items: &[Value]) -> CmdResult<()> {
    let invalid = |m: &str| CommandError::Invalid(m.into());
    if items.len() > 32 {
        return Err(invalid("Keep at most 32 workspaces."));
    }
    // Match JavaScript's trim(): it counts a BOM, but not Next Line.
    let space = |c: char| c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}');
    let mut names = HashSet::new();
    for item in items {
        if item["version"] != 1 {
            return Err(invalid("Expected a version 1 workspace."));
        }
        let name = item["name"].as_str().unwrap_or_default();
        if name.is_empty()
            || name.trim_matches(space) != name
            || name.chars().count() > 48
            || name.chars().any(|c| c.is_ascii_control())
        {
            return Err(invalid(
                "Use 1–48 characters with no control characters or leading or trailing spaces.",
            ));
        }
        let key = name.to_lowercase();
        if key == "still" || !names.insert(key) {
            return Err(invalid("That workspace name is already in use."));
        }
        if item.to_string().len() > MAX_WORKSPACE_BYTES {
            return Err(invalid("A workspace can be at most 64 KB."));
        }
    }
    if !active.is_null() && !items.iter().any(|item| item["name"] == *active) {
        return Err(invalid("Choose a saved workspace or the default."));
    }
    Ok(())
}

impl Settings {
    pub fn load(data_dir: &Path, home: &Path) -> Settings {
        let file = data_dir.join("settings.json");
        let mut value = defaults(home);
        let stored = fs::read_to_string(&file).ok();
        let first_launch = stored.is_none();
        if let Some(stored) = stored
            .and_then(|t| serde_json::from_str::<Value>(&t).ok())
            .filter(Value::is_object)
        {
            merge(&mut value, &stored);
        }
        Settings {
            file,
            value: Mutex::new(value),
            first_launch,
        }
    }

    pub fn get(&self) -> Value {
        self.value.lock().unwrap().clone()
    }

    /// Applies a patch from a window. The library folder can only change
    /// through `set_library_folder`, which moves the files.
    pub fn apply_patch(&self, patch: &Value) -> CmdResult<Value> {
        if !patch["library"]["folder"].is_null() {
            return Err(CommandError::Invalid(
                "Use set_library_folder to move the library.".into(),
            ));
        }
        self.apply(patch)
    }

    pub fn apply(&self, patch: &Value) -> CmdResult<Value> {
        // A non-object would replace the entire settings file, including workspaces.
        if !patch.is_object() || patch.get("workspaces").is_some() {
            return Err(CommandError::Invalid(
                "Send a settings patch without workspaces. Use save_workspaces to change them."
                    .into(),
            ));
        }
        self.update(|next| {
            merge(next, patch);
            Ok(())
        })
    }

    /// Replace, don't merge, the whole collection. Check the revision under
    /// the same lock as the write, so two windows can't both save over it.
    pub fn save_workspaces(
        &self,
        expected_revision: u64,
        active: Value,
        items: Vec<Value>,
    ) -> CmdResult<Value> {
        validate_workspaces(&active, &items)?;
        self.update(|next| {
            let revision = next["workspaces"]["revision"].as_u64().unwrap_or(0);
            if revision != expected_revision {
                return Err(CommandError::WorkspaceConflict);
            }
            // The next revision must still be an exact JavaScript integer.
            if revision >= (1 << 53) - 1 {
                return Err(CommandError::Invalid("Invalid workspace revision.".into()));
            }
            next["workspaces"] =
                json!({"revision": revision + 1, "active": active, "items": items});
            Ok(())
        })
    }

    fn update(&self, edit: impl FnOnce(&mut Value) -> CmdResult<()>) -> CmdResult<Value> {
        let mut value = self.value.lock().unwrap();
        let mut next = value.clone();
        edit(&mut next)?;
        self.write(&next)?;
        *value = next.clone();
        Ok(next)
    }

    /// Writes the current settings, so the next launch isn't a first launch.
    pub fn save(&self) -> CmdResult<()> {
        let value = self.value.lock().unwrap();
        self.write(&value)
    }

    fn write(&self, value: &Value) -> CmdResult<()> {
        if let Some(dir) = self.file.parent() {
            fs::create_dir_all(dir)?;
        }
        let text = serde_json::to_vec_pretty(value).map_err(|e| CommandError::Io(e.to_string()))?;
        write_atomic(&self.file, &text)?;
        Ok(())
    }

    pub fn library_folder(&self) -> PathBuf {
        PathBuf::from(
            self.value.lock().unwrap()["library"]["folder"]
                .as_str()
                .unwrap_or_default(),
        )
    }

    pub fn automatic_updates(&self) -> bool {
        self.value.lock().unwrap()["updates"]["automatic"]
            .as_bool()
            .unwrap_or(false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn merge_keeps_unknown_sections_and_replaces_leaves() {
        let mut base = defaults(Path::new("/Users/greg"));
        merge(
            &mut base,
            &json!({ "writing": { "size": 20 }, "ai": { "enabled": true } }),
        );
        assert_eq!(base["writing"]["size"], 20);
        assert_eq!(base["writing"]["font"], "mono");
        assert_eq!(base["ai"]["enabled"], true);
        assert_eq!(base["library"]["folder"], "/Users/greg/Still");
    }

    fn workspace(name: &str) -> Value {
        json!({ "version": 1, "name": name, "tabs": "hidden" })
    }

    #[test]
    fn workspaces_replace_only_their_section_and_cannot_be_patched() {
        let dir = std::env::temp_dir().join(format!("writer-workspaces-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let file = dir.join("settings.json");
        // Earlier settings have no workspaces.
        fs::write(&file, r#"{"writing":{"size":22},"other":true}"#).unwrap();
        let settings = Settings::load(&dir, &dir);
        assert_eq!(
            settings.get()["workspaces"],
            json!({"revision":0,"active":null,"items":[]})
        );
        let first = settings
            .save_workspaces(0, json!("Quiet"), vec![workspace("Quiet")])
            .unwrap();
        assert_eq!(first["other"], true);
        assert_eq!(first["writing"]["size"], 22);
        assert_eq!(
            first["workspaces"],
            json!({"revision":1,"active":"Quiet","items":[workspace("Quiet")]})
        );
        for patch in [
            json!(null),
            json!([]),
            json!({"workspaces":null}),
            json!({"workspaces":{"revision":3}}),
        ] {
            assert!(settings.apply_patch(&patch).is_err());
        }
        assert_eq!(settings.get(), first);
        assert_eq!(Settings::load(&dir, &dir).get(), first);

        let mut stored = first;
        stored["workspaces"]["obsolete"] = json!(true);
        fs::write(&file, stored.to_string()).unwrap();
        let reloaded = Settings::load(&dir, &dir);
        reloaded
            .apply_patch(&json!({"writing":{"size":16}}))
            .unwrap();
        let next = reloaded.save_workspaces(1, Value::Null, vec![]).unwrap();
        assert_eq!(next["writing"]["size"], 16);
        assert_eq!(
            next["workspaces"],
            json!({"revision":2,"active":null,"items":[]})
        );
        assert_eq!(Settings::load(&dir, &dir).get(), next);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn only_one_window_can_save_the_same_workspace_revision() {
        let dir =
            std::env::temp_dir().join(format!("writer-workspaces-race-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let settings = Settings::load(&dir, &dir);
        let barrier = std::sync::Barrier::new(2);
        let save = |name: &str| {
            barrier.wait();
            settings.save_workspaces(0, json!(name), vec![workspace(name)])
        };
        let (a, b) = std::thread::scope(|scope| {
            let other = scope.spawn(|| save("Quiet"));
            (save("Notes"), other.join().unwrap())
        });
        let (saved, e) = match (a, b) {
            (Ok(saved), Err(e)) | (Err(e), Ok(saved)) => (saved, e),
            _ => panic!("one save must succeed and the other fail"),
        };
        assert_eq!(json!(e)["kind"], "Conflict");
        assert_eq!(saved["workspaces"]["revision"], 1);
        assert_eq!(settings.get(), saved);
        assert_eq!(Settings::load(&dir, &dir).get(), saved);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_failed_write_does_not_advance_the_workspace_revision() {
        let dir = std::env::temp_dir().join(format!("writer-workspaces-io-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let settings = Settings::load(&dir, &dir);
        fs::create_dir(dir.join("settings.json")).unwrap();
        assert!(settings.save_workspaces(0, Value::Null, vec![]).is_err());
        assert_eq!(settings.get()["workspaces"]["revision"], 0);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn validates_workspace_structure_names_and_active_selection() {
        let check = |items: &[Value]| validate_workspaces(&Value::Null, items);
        for bad in [
            Value::Null,
            json!([]),
            json!({"version":"1","name":"a"}),
            json!({"version":2,"name":"a"}),
            json!({"version":1,"name":5}),
        ] {
            assert!(check(&[bad]).is_err());
        }
        for name in [
            "",
            " x",
            "x ",
            "x\u{feff}",
            "a\nb",
            "a\x7fb",
            "stILL",
            &"🌙".repeat(49),
        ] {
            assert!(check(&[workspace(name)]).is_err());
        }
        assert!(check(&[workspace(&"🌙".repeat(48))]).is_ok());
        assert!(check(&[workspace("Été"), workspace("été")]).is_err());
        for active in [
            json!(true),
            json!("still"),
            json!("notes"),
            json!("Missing"),
        ] {
            assert!(validate_workspaces(&active, &[workspace("Notes")]).is_err());
        }
    }

    #[test]
    fn workspace_limits_count_profiles_and_compact_utf8_bytes() {
        let items: Vec<_> = (0..33).map(|i| workspace(&i.to_string())).collect();
        assert!(validate_workspaces(&Value::Null, &items).is_err());
        assert!(validate_workspaces(&Value::Null, &items[..32]).is_ok());
        let mut item = workspace("🌙");
        item["data"] = json!("");
        let padding = "x".repeat(MAX_WORKSPACE_BYTES - item.to_string().len());
        item["data"] = json!(padding);
        assert!(validate_workspaces(&Value::Null, std::slice::from_ref(&item)).is_ok());
        item["data"] = json!(padding + "x");
        assert!(validate_workspaces(&Value::Null, &[item]).is_err());
    }

    #[test]
    fn stored_settings_survive_a_reload_and_patches_cannot_move_the_library() {
        let dir = std::env::temp_dir().join(format!("writer-settings-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let s = Settings::load(&dir, Path::new("/home"));
        assert!(s.first_launch);
        // Focus and typewriter mode start on, and turning one off sticks.
        assert_eq!(s.get()["writing"]["focus"], true);
        assert_eq!(s.get()["writing"]["typewriter"], true);
        s.apply_patch(&json!({ "writing": { "theme": "dark", "typewriter": false } }))
            .unwrap();
        assert!(s
            .apply_patch(&json!({ "library": { "folder": "/tmp" } }))
            .is_err());
        let again = Settings::load(&dir, Path::new("/home"));
        assert!(!again.first_launch);
        assert_eq!(again.get()["writing"]["theme"], "dark");
        assert_eq!(again.get()["writing"]["typewriter"], false);
        assert_eq!(again.get()["writing"]["focus"], true);
        assert_eq!(again.library_folder(), PathBuf::from("/home/Still"));
    }
}
