use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{env, fs, path::Path};

fn read_verified(path: &Path, sha256: &str) -> Vec<u8> {
    println!("cargo:rerun-if-changed={}", path.display());
    let bytes = fs::read(path).unwrap_or_else(|err| panic!("{}: {err}", path.display()));
    assert_eq!(
        format!("{:x}", Sha256::digest(&bytes)),
        sha256,
        "{}",
        path.display()
    );
    bytes
}

fn main() {
    println!("cargo:rerun-if-env-changed=STG_TOKENIZER_MODEL");
    println!("cargo:rerun-if-env-changed=STG_TOKENIZER_ASSET_DIR");
    let model = env::var("STG_TOKENIZER_MODEL").expect("set STG_TOKENIZER_MODEL");
    let directory = env::var("STG_TOKENIZER_ASSET_DIR").expect("set STG_TOKENIZER_ASSET_DIR");
    let (tokenizer_sha, template_sha) = match model.as_str() {
        "deepseek" => (
            "c90dfa01249db1be4245780a052ede752e1361c612ac6d08e2bdada7d599476b",
            "95b7033a693b321ceaefb6f89ad07d1e0cf2b095305711f934a4ac649456739d",
        ),
        "minimax" => (
            "bb1f1626cf01448f1e3b6036d0a061ffc66c91d9046aada14ea23a5441b5ad6e",
            "961e3f96b2c08d26555efdfeb3b384d5e81181bf0cfc04edbadc31c6e507b431",
        ),
        _ => panic!("unknown tokenizer model"),
    };
    let path = Path::new(&directory);
    let bytes = read_verified(&path.join("tokenizer.json"), tokenizer_sha);
    let template = read_verified(&path.join("chat_template.jinja"), template_sha);
    let config: Value = serde_json::from_slice(&bytes).expect("valid tokenizer.json");
    let out = env::var_os("OUT_DIR").unwrap();
    let out = Path::new(&out);
    let vocabulary = &config["model"]["vocab"];
    let get_id = |piece: &str| {
        vocabulary[piece]
            .as_u64()
            .unwrap_or_else(|| panic!("missing token {piece:?}")) as u32
    };

    let mut extra_symbol = 256;
    let mut binary = Vec::new();
    for byte in 0..=255 {
        let cp = match byte {
            33..=126 | 161..=172 | 174..=255 => byte,
            _ => {
                extra_symbol += 1;
                extra_symbol - 1
            }
        };
        let symbol = char::from_u32(cp).unwrap().to_string();
        binary.extend(get_id(&symbol).to_le_bytes());
    }
    let mut merges = Vec::new();
    for (rank, value) in config["model"]["merges"]
        .as_array()
        .unwrap()
        .iter()
        .enumerate()
    {
        let (left, right) = if let Some(pair) = value.as_array() {
            (pair[0].as_str().unwrap(), pair[1].as_str().unwrap())
        } else {
            value.as_str().unwrap().split_once(' ').unwrap()
        };
        merges.push([
            get_id(left),
            get_id(right),
            rank as u32,
            get_id(&format!("{left}{right}")),
        ]);
    }
    merges.sort_unstable();
    let offset_count = merges.last().unwrap()[0] + 2;
    binary.extend(offset_count.to_le_bytes());
    let mut next_merge = 0;
    for left in 0..offset_count {
        while next_merge < merges.len() && merges[next_merge][0] < left {
            next_merge += 1;
        }
        binary.extend((next_merge as u32).to_le_bytes());
    }
    for [_, right, rank, merged] in merges {
        for field in [right, rank, merged] {
            binary.extend(field.to_le_bytes());
        }
    }
    fs::write(out.join("vocabulary.bin"), binary).unwrap();
    let splits = config["pre_tokenizer"]["pretokenizers"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|entry| entry["type"] == "Split")
        .map(|entry| json!([entry["pattern"]["Regex"], entry["invert"]]))
        .collect::<Vec<_>>();
    let added = config["added_tokens"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entry| json!([entry["content"], entry["normalized"]]))
        .collect::<Vec<_>>();
    let config = json!({
        "splits": splits,
        "added": added,
        "nfc": config["normalizer"]["type"] == "NFC",
    });
    fs::write(out.join("rules.json"), config.to_string()).unwrap();
    let template = String::from_utf8(template)
        .unwrap()
        .replace(r#"m.get("wo_eos", false)"#, "(m.wo_eos | default(false))");
    fs::write(out.join("chat_template.jinja"), template).unwrap();
    println!("cargo:rustc-env=STG_TOKENIZER_FAMILY={model}");
    println!("cargo:rustc-check-cfg=cfg(stg_deepseek)");
    if model == "deepseek" {
        println!("cargo:rustc-cfg=stg_deepseek");
    }
}
