mod encoder;

use crate::encoder::Encoder;
use minijinja::{Environment, Error, ErrorKind};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
#[cfg(target_arch = "wasm32")]
use std::slice;
use std::sync::OnceLock;

const TEMPLATE: &str = include_str!(concat!(env!("OUT_DIR"), "/chat_template.jinja"));
const FAMILY: &str = env!("STG_TOKENIZER_FAMILY");
const MAX_TEXT_BYTES: usize = 128 * 1024;

static ENCODER: OnceLock<Encoder> = OnceLock::new();

#[derive(Deserialize)]
struct Input {
    request: Option<String>,
    output_sequences: Option<Vec<Sequence>>,
    chat_finish_reasons: Option<Vec<ChatFinish>>,
    scope: Scope,
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
enum Scope {
    Completed,
    Interrupted,
}

#[derive(Deserialize)]
struct Sequence {
    kind: String,
    index: u32,
    part: u32,
    text: String,
}

#[derive(Deserialize)]
struct ChatFinish {
    index: u32,
    reason: String,
}

#[derive(Default, Serialize)]
struct Counts {
    #[serde(skip_serializing_if = "Option::is_none")]
    input_tokens: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    output_tokens: Option<usize>,
}

fn rendered_prompt(raw: &str) -> Option<String> {
    let request: Value = serde_json::from_str(raw).ok()?;
    let request = request.as_object()?;
    let messages = request.get("messages")?.as_array()?;
    if messages.is_empty()
        || messages.len() > 256
        || [
            "functions",
            "tools",
            "response_format",
            "safety_check",
            "server_tool_calls",
        ]
        .iter()
        .any(|key| request.get(*key).is_some_and(|value| !value.is_null()))
        || messages.iter().any(|message| {
            !matches!(
                message["role"].as_str(),
                Some("system" | "developer" | "assistant" | "user")
            ) || !message["content"].is_string()
                || message.as_object().is_none_or(|fields| {
                    fields.keys().any(|key| {
                        !matches!(key.as_str(), "role" | "content" | "reasoning_content")
                    })
                })
        })
    {
        return None;
    }
    let mut values = Map::new();
    for field in [
        "messages",
        "reasoning_effort",
        "effort",
        "thinking_mode",
        "thinking",
        "enable_thinking",
        "drop_thinking",
    ] {
        if let Some(value) = request.get(field) {
            values.insert(field.into(), value.clone());
        }
    }
    if FAMILY == "deepseek" {
        match request.get("thinking") {
            Some(Value::Object(thinking)) => {
                if thinking.len() != 1 || request.contains_key("thinking_mode") {
                    return None;
                }
                let enabled = match thinking.get("type")?.as_str()? {
                    "enabled" => true,
                    "disabled" => false,
                    _ => return None,
                };
                values.insert("thinking".into(), Value::Bool(enabled));
            }
            Some(Value::Bool(_) | Value::Null) | None => (),
            _ => return None,
        }
        if request.get("reasoning_effort").and_then(Value::as_str) == Some("ultra") {
            values.insert("reasoning_effort".into(), Value::String("max".into()));
        }
    }
    values.insert("add_generation_prompt".into(), Value::Bool(true));
    let jinja = TEMPLATE_ENGINE.get_or_init(template_engine);
    let rendered = jinja
        .as_ref()
        .ok()?
        .get_template("prompt")
        .ok()?
        .render(values)
        .ok()?;
    (rendered.len() <= MAX_TEXT_BYTES).then_some(rendered)
}

static TEMPLATE_ENGINE: OnceLock<Result<Environment<'static>, Error>> = OnceLock::new();

fn template_engine() -> Result<Environment<'static>, Error> {
    let mut jinja = Environment::new();
    jinja.set_fuel(Some(50_000));
    jinja.set_debug(false);
    jinja.set_unknown_method_callback(minijinja_contrib::pycompat::unknown_method_callback);
    jinja.add_function("raise_exception", |_message: String| -> Result<(), Error> {
        Err(Error::new(
            ErrorKind::InvalidOperation,
            "unsupported prompt",
        ))
    });
    jinja.add_template("prompt", TEMPLATE)?;
    Ok(jinja)
}

