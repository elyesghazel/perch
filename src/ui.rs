//! Drawing. Pure function of App state.

use ratatui::Frame;
use ratatui::buffer::Buffer;
use ratatui::layout::{Alignment, Rect};
use ratatui::style::{Color, Modifier, Style};
use ratatui::text::{Line, Span};
use ratatui::widgets::{Block, BorderType, Borders, Clear, Padding, Paragraph, Wrap};

use crate::app::{App, Confirm, ModeTarget, Overlay};
use crate::chat::{self, BYPASS};
use crate::config::shorten_path;
use crate::keys::describe;
use crate::proto::RingKind;
use crate::settings;
use crate::view::PaneView;
use unicode_width::UnicodeWidthStr;

mod help;
mod palette;
mod sidebar;
use sidebar::draw_sidebar;

const SPINNER: [&str; 10] = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

fn secs(app: &App) -> f32 {
    app.started.elapsed().as_secs_f32()
}

fn spinner(app: &App) -> &'static str {
    if app.now_ms.is_some() {
        return SPINNER[0];
    }
    SPINNER[((secs(app) * 12.0) as usize) % SPINNER.len()]
}

fn lerp(a: Color, b: Color, t: f32) -> Color {
    match (a, b) {
        (Color::Rgb(r1, g1, b1), Color::Rgb(r2, g2, b2)) => {
            let m = |x: u8, y: u8| (x as f32 + (y as f32 - x as f32) * t).round() as u8;
            Color::Rgb(m(r1, r2), m(g1, g2), m(b1, b2))
        }
        _ => {
            if t < 0.5 {
                a
            } else {
                b
            }
        }
    }
}

/// The attention ring color, pulsing if enabled.
fn ring_color(app: &App) -> Color {
    if !app.cfg.rings.pulse {
        return app.pal.attention;
    }
    let t = ((secs(app) * std::f32::consts::TAU / 1.4).sin() + 1.0) / 2.0;
    lerp(app.pal.attention, app.pal.border, t * 0.75)
}

/// `s` cut to `w` columns with an ellipsis. It cuts between whole grapheme
/// clusters (an emoji with its modifiers, a letter with its accents), never
/// inside one, and a wide character that does not fit leaves its column to
/// the ellipsis.
pub fn trunc(s: &str, w: usize) -> String {
    use unicode_segmentation::UnicodeSegmentation;
    if s.width() <= w {
        return s.to_string();
    }
    if w == 0 {
        return String::new();
    }
    let mut out = String::new();
    let mut used = 0;
    for g in s.graphemes(true) {
        let gw = g.width();
        if used + gw > w - 1 {
            break;
        }
        used += gw;
        out.push_str(g);
    }
    out.push('…');
    out
}

pub fn draw(f: &mut Frame, app: &App) {
    let area = f.area();
    let pal = &app.pal;
    f.render_widget(
        Block::default().style(Style::default().bg(pal.canvas).fg(pal.text)),
        area,
    );
    if let Some(sb) = app.sidebar_area
        && !app.narrow
    {
        draw_sidebar(f, app, sb);
    }
    if app.home_open() {
        draw_home(f, app, app.main_area);
    } else {
        for (id, rect) in &app.pane_rects {
            if let Some(p) = app.views.get(id) {
                if p.meta.agent.is_some() {
                    draw_agent_pane(f, app, p, *rect);
                } else {
                    draw_pane(f, app, p, *rect);
                }
            }
        }
    }
    if let Some(warning) = &app.warning {
        let lines = warning_lines(app, warning, app.warning_area.width);
        f.render_widget(Paragraph::new(lines), app.warning_area);
    }
    draw_status(f, app, app.status_area);
    // Narrow: the sidebar is a peek over the panes.
    if let Some(sb) = app.sidebar_area
        && app.narrow
    {
        draw_sidebar(f, app, sb);
    }
    draw_overlay(f, app);
    draw_caption(f, app);
}

/// The daemon's standing warning, wrapped to `width` cells.
pub fn warning_lines(app: &App, warning: &str, width: u16) -> Vec<Line<'static>> {
    let style = Style::default().fg(app.pal.error);
    crate::markdown::wrap(
        vec![Span::styled(chat_clean(warning), style)],
        usize::from(width.saturating_sub(1)),
        vec![Span::raw(" ")],
        vec![Span::raw(" ")],
    )
}

fn chat_clean(s: &str) -> String {
    crate::markdown::clean(s)
}

/// The show_keys caption: the keys just pressed as keycaps and what they did, like a subtitle.
fn draw_caption(f: &mut Frame, app: &App) {
    let Some((chords, label, _)) = &app.caption else {
        return;
    };
    let pal = &app.pal;
    enum Item<'a> {
        Cap(&'a str),
        Text(String, Style),
    }
    let sep = Style::default().fg(pal.muted);
    let mut items = vec![];
    for (i, chord) in chords.iter().enumerate() {
        if i > 0 {
            items.push(Item::Text(" then ".into(), sep));
        }
        for (j, cap) in chord.iter().enumerate() {
            if j > 0 {
                items.push(Item::Text(" + ".into(), sep));
            }
            items.push(Item::Cap(cap));
        }
    }
    if label.is_empty() && app.prefix_armed {
        items.push(Item::Text(" then …".into(), sep));
    } else if !label.is_empty() {
        items.push(Item::Text(
            format!("   {label}"),
            Style::default().add_modifier(Modifier::BOLD),
        ));
    }
    let width = |it: &Item| match it {
        Item::Cap(c) => c.width() as u16 + 4,
        Item::Text(t, _) => t.width() as u16,
    };
    let area = app.area;
    let total: u16 = items.iter().map(width).sum::<u16>() + 4;
    let w = total.min(area.width);
    let panel = Rect {
        x: area.x + (area.width - w) / 2,
        y: area.bottom().saturating_sub(7),
        width: w,
        height: 5,
    };
    f.render_widget(Clear, panel);
    let surface = if pal.tones() {
        Block::default().style(Style::default().bg(pal.float))
    } else {
        Block::default()
            .borders(Borders::ALL)
            .border_type(BorderType::Rounded)
            .border_style(Style::default().fg(pal.border))
    };
    f.render_widget(surface, panel);
    let mut x = panel.x + 2;
    let y = panel.y + 1;
    for it in &items {
        let iw = width(it);
        if x + iw > panel.right().saturating_sub(1) {
            break;
        }
        match it {
            Item::Cap(c) => {
                let r = Rect {
                    x,
                    y,
                    width: iw,
                    height: 3,
                };
                // A keycap: a raised block, or a frame without surface colours.
                let label = Span::styled(
                    *c,
                    Style::default().fg(pal.accent).add_modifier(Modifier::BOLD),
                );
                let cap = if pal.tones() {
                    Paragraph::new(vec![Line::default(), Line::from(label), Line::default()])
                        .style(Style::default().bg(pal.highlight))
                } else {
                    Paragraph::new(label).block(
                        Block::default()
                            .borders(Borders::ALL)
                            .border_type(BorderType::Rounded)
                            .border_style(Style::default().fg(pal.accent)),
                    )
                };
                f.render_widget(cap.alignment(Alignment::Center), r);
            }
            Item::Text(t, st) => {
                f.render_widget(
                    Paragraph::new(Span::styled(t.as_str(), *st)),
                    Rect {
                        x,
                        y: y + 1,
                        width: iw,
                        height: 1,
                    },
                );
            }
        }
        x += iw;
    }
}

