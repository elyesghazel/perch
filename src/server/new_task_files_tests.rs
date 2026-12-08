//! Files with the first prompt of a new task (#181): placed in the agent's
//! uploads folder, named in the prompt, and images sent as images where the
//! provider takes them.

use std::io::Write;

use base64::Engine as _;
use serde_json::Value;

use super::agent_panes::tests::{Harness, fake_acp_preset};
use crate::layout::PaneId;
use crate::proto::{AgentState, Area, Command};

const PNG: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR not really an image";

fn stage(h: &Harness, device: Option<&str>, name: &str, body: &[u8]) -> String {
    let mut up = h
        .server
        .staging
        .begin(device.map(String::from), name, body.len() as u64)
        .unwrap();
    up.file.write_all(body).unwrap();
    up.finish().unwrap().0
}

fn start(
    h: &mut Harness,
    provider: Option<&str>,
    preset: &str,
    prompt: Option<&str>,
    attachments: Vec<String>,
) -> Result<PaneId, String> {
    let before = h.server.panes.len();
    let cwd = h.dir.clone();
    h.server.command(
        0,
        Command::NewAgent {
            provider: provider.map(String::from),
            preset: Some(preset.into()),
            cwd: Some(cwd),
            cwd_from: None,
            model: None,
            effort: None,
            prompt: prompt.map(String::from),
            area: Area {
                width: 80,
                height: 24,
            },
            permission_mode: None,
            confirm_bypass: false,
            continue_from: None,
            chat: None,
            attachments,
            model_route: None,
        },
    )?;
    assert_eq!(h.server.panes.len(), before + 1);
    Ok(*h.server.panes.keys().max().unwrap())
}

fn log(h: &Harness) -> Vec<Value> {
    std::fs::read_to_string(h.dir.join("fake.log"))
        .unwrap_or_default()
        .lines()
        .filter_map(|l| serde_json::from_str(l).ok())
        .collect()
}

fn requests(h: &Harness, method: &str) -> Vec<Value> {
    log(h)
        .into_iter()
        .filter(|v| v["request"] == method)
        .map(|v| v["params"].clone())
        .collect()
}

/// Run the daemon until the fake agent logged `method`.
fn wait_for(h: &mut Harness, method: &str) {
    let path = h.dir.join("fake.log");
    let wanted = format!("\"request\": \"{method}\"");
    h.pump(method, |_| {
        std::fs::read_to_string(&path).is_ok_and(|log| log.contains(&wanted))
    });
}

fn uploads(h: &Harness, pane: PaneId) -> std::path::PathBuf {
    let agent = h.server.panes[&pane].agent.as_deref().unwrap();
    h.dir.join(".perch-uploads").join(&agent.id)
}

fn user_event(h: &Harness, pane: PaneId) -> Value {
    h.events(pane)
        .into_iter()
        .find(|e| e["kind"] == "user")
        .expect("a user event")
}

#[test]
fn claude_gets_the_files_named_and_the_image_as_a_block() {
    let mut h = Harness::new("new-task-claude");
    let shot = stage(&h, None, "shot.png", PNG);
    let notes = stage(&h, None, "notes.txt", b"plain text");
    let pane = start(
        &mut h,
        None,
        "fake-agent",
        Some("what is wrong here?"),
        vec![shot, notes],
    )
    .unwrap();
    h.pump("reply", |s| s.panes[&pane].state == AgentState::Done);

    let dir = uploads(&h, pane);
    assert_eq!(std::fs::read(dir.join("shot.png")).unwrap(), PNG);
    assert_eq!(std::fs::read(dir.join("notes.txt")).unwrap(), b"plain text");

    let prompt = log(&h)
        .into_iter()
        .find_map(|v| v.get("prompt").cloned())
        .unwrap();
    let blocks = prompt.as_array().expect("text and image blocks");
    let text = blocks[0]["text"].as_str().unwrap();
    let expected = format!(
        "what is wrong here?\n\nAttached files:\n- {}\n- {}",
        dir.join("shot.png").display(),
        dir.join("notes.txt").display()
    );
    assert_eq!(text, expected);
    assert_eq!(blocks.len(), 2, "one image, the text file only by path");
    assert_eq!(blocks[1]["type"], "image");
    assert_eq!(blocks[1]["source"]["media_type"], "image/png");
    let data = base64::engine::general_purpose::STANDARD
        .decode(blocks[1]["source"]["data"].as_str().unwrap())
        .unwrap();
    assert_eq!(data, PNG);

    let event = user_event(&h, pane);
    assert_eq!(event["text"], expected);
    assert_eq!(
        event["images"][0]["path"],
        dir.join("shot.png").display().to_string()
    );
    assert_eq!(event["images"][0]["inline"], true);
    assert_eq!(event["images"].as_array().unwrap().len(), 1);
}

#[test]
fn files_alone_make_a_prompt() {
    let mut h = Harness::new("new-task-files-only");
    let shot = stage(&h, None, "shot.png", PNG);
    let pane = start(&mut h, None, "fake-agent", None, vec![shot]).unwrap();
    h.pump("reply", |s| s.panes[&pane].state == AgentState::Done);
    let event = user_event(&h, pane);
    let text = event["text"].as_str().unwrap();
    assert!(text.starts_with("Attached files:\n- "), "{text}");
}

