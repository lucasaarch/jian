//! Typed xurl operations; the machine bridge receives these as a structured argv vector.

use jian_plugin_api::{ToolDef, ToolError};
use serde_json::{Value, json};

const MAX_RESULTS: u64 = 100;

/// Tools exposed by each configured xurl app/user account.
pub(crate) fn definitions() -> Vec<ToolDef> {
    [
        tool("search_posts", "Search recent X posts.", schema(&json!({"query": string("Search query"), "count": count()}), &["query"]), true),
        tool("read_post", "Read a post by its numeric ID or X URL.", schema(&json!({"post_id": string("Post ID or X URL")}), &["post_id"]), true),
        tool("lookup_user", "Look up an X profile by username.", schema(&json!({"username": string("Username, with or without @")}), &["username"]), true),
        tool("whoami", "Show the X profile selected by this xurl account.", schema(&json!({}), &[]), true),
        tool("list_user_posts", "List recent posts from an X user.", schema(&json!({"username": string("Username, with or without @"), "count": count()}), &["username"]), true),
        tool("home_timeline", "Read the authenticated account's home timeline.", schema(&json!({"count": count()}), &[]), true),
        tool("mentions", "Read mentions of the authenticated account.", schema(&json!({"count": count()}), &[]), true),
        tool("publish_post", "Publish a post, optionally attaching uploaded media IDs.", schema(&json!({"text": string("Post text"), "media_ids": {"type":"array", "items": string("Media ID"), "maxItems": 4}}), &["text"]), false),
        tool("reply_to_post", "Reply to an X post.", schema(&json!({"post_id": string("Post ID or X URL"), "text": string("Reply text"), "media_ids": {"type":"array", "items": string("Media ID"), "maxItems": 4}}), &["post_id", "text"]), false),
        tool("quote_post", "Quote an X post.", schema(&json!({"post_id": string("Post ID or X URL"), "text": string("Quote text"), "media_ids": {"type":"array", "items": string("Media ID"), "maxItems": 4}}), &["post_id", "text"]), false),
        tool("delete_post", "Delete one of the authenticated account's posts.", schema(&json!({"post_id": string("Post ID")}), &["post_id"]), false),
        tool("upload_media", "Upload a user-selected image or video file from the connected machine to X.", schema(&json!({"path": string("Local file path on the connected machine"), "media_type": string("Optional MIME type, for example image/png"), "category": string("Optional X media category")}), &["path"]), false),
        tool("media_status", "Check X processing status for an uploaded media ID.", schema(&json!({"media_id": string("X media ID")}), &["media_id"]), true),
        tool("like_post", "Like an X post.", schema(&json!({"post_id": string("Post ID or X URL")}), &["post_id"]), false),
        tool("unlike_post", "Remove the authenticated account's like from an X post.", schema(&json!({"post_id": string("Post ID or X URL")}), &["post_id"]), false),
        tool("repost", "Repost an X post.", schema(&json!({"post_id": string("Post ID or X URL")}), &["post_id"]), false),
        tool("undo_repost", "Undo the authenticated account's repost.", schema(&json!({"post_id": string("Post ID or X URL")}), &["post_id"]), false),
        tool("bookmark_post", "Bookmark an X post.", schema(&json!({"post_id": string("Post ID or X URL")}), &["post_id"]), false),
        tool("remove_bookmark", "Remove a bookmark from an X post.", schema(&json!({"post_id": string("Post ID or X URL")}), &["post_id"]), false),
        tool("list_bookmarks", "List the authenticated account's bookmarks.", schema(&json!({"count": count()}), &[]), true),
        tool("list_likes", "List posts liked by the authenticated account.", schema(&json!({"count": count()}), &[]), true),
        tool("follow_user", "Follow an X user.", schema(&json!({"username": string("Username, with or without @")}), &["username"]), false),
        tool("unfollow_user", "Unfollow an X user.", schema(&json!({"username": string("Username, with or without @")}), &["username"]), false),
        tool("list_followers", "List followers of the authenticated account or a selected user.", schema(&json!({"username": string("Optional user handle"), "count": count()}), &[]), true),
        tool("list_following", "List users followed by the authenticated account or a selected user.", schema(&json!({"username": string("Optional user handle"), "count": count()}), &[]), true),
        tool("block_user", "Block an X user.", schema(&json!({"username": string("Username, with or without @")}), &["username"]), false),
        tool("unblock_user", "Unblock an X user.", schema(&json!({"username": string("Username, with or without @")}), &["username"]), false),
        tool("mute_user", "Mute an X user.", schema(&json!({"username": string("Username, with or without @")}), &["username"]), false),
        tool("unmute_user", "Unmute an X user.", schema(&json!({"username": string("Username, with or without @")}), &["username"]), false),
        tool("send_dm", "Send an X direct message.", schema(&json!({"username": string("Recipient username"), "text": string("Message text")}), &["username", "text"]), false),
        tool("list_dms", "List recent X direct messages.", schema(&json!({"count": count()}), &[]), true),
        tool("api_request", "Call an X API v2 endpoint through xurl. Use only when a specific operation has no dedicated tool.", schema(&json!({"method": {"type":"string", "enum":["GET","POST","PUT","PATCH","DELETE"]}, "path": string("X API v2 path beginning /2/"), "body": string("Optional raw request body"), "content_type": string("Optional request Content-Type")}), &["path"]), false),
    ]
    .into_iter()
    .collect()
}