/// State icon for an agent row: spinner, ring dot, cross.
fn agent_icon(app: &App, p: &PaneView) -> (&'static str, Style) {
    use crate::proto::AgentState::*;
    let pal = &app.pal;
    match (&p.meta.ring, p.meta.state) {
        (Some(r), _) if r.kind == RingKind::Attention => {
            ("●", Style::default().fg(ring_color(app)))
        }
        (_, NeedsInput) => ("●", Style::default().fg(pal.attention)),
        (_, Exited) if p.meta.exited.is_some_and(|c| c != 0) => {
            ("✕", Style::default().fg(pal.error))
        }
        (_, Exited) => ("✓", Style::default().fg(pal.muted)),
        (_, Done) => ("✓", Style::default().fg(pal.done)),
        // A restored agent waits in Starting for its next prompt, and a
        // shell sits in Starting while its prompt waits: both idle, as in
        // the sidebar's workspace row, until they are busy.
        _ if p.meta.working
            || p.meta.state == Working
            || (p.meta.state == Starting && p.meta.agent.as_ref().is_some_and(|a| a.busy)) =>
        {
            (spinner(app), Style::default().fg(pal.working))
        }
        _ => ("○", Style::default().fg(pal.muted)),
    }
}

/// A pane's one-line head: state, title and what it is on the left, its
/// meter or what happened to it on the right. In a split a rule fills the
/// middle, so panes are told apart without boxes.
fn draw_head(f: &mut Frame, app: &App, p: &PaneView, rect: Rect) {
    let pal = &app.pal;
    let id = p.meta.id;
    let area = app.pane_head(rect);
    if area.height == 0 || area.width < 4 {
        return;
    }
    let split = app.pane_rects.len() > 1;
    let focused = app.focused() == Some(id);
    let muted = Style::default().fg(pal.muted);
    let w = area.width as usize;
    let (icon, ist) = agent_icon(app, p);
    let ring = p.meta.ring.as_ref().map(|r| {
        (
            if r.kind == RingKind::Attention {
                ring_color(app)
            } else {
                pal.done
            },
            chat_clean(&r.message),
        )
    });
    // In a split each head is a strip a tone above the canvas, the focused
    // one a step brighter; without surface colours a rule fills the middle.
    let toned = split && pal.tones();
    let title_style = match &ring {
        Some((c, _)) => Style::default().fg(*c).add_modifier(Modifier::BOLD),
        None if focused => Style::default().fg(pal.text).add_modifier(Modifier::BOLD),
        None => Style::default().fg(pal.text2),
    };
    let mut left = vec![
        if split && focused {
            Span::styled("▌", Style::default().fg(pal.accent))
        } else {
            Span::raw(" ")
        },
        Span::styled(format!("{icon} "), ist),
    ];
    if p.meta.parent.is_some() {
        left.push(Span::styled("↳ ", muted));
    }
    left.push(Span::styled(
        trunc(&chat_clean(p.title()), w / 2),
        title_style,
    ));
    // What must show: the mode of an agent, zoom, helpers.
    let mut tags = vec![];
    if let Some(meta) = &p.meta.agent {
        tags.push(Span::styled(
            format!(" · {}", chat::provider_name(&meta.provider)),
            muted,
        ));
        if meta.permission_mode == BYPASS {
            tags.push(Span::raw(" "));
            tags.push(chat::mode_chip(&meta.provider, BYPASS, pal));
        }
    }
    let kids = app.child_count(id);
    if kids > 0 {
        tags.push(Span::styled(
            format!(" · {kids} agent{}", if kids == 1 { "" } else { "s" }),
            Style::default().fg(pal.working),
        ));
    }
    if app.is_zoomed(id) {
        tags.push(Span::styled(" ZOOM", Style::default().fg(pal.working)));
    }
    left.extend(tags);

    let scroll = app.scroll_offset(id);
    let (right, right_style) = if let Some(code) = p.meta.exited {
        (
            format!("exited {code} · {} x closes", describe(&app.cfg.prefix)),
            Style::default().fg(pal.error),
        )
    } else if scroll > 0 {
        (
            format!("↑ {scroll} lines · q to leave"),
            Style::default().fg(pal.working),
        )
    } else if let Some((c, message)) = ring {
        (message, Style::default().fg(c))
    } else if let Some(meta) = &p.meta.agent {
        (chat::meter(meta), muted)
    } else {
        let mut where_ = vec![];
        if let Some(b) = &p.meta.branch {
            where_.push(format!("⎇ {}", chat_clean(b)));
        }
        if let Some(c) = &p.meta.cwd {
            where_.push(chat_clean(&shorten_path(c)));
        }
        (where_.join("  "), muted)
    };
    let used: usize = left.iter().map(Span::width).sum();
    let room = w.saturating_sub(used + 4);
    let right = if room < 8 {
        String::new()
    } else {
        trunc(&right, room)
    };
    let right_w = unicode_width::UnicodeWidthStr::width(right.as_str());
    let tail = if right.is_empty() { 0 } else { right_w + 2 };
    let fill = w.saturating_sub(used + tail);
    if split && !toned {
        if fill > 1 {
            left.push(Span::styled(
                format!(" {}", "─".repeat(fill - 1)),
                Style::default().fg(pal.border),
            ));
        }
    } else {
        left.push(Span::raw(" ".repeat(fill)));
    }
    if !right.is_empty() {
        left.push(Span::styled(format!(" {right} "), right_style));
    }
    let strip = if !toned {
        Style::default()
    } else if focused {
        Style::default().bg(pal.highlight)
    } else {
        Style::default().bg(pal.raised)
    };
    f.render_widget(Paragraph::new(Line::from(left)).style(strip), area);
}

/// The hairline between a pane and its right neighbour.
fn draw_divider(f: &mut Frame, app: &App, rect: Rect) {
    if rect.right() >= app.main_area.right() || rect.width == 0 {
        return;
    }
    let style = Style::default().fg(app.pal.border);
    let buf = f.buffer_mut();
    for y in rect.y..rect.bottom() {
        if let Some(c) = buf.cell_mut((rect.right() - 1, y)) {
            c.set_symbol("│").set_style(style);
        }
    }
}

