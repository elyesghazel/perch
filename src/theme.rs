//! The web client's colour tokens (web/src/ui/tokens.css) for the terminal, in
//! truecolor, the 256-colour palette, the 16 ANSI colours or no colour at all
//! (`NO_COLOR`). Surfaces are neutral; colour is for state only.

use ratatui::style::{Color, Modifier, Style};

use crate::appearance::{Appearance, ColorMode, ColorTheme};
use crate::config::{Theme, parse_color};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Depth {
    True,
    Ansi256,
    /// The terminal's own 16 colours: its background and text stay.
    Ansi16,
    /// `NO_COLOR`: only bold, dim, italic and reverse.
    None,
}

impl Depth {
    /// `NO_COLOR` (any value but empty) wins; `COLORTERM=truecolor|24bit`
    /// means 24-bit colour; a `TERM` known to have only the basic colours
    /// gets those; anything else gets the 256-colour palette.
    pub fn detect() -> Depth {
        Self::from_env(
            std::env::var_os("NO_COLOR").as_deref(),
            std::env::var("COLORTERM").ok().as_deref(),
            std::env::var("TERM").ok().as_deref(),
        )
    }

    pub fn from_env(
        no_color: Option<&std::ffi::OsStr>,
        colorterm: Option<&str>,
        term: Option<&str>,
    ) -> Depth {
        if no_color.is_some_and(|v| !v.is_empty()) {
            return Depth::None;
        }
        match colorterm.map(str::to_ascii_lowercase).as_deref() {
            Some("truecolor" | "24bit") => Depth::True,
            Some(v) if !v.is_empty() => Depth::Ansi256,
            _ => match term {
                Some(
                    "linux" | "ansi" | "vt100" | "vt220" | "xterm" | "xterm-color" | "screen"
                    | "tmux" | "rxvt",
                ) => Depth::Ansi16,
                _ => Depth::Ansi256,
            },
        }
    }
}

type Rgb = (u8, u8, u8);

/// One set of tokens, named like the CSS variables.
#[derive(Clone, Copy)]
pub struct Tokens {
    pub canvas: Rgb,
    pub chrome: Rgb,
    pub raised: Rgb,
    pub selected: Rgb,
    /// Menus and dialogs.
    pub float: Rgb,
    pub inset: Rgb,
    pub line: Rgb,
    pub text: Rgb,
    pub text2: Rgb,
    pub text3: Rgb,
    pub need: Rgb,
    pub work: Rgb,
    pub ok: Rgb,
    pub bad: Rgb,
}

/// `:root` in web/src/ui/tokens.css. Translucent lines are mixed onto the canvas.
pub const DARK: Tokens = Tokens {
    canvas: (0x0e, 0x0e, 0x0f),
    chrome: (0x15, 0x15, 0x17),
    raised: (0x19, 0x19, 0x1b),
    selected: (0x23, 0x23, 0x25),
    float: (0x1c, 0x1c, 0x1e),
    inset: (0x0b, 0x0b, 0x0c),
    line: (0x2c, 0x2c, 0x2d),
    text: (0xed, 0xed, 0xed),
    text2: (0xc4, 0xc4, 0xc9),
    text3: (0x9d, 0x9d, 0xa4),
    need: (0xe0, 0xb0, 0x56),
    work: (0x7f, 0xa6, 0xe0),
    ok: (0x6f, 0xbf, 0x8e),
    bad: (0xef, 0x6b, 0x63),
};

