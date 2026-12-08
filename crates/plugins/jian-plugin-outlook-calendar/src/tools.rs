//! Outlook Calendar tools, with short pages and bounded event windows.

use jian_plugin_api::ToolDef;
use serde_json::{Value, json};

use crate::api::Api;
use crate::error::CalendarError;

const MAX_PAGE: u64 = 50;
const MAX_TEXT: usize = 8_000;

fn tool(
    name: &'static str,
    description: &str,
    properties: Value,
    required: &[&str],
    read_only: bool,
) -> ToolDef {
    ToolDef {
        name,
        description: description.to_owned(),
        input_schema: json!({ "type": "object", "properties": properties, "required": required, "additionalProperties": false }),
        read_only,
        machine: false,
        keywords: &[],
    }
}

/// The tools Outlook Calendar gives one account.
#[must_use]
pub fn defs() -> Vec<ToolDef> {
    let date = json!({ "type": "string", "description": "RFC 3339 UTC date and time ending in Z, for example 2026-12-07T12:00:00Z." });
    let patch_fields = json!({
        "event_id": { "type": "string" }, "subject": { "type": "string" },
        "start": date, "end": date, "body": { "type": "string" }, "location": { "type": "string" }
    });
    vec![
        tool(
            "list_calendars",
            "Lists the signed-in person's calendars. Use the returned calendar id to query or create events in a specific calendar.",
            json!({ "limit": { "type": "integer", "minimum": 1, "maximum": 50 } }),
            &[],
            true,
        ),
        tool(
            "list_events",
            "Lists events in a required time window, including recurring instances. Supply RFC 3339 UTC start and end values ending in Z; keep the window to 90 days or less. Use a smaller window when more results are available.",
            json!({ "calendar_id": { "type": "string", "description": "Optional calendar id; defaults to the primary calendar." }, "start": date, "end": date, "limit": { "type": "integer", "minimum": 1, "maximum": 50 } }),
            &["start", "end"],
            true,
        ),
        tool(
            "get_event",
            "Reads one event by id from the primary calendar or the specified calendar.",
            json!({ "calendar_id": { "type": "string" }, "event_id": { "type": "string" } }),
            &["event_id"],
            true,
        ),
        tool(
            "create_event",
            "Creates an event in the primary calendar or a selected calendar. Start and end must be RFC 3339 UTC timestamps ending in Z. Only call when the user asks to create the event.",
            json!({ "calendar_id": { "type": "string" }, "subject": { "type": "string" }, "start": date, "end": date, "body": { "type": "string" }, "location": { "type": "string" }, "attendees": { "type": "array", "items": { "type": "string", "format": "email" }, "maxItems": 50 } }),
            &["subject", "start", "end"],
            false,
        ),
        tool(
            "update_event",
            "Updates only the supplied fields of an existing event. Read the event first and confirm it is the intended event. Start and end must be RFC 3339 UTC timestamps ending in Z.",
            patch_fields,
            &["event_id"],
            false,
        ),
    ]
}

/// Runs a tool of this plugin; `None` means the name does not belong here.
pub async fn call(
    api: &Api<'_>,
    name: &str,
    input: &Value,
) -> Option<Result<Value, CalendarError>> {
    let result = match name {
        "list_calendars" => list_calendars(api, input).await,
        "list_events" => list_events(api, input).await,
        "get_event" => get_event(api, input).await,
        "create_event" => create_event(api, input).await,
        "update_event" => update_event(api, input).await,
        _ => return None,
    };
    Some(result)
}

async fn list_calendars(api: &Api<'_>, input: &Value) -> Result<Value, CalendarError> {
    let top = limit(input).to_string();
    let value = api
        .request(
            "GET",
            &["me", "calendars"],
            &[
                ("$top", &top),
                ("$select", "id,name,owner,isDefaultCalendar,canEdit"),
            ],
            None,
        )
        .await?;
    Ok(page(value))
}