fn draw_pane(f: &mut Frame, app: &App, p: &PaneView, rect: Rect) {
    draw_divider(f, app, rect);
    draw_head(f, app, p, rect);
    let focused = app.focused() == Some(p.meta.id);
    let scroll = app.scroll_offset(p.meta.id);
    let ir = app.pane_body(rect);
    render_screen(f.buffer_mut(), ir, p.parser.screen());

    let overlay_open = !matches!(app.overlay, Overlay::None) || app.side_sel.is_some();
    let screen = p.parser.screen();
    if focused && !overlay_open && scroll == 0 && !screen.hide_cursor() && p.meta.exited.is_none() {
        let (row, col) = screen.cursor_position();
        if row < ir.height && col < ir.width {
            f.set_cursor_position((ir.x + col, ir.y + row));
        }
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or_default()
}

/// The widest the conversation gets: past this it sits in the middle.
const COLUMN: u16 = 100;

/// The conversation's column in `body`.
fn column(body: Rect) -> Rect {
    if body.width < 12 {
        return body;
    }
    let width = (body.width - 2).min(COLUMN);
    Rect {
        x: body.x + (body.width - width) / 2,
        width,
        ..body
    }
}

/// The end of `line` that fits `width` columns, so the cursor stays in view.
fn tail_of(line: &str, width: usize) -> String {
    use unicode_width::UnicodeWidthChar;
    let mut used = 0;
    let mut from = line.len();
    for (i, c) in line.char_indices().rev() {
        used += c.width().unwrap_or(0);
        if used > width {
            break;
        }
        from = i;
    }
    line[from..].to_string()
}

/// Key hints, as many as fit in `width`.
fn hints(pal: &crate::theme::Palette, keys: &[(String, &str)], width: usize) -> Line<'static> {
    let mut spans = vec![Span::raw(" ")];
    let mut used = 1;
    for (k, what) in keys {
        let k = Span::styled(
            k.clone(),
            Style::default().fg(pal.text2).add_modifier(Modifier::BOLD),
        );
        let what = Span::styled(format!(" {what}  "), Style::default().fg(pal.muted));
        used += k.width() + what.width();
        if used > width + 2 {
            break;
        }
        spans.push(k);
        spans.push(what);
    }
    Line::from(spans)
}

/// A structured agent pane: its head, the conversation, and the input with
/// the model and mode beside it.
fn draw_agent_pane(f: &mut Frame, app: &App, p: &PaneView, rect: Rect) {
    let pal = &app.pal;
    let Some(meta) = p.meta.agent.as_ref() else {
        return;
    };
    let focused = app.focused() == Some(p.meta.id);
    draw_divider(f, app, rect);
    draw_head(f, app, p, rect);
    let body = app.pane_body(rect);
    if body.height < 3 || body.width < 8 {
        return;
    }
    let col = column(body);
    let empty = crate::chat::ChatUi::default();
    let ui = app.chats.get(&p.meta.id).unwrap_or(&empty);
    let draft_lines: Vec<String> = ui.draft.split('\n').map(chat_clean).collect();
    let draft_h = (draft_lines.len() as u16).clamp(1, 4);
    let gap = u16::from(body.height >= 12);
    let hint_h = u16::from(body.height >= 6);
    let composer_h = (gap + draft_h + 1 + hint_h).min(body.height.saturating_sub(1));
    let chat_area = Rect {
        height: body.height - composer_h,
        ..col
    };
    let boxed = Rect {
        y: chat_area.bottom() + gap,
        height: (draft_h + 1).min(composer_h - gap),
        ..col
    };

    let events = app
        .logs
        .get(&p.meta.id)
        // Event ids count per thread: never draw an old thread's cards as open.
        .filter(|l| l.agent == meta.id)
        .map(|l| l.events.as_slice())
        .unwrap_or(&[]);
    let items = chat::items(events);
    let cx = chat::Ctx {
        pal,
        width: chat_area.width.saturating_sub(1) as usize,
        now_ms: app.now_ms.unwrap_or_else(now_ms),
        spinner: spinner(app),
        focused,
    };
    let lines = chat::render(&items, Some(meta), ui, &cx);
    let h = chat_area.height as usize;
    let max_scroll = lines.len().saturating_sub(h);
    let scroll = ui.scroll.min(max_scroll);
    let end = lines.len() - scroll;
    let start = end.saturating_sub(h);
    let shown: Vec<Line> = lines[start..end].to_vec();
    if shown.is_empty() {
        f.render_widget(
            Paragraph::new(Span::styled(
                format!("Message {} to start.", chat::provider_name(&meta.provider)),
                Style::default().fg(pal.muted),
            ))
            .alignment(Alignment::Center),
            Rect {
                y: chat_area.y + chat_area.height / 2,
                height: 1.min(chat_area.height),
                ..chat_area
            },
        );
    } else {
        // Fill only the visible rows. Their Line styles carry the background
        // without allocating a row of spaces for each line in scrollback.
        for (row, line) in shown.iter().enumerate() {
            if let Some(bg) = line.style.bg {
                let area = Rect::new(chat_area.x, chat_area.y + row as u16, cx.width as u16, 1);
                f.buffer_mut().set_style(area, Style::default().bg(bg));
            }
        }
        f.render_widget(Paragraph::new(shown), chat_area);
    }
    if scroll > 0 {
        f.render_widget(
            Paragraph::new(Span::styled(
                format!(" ↓ {scroll} more lines · esc to the end "),
                Style::default().fg(pal.working),
            ))
            .alignment(Alignment::Right),
            Rect {
                y: chat_area.bottom().saturating_sub(1),
                height: 1,
                ..chat_area
            },
        );
    }

    // The input box: a bar in the colour of its state, no frame.
    let request = chat::open_request(meta);
    let answering = request.is_some() && !ui.typing;
    let muted = Style::default().fg(pal.muted);
    let bar = if answering {
        pal.attention
    } else if meta.permission_mode == BYPASS {
        pal.error
    } else if meta.busy {
        pal.working
    } else if focused {
        pal.accent
    } else {
        pal.border
    };
    let bar = Span::styled("┃ ", Style::default().fg(bar));
    let text_w = (boxed.width as usize).saturating_sub(3);
    let mut cl: Vec<Line> = vec![];
    if answering {
        cl.push(Line::from(vec![
            bar.clone(),
            Span::styled(
                trunc("Answer above, or Tab to write to the agent.", text_w),
                Style::default().fg(pal.attention),
            ),
        ]));
    } else if ui.draft.is_empty() {
        let briefing = meta.brief.as_ref().is_some_and(|b| b.state != "ready");
        let provider = chat::provider_name(&meta.provider);
        cl.push(Line::from(vec![
            bar.clone(),
            Span::styled(
                trunc(
                    &if briefing {
                        "Writing the handoff brief".to_string()
                    } else if meta.running {
                        format!("Message {provider}")
                    } else {
                        format!("Message {provider} (restarts it)")
                    },
                    text_w,
                ),
                muted,
            ),
        ]));
    } else {
        let skip = draft_lines.len().saturating_sub(draft_h as usize);
        for l in draft_lines.iter().skip(skip) {
            cl.push(Line::from(vec![
                bar.clone(),
                Span::styled(tail_of(l, text_w), Style::default().fg(pal.text)),
            ]));
        }
    }
    while cl.len() < draft_h as usize {
        cl.push(Line::from(bar.clone()));
    }
    // The model's own name where perch knows it (#174), else its id.
    let model = meta
        .model_name
        .as_deref()
        .or(meta.picked_model.as_deref())
        .or(meta.model.as_deref())
        .map(chat_clean)
        .unwrap_or_else(|| "default model".into());
    let effort = meta
        .effort
        .as_deref()
        .map(|e| format!(" · {}", chat_clean(e)))
        .unwrap_or_default();
    let chip = chat::mode_chip(&meta.provider, &meta.permission_mode, pal);
    let model = trunc(
        &format!("{model}{effort}"),
        text_w.saturating_sub(chip.width() + 1),
    );
    cl.push(Line::from(vec![
        bar.clone(),
        Span::styled(model, Style::default().fg(pal.text2)),
        Span::raw(" "),
        chip,
    ]));
    f.render_widget(
        Paragraph::new(cl).style(Style::default().bg(pal.raised)),
        boxed,
    );
    if hint_h > 0 {
        let pre = describe(&app.cfg.prefix);
        let mut keys: Vec<(String, &str)> =
            if answering && request.is_some_and(|request| !request.questions.is_empty()) {
                vec![("tab".into(), "write")]
            } else if answering {
                vec![
                    ("y".into(), "allow"),
                    ("n".into(), "deny"),
                    ("v".into(), "full input"),
                    ("tab".into(), "write"),
                ]
            } else {
                vec![
                    ("enter".into(), "send"),
                    ("shift+tab".into(), "mode"),
                    ("/".into(), "commands"),
                    ("@".into(), "files"),
                    ("↑".into(), "tools"),
                    (format!("{pre} m"), "modes"),
                    (format!("{pre} N"), "new thread"),
                ]
            };
        if meta.busy && !answering {
            keys.insert(0, ("ctrl+c".into(), "stop"));
        }
        f.render_widget(
            Paragraph::new(hints(pal, &keys, col.width as usize)),
            Rect {
                y: boxed.bottom(),
                height: 1,
                ..col
            },
        );
    }
    if focused && matches!(app.overlay, Overlay::None) && app.side_sel.is_none() {
        palette::draw_completions(f, app, p.meta.id, col, boxed.y);
    }
    let overlay_open = !matches!(app.overlay, Overlay::None) || app.side_sel.is_some();
    if focused && !answering && !overlay_open {
        let last = draft_lines
            .last()
            .map(|l| unicode_width::UnicodeWidthStr::width(tail_of(l, text_w).as_str()))
            .unwrap_or(0);
        let row = boxed.y + draft_h.min(draft_lines.len() as u16).max(1) - 1;
        let at = if ui.draft.is_empty() {
            2
        } else {
            2 + last as u16
        };
        if at < boxed.width && row < boxed.bottom() {
            f.set_cursor_position((boxed.x + at, row));
        }
    }
}