/// The light theme block of web/src/ui/tokens.css. A white dialog on the
/// white canvas needs the web's shadow, which a terminal has not: it takes
/// the card tone instead.
pub const LIGHT: Tokens = Tokens {
    canvas: (0xff, 0xff, 0xff),
    chrome: (0xf5, 0xf5, 0xf6),
    raised: (0xf5, 0xf5, 0xf6),
    selected: (0xeb, 0xeb, 0xed),
    float: (0xf4, 0xf4, 0xf5),
    inset: (0xf7, 0xf7, 0xf8),
    line: (0xde, 0xde, 0xde),
    text: (0x17, 0x17, 0x17),
    text2: (0x52, 0x52, 0x52),
    text3: (0x5e, 0x5e, 0x63),
    need: (0xa4, 0x6a, 0x00),
    work: (0x2f, 0x62, 0xb8),
    ok: (0x1e, 0x7a, 0x44),
    bad: (0xc4, 0x28, 0x1f),
};

// Keep the neutral surfaces and state colours. Match the accessibility
// palette in the web client at colour depths that can represent it.
const DARK_CONTRAST: Tokens = Tokens {
    text: (0xff, 0xff, 0xff),
    text2: (0xda, 0xda, 0xda),
    text3: (0xbc, 0xbc, 0xbc),
    line: (0x78, 0x78, 0x78),
    ..DARK
};

const LIGHT_CONTRAST: Tokens = Tokens {
    text: (0x00, 0x00, 0x00),
    text2: (0x30, 0x30, 0x30),
    text3: (0x4a, 0x4a, 0x4a),
    line: (0x7a, 0x7a, 0x7a),
    ..LIGHT
};

/// `top` at `alpha` over `base`, like a translucent web colour on its surface.
fn mix(base: Rgb, top: Rgb, alpha: f32) -> Rgb {
    let m = |b: u8, t: u8| (b as f32 + (t as f32 - b as f32) * alpha).round() as u8;
    (m(base.0, top.0), m(base.1, top.1), m(base.2, top.2))
}

/// `c` one step of the grey ramp away from `from` (darker in a light theme,
/// lighter in a dark one) when the 256-colour palette gave both one index.
fn apart(c: Color, from: Color, light: bool) -> Color {
    match (c, from) {
        (Color::Indexed(i), Color::Indexed(j)) if i == j && (232..=255).contains(&i) => {
            Color::Indexed(if light {
                i.max(233) - 1
            } else {
                i.min(254) + 1
            })
        }
        _ => c,
    }
}

fn terminal_uses_light_colors() -> bool {
    // When the emulator reports a background through COLORFGBG, use its
    // light ANSI background. Some terminals give no hint.
    std::env::var("COLORFGBG")
        .ok()
        .and_then(|value| value.rsplit(';').next()?.parse::<u8>().ok())
        .is_some_and(|index| matches!(index, 7 | 15))
}

/// The nearest xterm 256-colour index: the 6x6x6 cube or the grey ramp.
pub fn ansi256((r, g, b): Rgb) -> u8 {
    const LEVELS: [u8; 6] = [0, 95, 135, 175, 215, 255];
    let near = |v: u8| {
        (0..6)
            .min_by_key(|&i| (LEVELS[i] as i32 - v as i32).abs())
            .unwrap()
    };
    let (ri, gi, bi) = (near(r), near(g), near(b));
    let cube = (LEVELS[ri], LEVELS[gi], LEVELS[bi]);
    let avg = (r as u32 + g as u32 + b as u32) / 3;
    let gi_ramp = ((avg.saturating_sub(8)) / 10).min(23) as u8;
    let grey = 8 + 10 * gi_ramp;
    let dist = |(a, b2, c): Rgb| {
        let d = |x: u8, y: u8| (x as i32 - y as i32).pow(2);
        d(a, r) + d(b2, g) + d(c, b)
    };
    if dist((grey, grey, grey)) < dist(cube) {
        232 + gi_ramp
    } else {
        16 + 36 * ri as u8 + 6 * gi as u8 + bi as u8
    }
}

