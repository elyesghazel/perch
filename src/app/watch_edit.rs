//! Watcher editing for full-scope clients, through the same requests as the web form.

use std::path::PathBuf;

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use serde_json::Value;

use super::{App, Overlay, Watch};
use crate::proto::{
    ClientMsg, Request, ResultKind, WatcherAction, WatcherGate, WatcherSource, WatcherSpec,
};

pub enum WatchEdit {
    Loading { request: u64, id: u64 },
    Form(Box<WatchForm>),
    Message { title: &'static str, text: String },
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Field {
    Name,
    Source,
    Target,
    Pattern,
    Authors,
    Labels,
    Contains,
    Folder,
    Preset,
    Prompt,
    Approval,
    Worktree,
    Enabled,
}

type Source = WatcherSource;

type SourceChoice = (&'static str, fn() -> Source);

const SOURCES: &[SourceChoice] = &[
    ("GitHub issues", || Source::GithubIssues {
        repo: String::new(),
    }),
    ("GitHub review comments", || Source::GithubReviewComments {
        repo: String::new(),
    }),
    ("GitHub CI failures", || Source::GithubCi {
        repo: String::new(),
    }),
    ("Maildir", || Source::Mail {
        dir: Default::default(),
    }),
    ("Webhook", || Source::Webhook),
    ("Cron", || Source::Schedule {
        cron: String::new(),
    }),
    ("Changed files", || Source::Files {
        dir: Default::default(),
        pattern: None,
    }),
    ("Remote MCP", || Source::Mcp),
];

fn source_index(source: &Source) -> usize {
    SOURCES
        .iter()
        .position(|(_, make)| std::mem::discriminant(&make()) == std::mem::discriminant(source))
        .unwrap_or_default()
}

pub struct WatchForm {
    spec: WatcherSpec,
    original_target: Option<(ResultKind, WatcherSource, PathBuf)>,
    authors: String,
    labels: String,
    pub selected: usize,
    pub pending: Option<u64>,
    pub error: Option<String>,
}

impl WatchForm {
    fn new(spec: WatcherSpec) -> Self {
        Self {
            original_target: spec
                .publication_target()
                .map(|(kind, source, cwd)| (kind, source.clone(), cwd.to_path_buf())),
            authors: spec.filter.authors.join(", "),
            labels: spec.filter.labels.join(", "),
            spec,
            selected: 0,
            pending: None,
            error: None,
        }
    }

    pub fn editing(&self) -> bool {
        self.spec.id.is_some()
    }

    fn fields(&self) -> Vec<Field> {
        use Field::*;
        let mut fields = vec![Name, Source];
        if !matches!(
            self.spec.source,
            WatcherSource::Webhook | WatcherSource::Mcp
        ) {
            fields.push(Target);
        }
        if matches!(self.spec.source, WatcherSource::Files { .. }) {
            fields.push(Pattern);
        }
        fields.extend([
            Authors, Labels, Contains, Folder, Preset, Prompt, Approval, Worktree, Enabled,
        ]);
        fields
    }

    fn line(&self, field: Field) -> (&'static str, String) {
        use Field::*;
        let spec = &self.spec;
        match field {
            Name => ("Name", spec.name.clone()),
            Source => ("Source", SOURCES[source_index(&spec.source)].0.into()),
            Target => match &spec.source {
                WatcherSource::GithubIssues { repo }
                | WatcherSource::GithubReviewComments { repo }
                | WatcherSource::GithubCi { repo } => ("Repository", repo.clone()),
                WatcherSource::Mail { dir } | WatcherSource::Files { dir, .. } => {
                    ("Source folder", dir.display().to_string())
                }
                WatcherSource::Schedule { cron } => ("Cron", cron.clone()),
                _ => ("Source target", String::new()),
            },
            Pattern => match &spec.source {
                WatcherSource::Files { pattern, .. } => {
                    ("File pattern", pattern.clone().unwrap_or_default())
                }
                _ => ("File pattern", String::new()),
            },
            Authors => ("Authors", self.authors.clone()),
            Labels => ("Labels", self.labels.clone()),
            Contains => ("Contains", spec.filter.contains.clone().unwrap_or_default()),
            Folder => ("Agent folder", spec.action.cwd.display().to_string()),
            Preset => ("Agent preset", spec.action.preset.clone()),
            Prompt => ("Agent prompt", spec.action.prompt.clone()),
            Approval => (
                "Approval",
                if spec.gate == WatcherGate::Ask {
                    "Ask first"
                } else {
                    "Automatic"
                }
                .into(),
            ),
            Worktree => (
                "Use worktree",
                if spec.action.worktree { "Yes" } else { "No" }.into(),
            ),
            Enabled => ("Enabled", if spec.enabled { "Yes" } else { "No" }.into()),
        }
    }

    pub fn rows(&self) -> Vec<(&'static str, String)> {
        self.fields()
            .into_iter()
            .map(|field| self.line(field))
            .collect()
    }

    pub fn hint(&self) -> &'static str {
        match self.fields()[self.selected] {
            Field::Source | Field::Approval | Field::Worktree | Field::Enabled => "←/→ change",
            Field::Authors | Field::Labels => "comma-separated · Ctrl+U clear",
            Field::Prompt => "Shift+Enter newline · Ctrl+U clear",
            _ => "type or paste · Ctrl+U clear",
        }
    }

    fn change(&mut self, field: Field, step: usize) {
        match field {
            Field::Source => {
                let current = source_index(&self.spec.source);
                let mut next = SOURCES[(current + step) % SOURCES.len()].1();
                if let (
                    WatcherSource::GithubIssues { repo }
                    | WatcherSource::GithubReviewComments { repo }
                    | WatcherSource::GithubCi { repo },
                    WatcherSource::GithubIssues { repo: old }
                    | WatcherSource::GithubReviewComments { repo: old }
                    | WatcherSource::GithubCi { repo: old },
                ) = (&mut next, &self.spec.source)
                {
                    repo.clone_from(old);
                }
                self.spec.source = next;
            }
            Field::Approval => {
                self.spec.gate = if self.spec.gate == WatcherGate::Ask {
                    WatcherGate::Auto
                } else {
                    WatcherGate::Ask
                };
            }
            Field::Worktree => self.spec.action.worktree = !self.spec.action.worktree,
            Field::Enabled => self.spec.enabled = !self.spec.enabled,
            _ => return,
        }
        self.error = None;
    }

    fn text(&mut self, field: Field, update: impl FnOnce(&mut String)) {
        use Field::*;
        if matches!(field, Source | Approval | Worktree | Enabled) {
            return;
        }
        let mut value = self.line(field).1;
        update(&mut value);
        let optional = |value: String| (!value.is_empty()).then_some(value);
        let spec = &mut self.spec;
        match field {
            Name => spec.name = value,
            Target => match &mut spec.source {
                WatcherSource::GithubIssues { repo }
                | WatcherSource::GithubReviewComments { repo }
                | WatcherSource::GithubCi { repo } => *repo = value,
                WatcherSource::Mail { dir } | WatcherSource::Files { dir, .. } => {
                    *dir = value.into()
                }
                WatcherSource::Schedule { cron } => *cron = value,
                _ => {}
            },
            Pattern => {
                if let WatcherSource::Files { pattern, .. } = &mut spec.source {
                    *pattern = optional(value);
                }
            }
            Authors => self.authors = value,
            Labels => self.labels = value,
            Contains => spec.filter.contains = optional(value),
            Folder => spec.action.cwd = value.into(),
            Preset => spec.action.preset = value,
            Prompt => spec.action.prompt = value,
            _ => return,
        }
        self.error = None;
    }

    fn append(&mut self, input: &str) {
        let field = self.fields()[self.selected];
        let text: String = input
            .chars()
            .filter(|c| !c.is_control() || (field == Field::Prompt && matches!(c, '\n' | '\t')))
            .collect();
        if self.line(field).1.len() + text.len() > 16 * 1024 {
            self.error = Some("A watcher field can contain up to 16 KiB".into());
            return;
        }
        self.text(field, |value| value.push_str(&text));
    }

    fn must_review_publication(&self) -> bool {
        !self.spec.result.review
            && self.spec.publication_target().is_some_and(|target| {
                self.original_target
                    .as_ref()
                    .map(|(kind, source, cwd)| (*kind, source, cwd.as_path()))
                    != Some(target)
            })
    }

    pub fn publication(&self) -> (String, &'static str) {
        let kind = match self.spec.result.kind {
            ResultKind::None => return ("Output: none".into(), ""),
            ResultKind::Notify => return ("Output: notification".into(), ""),
            ResultKind::Comment => "GitHub comment",
            ResultKind::Pr => "GitHub pull request",
        };
        let repo = match &self.spec.source {
            WatcherSource::GithubIssues { repo }
            | WatcherSource::GithubReviewComments { repo }
            | WatcherSource::GithubCi { repo } => repo.as_str(),
            _ => "no GitHub repository",
        };
        let review = if self.must_review_publication() {
            "Publish: review required for the new target"
        } else if self.spec.result.review {
            "Publish: review required"
        } else {
            "Publish: automatic after the run"
        };
        (format!("Output: {kind} to {repo}"), review)
    }

    fn spec(&self) -> WatcherSpec {
        let mut spec = self.spec.clone();
        if self.must_review_publication() {
            spec.result.review = true;
        }
        let parse = |value: &str| {
            value
                .split(',')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from)
                .collect()
        };
        if self.authors != spec.filter.authors.join(", ") {
            spec.filter.authors = parse(&self.authors);
        }
        if self.labels != spec.filter.labels.join(", ") {
            spec.filter.labels = parse(&self.labels);
        }
        spec
    }
}

impl App {
    pub(super) fn new_watcher(&mut self) {
        let spec = WatcherSpec {
            id: None,
            rev: 0,
            name: String::new(),
            source: (SOURCES[0].1)(),
            filter: Default::default(),
            action: WatcherAction {
                preset: format!("{}-agent", self.home.provider),
                prompt: String::new(),
                cwd: self
                    .focused()
                    .and_then(|id| self.views.get(&id))
                    .and_then(|pane| pane.meta.cwd.clone())
                    .unwrap_or_else(|| self.home.folder.trim().into()),
                worktree: false,
            },
            gate: WatcherGate::Ask,
            limits: Default::default(),
            result: Default::default(),
            interval_secs: None,
            enabled: true,
        };
        self.overlay = Overlay::WatchEdit(WatchEdit::Form(Box::new(WatchForm::new(spec))));
    }