/// The home prompt (screen 01), or a new thread's brief (screen 19).
fn draw_home(f: &mut Frame, app: &App, area: Rect) {
    let pal = &app.pal;
    let h = &app.home;
    let w = area.width.saturating_sub(4).min(80);
    let lines_n = h
        .prompt
        .split('\n')
        .count()
        .clamp(3, if h.continue_from.is_some() { 12 } else { 6 }) as u16;
    let sub_h: u16 = if h.was.is_some() { 4 } else { 2 };
    let items = if app.side_sel.is_none() && matches!(app.overlay, Overlay::None) {
        app.home_completions()
    } else {
        Vec::new()
    };
    let base = lines_n + 7 + sub_h;
    let menu_h = area.height.saturating_sub(base).min(items.len() as u16);
    let total = base + menu_h;
    let r = Rect {
        x: area.x + (area.width.saturating_sub(w)) / 2,
        y: area.y + area.height.saturating_sub(total) / 3,
        width: w,
        height: total.min(area.height),
    };
    f.render_widget(Clear, r);
    f.render_widget(Block::default().style(Style::default().bg(pal.canvas)), r);
    let muted = Style::default().fg(pal.muted);
    let (head, sub) = match h.continue_from {
        Some(from) => (
            "Continue in a new thread".to_string(),
            format!(
                "Brief from {}, written by the agent: check it, edit anything, then ctrl+s. The old thread stays as it is until then.{}",
                app.views
                    .get(&from)
                    .map(|p| chat_clean(p.title()))
                    .unwrap_or_default(),
                match &h.was {
                    Some(was) => format!(
                        " It ran in {}: this one starts in {}. Pick {} again to use it.",
                        chat::mode_label(&h.provider, was),
                        chat::mode_label(&h.provider, &h.mode),
                        chat::mode_label(&h.provider, was),
                    ),
                    None => String::new(),
                }
            ),
        ),
        None => (
            "What should an agent work on?".to_string(),
            format!(
                "It starts in the folder below. You can close the terminal, it keeps running on {}.",
                if app.env.is_empty() {
                    "the daemon".into()
                } else {
                    chat_clean(&app.env)
                }
            ),
        ),
    };
    let mut y = r.y;
    let put = |f: &mut Frame, y: u16, height: u16, p: Paragraph| {
        if y + height <= r.y + r.height {
            f.render_widget(p, Rect { y, height, ..r });
        }
    };
    put(
        f,
        y,
        1,
        Paragraph::new(Span::styled(
            head,
            Style::default().fg(pal.text).add_modifier(Modifier::BOLD),
        )),
    );
    y += 1;
    put(
        f,
        y,
        sub_h,
        Paragraph::new(Span::styled(sub, muted)).wrap(Wrap { trim: true }),
    );
    y += sub_h + 1;
    let bar = Span::styled(
        "┃ ",
        Style::default().fg(if h.mode == BYPASS {
            pal.error
        } else if h.field == 0 {
            pal.accent
        } else {
            pal.border
        }),
    );
    let text_w = (r.width as usize).saturating_sub(3);
    let typed: Vec<Line> = if h.prompt.is_empty() {
        vec![Line::from(vec![
            bar.clone(),
            Span::styled(
                trunc("Describe the task. Shift+Enter for a new line.", text_w),
                muted,
            ),
        ])]
    } else {
        let all: Vec<&str> = h.prompt.split('\n').collect();
        all[all.len().saturating_sub(lines_n as usize)..]
            .iter()
            .map(|l| {
                Line::from(vec![
                    bar.clone(),
                    Span::styled(
                        tail_of(&chat_clean(l), text_w),
                        Style::default().fg(pal.text),
                    ),
                ])
            })
            .collect()
    };
    let mut prompt = vec![Line::from(bar.clone())];
    prompt.extend(typed);
    while prompt.len() < lines_n as usize + 2 {
        prompt.push(Line::from(bar.clone()));
    }
    let pbox = Rect {
        y,
        height: lines_n + 2,
        ..r
    };
    if pbox.bottom() <= r.bottom() {
        f.render_widget(
            Paragraph::new(prompt).style(Style::default().bg(pal.raised)),
            pbox,
        );
        if h.field == 0 && matches!(app.overlay, Overlay::None) && app.side_sel.is_none() {
            let last = h.prompt.split('\n').next_back().unwrap_or("");
            let n = h.prompt.split('\n').count().min(lines_n as usize) as u16;
            let col = if h.prompt.is_empty() {
                0
            } else {
                unicode_width::UnicodeWidthStr::width(tail_of(&chat_clean(last), text_w).as_str())
                    as u16
            };
            if col + 2 < pbox.width {
                f.set_cursor_position((pbox.x + 2 + col, pbox.y + n.max(1)));
            }
        }
    }
    y += lines_n + 2;
    palette::completion_menu(
        f,
        app,
        &items,
        app.home_completion_sel(items.len()),
        Rect { y, ..r },
        y + menu_h,
    );
    y += menu_h;
    // The fields under the prompt are chips: raised, the focused one a step
    // brighter; without surface colours a marker shows the focus.
    let chip = |n: usize, label: Span<'static>| -> Vec<Span<'static>> {
        if pal.tones() {
            let bg = if h.field == n {
                pal.highlight
            } else {
                pal.raised
            };
            let mut label = label;
            label.style = label.style.bg(bg);
            if h.field == n {
                label.style = label.style.add_modifier(Modifier::BOLD);
            }
            return vec![
                Span::styled(" ", Style::default().bg(bg)),
                label,
                Span::styled(" ", Style::default().bg(bg)),
                Span::raw(" "),
            ];
        }
        let mark = if h.field == n { "▸" } else { " " };
        vec![
            Span::styled(mark, Style::default().fg(pal.accent)),
            label,
            Span::raw("  "),
        ]
    };
    let folder = if h.folder.is_empty() {
        "Pick a folder".to_string()
    } else {
        chat_clean(&shorten_path(std::path::Path::new(&h.folder)))
    };
    let mut chips = vec![];
    chips.extend(chip(
        1,
        Span::styled(
            format!("⌂ {folder}"),
            Style::default().fg(if h.field == 1 { pal.text } else { pal.text2 }),
        ),
    ));
    chips.extend(chip(
        2,
        Span::styled(
            format!(
                "{} {}",
                chat::provider_name(&h.provider),
                h.model
                    .as_deref()
                    .map(|id| crate::models::name_of(&h.provider, id, &[])
                        .unwrap_or_else(|| chat_clean(id)))
                    .unwrap_or_else(|| "default model".into())
            ),
            Style::default().fg(if h.field == 2 { pal.text } else { pal.text2 }),
        ),
    ));
    chips.extend(chip(3, chat::mode_chip(&h.provider, &h.mode, pal)));
    put(f, y, 1, Paragraph::new(Line::from(chips)));
    y += 2;
    let mut keys: Vec<(&str, &str)> = if menu_h > 0 {
        vec![("↑↓", "choose"), ("tab", "complete"), ("esc", "dismiss")]
    } else {
        vec![
            (
                if h.continue_from.is_some() {
                    "ctrl+s"
                } else {
                    "enter"
                },
                "start",
            ),
            ("tab", "next field"),
            ("shift+tab", "mode"),
        ]
    };
    if menu_h == 0 && !app.workspaces.is_empty() {
        keys.push(("esc", "close"));
    }
    put(f, y, 1, Paragraph::new(Line::from(key_spans(pal, &keys))));
}

