//! Claude's AskUserQuestion is a permission callback that needs an answer.
//! Keep the original questions for the provider and accept only option indices
//! or a short typed answer from the client. A normal permission approval cannot
//! answer this tool.

use serde_json::{Map, Value, json};

use crate::proto::AgentQuestion;

use super::{AgentPane, Pending};

/// Bytes of a typed answer.
pub const MAX_OTHER: usize = 1024;

pub(super) fn parse(input: &Value) -> Result<Vec<AgentQuestion>, &'static str> {
    let invalid = "perch: AskUserQuestion sent invalid or oversized questions";
    let questions: Vec<AgentQuestion> =
        serde_json::from_value(input["questions"].clone()).map_err(|_| invalid)?;
    if !(1..=4).contains(&questions.len()) {
        return Err(invalid);
    }
    for (index, q) in questions.iter().enumerate() {
        if q.question.trim().is_empty()
            || q.question.len() > 1024
            || questions[..index]
                .iter()
                .any(|other| other.question == q.question)
            || !(2..=4).contains(&q.options.len())
        {
            return Err(invalid);
        }
        for (index, option) in q.options.iter().enumerate() {
            if option.label.trim().is_empty()
                || option.label.len() > 256
                || q.options[..index]
                    .iter()
                    .any(|other| looks_same(&other.label, &option.label))
                || option.description.len() > 1024
            {
                return Err(invalid);
            }
        }
    }
    Ok(questions)
}

/// Labels that differ only in spacing read as one choice on a card.
fn looks_same(a: &str, b: &str) -> bool {
    a.split_whitespace().eq(b.split_whitespace())
}

/// Controls, line separators and direction overrides.
pub fn breaks_line(c: char) -> bool {
    c.is_control() || matches!(c, '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
}

/// Claude takes a typed answer as the answer itself, in place of a label.
fn answers(
    questions: &[AgentQuestion],
    selections: &[Vec<usize>],
    other: &[Option<String>],
) -> Result<Value, String> {
    if selections.len() != questions.len() || !(other.is_empty() || other.len() == questions.len())
    {
        return Err("select an answer for each question".into());
    }
    let mut answers = Map::new();
    for (i, (q, selected)) in questions.iter().zip(selections).enumerate() {
        let invalid = "select valid options for each question";
        let typed = other.get(i).and_then(Option::as_deref).map(str::trim);
        if typed.is_some_and(|text| {
            text.is_empty() || text.len() > MAX_OTHER || text.chars().any(breaks_line)
        }) {
            return Err("a typed answer must be one line of at most 1024 bytes".into());
        }
        let count = selected.len() + usize::from(typed.is_some());
        if count == 0 || selected.len() > q.options.len() || (!q.multi_select && count != 1) {
            return Err(invalid.into());
        }
        let mut labels = Vec::new();
        for (position, index) in selected.iter().enumerate() {
            let option = q.options.get(*index).ok_or(invalid)?;
            if selected[..position].contains(index) {
                return Err(invalid.into());
            }
            labels.push(option.label.as_str());
        }
        if let Some(text) = typed
            && !labels.iter().any(|label| looks_same(label, text))
        {
            labels.push(text);
        }
        let value = if q.multi_select {
            json!(labels)
        } else {
            json!(labels[0])
        };
        answers.insert(q.question.clone(), value);
    }
    Ok(Value::Object(answers))
}

impl AgentPane {
    pub(super) fn cancel_questions(
        &mut self,
        matches: impl Fn(&Pending) -> bool,
        events: &mut Vec<Value>,
    ) {
        self.pending.retain(|pending| {
            if pending.meta.questions.is_empty() || !matches(pending) {
                return true;
            }
            events.push(json!({
                "kind": "decision",
                "request_id": pending.meta.request_id,
                "tool_use_id": pending.meta.tool_use_id,
                "behavior": "lost",
                "tool_name": "AskUserQuestion",
            }));
            false
        });
    }

    pub(in crate::server) fn answer_question(
        &mut self,
        request_id: &str,
        event: u64,
        selections: Option<&[Vec<usize>]>,
        other: &[Option<String>],
    ) -> Result<Value, String> {
        let index = self
            .pending
            .iter()
            .position(|p| {
                p.meta.request_id == request_id
                    && p.meta.event == event
                    && !p.meta.questions.is_empty()
            })
            .ok_or("that agent question is no longer open")?;
        let pending = &self.pending[index];
        let response = match selections {
            Some(selected) => json!({
                "behavior": "allow",
                "updatedInput": {
                    "questions": pending.input["questions"],
                    "answers": answers(&pending.meta.questions, selected, other)?,
                },
            }),
            None => {
                json!({"behavior": "deny", "message": "The user skipped the questions in perch."})
            }
        };
        let decision = json!({
            "kind": "decision",
            "request_id": request_id,
            "tool_use_id": pending.meta.tool_use_id,
            "behavior": if selections.is_some() { "allow" } else { "deny" },
            "message": response["message"],
        });
        self.respond(request_id, response)?;
        self.pending.remove(index);
        Ok(decision)
    }
}
