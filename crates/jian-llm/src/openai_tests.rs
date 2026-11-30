//! The one thing a fake server cannot show: what only OpenAI's own address is sent.

use serde_json::{Value, json};

use super::body;
use crate::{Load, Message, OnDemand, Params, Part, Request, Role, ToolSpec};

fn request(model: &str, loads: usize) -> Request {
    let spec = |name: &str| ToolSpec {
        name: name.to_owned(),
        description: String::new(),
        input_schema: json!({ "type": "object" }),
        cache: false,
    };
    let part = |role, parts| Message { role, parts };
    let mut messages = vec![Message::user("go")];
    let mut on_demand = OnDemand {
        deferred: vec!["alpha".to_owned(), "beta".to_owned()],
        loads: Vec::new(),
    };
    for (id, name) in &[("c1", "beta"), ("c2", "alpha")][..loads] {
        let id = (*id).to_owned();
        messages.push(part(
            Role::Assistant,
            [id.clone(), format!("{id}-other")]
                .into_iter()
                .map(|id| Part::ToolUse {
                    id,
                    name: "find_tools".to_owned(),
                    input: json!({}),
                })
                .collect(),
        ));
        messages.push(part(
            Role::User,
            [id.clone(), format!("{id}-other")]
                .into_iter()
                .map(|id| Part::ToolResult {
                    id,
                    text: "ok".to_owned(),
                    is_error: false,
                })
                .collect(),
        ));
        on_demand.loads.push(Load {
            call: id,
            tools: vec![(*name).to_owned()],
        });
    }
    Request {
        model: model.to_owned(),
        system: Vec::new(),
        messages,
        tools: ["find_tools", "alpha", "beta"].map(spec).into(),
        params: Params {
            on_demand,
            ..Params::default()
        },
    }
}

fn kinds(body: &Value) -> Vec<&str> {
    let input = body["input"].as_array().unwrap();
    input
        .iter()
        .map(|item| item["type"].as_str().unwrap_or("message"))
        .collect()
}

#[test]
fn a_loaded_definition_follows_the_results_of_its_step_and_the_list_never_changes() {
    let before = body(&request("gpt-5.4", 1), true);
    let after = body(&request("gpt-5.4", 2), true);
    assert_eq!(
        kinds(&before),
        [
            "message",
            "function_call",
            "function_call",
            "function_call_output",
            "function_call_output",
            "additional_tools",
        ]
    );
    assert_eq!(
        before["input"][5],
        json!({ "type": "additional_tools", "role": "developer", "tools": [
            { "type": "function", "name": "beta", "description": "", "parameters": { "type": "object" } },
        ]})
    );
    assert_eq!(before["tools"].as_array().unwrap().len(), 1);
    assert_eq!(before["tools"], after["tools"]);
    // Everything said before the second load is as it was.
    let (one, two) = (
        before["input"].as_array().unwrap(),
        after["input"].as_array().unwrap(),
    );
    assert_eq!(two[..one.len()], one[..]);
}

#[test]
fn an_older_gpt_another_server_and_a_refused_form_are_sent_the_loaded_list() {
    let mut refused = request("gpt-6.2-sol", 1);
    refused.params.plain = true;
    for (request, official) in [
        (request("gpt-5.3", 1), true),
        (request("gpt-4o", 1), true),
        (request("gpt-6-sol", 1), false),
        (refused, true),
    ] {
        let body = body(&request, official);
        assert!(!kinds(&body).contains(&"additional_tools"));
        let tools = body["tools"].as_array().unwrap();
        assert_eq!(
            (&tools[0]["name"], &tools[1]["name"]),
            (&json!("find_tools"), &json!("beta"))
        );
        assert_eq!(tools.len(), 2);
    }
}