fn conv(c: vt100::Color) -> Color {
    match c {
        vt100::Color::Default => Color::Reset,
        vt100::Color::Idx(i) => Color::Indexed(i),
        vt100::Color::Rgb(r, g, b) => Color::Rgb(r, g, b),
    }
}

/// Draws the PTY grid from the top left. Another client may own the PTY size:
/// a larger grid is clipped to `area`, a smaller one is padded with blanks.
fn render_screen(buf: &mut Buffer, area: Rect, screen: &vt100::Screen) {
    for row in 0..area.height {
        for col in 0..area.width {
            let Some(out) = buf.cell_mut((area.x + col, area.y + row)) else {
                continue;
            };
            let Some(cell) = screen.cell(row, col) else {
                out.reset();
                continue;
            };
            if cell.is_wide_continuation() {
                out.reset();
                continue;
            }
            let mut style = Style::default()
                .fg(conv(cell.fgcolor()))
                .bg(conv(cell.bgcolor()));
            let mut m = Modifier::empty();
            if cell.bold() {
                m |= Modifier::BOLD;
            }
            if cell.dim() {
                m |= Modifier::DIM;
            }
            if cell.italic() {
                m |= Modifier::ITALIC;
            }
            if cell.underline() {
                m |= Modifier::UNDERLINED;
            }
            if cell.inverse() {
                m |= Modifier::REVERSED;
            }
            style = style.add_modifier(m);
            // A wide char on the last column would spill over the border.
            if cell.is_wide() && col + 1 >= area.width {
                out.set_symbol(" ").set_style(style);
                continue;
            }
            let sym = if cell.has_contents() {
                cell.contents()
            } else {
                " "
            };
            out.set_symbol(sym).set_style(style);
        }
    }
}

fn draw_status(f: &mut Frame, app: &App, area: Rect) {
    if area.height == 0 {
        return;
    }
    let pal = &app.pal;
    let bg = Style::default().bg(pal.status_bg);
    let muted = Style::default().fg(pal.muted);
    let mut left = vec![];
    if app.prefix_armed {
        left.push(Span::styled(
            " PREFIX ",
            pal.selected().add_modifier(Modifier::BOLD),
        ));
    } else if app.scroll_mode {
        left.push(Span::styled(
            " SCROLL ",
            pal.selected().add_modifier(Modifier::BOLD),
        ));
    }
    let env = if app.env.is_empty() {
        "perch".to_string()
    } else {
        chat_clean(&app.env)
    };
    if app.sidebar_area.is_some() && !app.narrow && app.connected() {
        // The column's footer names the daemon already.
        left.push(Span::raw(" "));
    } else if app.connected() {
        left.push(Span::styled(" ● ", Style::default().fg(pal.done)));
        left.push(Span::styled(env, Style::default().fg(pal.text2)));
    } else {
        left.push(Span::styled(" ● ", Style::default().fg(pal.attention)));
        left.push(Span::styled(
            format!("{env} · reconnecting…"),
            Style::default().fg(pal.attention),
        ));
    }
    if app.prefix_armed {
        left.push(Span::raw("  "));
        left.extend(key_spans(
            pal,
            &[
                ("o", "agent"),
                ("c", "new"),
                ("|", "split"),
                ("x", "close"),
                ("m", "mode"),
                ("i", "inbox"),
                ("?", "keys"),
            ],
        ));
    } else if let Some((msg, _, err)) = &app.flash {
        left.push(Span::styled(
            format!("  {}", chat_clean(msg)),
            Style::default().fg(if *err { pal.error } else { pal.done }),
        ));
    }
    // Only what is there: "1 needs you  2 running  3 done", like the web's
    // status bar, and the clock.
    let (working, need, done) = app.tallies();
    let mut right = vec![];
    if need > 0 {
        right.push(Span::styled("● ", Style::default().fg(ring_color(app))));
        right.push(Span::styled(
            format!("{need} need{} you", if need == 1 { "s" } else { "" }),
            Style::default()
                .fg(pal.attention)
                .add_modifier(Modifier::BOLD),
        ));
        right.push(Span::styled(
            format!("  {} u jump", describe(&app.cfg.prefix)),
            muted,
        ));
        right.push(Span::raw("   "));
    }
    if working > 0 {
        right.push(Span::styled(
            format!("{} ", spinner(app)),
            Style::default().fg(pal.working),
        ));
        right.push(Span::styled(
            format!("{working} running"),
            Style::default().fg(pal.text2),
        ));
        right.push(Span::raw("   "));
    }
    if done > 0 {
        right.push(Span::styled("✓ ", Style::default().fg(pal.done)));
        right.push(Span::styled(
            format!("{done} done"),
            Style::default().fg(pal.text2),
        ));
        right.push(Span::raw("   "));
    }
    right.push(Span::styled(
        format!("{} ", app.clock.clone().unwrap_or_else(clock)),
        muted,
    ));

    // Where everything else is found, when there is room for it.
    if !app.prefix_armed && app.flash.is_none() {
        let pre = describe(&app.cfg.prefix);
        // A terminal's program keeps ctrl+k.
        let palette = if app.typing_into_terminal() {
            format!("{pre} C-k")
        } else {
            "C-k".to_string()
        };
        let keys = format!("{pre} ?");
        let mut hint = vec![Span::raw("  ")];
        hint.extend(key_spans(pal, &[(&palette, "palette"), (&keys, "keys")]));
        let used: usize = left.iter().chain(&right).map(Span::width).sum();
        let hint_w: usize = hint.iter().map(Span::width).sum();
        if used + hint_w + 2 <= area.width as usize {
            left.extend(hint);
        }
    }
    f.render_widget(Paragraph::new(Line::from(left)).style(bg), area);
    f.render_widget(
        Paragraph::new(Line::from(right)).alignment(Alignment::Right),
        area,
    );
}