fn tool(name: &'static str, description: &str, input_schema: Value, read_only: bool) -> ToolDef {
    ToolDef {
        name,
        description: description.to_owned(),
        input_schema,
        read_only,
        machine: true,
        keywords: &[],
    }
}

fn schema(properties: &Value, required: &[&str]) -> Value {
    json!({"type":"object", "properties":properties, "required":required, "additionalProperties":false})
}

fn string(description: &str) -> Value {
    json!({"type":"string", "description":description})
}

fn count() -> Value {
    json!({"type":"integer", "minimum":1, "maximum":MAX_RESULTS})
}

/// Builds a single xurl command without shell parsing or caller-controlled flags.
pub(crate) fn command(
    app: &str,
    username: Option<&str>,
    tool: &str,
    input: &Value,
) -> Result<Vec<String>, ToolError> {
    let mut args = vec!["xurl".to_owned(), "--app".to_owned(), app.to_owned()];
    if let Some(username) = username {
        args.extend(["--username".to_owned(), username.to_owned()]);
    }
    match tool {
        "search_posts" => {
            args.extend([
                "search".into(),
                required_text(input, "query", 1024)?,
                "-n".into(),
                count_arg(input)?,
            ]);
        }
        "read_post" => args.extend(["read".into(), post_ref(input, "post_id")?]),
        "lookup_user" => args.extend(["user".into(), handle(input, "username")?]),
        "whoami" => args.push("whoami".into()),
        "list_user_posts" => args.extend([
            "posts".into(),
            handle(input, "username")?,
            "-n".into(),
            count_arg(input)?,
        ]),
        "home_timeline" => args.extend(["timeline".into(), "-n".into(), count_arg(input)?]),
        "mentions" => args.extend(["mentions".into(), "-n".into(), count_arg(input)?]),
        "publish_post" => append_post(&mut args, "post", None, input)?,
        "reply_to_post" => {
            append_post(&mut args, "reply", Some(post_ref(input, "post_id")?), input)?;
        }
        "quote_post" => append_post(&mut args, "quote", Some(post_ref(input, "post_id")?), input)?,
        "delete_post" => args.extend(["delete".into(), numeric_id(input, "post_id")?]),
        "upload_media" => {
            args.extend(["media".into(), "upload".into()]);
            if let Some(media_type) = optional_text(input, "media_type", 100)? {
                if !media_type
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"/._+-".contains(&byte))
                {
                    return Err(ToolError::new("enter a valid media MIME type"));
                }
                args.extend(["--media-type".into(), media_type]);
            }
            if let Some(category) = optional_text(input, "category", 100)? {
                if !category
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
                {
                    return Err(ToolError::new("enter a valid xurl media category"));
                }
                args.extend(["--category".into(), category]);
            }
            args.push(local_path(input, "path")?);
        }
        "media_status" => args.extend([
            "media".into(),
            "status".into(),
            numeric_id(input, "media_id")?,
        ]),
        "like_post" => args.extend(["like".into(), post_ref(input, "post_id")?]),
        "unlike_post" => args.extend(["unlike".into(), post_ref(input, "post_id")?]),
        "repost" => args.extend(["repost".into(), post_ref(input, "post_id")?]),
        "undo_repost" => args.extend(["unrepost".into(), post_ref(input, "post_id")?]),
        "bookmark_post" => args.extend(["bookmark".into(), post_ref(input, "post_id")?]),
        "remove_bookmark" => args.extend(["unbookmark".into(), post_ref(input, "post_id")?]),
        "list_bookmarks" => args.extend(["bookmarks".into(), "-n".into(), count_arg(input)?]),
        "list_likes" => args.extend(["likes".into(), "-n".into(), count_arg(input)?]),
        "follow_user" => args.extend(["follow".into(), handle(input, "username")?]),
        "unfollow_user" => args.extend(["unfollow".into(), handle(input, "username")?]),
        "list_followers" => append_social_list(&mut args, "followers", input)?,
        "list_following" => append_social_list(&mut args, "following", input)?,
        "block_user" => args.extend(["block".into(), handle(input, "username")?]),
        "unblock_user" => args.extend(["unblock".into(), handle(input, "username")?]),
        "mute_user" => args.extend(["mute".into(), handle(input, "username")?]),
        "unmute_user" => args.extend(["unmute".into(), handle(input, "username")?]),
        "send_dm" => args.extend([
            "dm".into(),
            handle(input, "username")?,
            required_text(input, "text", 10000)?,
        ]),
        "list_dms" => args.extend(["dms".into(), "-n".into(), count_arg(input)?]),
        "api_request" => append_api_request(&mut args, input)?,
        _ => return Err(ToolError::new(format!("there is no X tool `{tool}`"))),
    }
    Ok(args)
}