/// The nearest of the 16 ANSI colours, by their xterm values.
pub fn ansi16((r, g, b): Rgb) -> Color {
    const BASE: [(Color, Rgb); 16] = [
        (Color::Black, (0, 0, 0)),
        (Color::Red, (205, 0, 0)),
        (Color::Green, (0, 205, 0)),
        (Color::Yellow, (205, 205, 0)),
        (Color::Blue, (0, 0, 238)),
        (Color::Magenta, (205, 0, 205)),
        (Color::Cyan, (0, 205, 205)),
        (Color::Gray, (229, 229, 229)),
        (Color::DarkGray, (127, 127, 127)),
        (Color::LightRed, (255, 0, 0)),
        (Color::LightGreen, (0, 255, 0)),
        (Color::LightYellow, (255, 255, 0)),
        (Color::LightBlue, (92, 92, 255)),
        (Color::LightMagenta, (255, 0, 255)),
        (Color::LightCyan, (0, 255, 255)),
        (Color::White, (255, 255, 255)),
    ];
    let d = |x: u8, y: u8| (x as i32 - y as i32).pow(2);
    BASE.iter()
        .min_by_key(|(_, (a, b2, c))| d(*a, r) + d(*b2, g) + d(*c, b))
        .map_or(Color::Reset, |(c, _)| *c)
}

/// A colour at `depth`: RGB is quantised for fewer colours and dropped without colour.
pub fn at(c: Color, depth: Depth) -> Color {
    match (depth, c) {
        (Depth::None, _) => Color::Reset,
        (Depth::Ansi256, Color::Rgb(r, g, b)) => Color::Indexed(ansi256((r, g, b))),
        (Depth::Ansi16, Color::Rgb(r, g, b)) => ansi16((r, g, b)),
        _ => c,
    }
}

/// Values older perch versions wrote as defaults: they follow the tokens now.
const OLD_DEFAULTS: &[&str] = &[
    "#7aa2f7", "#3b8eff", "#e0af68", "#9ece6a", "#f7768e", "#565f89", "#3b4261",
];

/// A theme field that is empty, "auto" or an old default means the token.
fn follows_token(field: &str) -> bool {
    let f = field.trim();
    f.is_empty() || f == "auto" || OLD_DEFAULTS.contains(&f)
}

fn pick(field: &str, token: Rgb, depth: Depth) -> Color {
    let f = field.trim();
    let c = if follows_token(f) {
        Color::Rgb(token.0, token.1, token.2)
    } else {
        parse_color(f)
    };
    at(c, depth)
}

/// Resolved theme colours, so rendering doesn't parse strings every frame.
#[derive(Clone, Copy)]
pub struct Palette {
    pub depth: Depth,
    /// Keys, focus and what is selected: the off-white of the primary button.
    pub accent: Color,
    pub attention: Color,
    pub working: Color,
    pub done: Color,
    pub error: Color,
    pub muted: Color,
    pub border: Color,
    pub sidebar_bg: Color,
    pub status_bg: Color,
    pub canvas: Color,
    pub raised: Color,
    /// Dialogs, the palette and other floats over the panes.
    pub float: Color,
    /// Behind a card that waits on you: amber, faint (--need-soft).
    pub need_soft: Color,
    /// Behind a selected row.
    pub highlight: Color,
    pub inset: Color,
    pub text: Color,
    pub text2: Color,
}

impl Palette {
    pub fn from(t: &Theme) -> Palette {
        Self::with_depth(t, Depth::detect())
    }

    pub fn with_depth(t: &Theme, depth: Depth) -> Palette {
        Self::for_appearance(t, depth, None)
    }