fn clock() -> String {
    unsafe {
        let t = libc::time(std::ptr::null_mut());
        let mut tm: libc::tm = std::mem::zeroed();
        libc::localtime_r(&t, &mut tm);
        format!("{:02}:{:02}", tm.tm_hour, tm.tm_min)
    }
}

fn popup(area: Rect, w: u16, h: u16) -> Rect {
    let w = w.min(area.width.saturating_sub(2));
    let h = h.min(area.height.saturating_sub(2));
    Rect {
        x: area.x + (area.width - w) / 2,
        y: area.y + (area.height - h) / 2,
        width: w,
        height: h,
    }
}

/// A dialog's surface: a float a tone above the panes with its title on the
/// first row, as the web draws menus and dialogs without an outline. Where
/// the terminal has no surface colours (16 colours, `NO_COLOR`) a hairline
/// frame takes the tone's place. The inner area is the same either way.
fn frame_block<'a>(app: &App, title: &str) -> Block<'a> {
    tinted_block(app, title, app.pal.text)
}

/// [`frame_block`] with the title (and the fallback frame) in `color`.
fn tinted_block<'a>(app: &App, title: &str, color: Color) -> Block<'a> {
    let pal = &app.pal;
    let title = Span::styled(
        format!(" {title} "),
        Style::default().fg(color).add_modifier(Modifier::BOLD),
    );
    if pal.tones() {
        Block::default()
            .style(Style::default().bg(pal.float).fg(pal.text))
            .title(title)
            .padding(Padding::new(1, 1, 0, 1))
    } else {
        Block::default()
            .borders(Borders::ALL)
            .border_type(BorderType::Rounded)
            .border_style(Style::default().fg(if color == pal.text { pal.border } else { color }))
            .title(title)
    }
}

/// Key hints as spans: the key in bold secondary text, what it does faint.
fn key_spans(pal: &crate::theme::Palette, keys: &[(&str, &str)]) -> Vec<Span<'static>> {
    let mut out = vec![];
    for (i, (k, what)) in keys.iter().enumerate() {
        if i > 0 {
            out.push(Span::raw("  "));
        }
        out.push(Span::styled(
            k.to_string(),
            Style::default().fg(pal.text2).add_modifier(Modifier::BOLD),
        ));
        out.push(Span::styled(
            format!(" {what}"),
            Style::default().fg(pal.muted),
        ));
    }
    out
}