fn append_post(
    args: &mut Vec<String>,
    command: &str,
    target: Option<String>,
    input: &Value,
) -> Result<(), ToolError> {
    args.push(command.to_owned());
    if let Some(target) = target {
        args.push(target);
    }
    args.push(required_text(input, "text", 25_000)?);
    for media_id in string_array(input, "media_ids", 4)? {
        args.extend(["--media-id".to_owned(), media_id]);
    }
    Ok(())
}

fn append_social_list(
    args: &mut Vec<String>,
    operation: &str,
    input: &Value,
) -> Result<(), ToolError> {
    args.push(operation.to_owned());
    if let Some(username) = optional_text(input, "username", 15)? {
        args.extend(["--of".to_owned(), normalize_handle(&username)?]);
    }
    args.extend(["-n".into(), count_arg(input)?]);
    Ok(())
}

fn append_api_request(args: &mut Vec<String>, input: &Value) -> Result<(), ToolError> {
    let path = required_text(input, "path", 2048)?;
    if !path.starts_with("/2/") || path.bytes().any(|b| b.is_ascii_control()) {
        return Err(ToolError::new("the xurl API path must begin with /2/"));
    }
    if let Some(method) = optional_text(input, "method", 10)? {
        let method = method.to_ascii_uppercase();
        if !["GET", "POST", "PUT", "PATCH", "DELETE"].contains(&method.as_str()) {
            return Err(ToolError::new(
                "the X API method must be GET, POST, PUT, PATCH, or DELETE",
            ));
        }
        args.extend(["-X".into(), method]);
    }
    args.push(path);
    if let Some(content_type) = optional_text(input, "content_type", 200)? {
        if content_type.bytes().any(|b| b.is_ascii_control()) {
            return Err(ToolError::new(
                "the content type contains a control character",
            ));
        }
        args.extend(["-H".into(), format!("Content-Type: {content_type}")]);
    }
    if let Some(body) = optional_text(input, "body", 100_000)? {
        args.extend(["-d".into(), body]);
    }
    Ok(())
}