    fn request_watcher(&mut self, req: Request) -> u64 {
        let request = self.next_id();
        (self.send)(ClientMsg::Request { id: request, req });
        request
    }

    pub(super) fn edit_watcher(&mut self, id: u64) -> Overlay {
        if !self.connected() {
            self.flash("Reconnect before editing a watcher", true);
            return Overlay::Watch {
                watch: Watch::Watcher(id),
                sel: 0,
            };
        }
        let request = self.request_watcher(Request::WatcherGet { id });
        Overlay::WatchEdit(WatchEdit::Loading { request, id })
    }

    pub(super) fn watcher_edit_reply(&mut self, id: u64, result: &Result<Value, String>) -> bool {
        let pending = match &self.overlay {
            Overlay::WatchEdit(WatchEdit::Loading { request, .. }) => *request == id,
            Overlay::WatchEdit(WatchEdit::Form(form)) => form.pending == Some(id),
            _ => false,
        };
        if !pending {
            return false;
        }
        let reply = result.as_ref().map_err(String::as_str).and_then(|v| {
            if v["ok"].as_bool() == Some(true) {
                Ok(v)
            } else {
                Err(v["error"].as_str().unwrap_or("Watcher request failed"))
            }
        });
        let overlay = std::mem::replace(&mut self.overlay, Overlay::None);
        self.overlay = match overlay {
            Overlay::WatchEdit(WatchEdit::Loading { id, .. }) => {
                let spec = reply.and_then(|v| {
                    let spec: WatcherSpec = serde_json::from_value(v["watcher"].clone())
                        .map_err(|_| "Invalid watcher configuration")?;
                    if spec.id == Some(id) && spec.rev > 0 {
                        Ok(spec)
                    } else {
                        Err("Unexpected watcher id or revision")
                    }
                });
                match spec {
                    Ok(spec) => Overlay::WatchEdit(WatchEdit::Form(Box::new(WatchForm::new(spec)))),
                    Err(error) => {
                        self.flash(crate::markdown::clean(error), true);
                        Overlay::Watch {
                            watch: Watch::Watcher(id),
                            sel: 0,
                        }
                    }
                }
            }
            Overlay::WatchEdit(WatchEdit::Form(mut form)) => match reply {
                Ok(v) => {
                    self.flash("Watcher saved", false);
                    match (v["hook"].as_str(), v["secret"].as_str()) {
                        (Some(hook), Some(secret)) => Overlay::WatchEdit(WatchEdit::Message {
                            title: "Webhook credential",
                            text: format!(
                                "{hook}\n{secret}\nThe secret is shown once. Keep it private."
                            ),
                        }),
                        _ => Overlay::None,
                    }
                }
                Err(error) => {
                    form.pending = None;
                    form.error = Some(crate::markdown::clean(error));
                    Overlay::WatchEdit(WatchEdit::Form(form))
                }
            },
            other => other,
        };
        true
    }