    pub fn for_appearance(t: &Theme, depth: Depth, appearance: Option<Appearance>) -> Palette {
        let light = match appearance.map(|a| a.mode) {
            Some(ColorMode::System) => terminal_uses_light_colors(),
            Some(ColorMode::Light) => true,
            Some(ColorMode::Dark) => false,
            None => t.variant == "light",
        };
        let contrast = appearance.is_some_and(|a| a.theme == ColorTheme::HighContrast);
        let k = match (light, contrast) {
            (false, false) => &DARK,
            (true, false) => &LIGHT,
            (false, true) => &DARK_CONTRAST,
            (true, true) => &LIGHT_CONTRAST,
        };
        let tok = |c: Rgb| at(Color::Rgb(c.0, c.1, c.2), depth);
        let mut p = Palette {
            depth,
            accent: pick(&t.accent, k.text, depth),
            attention: pick(&t.attention, k.need, depth),
            working: pick(&t.working, k.work, depth),
            done: pick(&t.done, k.ok, depth),
            error: pick(&t.error, k.bad, depth),
            muted: pick(&t.muted, k.text3, depth),
            border: pick(&t.border, k.line, depth),
            sidebar_bg: pick(&t.sidebar_bg, k.chrome, depth),
            status_bg: pick(&t.status_bg, k.chrome, depth),
            canvas: tok(k.canvas),
            raised: tok(k.raised),
            float: tok(k.float),
            need_soft: tok(mix(k.canvas, k.need, if light { 0.1 } else { 0.12 })),
            highlight: tok(k.selected),
            inset: tok(k.inset),
            text: tok(k.text),
            text2: tok(k.text2),
        };
        // The grey ramp can give a dialog and a selected row one index.
        p.highlight = apart(p.highlight, p.float, light);
        if depth == Depth::Ansi16 {
            p.basic(t)
        } else {
            p
        }
    }

    /// With 16 colours the terminal keeps its own background and text; only
    /// state is coloured, by the colour's name.
    fn basic(self, t: &Theme) -> Palette {
        let own = |field: &str, name: Color| {
            if follows_token(field) {
                name
            } else {
                at(parse_color(field.trim()), Depth::Ansi16)
            }
        };
        Palette {
            accent: own(&t.accent, Color::Reset),
            attention: own(&t.attention, Color::Yellow),
            working: own(&t.working, Color::Blue),
            done: own(&t.done, Color::Green),
            error: own(&t.error, Color::Red),
            muted: own(&t.muted, Color::DarkGray),
            border: own(&t.border, Color::DarkGray),
            sidebar_bg: own(&t.sidebar_bg, Color::Reset),
            status_bg: own(&t.status_bg, Color::Reset),
            canvas: Color::Reset,
            raised: Color::Reset,
            float: Color::Reset,
            need_soft: Color::Reset,
            highlight: Color::Reset,
            inset: Color::Reset,
            text: Color::Reset,
            text2: Color::Reset,
            ..self
        }
    }

    pub fn colored(&self) -> bool {
        self.depth != Depth::None
    }

    /// Whether surfaces can be told apart by tone. With 16 colours or none
    /// the terminal keeps one background, and lines take the place of tones.
    pub fn tones(&self) -> bool {
        matches!(self.depth, Depth::True | Depth::Ansi256)
    }

    /// A selected row: raised and bold, or reverse video where the terminal
    /// has no surface colour.
    pub fn selected(&self) -> Style {
        if matches!(self.depth, Depth::True | Depth::Ansi256) {
            Style::default()
                .fg(self.text)
                .bg(self.highlight)
                .add_modifier(Modifier::BOLD)
        } else {
            Style::default().add_modifier(Modifier::REVERSED)
        }
    }

    /// The red Bypass badge (white on red; reverse + bold without colour).
    pub fn bypass(&self) -> Style {
        if self.colored() {
            Style::default()
                .fg(at(Color::Rgb(0xff, 0xff, 0xff), self.depth))
                .bg(self.error)
                .add_modifier(Modifier::BOLD)
        } else {
            Style::default().add_modifier(Modifier::REVERSED | Modifier::BOLD)
        }
    }

