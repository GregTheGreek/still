// Adapted from Textus (https://github.com/CatVinci-Studio/Textus), src-tauri/crates/ai/src/doc_blocks.rs, commit e25b701.
// Copyright (c) 2026 CatVinci Studio and the Textus contributors. MIT License; see THIRD_PARTY_NOTICES.md.

//! Block ids: each top-level block is named by a hash of its Markdown, so a
//! stale id names nothing rather than the wrong block. `src/editor/blocks.ts`
//! computes the same ids; both read `src/editor/fixtures/block-ids.json`.

/// FNV-1a (32-bit) over the text's UTF-8 bytes, as four base-36 digits,
/// least significant first.
pub fn hash_id(text: &str) -> String {
    let mut h: u32 = 0x811c_9dc5;
    for b in text.as_bytes() {
        h ^= u32::from(*b);
        h = h.wrapping_mul(0x0100_0193);
    }
    let mut out = String::with_capacity(4);
    for _ in 0..4 {
        out.push(char::from_digit(h % 36, 36).unwrap_or('0'));
        h /= 36;
    }
    out
}

/// Each block's id, in order: its hash, then `-2`, `-3`… where the same hash
/// came before.
pub fn block_ids<S: AsRef<str>>(markdowns: &[S]) -> Vec<String> {
    let mut seen = std::collections::HashMap::<String, usize>::new();
    markdowns
        .iter()
        .map(|m| {
            let base = hash_id(m.as_ref());
            let n = seen.entry(base.clone()).or_insert(0);
            *n += 1;
            if *n == 1 {
                base
            } else {
                format!("{base}-{n}")
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_match_the_shared_fixture() {
        let fixture: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../src/editor/fixtures/block-ids.json"
        ))
        .unwrap();
        let cases = fixture["cases"].as_array().unwrap();
        let markdowns: Vec<&str> = cases
            .iter()
            .map(|c| c["markdown"].as_str().unwrap())
            .collect();
        let expected: Vec<&str> = cases.iter().map(|c| c["id"].as_str().unwrap()).collect();
        assert!(cases.len() >= 8);
        assert_eq!(block_ids(&markdowns), expected);
    }
}
