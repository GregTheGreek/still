// Adapted from Textus (https://github.com/CatVinci-Studio/Textus), src-tauri/crates/ai/src/rules/registry.rs, commit e25b701.
// Copyright (c) 2026 CatVinci Studio and the Textus contributors. MIT License; see THIRD_PARTY_NOTICES.md.

//! Every rule the Style check ships. Rules report only an id; the label is
//! what the underline's tooltip names the finding.

pub struct RuleInfo {
    pub id: &'static str,
    pub label: &'static str,
}

pub const RULES: &[RuleInfo] = &[
    RuleInfo {
        id: "shared.doubled-word",
        label: "Doubled word",
    },
    RuleInfo {
        id: "en.filler",
        label: "Filler",
    },
    RuleInfo {
        id: "en.redundant",
        label: "Redundant",
    },
    RuleInfo {
        id: "en.wordy",
        label: "Wordy",
    },
    RuleInfo {
        id: "en.plain",
        label: "Plain English",
    },
];

pub fn info(id: &str) -> &'static RuleInfo {
    RULES
        .iter()
        .find(|r| r.id == id)
        .unwrap_or_else(|| panic!("rule {id} is not in the registry"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_are_unique_and_scoped() {
        for (i, r) in RULES.iter().enumerate() {
            assert!(
                RULES[i + 1..].iter().all(|o| o.id != r.id),
                "{} twice",
                r.id
            );
            let scope = r.id.split('.').next().unwrap();
            assert!(["shared", "en"].contains(&scope), "{}", r.id);
        }
    }
}
