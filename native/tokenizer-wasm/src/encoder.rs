use aho_corasick::{AhoCorasick, MatchKind};
use fancy_regex::Regex;
use serde::Deserialize;
use std::{cmp::Reverse, collections::BinaryHeap};
use unicode_normalization::{UnicodeNormalization, is_nfc};

const DATA: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/vocabulary.bin"));
const RULES: &str = include_str!(concat!(env!("OUT_DIR"), "/rules.json"));
const ALPHABET_BYTES: usize = 256 * 4;
const INDEX_START: usize = ALPHABET_BYTES + 4;
const INDEX_LEN: usize = u32::from_le_bytes([
    DATA[ALPHABET_BYTES],
    DATA[ALPHABET_BYTES + 1],
    DATA[ALPHABET_BYTES + 2],
    DATA[ALPHABET_BYTES + 3],
]) as usize;
const MERGE_START: usize = INDEX_START + INDEX_LEN * 4;
const MERGE_BYTES: usize = 12;

#[derive(Deserialize)]
struct Rules {
    splits: Vec<(String, bool)>,
    added: Vec<(String, bool)>,
    nfc: bool,
}

pub(crate) struct Encoder {
    splits: Vec<(Regex, bool)>,
    raw_added: AhoCorasick,
    normalized_added: AhoCorasick,
    nfc: bool,
}

impl Encoder {
    pub(crate) fn new() -> Self {
        let rules: Rules = serde_json::from_str(RULES).expect("verified tokenizer rules");
        let matcher = |normalized| {
            AhoCorasick::builder()
                .match_kind(MatchKind::LeftmostLongest)
                .build(
                    rules
                        .added
                        .iter()
                        .filter(|(_, flag)| *flag == normalized)
                        .map(|(text, _)| {
                            if normalized && rules.nfc {
                                text.nfc().collect::<String>()
                            } else {
                                text.clone()
                            }
                        }),
                )
                .expect("verified added tokens")
        };
        let raw_added = matcher(false);
        let normalized_added = matcher(true);
        Self {
            splits: rules
                .splits
                .into_iter()
                .map(|(pattern, matches_only)| {
                    (
                        Regex::new(&pattern).expect("verified split pattern"),
                        matches_only,
                    )
                })
                .collect(),
            raw_added,
            normalized_added,
            nfc: rules.nfc,
        }
    }

    pub(crate) fn count(&self, text: &str) -> Option<usize> {
        split_added(text, &self.raw_added, |piece| {
            let normalized;
            let piece = if self.nfc && !is_nfc(piece) {
                normalized = piece.nfc().collect::<String>();
                &normalized
            } else {
                piece
            };
            split_added(piece, &self.normalized_added, |segment| {
                self.count_segments(segment, 0)
            })
        })
    }

    fn count_segments(&self, text: &str, index: usize) -> Option<usize> {
        if text.is_empty() {
            return Some(0);
        }
        let Some((splitter, matches_only)) = self.splits.get(index) else {
            return Some(count_word(text.as_bytes()));
        };
        let mut count = 0;
        let mut cursor = 0;
        for found in splitter.find_iter(text) {
            let found = found.ok()?;
            if !matches_only {
                count += self.count_segments(&text[cursor..found.start()], index + 1)?;
            }
            count += self.count_segments(found.as_str(), index + 1)?;
            cursor = found.end();
        }
        if !matches_only {
            count += self.count_segments(&text[cursor..], index + 1)?;
        }
        Some(count)
    }
}

fn split_added(
    text: &str,
    matcher: &AhoCorasick,
    count: impl Fn(&str) -> Option<usize>,
) -> Option<usize> {
    let mut total = 0;
    let mut cursor = 0;
    for found in matcher.find_iter(text) {
        total += count(&text[cursor..found.start()])? + 1;
        cursor = found.end();
    }
    Some(total + count(&text[cursor..])?)
}

fn int_at(offset: usize) -> u32 {
    u32::from_le_bytes(DATA[offset..offset + 4].try_into().unwrap())
}

fn lookup(left: u32, right: u32) -> Option<(u32, u32)> {
    let left = left as usize;
    if left + 1 >= INDEX_LEN {
        return None;
    }
    let mut lower = int_at(INDEX_START + left * 4) as usize;
    let mut upper = int_at(INDEX_START + (left + 1) * 4) as usize;
    while lower < upper {
        let middle = (lower + upper) / 2;
        let entry = MERGE_START + middle * MERGE_BYTES;
        match int_at(entry).cmp(&right) {
            std::cmp::Ordering::Less => lower = middle + 1,
            std::cmp::Ordering::Equal => return Some((int_at(entry + 4), int_at(entry + 8))),
            std::cmp::Ordering::Greater => upper = middle,
        }
    }
    None
}

struct Token {
    id: u32,
    prev: Option<usize>,
    next: Option<usize>,
}

fn count_word(word: &[u8]) -> usize {
    let mut count = word.len();
    if count < 2 {
        return count;
    }
    let mut tokens: Vec<_> = word
        .iter()
        .enumerate()
        .map(|(index, &byte)| Token {
            id: int_at(usize::from(byte) * 4),
            prev: index.checked_sub(1),
            next: (index + 1 < word.len()).then_some(index + 1),
        })
        .collect();
    let mut merges = BinaryHeap::new();
    let push = |merges: &mut BinaryHeap<_>, tokens: &[Token], left| {
        let token: &Token = &tokens[left];
        if let Some(right) = token.next
            && let Some((rank, merged)) = lookup(token.id, tokens[right].id)
        {
            merges.push(Reverse((rank, left, right, merged)));
        }
    };
    for index in 0..word.len() - 1 {
        push(&mut merges, &tokens, index);
    }
    while let Some(Reverse((rank, left, right, merged))) = merges.pop() {
        if tokens[left].next != Some(right)
            || lookup(tokens[left].id, tokens[right].id) != Some((rank, merged))
        {
            continue;
        }
        tokens[left].id = merged;
        tokens[left].next = tokens[right].next.take();
        if let Some(next) = tokens[left].next {
            tokens[next].prev = Some(left);
        }
        count -= 1;
        if let Some(previous) = tokens[left].prev {
            push(&mut merges, &tokens, previous);
        }
        push(&mut merges, &tokens, left);
    }
    count
}