async fn list_events(api: &Api<'_>, input: &Value) -> Result<Value, CalendarError> {
    let start = required(input, "start")?;
    let end = required(input, "end")?;
    validate_window(start, end)?;
    let top = limit(input).to_string();
    let calendar = optional(input, "calendar_id")?;
    let mut segments = vec!["me"];
    if let Some(calendar) = calendar {
        segments.extend(["calendars", calendar, "calendarView"]);
    } else {
        segments.extend(["calendarView"]);
    }
    let value = api.request("GET", &segments, &[
        ("startDateTime", start), ("endDateTime", end), ("$top", &top),
        ("$select", "id,subject,bodyPreview,start,end,location,organizer,attendees,isAllDay,showAs,webLink"),
        ("$orderby", "start/dateTime"),
    ], None).await?;
    Ok(page(value))
}

async fn get_event(api: &Api<'_>, input: &Value) -> Result<Value, CalendarError> {
    let id = required(input, "event_id")?;
    let calendar = optional(input, "calendar_id")?;
    let mut segments = vec!["me"];
    if let Some(calendar) = calendar {
        segments.extend(["calendars", calendar]);
    }
    segments.extend(["events", id]);
    api.request("GET", &segments, &[], None).await
}

async fn create_event(api: &Api<'_>, input: &Value) -> Result<Value, CalendarError> {
    let subject = required(input, "subject")?;
    if subject.chars().count() > 255 {
        return Err(bad("`subject` cannot exceed 255 characters"));
    }
    let start = required(input, "start")?;
    let end = required(input, "end")?;
    validate_window(start, end)?;
    let mut body = json!({
        "subject": subject,
        "start": { "dateTime": start, "timeZone": "UTC" },
        "end": { "dateTime": end, "timeZone": "UTC" },
    });
    if let Some(text) = optional(input, "body")? {
        body["body"] = json!({ "contentType": "text", "content": text });
    }
    if let Some(location) = optional(input, "location")? {
        body["location"] = json!({ "displayName": location });
    }
    if let Some(attendees) = input.get("attendees") {
        let values = attendees
            .as_array()
            .ok_or_else(|| bad("`attendees` must be an array of email addresses"))?;
        if values.len() > 50 {
            return Err(bad("`attendees` cannot contain more than 50 addresses"));
        }
        let mut entries = Vec::with_capacity(values.len());
        for value in values {
            let email = value
                .as_str()
                .filter(|email| email.len() <= 254 && email.contains('@'))
                .ok_or_else(|| bad("each attendee must be a valid email address"))?;
            entries.push(json!({ "emailAddress": { "address": email }, "type": "required" }));
        }
        body["attendees"] = json!(entries);
    }
    event_write(api, input, "POST", body).await
}

async fn update_event(api: &Api<'_>, input: &Value) -> Result<Value, CalendarError> {
    let id = required(input, "event_id")?;
    let mut body = json!({});
    if let Some(subject) = optional(input, "subject")? {
        if subject.chars().count() > 255 {
            return Err(bad("`subject` cannot exceed 255 characters"));
        }
        body["subject"] = json!(subject);
    }
    for field in ["start", "end"] {
        if let Some(value) = optional(input, field)? {
            validate_timestamp(value, field)?;
            body[field] = json!({ "dateTime": value, "timeZone": "UTC" });
        }
    }
    for field in ["body", "location"] {
        if let Some(value) = optional(input, field)? {
            body[field] = if field == "body" {
                json!({ "contentType": "text", "content": value })
            } else {
                json!({ "displayName": value })
            };
        }
    }
    if body.as_object().is_some_and(|object| object.is_empty()) {
        return Err(bad("supply at least one field to update"));
    }
    let calendar = optional(input, "calendar_id")?;
    let mut segments = vec!["me"];
    if let Some(calendar) = calendar {
        segments.extend(["calendars", calendar]);
    }
    segments.extend(["events", id]);
    api.request("PATCH", &segments, &[], Some(body)).await
}

async fn event_write(
    api: &Api<'_>,
    input: &Value,
    method: &str,
    body: Value,
) -> Result<Value, CalendarError> {
    let mut segments = vec!["me"];
    if let Some(calendar) = optional(input, "calendar_id")? {
        segments.extend(["calendars", calendar, "events"]);
    } else {
        segments.extend(["calendar", "events"]);
    }
    api.request(method, &segments, &[], Some(body)).await
}

fn page(mut value: Value) -> Value {
    let next = value.get("@odata.nextLink").is_some();
    if let Some(object) = value.as_object_mut() {
        object.remove("@odata.nextLink");
        object.insert("hasMore".to_owned(), json!(next));
    }
    value
}