#[test]
fn codex_gets_each_image_as_a_local_image() {
    let mut h = Harness::new("new-task-codex");
    let shot = stage(&h, None, "shot.png", PNG);
    let svg = stage(&h, None, "logo.svg", b"<svg onload=\"alert(1)\"/>");
    let pane = start(
        &mut h,
        Some("codex"),
        "fake-codex",
        Some("fix the layout"),
        vec![shot, svg],
    )
    .unwrap();
    wait_for(&mut h, "turn/start");
    let turn = &requests(&h, "turn/start")[0];
    let input = turn["input"].as_array().unwrap();
    let dir = uploads(&h, pane);
    assert_eq!(input.len(), 2, "the SVG goes by path only: {input:?}");
    assert_eq!(input[1]["type"], "localImage");
    assert_eq!(input[1]["path"], dir.join("shot.png").display().to_string());
    let text = input[0]["text"].as_str().unwrap();
    assert!(
        text.contains(&dir.join("logo.svg").display().to_string()),
        "{text}"
    );
    assert_eq!(user_event(&h, pane)["images"][0]["inline"], true);
}

fn acp_turn(images: bool, name: &str) -> (Harness, PaneId, Value) {
    let mut h = Harness::new(name);
    let mut preset = fake_acp_preset(&h.dir.join("fake.log"));
    if images {
        preset.env.insert("FAKE_ACP_IMAGES".into(), "1".into());
    }
    h.server.cfg.presets.push(preset);
    let shot = stage(&h, None, "shot.png", PNG);
    let pane = start(&mut h, Some("acp"), "fake-acp", Some("look"), vec![shot]).unwrap();
    wait_for(&mut h, "session/prompt");
    let prompt = requests(&h, "session/prompt")[0]["prompt"].clone();
    (h, pane, prompt)
}

#[test]
fn an_acp_agent_that_takes_images_gets_image_blocks() {
    let (_h, _pane, prompt) = acp_turn(true, "new-task-acp-images");
    let blocks = prompt.as_array().unwrap();
    assert_eq!(blocks.len(), 2, "{blocks:?}");
    assert_eq!(blocks[1]["type"], "image");
    assert_eq!(blocks[1]["mimeType"], "image/png");
}

#[test]
fn an_acp_agent_without_images_gets_paths_and_the_thread_says_so() {
    let (mut h, pane, prompt) = acp_turn(false, "new-task-acp-paths");
    let blocks = prompt.as_array().unwrap();
    assert_eq!(blocks.len(), 1, "{blocks:?}");
    assert!(blocks[0]["text"].as_str().unwrap().contains("shot.png"));
    h.pump("notice", |s| {
        s.panes[&pane].agent.as_deref().is_some_and(|a| {
            a.in_memory(0, 1000)
                .unwrap()
                .iter()
                .any(|(_, e)| e.contains("file paths only"))
        })
    });
}

#[test]
fn unknown_or_foreign_ids_start_nothing() {
    let mut h = Harness::new("new-task-refused");
    let err = start(
        &mut h,
        None,
        "fake-agent",
        Some("hi"),
        vec!["0123abcd".into()],
    )
    .unwrap_err();
    assert!(err.contains("gone"), "{err}");
    let theirs = stage(&h, Some("phone"), "shot.png", PNG);
    let err = start(&mut h, None, "fake-agent", Some("hi"), vec![theirs.clone()]).unwrap_err();
    assert!(err.contains("gone"), "{err}");
    assert!(h.server.panes.is_empty(), "no agent was started");
    assert!(
        h.server.staging.check(Some("phone"), &[theirs]).is_ok(),
        "still the phone's"
    );
}

#[test]
fn images_past_the_inline_total_go_as_paths_and_the_thread_says_so() {
    use crate::server::files::staging::{MAX_INLINE, MAX_INLINE_TOTAL};
    let mut h = Harness::new("new-task-inline-total");
    let mut big = PNG.to_vec();
    big.resize(MAX_INLINE as usize, 0);
    let fits = (MAX_INLINE_TOTAL / MAX_INLINE) as usize;
    let ids: Vec<String> = (0..=fits)
        .map(|i| stage(&h, None, &format!("{i}.png"), &big))
        .collect();
    let pane = start(&mut h, None, "fake-agent", Some("look"), ids).unwrap();
    h.pump("reply", |s| s.panes[&pane].state == AgentState::Done);
    let prompt = log(&h)
        .into_iter()
        .find_map(|v| v.get("prompt").cloned())
        .unwrap();
    let images = prompt
        .as_array()
        .unwrap()
        .iter()
        .filter(|b| b["type"] == "image")
        .count();
    assert_eq!(images, fits);
    let event = user_event(&h, pane);
    assert_eq!(event["images"][fits]["inline"], false);
    let note = event["image_note"].as_str().unwrap();
    assert!(
        note.starts_with("1 image(s) went to the agent as file paths only"),
        "{note}"
    );
}

#[test]
fn files_that_cannot_be_placed_keep_their_ids() {
    let mut h = Harness::new("new-task-place-fails");
    let shot = stage(&h, None, "shot.png", PNG);
    // The folder's uploads .gitignore lets files through: placing is refused.
    std::fs::create_dir_all(h.dir.join(".perch-uploads")).unwrap();
    std::fs::write(h.dir.join(".perch-uploads/.gitignore"), "!*\n").unwrap();
    let err = start(&mut h, None, "fake-agent", Some("hi"), vec![shot.clone()]).unwrap_err();
    assert!(err.contains("files could not be placed"), "{err}");
    assert!(
        h.server.staging.check(None, &[shot]).is_ok(),
        "still good to send"
    );
}
