//! `settings.json` in the app data folder (ARCHITECTURE.md section 6).
//!
//! Settings are kept as JSON rather than a Rust struct so each part of the
//! app can own its own section (`writing`, `find`, `library`, `updates`, `ai`)
//! without the others knowing its fields. Missing fields take the defaults
//! below; unknown fields are kept as they are.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde_json::{json, Value};

use crate::error::{CmdResult, CommandError};
use crate::files::write_atomic;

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
        "practice": { "feedback": false }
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

impl Settings {
    pub fn load(data_dir: &Path, home: &Path) -> Settings {
        let file = data_dir.join("settings.json");
        let mut value = defaults(home);
        let stored = fs::read_to_string(&file).ok();
        let first_launch = stored.is_none();
        if let Some(stored) = stored.and_then(|t| serde_json::from_str::<Value>(&t).ok()) {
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
        let mut value = self.value.lock().unwrap();
        let mut next = value.clone();
        merge(&mut next, patch);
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