fn limit(input: &Value) -> u64 {
    input["limit"].as_u64().unwrap_or(25).clamp(1, MAX_PAGE)
}

fn required<'a>(input: &'a Value, key: &str) -> Result<&'a str, CalendarError> {
    optional(input, key)?
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| bad(format!("`{key}` is required")))
}

fn optional<'a>(input: &'a Value, key: &str) -> Result<Option<&'a str>, CalendarError> {
    match input.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(value)) if value.chars().count() <= MAX_TEXT => Ok(Some(value)),
        Some(_) => Err(bad(format!(
            "`{key}` must be text of at most {MAX_TEXT} characters"
        ))),
    }
}

fn validate_window(start: &str, end: &str) -> Result<(), CalendarError> {
    validate_timestamp(start, "start")?;
    validate_timestamp(end, "end")?;
    if start >= end {
        return Err(bad("`end` must be after `start`"));
    }
    let first = timestamp_seconds(start)?;
    let last = timestamp_seconds(end)?;
    if last.saturating_sub(first) > 90 * 86_400 {
        return Err(bad("event windows cannot exceed 90 days"));
    }
    Ok(())
}

fn validate_timestamp(value: &str, field: &str) -> Result<(), CalendarError> {
    let valid = value.len() == 20
        && value.as_bytes().get(4) == Some(&b'-')
        && value.as_bytes().get(7) == Some(&b'-')
        && value.as_bytes().get(10) == Some(&b'T')
        && value.as_bytes().get(13) == Some(&b':')
        && value.as_bytes().get(16) == Some(&b':')
        && value.ends_with('Z')
        && value
            .bytes()
            .enumerate()
            .all(|(i, byte)| matches!(i, 4 | 7 | 10 | 13 | 16 | 19) || byte.is_ascii_digit());
    if !valid {
        return Err(bad(format!(
            "`{field}` must be an RFC 3339 UTC timestamp ending in Z"
        )));
    }
    let hour = value[11..13].parse::<u8>().ok();
    let minute = value[14..16].parse::<u8>().ok();
    let second = value[17..19].parse::<u8>().ok();
    if !hour.is_some_and(|hour| hour <= 23)
        || !minute.is_some_and(|minute| minute <= 59)
        || !second.is_some_and(|second| second <= 59)
    {
        return Err(bad(format!("`{field}` contains an invalid time")));
    }
    day_number(value)?;
    Ok(())
}

fn day_number(timestamp: &str) -> Result<i64, CalendarError> {
    let year = timestamp[0..4]
        .parse::<i64>()
        .map_err(|_| bad("timestamp has an invalid year"))?;
    let month = timestamp[5..7]
        .parse::<i64>()
        .map_err(|_| bad("timestamp has an invalid month"))?;
    let day = timestamp[8..10]
        .parse::<i64>()
        .map_err(|_| bad("timestamp has an invalid day"))?;
    if !(1..=12).contains(&month) {
        return Err(bad("timestamp has an invalid date"));
    }
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let days_in_month = match month {
        2 if leap => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    };
    if !(1..=days_in_month).contains(&day) {
        return Err(bad("timestamp has an invalid date"));
    }
    let year = year - i64::from(month <= 2);
    let era = year.div_euclid(400);
    let year_of_era = year - era * 400;
    let shifted_month = month + if month > 2 { -3 } else { 9 };
    let day_of_year = (153 * shifted_month + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    Ok(era * 146_097 + day_of_era)
}

fn timestamp_seconds(timestamp: &str) -> Result<i64, CalendarError> {
    let day = day_number(timestamp)?;
    let hour = timestamp[11..13]
        .parse::<i64>()
        .map_err(|_| bad("timestamp has an invalid hour"))?;
    let minute = timestamp[14..16]
        .parse::<i64>()
        .map_err(|_| bad("timestamp has an invalid minute"))?;
    let second = timestamp[17..19]
        .parse::<i64>()
        .map_err(|_| bad("timestamp has an invalid second"))?;
    Ok(day * 86_400 + hour * 3_600 + minute * 60 + second)
}

fn bad(message: impl Into<String>) -> CalendarError {
    CalendarError::Input(message.into())
}
