//! A small Chat Completions client (section 13) for local servers that
//! don't serve the Responses API, and for models whose names Pi would route
//! elsewhere. It serves turns without tools: a turn's `submit_*` tool is
//! asked for as a JSON reply instead, and checked by the same tool code.

use std::time::Duration;

use serde_json::{json, Value};

use crate::providers::{CancelToken, ModelError, ReviewOutput, ReviewTurn};

pub struct LocalChat {
    http: reqwest::Client,
    rt: tokio::runtime::Handle,
}

/// `<base>/chat/completions`, whether or not the base already ends with it.
pub fn endpoint(base: &str) -> String {
    let base = base.trim().trim_end_matches('/');
    if base.ends_with("/chat/completions") {
        base.to_string()
    } else {
        format!("{base}/chat/completions")
    }
}

/// The JSON object in a model's reply, with or without a code fence.
pub fn json_in(reply: &str) -> Option<Value> {
    let start = reply.find('{')?;
    let end = reply.rfind('}')?;
    serde_json::from_str(reply.get(start..=end)?).ok()
}

impl LocalChat {
    pub fn new(rt: tokio::runtime::Handle) -> LocalChat {
        LocalChat {
            http: reqwest::Client::builder()
                .connect_timeout(Duration::from_secs(10))
                .build()
                .unwrap_or_default(),
            rt,
        }
    }

    pub async fn review(
        &self,
        turn: ReviewTurn,
        key: Option<String>,
        cancel: CancelToken,
    ) -> Result<ReviewOutput, ModelError> {
        let submit = match turn.tools.as_slice() {
            [] => None,
            [only] if only.name().starts_with("submit_") => Some(only.clone()),
            _ => {
                return Err(ModelError::NotConfigured(
                    "This model is reached without tool calls, so it can't run reviewers that search the web.".into(),
                ))
            }
        };
        let Some(base) = turn
            .provider
            .base_url
            .clone()
            .filter(|b| !b.trim().is_empty())
        else {
            return Err(ModelError::NotConfigured(
                "Add the server's address in Settings › AI.".into(),
            ));
        };
        let mut system = turn.instructions.clone();
        if let Some(tool) = &submit {
            system.push_str(&format!(
                "\n\nYou can't call tools here. Instead of calling {}, reply with only a JSON object holding its arguments, matching this JSON Schema:\n{}",
                tool.name(),
                tool.parameters()
            ));
        }
        let mut messages = vec![
            json!({ "role": "system", "content": system }),
            json!({ "role": "user", "content": turn.prompt }),
        ];
        let http = self.http.clone();
        let url = endpoint(&base);
        let model = turn.model.clone();
        let work = async move {
            let mut tokens = 0;
            for attempt in 0..2 {
                let mut request = http.post(&url).json(&json!({ "model": model, "messages": messages, "temperature": 0.2, "stream": false }));
                if let Some(key) = &key {
                    request = request.bearer_auth(key);
                }
                let response = request
                    .send()
                    .await
                    .map_err(|e| crate::providers::classify(e.to_string()))?;
                let status = response.status();
                let body: Value = response
                    .json()
                    .await
                    .map_err(|e| ModelError::Provider(e.to_string()))?;
                if !status.is_success() {
                    let message = body["error"]["message"]
                        .as_str()
                        .map(str::to_string)
                        .unwrap_or_else(|| body.to_string());
                    return Err(crate::providers::classify(format!("{status}: {message}")));
                }
                tokens += body["usage"]["total_tokens"].as_u64().unwrap_or(0);
                let reply = body["choices"][0]["message"]["content"]
                    .as_str()
                    .unwrap_or("")
                    .to_string();
                let Some(tool) = &submit else {
                    return Ok(ReviewOutput {
                        final_message: reply,
                        tokens,
                    });
                };
                let outcome = match json_in(&reply) {
                    Some(args) => tool.call(args).await,
                    None => Err("The reply held no JSON object.".to_string()),
                };
                match outcome {
                    Ok(_) => {
                        return Ok(ReviewOutput {
                            final_message: "done".into(),
                            tokens,
                        })
                    }
                    Err(problem) if attempt == 0 => {
                        messages.push(json!({ "role": "assistant", "content": reply }));
                        messages.push(json!({ "role": "user", "content": format!("{problem} Reply again with only the corrected JSON object.") }));
                    }
                    Err(_) => break,
                }
            }
            Ok(ReviewOutput {
                final_message: "done".into(),
                tokens,
            })
        };
        let timeout = Duration::from_secs(turn.timeout_secs.max(1));
        let task = self.rt.spawn(async move {
            tokio::select! {
                out = tokio::time::timeout(timeout, work) => out.unwrap_or_else(|_| Err(ModelError::Provider("The model took too long to answer.".into()))),
                _ = cancel.cancelled() => Err(ModelError::Cancelled),
            }
        });
        task.await
            .unwrap_or_else(|e| Err(ModelError::Provider(e.to_string())))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn json_is_found_inside_a_fenced_reply() {
        let reply = "Sure.\n```json\n{\"comments\": []}\n```";
        assert_eq!(json_in(reply), Some(json!({ "comments": [] })));
        assert_eq!(json_in("no json"), None);
    }

    #[test]
    fn the_endpoint_is_completed_once() {
        assert_eq!(
            endpoint("http://127.0.0.1:1234/v1/"),
            "http://127.0.0.1:1234/v1/chat/completions"
        );
        assert_eq!(
            endpoint("http://h/v1/chat/completions"),
            "http://h/v1/chat/completions"
        );
    }
}