fn draw_overlay(f: &mut Frame, app: &App) {
    let pal = &app.pal;
    let area = f.area();
    let dim = |s: &str| Span::styled(s.to_string(), Style::default().fg(pal.muted));
    let keys = |k: &[(&str, &str)]| Line::from(key_spans(pal, k));
    match &app.overlay {
        Overlay::None => {}
        Overlay::Help { scroll } => {
            let r = popup(area, 84, 40);
            f.render_widget(Clear, r);
            let lines = help::lines(app);
            // The last page stays full however far the keys went.
            let max = (lines.len() as u16).saturating_sub(r.height.saturating_sub(2));
            let p = Paragraph::new(lines)
                .block(frame_block(app, "Keys · ↑↓ scroll, any other key closes"))
                .scroll(((*scroll).min(max), 0));
            f.render_widget(p, r);
        }
        Overlay::Palette { query, sel, picked } => {
            palette::draw_palette(f, app, area, query, *sel, *picked)
        }
        Overlay::Confirm(c) => {
            let (title, text) = match c {
                Confirm::ClosePane(id) => {
                    let name = app
                        .views
                        .get(id)
                        .map(|p| chat_clean(p.title()))
                        .unwrap_or_default();
                    (
                        "Close pane",
                        format!(
                            "Close '{}'? Its process is still running.",
                            trunc(&name, 32)
                        ),
                    )
                }
                Confirm::CloseWorkspace(ws) => {
                    let name = app
                        .workspaces
                        .iter()
                        .position(|w| w.id == *ws)
                        .map(|i| trunc(&chat_clean(&app.ws_name(i)), 24))
                        .unwrap_or_default();
                    (
                        "Close workspace",
                        format!("Close workspace '{name}' and its panes?"),
                    )
                }
                Confirm::Quit => (
                    "Detach",
                    "Detach from perch? Agents keep running.".to_string(),
                ),
            };
            let r = popup(area, 56, 6);
            f.render_widget(Clear, r);
            let lines = vec![
                Line::from(Span::styled(text, Style::default().fg(pal.text))),
                Line::from(""),
                keys(&[("y", "yes"), ("any other key", "no")]),
            ];
            f.render_widget(
                Paragraph::new(lines)
                    .wrap(Wrap { trim: true })
                    .block(frame_block(app, title)),
                r,
            );
        }
        Overlay::Rename { buf } => {
            let r = popup(area, 48, 5);
            f.render_widget(Clear, r);
            let field = Style::default().fg(pal.text).bg(pal.highlight);
            let inner_w = r.width.saturating_sub(2) as usize;
            let typed = tail_of(&chat_clean(buf), inner_w.saturating_sub(3));
            let pad = inner_w.saturating_sub(typed.width() + 2);
            f.render_widget(
                Paragraph::new(vec![
                    Line::from(vec![
                        Span::styled(format!(" {typed}▏"), field),
                        Span::styled(" ".repeat(pad), field),
                    ]),
                    Line::from(""),
                    keys(&[("enter", "keep"), ("esc", "cancel"), ("empty", "auto name")]),
                ])
                .block(frame_block(app, "Rename workspace")),
                r,
            );
        }
        Overlay::Launcher { sel } => {
            let h = app.cfg.presets.len() as u16 + 4;
            let r = popup(area, 58, h);
            f.render_widget(Clear, r);
            let width = r.width.saturating_sub(2) as usize;
            let mut lines = vec![];
            for (i, p) in app.cfg.presets.iter().enumerate() {
                let cmd = if p.command.is_empty() {
                    "$SHELL".to_string()
                } else {
                    p.command.join(" ")
                };
                let hooks = if p.claude_hooks { " +hooks" } else { "" };
                let on = i == *sel;
                let name = format!(" {} {:<10}", i + 1, trunc(&p.name, 10));
                let cmd = trunc(
                    &format!(" {cmd}{hooks}"),
                    width.saturating_sub(name.width()),
                );
                let used = name.width() + cmd.width();
                let line = Line::from(vec![
                    Span::styled(
                        name,
                        Style::default().fg(pal.text).add_modifier(Modifier::BOLD),
                    ),
                    Span::styled(cmd, Style::default().fg(pal.muted)),
                    Span::raw(" ".repeat(width.saturating_sub(used))),
                ]);
                lines.push(if on {
                    line.patch_style(pal.selected())
                } else {
                    line
                });
            }
            lines.push(Line::from(""));
            lines.push(keys(&[
                ("enter", "workspace"),
                ("|", "split right"),
                ("-", "split down"),
            ]));
            f.render_widget(Paragraph::new(lines).block(frame_block(app, "Launch")), r);
        }
        Overlay::Inbox { sel } => {
            let rings = app.rings();
            let r = popup(area, 74, (rings.len() as u16 + 4).max(6));
            f.render_widget(Clear, r);
            let width = r.width.saturating_sub(2) as usize;
            let mut lines = vec![];
            if rings.is_empty() {
                lines.push(Line::from(dim(" Nothing needs you.")));
            }
            for (i, (wi, pid)) in rings.iter().enumerate() {
                let Some(p) = app.views.get(pid) else {
                    continue;
                };
                let Some(ring) = &p.meta.ring else { continue };
                let at = ring
                    .at
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or_default();
                let ago = app.now_ms.unwrap_or_else(now_ms).saturating_sub(at) / 1000;
                let ago = if ago < 60 {
                    format!("{ago}s")
                } else {
                    format!("{}m", ago / 60)
                };
                let c = if ring.kind == RingKind::Attention {
                    pal.attention
                } else {
                    pal.done
                };
                let name = format!("{:<14}", trunc(&chat_clean(&app.ws_name(*wi)), 14));
                let room = width.saturating_sub(3 + 14 + 1 + 6);
                let message = trunc(&chat_clean(&ring.message), room);
                let fill = room.saturating_sub(message.width());
                let line = Line::from(vec![
                    Span::styled(" ● ", Style::default().fg(c)),
                    Span::styled(
                        name,
                        Style::default().fg(pal.text).add_modifier(Modifier::BOLD),
                    ),
                    Span::styled(format!(" {message}"), Style::default().fg(pal.text2)),
                    Span::raw(" ".repeat(fill)),
                    Span::styled(format!(" {ago:>4} "), Style::default().fg(pal.muted)),
                ]);
                lines.push(if i == *sel {
                    line.patch_style(pal.selected())
                } else {
                    line
                });
            }
            lines.push(Line::from(""));
            lines.push(keys(&[
                ("enter", "jump"),
                ("x", "dismiss"),
                ("c", "clear all"),
            ]));
            f.render_widget(Paragraph::new(lines).block(frame_block(app, "Inbox")), r);
        }
        Overlay::Mode { target, sel } => {
            let (provider, mode) = app.mode_of(*target);
            let opts = App::mode_options(&provider);
            let r = popup(area, 80, opts.len() as u16 + 7);
            f.render_widget(Clear, r);
            let width = (r.width as usize).saturating_sub(2);
            // Label column and the ✓: notes are cut, never wrapped.
            let note_w = width.saturating_sub(14 + 3);
            let mut lines = vec![];
            for (i, (id, label, note)) in opts.iter().enumerate() {
                if *id == BYPASS {
                    lines.push(Line::from(Span::styled(
                        "─".repeat(width),
                        Style::default().fg(pal.border),
                    )));
                }
                let on = i == *sel;
                let st = if *id == BYPASS {
                    Style::default().fg(pal.error).add_modifier(Modifier::BOLD)
                } else {
                    Style::default().fg(pal.text)
                };
                let label = format!(" {:<13}", if *id == BYPASS { "⚠ Bypass" } else { label });
                let note = format!(" {}", trunc(note, note_w));
                let check = if *id == mode { " ✓" } else { "" };
                let used = label.width() + note.width() + check.width();
                let line = Line::from(vec![
                    Span::styled(label, st),
                    Span::styled(note, Style::default().fg(pal.muted)),
                    Span::styled(check, Style::default().fg(pal.done)),
                    Span::raw(" ".repeat(width.saturating_sub(used))),
                ]);
                lines.push(if on {
                    line.patch_style(pal.selected())
                } else {
                    line
                });
            }
            let names: Vec<&str> = chat::safe_modes(&provider).iter().map(|m| m.1).collect();
            lines.push(Line::from(""));
            lines.push(Line::from(dim(&format!(
                " Shift+Tab cycles {}.{}",
                names.join(", "),
                if chat::offers_bypass(&provider) {
                    " Bypass only from here."
                } else {
                    ""
                }
            ))));
            f.render_widget(
                Paragraph::new(lines)
                    .wrap(Wrap { trim: false })
                    .block(frame_block(app, "Permission mode")),
                r,
            );
        }
        Overlay::Bypass { target } => {
            let (provider, _) = app.mode_of(*target);
            let name = chat::provider_name(&provider);
            let cwd = match target {
                ModeTarget::Pane(id) => app
                    .views
                    .get(id)
                    .and_then(|p| p.meta.cwd.clone())
                    .map(|c| shorten_path(&c)),
                ModeTarget::Home => Some(app.home.folder.clone()).filter(|f| !f.is_empty()),
            };
            let r = popup(area, 66, 14);
            f.render_widget(Clear, r);
            let red = Style::default().fg(pal.error).add_modifier(Modifier::BOLD);
            let text2 = Style::default().fg(pal.text2);
            let lines = vec![
                Line::from(Span::styled(format!("⚠ Turn on Bypass for {name}?"), red)),
                Line::from(""),
                Line::from(Span::styled(
                    format!(
                        "{name} will run every tool without asking: shell commands, file writes and deletes, network, git push. Nothing reaches your inbox until it stops."
                    ),
                    text2,
                )),
                Line::from(""),
                Line::from(format!(
                    "• Only this thread{}",
                    cwd.map(|c| format!(", in {}", chat_clean(&c)))
                        .unwrap_or_default()
                )),
                Line::from("• A red bypass badge stays on the pane and in the sidebar"),
                Line::from("• Switch back any time from the badge, or Shift+Tab"),
                Line::from(""),
                Line::from(vec![
                    Span::styled(
                        "shift+b",
                        Style::default().fg(pal.text).add_modifier(Modifier::BOLD),
                    ),
                    Span::styled(" Turn on Bypass", red),
                    dim("    any other key cancels"),
                ]),
            ];
            f.render_widget(
                Paragraph::new(lines)
                    .wrap(Wrap { trim: true })
                    .block(tinted_block(app, "Turn on Bypass", pal.error)),
                r,
            );
        }
        Overlay::WatchEdit(edit) => sidebar::draw_watch_edit(f, app, edit),
        Overlay::Watch { watch, sel } => sidebar::draw_watch(f, app, *watch, *sel),
        Overlay::Settings { sel, edit, dirty } => {
            draw_settings(f, app, *sel, edit.as_deref(), *dirty)
        }
    }
}