    /// The amber Auto badge.
    pub fn auto(&self) -> Style {
        Style::default()
            .fg(self.attention)
            .add_modifier(Modifier::BOLD)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn depth_follows_no_color_then_colorterm_then_term() {
        use std::ffi::OsStr;
        assert_eq!(
            Depth::from_env(Some(OsStr::new("1")), Some("truecolor"), None),
            Depth::None
        );
        assert_eq!(
            Depth::from_env(Some(OsStr::new("")), Some("24bit"), Some("linux")),
            Depth::True
        );
        assert_eq!(Depth::from_env(None, Some("truecolor"), None), Depth::True);
        assert_eq!(
            Depth::from_env(None, None, Some("xterm-256color")),
            Depth::Ansi256
        );
        assert_eq!(Depth::from_env(None, None, Some("linux")), Depth::Ansi16);
        assert_eq!(Depth::from_env(None, None, Some("xterm")), Depth::Ansi16);
        assert_eq!(Depth::from_env(None, None, None), Depth::Ansi256);
    }

    #[test]
    fn sixteen_colours_keep_the_terminals_surfaces_and_name_the_states() {
        let p = Palette::with_depth(&Theme::default(), Depth::Ansi16);
        assert_eq!(
            (p.canvas, p.sidebar_bg, p.text),
            (Color::Reset, Color::Reset, Color::Reset)
        );
        assert_eq!(
            (p.attention, p.working, p.done, p.error),
            (Color::Yellow, Color::Blue, Color::Green, Color::Red)
        );
        assert!(p.selected().add_modifier.contains(Modifier::REVERSED));
        let custom = Theme {
            attention: "#ff00ff".into(),
            ..Theme::default()
        };
        assert_eq!(
            Palette::with_depth(&custom, Depth::Ansi16).attention,
            Color::LightMagenta
        );
    }

    #[test]
    fn surfaces_keep_their_own_tone_in_both_themes_and_depths() {
        for variant in ["dark", "light"] {
            let t = Theme {
                variant: variant.into(),
                ..Theme::default()
            };
            for depth in [Depth::True, Depth::Ansi256] {
                let p = Palette::with_depth(&t, depth);
                let at = format!("{variant} {depth:?}");
                assert!(p.tones(), "{at}");
                // A dialog on the panes, a selected row in a dialog, the
                // column beside the panes, a card that waits on you.
                assert_ne!(p.float, p.canvas, "{at}");
                assert_ne!(p.highlight, p.float, "{at}");
                assert_ne!(p.highlight, p.raised, "{at}");
                assert_ne!(p.raised, p.canvas, "{at}");
                assert_ne!(p.sidebar_bg, p.canvas, "{at}");
                assert_ne!(p.need_soft, p.canvas, "{at}");
            }
        }
        for depth in [Depth::Ansi16, Depth::None] {
            assert!(!Palette::with_depth(&Theme::default(), depth).tones());
        }
    }

    #[test]
    fn quantises_to_the_cube_or_the_grey_ramp() {
        assert_eq!(ansi256((0, 0, 0)), 16);
        assert_eq!(ansi256((255, 255, 255)), 231);
        assert_eq!(ansi256((255, 0, 0)), 196);
        // The dark canvas lands on a near-black grey.
        assert_eq!(ansi256(DARK.canvas), 232);
        // Amber stays amber.
        assert_eq!(ansi256(DARK.need), 179);
    }

    #[test]
    fn old_defaults_follow_the_tokens_and_custom_colours_stay() {
        let mut t = Theme {
            accent: "#7aa2f7".into(),
            ..Theme::default()
        };
        let p = Palette::with_depth(&t, Depth::True);
        assert_eq!(p.accent, Color::Rgb(0xed, 0xed, 0xed));
        assert_eq!(p.attention, Color::Rgb(0xe0, 0xb0, 0x56));
        t.accent = "#ff0000".into();
        t.variant = "light".into();
        let p = Palette::with_depth(&t, Depth::True);
        assert_eq!(p.accent, Color::Rgb(255, 0, 0));
        assert_eq!(p.done, Color::Rgb(0x1e, 0x7a, 0x44));
        let p = Palette::with_depth(&t, Depth::None);
        assert_eq!(p.accent, Color::Reset);
        assert!(p.selected().add_modifier.contains(Modifier::REVERSED));
    }
}