fn required_text(input: &Value, key: &str, max: usize) -> Result<String, ToolError> {
    let value = input
        .get(key)
        .and_then(Value::as_str)
        // Structured argv keeps punctuation and line breaks out of shell syntax. NUL remains
        // forbidden because operating systems cannot represent it inside an argument.
        .filter(|value| !value.is_empty() && value.len() <= max && !value.bytes().any(|b| b == 0))
        .ok_or_else(|| ToolError::new(format!("enter a valid `{key}`")))?;
    Ok(value.to_owned())
}

fn optional_text(input: &Value, key: &str, max: usize) -> Result<Option<String>, ToolError> {
    match input.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(value)) if value.is_empty() => Ok(None),
        Some(Value::String(value)) if value.len() <= max && !value.bytes().any(|b| b == 0) => {
            Ok(Some(value.to_owned()))
        }
        _ => Err(ToolError::new(format!("enter a valid `{key}`"))),
    }
}

fn numeric_id(input: &Value, key: &str) -> Result<String, ToolError> {
    let value = required_text(input, key, 32)?;
    if value.bytes().all(|b| b.is_ascii_digit()) {
        Ok(value)
    } else {
        Err(ToolError::new(format!("`{key}` must be a numeric X ID")))
    }
}

fn post_ref(input: &Value, key: &str) -> Result<String, ToolError> {
    let value = required_text(input, key, 256)?;
    if value.bytes().all(|b| b.is_ascii_digit()) {
        return Ok(value);
    }
    let known_host = [
        "https://x.com/",
        "https://www.x.com/",
        "https://twitter.com/",
        "https://www.twitter.com/",
    ]
    .iter()
    .any(|prefix| value.starts_with(prefix));
    if !known_host {
        return Err(ToolError::new(format!(
            "`{key}` must be a numeric X post ID or an X post URL"
        )));
    }
    let Some((_, id)) = value.rsplit_once("/status/") else {
        return Err(ToolError::new(format!(
            "`{key}` must be a numeric X post ID or an X post URL"
        )));
    };
    let id = id.split(['?', '#']).next().unwrap_or_default();
    if id.bytes().all(|b| b.is_ascii_digit()) && !id.is_empty() {
        Ok(id.to_owned())
    } else {
        Err(ToolError::new(format!(
            "`{key}` must be a numeric X post ID or an X post URL"
        )))
    }
}

fn handle(input: &Value, key: &str) -> Result<String, ToolError> {
    normalize_handle(&required_text(input, key, 16)?)
}

fn normalize_handle(value: &str) -> Result<String, ToolError> {
    let trimmed = value.strip_prefix('@').unwrap_or(value);
    if !trimmed.is_empty()
        && trimmed.len() <= 15
        && trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_')
    {
        Ok(trimmed.to_owned())
    } else {
        Err(ToolError::new("enter a valid X username"))
    }
}

fn local_path(input: &Value, key: &str) -> Result<String, ToolError> {
    let path = required_text(input, key, 4096)?;
    if path == ".." || path.split(['/', '\\']).any(|part| part == "..") {
        return Err(ToolError::new(
            "media path cannot traverse parent directories",
        ));
    }
    Ok(path)
}

fn string_array(input: &Value, key: &str, max: usize) -> Result<Vec<String>, ToolError> {
    let Some(value) = input.get(key) else {
        return Ok(Vec::new());
    };
    let values = value
        .as_array()
        .filter(|values| values.len() <= max)
        .ok_or_else(|| ToolError::new(format!("`{key}` must contain at most {max} items")))?;
    values
        .iter()
        .map(|value| {
            let text = value.as_str().filter(|text| {
                !text.is_empty()
                    && text.len() <= 64
                    && text
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
            });
            text.map(str::to_owned)
                .ok_or_else(|| ToolError::new("enter valid X media IDs"))
        })
        .collect()
}

fn count_arg(input: &Value) -> Result<String, ToolError> {
    let count = match input.get("count") {
        None => 10,
        Some(value) => value
            .as_u64()
            .ok_or_else(|| ToolError::new("`count` must be a whole number"))?,
    };
    if (1..=MAX_RESULTS).contains(&count) {
        Ok(count.to_string())
    } else {
        Err(ToolError::new(format!(
            "`count` must be between 1 and {MAX_RESULTS}"
        )))
    }
}