/// The settings dialog: sections, a label and a value per row, the help of
/// the selected row and the keys.
fn draw_settings(f: &mut Frame, app: &App, sel: usize, edit: Option<&str>, dirty: bool) {
    let pal = &app.pal;
    let items = settings::flat();
    let r = popup(f.area(), 80, 34);
    f.render_widget(Clear, r);
    let block = frame_block(app, "Settings");
    let ir = block.inner(r);
    f.render_widget(block, r);
    if dirty {
        let tag = "unsaved · s saves ";
        let w = tag.width() as u16;
        if w + 12 < r.width {
            f.render_widget(
                Paragraph::new(Span::styled(tag, Style::default().fg(pal.attention))),
                Rect {
                    x: r.right() - w - 1,
                    y: r.y,
                    width: w,
                    height: 1,
                },
            );
        }
    }
    let width = ir.width as usize;
    // The list leaves 4 lines for the help and the keys.
    let list_h = ir.height.saturating_sub(4) as usize;
    let label_w = items
        .iter()
        .map(|(_, i)| i.label.width())
        .max()
        .unwrap_or(0)
        .min(width / 2)
        .max(8);
    let value_w = width.saturating_sub(label_w + 2 + 2 + 4);
    let mut rows: Vec<Line> = vec![];
    let mut sel_row = 0;
    let mut last_section = "";
    for (i, (section, item)) in items.iter().enumerate() {
        if *section != last_section {
            if !rows.is_empty() {
                rows.push(Line::from(""));
            }
            rows.push(Line::from(Span::styled(
                section.to_string(),
                Style::default().fg(pal.muted).add_modifier(Modifier::BOLD),
            )));
            last_section = section;
        }
        let selected = i == sel;
        if selected {
            sel_row = rows.len();
        }
        let value = match (selected, edit) {
            (true, Some(buf)) => format!("{}▏", tail_of(buf, value_w.saturating_sub(1))),
            _ => trunc(&settings::get(&app.cfg, item.key), value_w),
        };
        let bold = if selected {
            Modifier::BOLD
        } else {
            Modifier::empty()
        };
        let mut value_spans = vec![];
        match item.kind {
            settings::Kind::Bool if value == "on" => {
                value_spans.push(Span::styled("● ", Style::default().fg(pal.done)));
                value_spans.push(Span::styled(
                    value,
                    Style::default().fg(pal.text).add_modifier(bold),
                ));
            }
            settings::Kind::Bool => {
                value_spans.push(Span::styled("○ ", Style::default().fg(pal.muted)));
                value_spans.push(Span::styled(
                    value,
                    Style::default().fg(pal.muted).add_modifier(bold),
                ));
            }
            // A colour shows as a swatch next to its value, which stays
            // readable on either background.
            _ if item.key.starts_with("theme.")
                && edit.is_none_or(|_| !selected)
                && value.starts_with('#') =>
            {
                value_spans.push(Span::styled(
                    "■ ",
                    Style::default().fg(crate::theme::at(
                        crate::config::parse_color(&value),
                        pal.depth,
                    )),
                ));
                value_spans.push(Span::styled(
                    value,
                    Style::default().fg(pal.text).add_modifier(bold),
                ));
            }
            _ => value_spans.push(Span::styled(
                value,
                Style::default().fg(pal.text).add_modifier(bold),
            )),
        }
        let arrows = !matches!(item.kind, settings::Kind::Text) && selected && edit.is_none();
        let label = format!("  {:<label_w$}", trunc(item.label, label_w));
        let mut spans = vec![
            Span::styled(
                label,
                Style::default().fg(if selected { pal.text } else { pal.text2 }),
            ),
            Span::raw("  "),
            Span::styled(
                if arrows { "‹ " } else { "  " },
                Style::default().fg(pal.muted),
            ),
        ];
        spans.extend(value_spans);
        if arrows {
            spans.push(Span::styled(" ›", Style::default().fg(pal.muted)));
        }
        let used: usize = spans.iter().map(Span::width).sum();
        spans.push(Span::raw(" ".repeat(width.saturating_sub(used))));
        let line = Line::from(spans);
        rows.push(if selected {
            line.patch_style(pal.selected().remove_modifier(Modifier::BOLD))
        } else {
            line
        });
    }
    let offset = sel_row.saturating_sub(list_h.saturating_sub(2));
    let visible: Vec<Line> = rows.into_iter().skip(offset).take(list_h).collect();
    f.render_widget(
        Paragraph::new(visible),
        Rect {
            height: list_h as u16,
            ..ir
        },
    );
    let help = items.get(sel).map(|(_, i)| i.help).unwrap_or("");
    f.render_widget(
        Paragraph::new(Span::styled(help, Style::default().fg(pal.text2)))
            .wrap(Wrap { trim: true }),
        Rect {
            y: ir.y + list_h as u16 + 1,
            height: 2,
            ..ir
        },
    );
    let k = key_spans(
        pal,
        &[
            ("↑↓", "move"),
            ("←→", "change"),
            ("enter", "edit"),
            ("s", "save"),
            ("esc", "close"),
        ],
    );
    f.render_widget(
        Paragraph::new(Line::from(k)),
        Rect {
            y: ir.y + ir.height.saturating_sub(1),
            height: 1,
            ..ir
        },
    );
}

#[cfg(test)]
#[path = "ui_snapshots.rs"]
mod snapshots;

#[cfg(test)]
mod tests {
    use ratatui::buffer::Cell;

    use super::*;

    fn rows(buf: &Buffer, area: Rect) -> Vec<String> {
        (area.y..area.y + area.height)
            .map(|y| {
                (area.x..area.x + area.width)
                    .map(|x| buf[(x, y)].symbol())
                    .collect()
            })
            .collect()
    }

    #[test]
    fn trunc_cuts_whole_graphemes_and_fills_the_width() {
        use unicode_width::UnicodeWidthStr;
        assert_eq!(trunc("hello", 5), "hello");
        assert_eq!(trunc("hello world", 5), "hell…");
        assert_eq!(trunc("hello", 0), "");
        // A wide character that does not fit leaves room for the ellipsis
        // only, and one that fits is kept.
        assert_eq!(trunc("a中文字", 4), "a中…");
        assert_eq!(trunc("ab中文", 4), "ab…");
        assert_eq!(trunc("中", 1), "…");
        // A letter with a combining accent is one cell, never split.
        assert_eq!(trunc("e\u{301}e\u{301}e\u{301}", 2), "e\u{301}…");
        for s in [
            "Käse über 🧀 alles",
            "日本語のテキスト",
            "a\u{301}b\u{302}c",
            "🇨🇭🇫🇷🇩🇪",
        ] {
            for w in 0..12 {
                let t = trunc(s, w);
                assert!(t.width() <= w, "{s:?} at {w}: {t:?}");
                assert!(
                    s.starts_with(t.trim_end_matches('…')),
                    "{s:?} at {w}: {t:?}"
                );
            }
        }
    }

    #[test]
    fn other_sized_pty_is_clipped_or_padded_without_stale_cells() {
        let mut parser = vt100::Parser::new(4.try_into().unwrap(), 10.try_into().unwrap(), 0);
        parser.process(b"0123456789\r\nsecond\r\nthird\r\nfourth");

        let small = Rect::new(1, 1, 5, 2);
        let mut buf = Buffer::filled(Rect::new(0, 0, 8, 4), Cell::new("X"));
        render_screen(&mut buf, small, parser.screen());
        assert_eq!(rows(&buf, small), ["01234", "secon"]);
        assert_eq!(buf[(6, 1)].symbol(), "X");

        let large = Rect::new(0, 0, 14, 6);
        let mut buf = Buffer::filled(large, Cell::new("X"));
        render_screen(&mut buf, large, parser.screen());
        assert_eq!(
            rows(&buf, large),
            [
                "0123456789    ",
                "second        ",
                "third         ",
                "fourth        ",
                "              ",
                "              ",
            ]
        );
    }
}