fn rendered_completion(input: &Input) -> Option<String> {
    let output = input.output_sequences.as_deref()?;
    if input.chat_finish_reasons.as_deref().is_some_and(|reasons| {
        reasons
            .iter()
            .any(|finish| finish.index != 0 || !matches!(finish.reason.as_str(), "stop" | "length"))
    }) {
        return None;
    }
    let mut text = None;
    let mut reasoning = None;
    for sequence in output {
        if sequence.index != 0 || sequence.part != 0 {
            return None;
        }
        match sequence.kind.as_str() {
            "text" if text.is_none() => text = Some(sequence.text.as_str()),
            "reasoning" if reasoning.is_none() && text.is_none() => {
                reasoning = Some(sequence.text.as_str())
            }
            _ => return None,
        }
    }

    let text = text.unwrap_or("");
    let reasoning = reasoning.filter(|value| !value.is_empty())?;
    let mut rendered = String::new();
    if FAMILY == "minimax" {
        rendered.push_str("<mm:think>");
    }
    rendered.push_str(reasoning);
    if !text.is_empty() {
        rendered.push_str(if FAMILY == "minimax" {
            "</mm:think>"
        } else {
            "</think>"
        });
        rendered.push_str(text);
    } else if input.scope == Scope::Completed {
        return None;
    }
    if FAMILY == "minimax"
        && input.scope == Scope::Completed
        && matches!(input.chat_finish_reasons.as_deref(), Some([finish]) if finish.index == 0 && finish.reason == "stop")
    {
        rendered.push_str("[e~[");
    }
    (rendered.len() <= MAX_TEXT_BYTES).then_some(rendered)
}

fn count(input: &Input) -> Counts {
    let prompt = input.request.as_deref().and_then(rendered_prompt);
    let completion = rendered_completion(input);
    if prompt.is_none() && completion.is_none() {
        return Counts::default();
    }
    let encoder = ENCODER.get_or_init(Encoder::new);
    Counts {
        input_tokens: prompt.as_deref().and_then(|text| encoder.count(text)),
        output_tokens: completion.as_deref().and_then(|text| encoder.count(text)),
    }
}

#[cfg(target_arch = "wasm32")]
#[unsafe(no_mangle)]
pub extern "C" fn stg_alloc(len: i32) -> i32 {
    let bytes = vec![0_u8; len.max(1) as usize].into_boxed_slice();
    Box::into_raw(bytes) as *mut u8 as i32
}

#[cfg(target_arch = "wasm32")]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn count_tokens(ptr: i32, len: i32) -> i64 {
    let len = len.max(0) as usize;
    let result = if ptr > 0 && len <= 256 * 1024 {
        let input = unsafe { slice::from_raw_parts(ptr as *const u8, len) };
        serde_json::from_slice::<Input>(input)
            .ok()
            .map(|input| count(&input))
    } else {
        None
    };
    let bytes = serde_json::to_vec(&result.unwrap_or_default())
        .unwrap()
        .into_boxed_slice();
    let len = bytes.len();
    let ptr = Box::into_raw(bytes) as *mut u8 as u64;
    ((ptr << 32) | len as u64) as i64
}

#[cfg(target_arch = "wasm32")]
#[unsafe(export_name = "wizer.initialize")]
pub extern "C" fn initialize() {
    TEMPLATE_ENGINE
        .get_or_init(template_engine)
        .as_ref()
        .unwrap();
    ENCODER.get_or_init(Encoder::new);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn official_template_renders_recorded_request() {
        let fixtures: Value = serde_json::from_str(include_str!(
            "../../../tests/fixtures/provider-billing/conversations.json"
        ))
        .unwrap();
        let mut request = fixtures[FAMILY]["upstream_request"].clone();
        request["messages"] = fixtures["messages"].clone();
        let input = Input {
            request: Some(request.to_string()),
            output_sequences: None,
            chat_finish_reasons: None,
            scope: Scope::Completed,
        };
        let expected = if FAMILY == "deepseek" { 126 } else { 287 };
        assert_eq!(count(&input).input_tokens, Some(expected));
    }

    #[cfg(stg_deepseek)]
    #[test]
    fn deepseek_public_thinking_object_disables_prompt_thinking() {
        let request = |thinking| Input {
            request: Some(
                serde_json::json!({
                    "messages": [
                        {"role": "system", "content": "Be brief."},
                        {"role": "user", "content": "1+1?"}
                    ],
                    "thinking": thinking,
                })
                .to_string(),
            ),
            output_sequences: None,
            chat_finish_reasons: None,
            scope: Scope::Completed,
        };
        assert_eq!(
            count(&request(serde_json::json!({"type": "enabled"}))).input_tokens,
            Some(37)
        );
        assert_eq!(
            count(&request(serde_json::json!({"type": "disabled"}))).input_tokens,
            Some(12)
        );
        assert_eq!(
            count(&request(serde_json::json!({"type": "unknown"}))).input_tokens,
            None
        );
    }
}
