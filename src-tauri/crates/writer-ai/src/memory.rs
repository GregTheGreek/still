// Adapted from Textus (https://github.com/CatVinci-Studio/Textus), src-tauri/crates/ai/src/memory.rs and memory/select.rs, commit e25b701.
// Copyright (c) 2026 CatVinci Studio and the Textus contributors. MIT License; see THIRD_PARTY_NOTICES.md.

//! Writing memory (section 11): one Markdown file per memory, with a small
//! front-matter header, under `memory/personal/` or
//! `memory/projects/<top-level library folder>/`. Writer never shows the
//! model a memory the writer can't see and edit.

use std::collections::HashSet;
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::util::{day, now_ms, write_atomic};
use crate::{err, Result};

/// The most memory text a request carries.
pub const CAP: usize = 4000;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MemoryInfo {
    /// The file's path under `memory/`, such as `personal/british-spelling.md`.
    pub id: String,
    pub kind: String,
    /// "personal" or "project:<top-level folder>".
    pub scope: String,
    pub source: String,
    pub updated: String,
    pub preview: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewMemory {
    pub kind: String,
    pub scope: String,
    pub text: String,
    pub source: String,
}

#[derive(Clone, Debug)]
struct Memory {
    info: MemoryInfo,
    text: String,
}

const KINDS: [&str; 4] = ["requirement", "preference", "style", "project"];

/// Splits `---` front matter from the body; fields are `key: value`, with
/// anything after `#` a comment.
fn parse(file: &str) -> (Vec<(String, String)>, String) {
    let Some(rest) = file.strip_prefix("---\n") else {
        return (Vec::new(), file.trim().to_string());
    };
    let Some((header, body)) = rest.split_once("\n---") else {
        return (Vec::new(), file.trim().to_string());
    };
    let fields = header
        .lines()
        .filter_map(|l| l.split_once(':'))
        .map(|(k, v)| {
            (
                k.trim().to_string(),
                v.split('#').next().unwrap_or("").trim().to_string(),
            )
        })
        .collect();
    (
        fields,
        body.trim_start_matches(['\r', '\n']).trim().to_string(),
    )
}

fn words(text: &str) -> HashSet<String> {
    crate::util::words(text)
        .into_iter()
        .filter(|w| w.chars().count() >= 3)
        .collect()
}

fn slug(text: &str) -> String {
    let words: Vec<String> = crate::util::words(text).into_iter().take(6).collect();
    let s = words.join("-");
    if s.is_empty() {
        "memory".into()
    } else {
        crate::util::clip(&s, 48).to_string()
    }
}

pub struct MemoryStore {
    root: PathBuf,
    library: PathBuf,
}

impl MemoryStore {
    pub fn new(root: PathBuf, library: PathBuf) -> MemoryStore {
        MemoryStore { root, library }
    }

    /// The project a document belongs to: its top-level folder in the
    /// library, if it is in one.
    pub fn project_of(&self, doc: &str) -> Option<String> {
        let rel = Path::new(doc).strip_prefix(&self.library).ok()?;
        let mut parts = rel.components();
        let first = parts.next()?;
        parts.next()?;
        match first {
            Component::Normal(name) => Some(name.to_string_lossy().into_owned()),
            _ => None,
        }
    }

    fn dir_for(&self, scope: &str) -> Result<PathBuf> {
        if scope == "personal" {
            return Ok(self.root.join("personal"));
        }
        match scope.strip_prefix("project:") {
            Some(name)
                if !name.is_empty()
                    && !name.contains(['/', '\\'])
                    && name != ".."
                    && name != "." =>
            {
                Ok(self.root.join("projects").join(name))
            }
            _ => err(format!("Unknown memory scope {scope:?}.")),
        }
    }

    fn read_all(&self) -> Vec<Memory> {
        let mut dirs = vec![("personal".to_string(), self.root.join("personal"))];
        if let Ok(projects) = std::fs::read_dir(self.root.join("projects")) {
            for p in projects.flatten().filter(|p| p.path().is_dir()) {
                dirs.push((
                    format!("project:{}", p.file_name().to_string_lossy()),
                    p.path(),
                ));
            }
        }
        let mut out = Vec::new();
        for (scope, dir) in dirs {
            let Ok(files) = std::fs::read_dir(&dir) else {
                continue;
            };
            for f in files.flatten() {
                let path = f.path();
                if path.extension().is_none_or(|e| e != "md") {
                    continue;
                }
                let Ok(text) = std::fs::read_to_string(&path) else {
                    continue;
                };
                let (fields, body) = parse(&text);
                let field = |k: &str| {
                    fields
                        .iter()
                        .find(|(key, _)| key == k)
                        .map(|(_, v)| v.clone())
                };
                let is_style = path.file_name().is_some_and(|n| n == "style.md");
                let kind = field("kind")
                    .filter(|k| KINDS.contains(&k.as_str()))
                    .unwrap_or_else(|| {
                        if is_style {
                            "style".into()
                        } else {
                            "preference".into()
                        }
                    });
                let id = path
                    .strip_prefix(&self.root)
                    .unwrap_or(&path)
                    .to_string_lossy()
                    .replace('\\', "/");
                out.push(Memory {
                    info: MemoryInfo {
                        id,
                        kind,
                        scope: scope.clone(),
                        source: field("source").unwrap_or_else(|| "written".into()),
                        updated: field("updated")
                            .or_else(|| field("created"))
                            .unwrap_or_default(),
                        preview: body
                            .lines()
                            .find(|l| !l.trim().is_empty())
                            .unwrap_or("")
                            .trim()
                            .to_string(),
                    },
                    text: body,
                });
            }
        }
        out.sort_by(|a, b| {
            b.info
                .updated
                .cmp(&a.info.updated)
                .then(a.info.id.cmp(&b.info.id))
        });
        out
    }

    pub fn list(&self) -> Vec<MemoryInfo> {
        self.read_all().into_iter().map(|m| m.info).collect()
    }

    /// The file behind a memory id, refusing anything outside `memory/`.
    pub fn path(&self, id: &str) -> Result<PathBuf> {
        let rel = Path::new(id);
        if id.is_empty()
            || rel.components().any(|c| !matches!(c, Component::Normal(_)))
            || rel.extension().is_none_or(|e| e != "md")
        {
            return err("That isn't a memory.");
        }
        let path = self.root.join(rel);
        if !path.is_file() {
            return err("That memory no longer exists.");
        }
        Ok(path)
    }

    pub fn delete(&self, id: &str) -> Result<()> {
        std::fs::remove_file(self.path(id)?)?;
        Ok(())
    }

    pub fn add(&self, memory: NewMemory) -> Result<MemoryInfo> {
        if !KINDS.contains(&memory.kind.as_str()) {
            return err(format!("Unknown memory kind {:?}.", memory.kind));
        }
        let text = memory.text.trim();
        if text.is_empty() {
            return err("A memory needs some text.");
        }
        let dir = self.dir_for(&memory.scope)?;
        let today = day(now_ms());
        let base = slug(text);
        let mut path = dir.join(format!("{base}.md"));
        let mut n = 2;
        while path.exists() {
            path = dir.join(format!("{base}-{n}.md"));
            n += 1;
        }
        let file = format!(
            "---\nkind: {}\nscope: {}\ncreated: {today}\nupdated: {today}\nsource: {}\n---\n{text}\n",
            memory.kind, memory.scope, memory.source
        );
        write_atomic(&path, file.as_bytes())?;
        let id = path
            .strip_prefix(&self.root)
            .unwrap_or(&path)
            .to_string_lossy()
            .replace('\\', "/");
        self.list()
            .into_iter()
            .find(|m| m.id == id)
            .ok_or_else(|| crate::Error("The memory couldn't be read back.".into()))
    }

    /// The memory a request about `passage` in `doc` carries, up to `CAP`
    /// characters: requirements always, then the rest by the words they
    /// share with the passage, then by recency.
    pub fn select(&self, doc: &str, passage: &str) -> String {
        let project = self.project_of(doc).map(|p| format!("project:{p}"));
        let mut items: Vec<Memory> = self
            .read_all()
            .into_iter()
            .filter(|m| m.info.scope == "personal" || Some(&m.info.scope) == project.as_ref())
            .filter(|m| !m.text.is_empty())
            .collect();
        let focus = words(passage);
        let shared = |m: &Memory| words(&m.text).intersection(&focus).count();
        items.sort_by(|x, y| {
            let rule = |m: &Memory| m.info.kind != "requirement";
            rule(x)
                .cmp(&rule(y))
                .then_with(|| shared(y).cmp(&shared(x)))
                .then_with(|| y.info.updated.cmp(&x.info.updated))
        });
        let mut out = String::new();
        let mut chars = 0;
        for m in items {
            let line = format!("- ({}) {}\n", m.info.kind, m.text.replace('\n', " "));
            let size = line.chars().count();
            if chars + size <= CAP {
                chars += size;
                out.push_str(&line);
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store(name: &str) -> MemoryStore {
        let root =
            std::env::temp_dir().join(format!("writer-ai-mem-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        MemoryStore::new(root.join("memory"), PathBuf::from("/lib"))
    }

    fn new(kind: &str, scope: &str, text: &str) -> NewMemory {
        NewMemory {
            kind: kind.into(),
            scope: scope.into(),
            text: text.into(),
            source: "written".into(),
        }
    }

    #[test]
    fn memories_are_files_the_writer_can_list_and_delete() {
        let s = store("files");
        let m = s
            .add(new("preference", "personal", "Prefers British spelling."))
            .unwrap();
        assert_eq!(m.id, "personal/prefers-british-spelling.md");
        assert_eq!(m.preview, "Prefers British spelling.");
        let again = s
            .add(new("preference", "personal", "Prefers British spelling."))
            .unwrap();
        assert_eq!(again.id, "personal/prefers-british-spelling-2.md");
        let text = std::fs::read_to_string(s.path(&m.id).unwrap()).unwrap();
        assert!(text.starts_with("---\nkind: preference\nscope: personal\n"));
        assert!(s.path("../settings.json").is_err());
        assert!(s.add(new("preference", "project:../x", "No.")).is_err());
        s.delete(&m.id).unwrap();
        assert_eq!(s.list().len(), 1);
    }

    #[test]
    fn selection_takes_requirements_and_the_document_s_project_only() {
        let s = store("select");
        s.add(new("requirement", "personal", "Never use semicolons."))
            .unwrap();
        s.add(new(
            "project",
            "project:Novel",
            "The lighthouse keeper is called Lin.",
        ))
        .unwrap();
        s.add(new(
            "project",
            "project:Essays",
            "The essay series is about cities.",
        ))
        .unwrap();
        assert_eq!(s.project_of("/lib/Novel/ch1.md").as_deref(), Some("Novel"));
        assert_eq!(s.project_of("/lib/loose.md"), None);
        let picked = s.select("/lib/Novel/ch1.md", "The lighthouse at night");
        assert!(picked.contains("Never use semicolons."));
        assert!(picked.contains("lighthouse keeper"));
        assert!(!picked.contains("cities"));
        assert!(s.select("/lib/loose.md", "x").contains("semicolons"));
    }

    #[test]
    fn selection_stays_under_the_cap_and_prefers_what_bears_on_the_passage() {
        let s = store("cap");
        for i in 0..60 {
            s.add(new(
                "preference",
                "personal",
                &format!("Preference number {i}: {}", "filler words here ".repeat(5)),
            ))
            .unwrap();
        }
        s.add(new(
            "style",
            "personal",
            "Dialogue for the lighthouse keeper is clipped.",
        ))
        .unwrap();
        let picked = s.select("/lib/a.md", "lighthouse keeper dialogue");
        assert!(picked.chars().count() <= CAP);
        assert!(picked.contains("lighthouse keeper"));
    }
}