    pub(super) fn watcher_edit_key(&mut self, key: KeyEvent, edit: WatchEdit) -> Overlay {
        let mut form = match edit {
            WatchEdit::Form(form) if form.pending.is_none() => form,
            WatchEdit::Form(_) => return Overlay::WatchEdit(edit),
            _ if key.code == KeyCode::Esc => return Overlay::None,
            _ => return Overlay::WatchEdit(edit),
        };
        let fields = form.fields();
        let field = fields[form.selected];
        let ctrl = key.modifiers == KeyModifiers::CONTROL;
        match key.code {
            KeyCode::Esc => return Overlay::None,
            KeyCode::Char('s') if ctrl => {
                if self.connected() {
                    form.pending = Some(self.request_watcher(Request::WatcherSave {
                        watcher: Box::new(form.spec()),
                        new_secret: false,
                    }));
                } else {
                    form.error = Some("Reconnect before saving".into());
                }
            }
            KeyCode::Char('u') if ctrl => form.text(field, String::clear),
            KeyCode::Down | KeyCode::Tab => form.selected = (form.selected + 1) % fields.len(),
            KeyCode::Up | KeyCode::BackTab => {
                form.selected = (form.selected + fields.len() - 1) % fields.len()
            }
            KeyCode::Left => form.change(field, SOURCES.len() - 1),
            KeyCode::Right => form.change(field, 1),
            KeyCode::Backspace => form.text(field, |text| {
                text.pop();
            }),
            KeyCode::Enter if field == Field::Prompt && key.modifiers == KeyModifiers::SHIFT => {
                form.append("\n")
            }
            KeyCode::Char(c)
                if !key.modifiers.intersects(
                    KeyModifiers::CONTROL | KeyModifiers::ALT | KeyModifiers::SUPER,
                ) =>
            {
                let mut buf = [0; 4];
                form.append(c.encode_utf8(&mut buf));
            }
            _ => {}
        }
        Overlay::WatchEdit(WatchEdit::Form(form))
    }

    pub(super) fn watcher_edit_paste(&mut self, text: &str) {
        if let Overlay::WatchEdit(WatchEdit::Form(form)) = &mut self.overlay
            && form.pending.is_none()
        {
            form.append(&text.replace("\r\n", "\n"));
        }
    }

    pub(super) fn watcher_edit_disconnected(&mut self) {
        let Overlay::WatchEdit(edit) = &self.overlay else {
            return;
        };
        let text = match edit {
            WatchEdit::Form(form) if form.pending.is_some() => {
                "The connection dropped during save. Check the watcher list before retrying."
            }
            WatchEdit::Loading { .. } | WatchEdit::Form(_) => {
                "The connection dropped. Reopen the editor to continue."
            }
            _ => return,
        };
        self.overlay = Overlay::WatchEdit(WatchEdit::Message {
            title: "Watcher editor",
            text: text.into(),
        });
    }
}
