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

// The app themes (web/src/themes.ts), from the same blocks of tokens.css; a
// test below holds them to it. `line` is the scheme's own border colour, which
// the web draws as a translucent tint instead.
const CATPPUCCIN_DARK: Tokens = Tokens {
    canvas: (0x1e, 0x1e, 0x2e),
    chrome: (0x18, 0x18, 0x25),
    raised: (0x18, 0x18, 0x25),
    selected: (0x31, 0x32, 0x44),
    float: (0x31, 0x32, 0x44),
    inset: (0x11, 0x11, 0x1b),
    line: (0x45, 0x47, 0x5a),
    text: (0xcd, 0xd6, 0xf4),
    text2: (0xba, 0xc2, 0xde),
    text3: (0xa6, 0xad, 0xc8),
    need: (0xf9, 0xe2, 0xaf),
    work: (0x89, 0xb4, 0xfa),
    ok: (0xa6, 0xe3, 0xa1),
    bad: (0xf3, 0x8b, 0xa8),
};
const CATPPUCCIN_LIGHT: Tokens = Tokens {
    canvas: (0xef, 0xf1, 0xf5),
    chrome: (0xe6, 0xe9, 0xef),
    raised: (0xe6, 0xe9, 0xef),
    selected: (0xdc, 0xe0, 0xe8),
    float: (0xef, 0xf1, 0xf5),
    inset: (0xdc, 0xe0, 0xe8),
    line: (0xbc, 0xc0, 0xcc),
    text: (0x4c, 0x4f, 0x69),
    text2: (0x5c, 0x5f, 0x77),
    text3: (0x5c, 0x5f, 0x77),
    need: (0xfe, 0x64, 0x0b),
    work: (0x1e, 0x66, 0xf5),
    ok: (0x40, 0xa0, 0x2b),
    bad: (0xd2, 0x0f, 0x39),
};
const TOKYO_NIGHT_DARK: Tokens = Tokens {
    canvas: (0x1a, 0x1b, 0x26),
    chrome: (0x16, 0x16, 0x1e),
    raised: (0x1f, 0x23, 0x35),
    selected: (0x29, 0x2e, 0x42),
    float: (0x24, 0x28, 0x3b),
    inset: (0x16, 0x16, 0x1e),
    line: (0x3b, 0x42, 0x61),
    text: (0xc0, 0xca, 0xf5),
    text2: (0xa9, 0xb1, 0xd6),
    text3: (0xa9, 0xb1, 0xd6),
    need: (0xe0, 0xaf, 0x68),
    work: (0x7d, 0xcf, 0xff),
    ok: (0x9e, 0xce, 0x6a),
    bad: (0xf7, 0x76, 0x8e),
};
const TOKYO_NIGHT_LIGHT: Tokens = Tokens {
    canvas: (0xe1, 0xe2, 0xe7),
    chrome: (0xd0, 0xd5, 0xe3),
    raised: (0xd0, 0xd5, 0xe3),
    selected: (0xc4, 0xc8, 0xda),
    float: (0xe1, 0xe2, 0xe7),
    inset: (0xd0, 0xd5, 0xe3),
    line: (0xa8, 0xae, 0xcb),
    text: (0x37, 0x60, 0xbf),
    text2: (0x37, 0x60, 0xbf),
    text3: (0x37, 0x60, 0xbf),
    need: (0xb1, 0x5c, 0x00),
    work: (0x00, 0x71, 0x97),
    ok: (0x58, 0x75, 0x39),
    bad: (0xc6, 0x43, 0x43),
};
const ROSE_PINE_DARK: Tokens = Tokens {
    canvas: (0x19, 0x17, 0x24),
    chrome: (0x1f, 0x1d, 0x2e),
    raised: (0x1f, 0x1d, 0x2e),
    selected: (0x26, 0x23, 0x3a),
    float: (0x1f, 0x1d, 0x2e),
    inset: (0x19, 0x17, 0x24),
    line: (0x52, 0x4f, 0x67),
    text: (0xe0, 0xde, 0xf4),
    text2: (0x90, 0x8c, 0xaa),
    text3: (0x90, 0x8c, 0xaa),
    need: (0xf6, 0xc1, 0x77),
    work: (0x9c, 0xcf, 0xd8),
    ok: (0x9c, 0xcf, 0xd8),
    bad: (0xeb, 0x6f, 0x92),
};
const ROSE_PINE_LIGHT: Tokens = Tokens {
    canvas: (0xfa, 0xf4, 0xed),
    chrome: (0xff, 0xfa, 0xf3),
    raised: (0xff, 0xfa, 0xf3),
    selected: (0xf2, 0xe9, 0xe1),
    float: (0xff, 0xfa, 0xf3),
    inset: (0xfa, 0xf4, 0xed),
    line: (0xce, 0xca, 0xcd),
    text: (0x57, 0x52, 0x79),
    text2: (0x57, 0x52, 0x79),
    text3: (0x57, 0x52, 0x79),
    need: (0xb4, 0x63, 0x7a),
    work: (0x28, 0x69, 0x83),
    ok: (0x28, 0x69, 0x83),
    bad: (0xb4, 0x63, 0x7a),
};
const GRUVBOX_DARK: Tokens = Tokens {
    canvas: (0x28, 0x28, 0x28),
    chrome: (0x1d, 0x20, 0x21),
    raised: (0x32, 0x30, 0x2f),
    selected: (0x3c, 0x38, 0x36),
    float: (0x3c, 0x38, 0x36),
    inset: (0x1d, 0x20, 0x21),
    line: (0x50, 0x49, 0x45),
    text: (0xeb, 0xdb, 0xb2),
    text2: (0xd5, 0xc4, 0xa1),
    text3: (0xbd, 0xae, 0x93),
    need: (0xfe, 0x80, 0x19),
    work: (0x83, 0xa5, 0x98),
    ok: (0xb8, 0xbb, 0x26),
    bad: (0xfb, 0x49, 0x34),
};
const GRUVBOX_LIGHT: Tokens = Tokens {
    canvas: (0xfb, 0xf1, 0xc7),
    chrome: (0xf2, 0xe5, 0xbc),
    raised: (0xf2, 0xe5, 0xbc),
    selected: (0xeb, 0xdb, 0xb2),
    float: (0xf9, 0xf5, 0xd7),
    inset: (0xf9, 0xf5, 0xd7),
    line: (0xd5, 0xc4, 0xa1),
    text: (0x3c, 0x38, 0x36),
    text2: (0x50, 0x49, 0x45),
    text3: (0x66, 0x5c, 0x54),
    need: (0xaf, 0x3a, 0x03),
    work: (0x07, 0x66, 0x78),
    ok: (0x79, 0x74, 0x0e),
    bad: (0x9d, 0x00, 0x06),
};
const SOLARIZED_DARK: Tokens = Tokens {
    canvas: (0x00, 0x2b, 0x36),
    chrome: (0x07, 0x36, 0x42),
    raised: (0x07, 0x36, 0x42),
    selected: (0x07, 0x36, 0x42),
    float: (0x07, 0x36, 0x42),
    inset: (0x00, 0x2b, 0x36),
    line: (0x58, 0x6e, 0x75),
    text: (0xee, 0xe8, 0xd5),
    text2: (0x93, 0xa1, 0xa1),
    text3: (0x93, 0xa1, 0xa1),
    need: (0xb5, 0x89, 0x00),
    work: (0x26, 0x8b, 0xd2),
    ok: (0x85, 0x99, 0x00),
    bad: (0xdc, 0x32, 0x2f),
};
const SOLARIZED_LIGHT: Tokens = Tokens {
    canvas: (0xfd, 0xf6, 0xe3),
    chrome: (0xee, 0xe8, 0xd5),
    raised: (0xee, 0xe8, 0xd5),
    selected: (0xee, 0xe8, 0xd5),
    float: (0xfd, 0xf6, 0xe3),
    inset: (0xfd, 0xf6, 0xe3),
    line: (0x93, 0xa1, 0xa1),
    text: (0x07, 0x36, 0x42),
    text2: (0x07, 0x36, 0x42),
    text3: (0x07, 0x36, 0x42),
    need: (0xcb, 0x4b, 0x16),
    work: (0x26, 0x8b, 0xd2),
    ok: (0x85, 0x99, 0x00),
    bad: (0xdc, 0x32, 0x2f),
};
const NORD_DARK: Tokens = Tokens {
    canvas: (0x2e, 0x34, 0x40),
    chrome: (0x3b, 0x42, 0x52),
    raised: (0x3b, 0x42, 0x52),
    selected: (0x43, 0x4c, 0x5e),
    float: (0x3b, 0x42, 0x52),
    inset: (0x2e, 0x34, 0x40),
    line: (0x4c, 0x56, 0x6a),
    text: (0xec, 0xef, 0xf4),
    text2: (0xe5, 0xe9, 0xf0),
    text3: (0xd8, 0xde, 0xe9),
    need: (0xeb, 0xcb, 0x8b),
    work: (0x81, 0xa1, 0xc1),
    ok: (0xa3, 0xbe, 0x8c),
    bad: (0xbf, 0x61, 0x6a),
};
const DRACULA_DARK: Tokens = Tokens {
    canvas: (0x28, 0x2a, 0x36),
    chrome: (0x21, 0x22, 0x2c),
    raised: (0x34, 0x37, 0x46),
    selected: (0x42, 0x44, 0x50),
    float: (0x34, 0x37, 0x46),
    inset: (0x19, 0x1a, 0x21),
    line: (0x44, 0x47, 0x5a),
    text: (0xf8, 0xf8, 0xf2),
    text2: (0xf8, 0xf8, 0xf2),
    text3: (0xf8, 0xf8, 0xf2),
    need: (0xff, 0xb8, 0x6c),
    work: (0x8b, 0xe9, 0xfd),
    ok: (0x50, 0xfa, 0x7b),
    bad: (0xff, 0x55, 0x55),
};
const DRACULA_LIGHT: Tokens = Tokens {
    canvas: (0xff, 0xfb, 0xeb),
    chrome: (0xef, 0xed, 0xdc),
    raised: (0xef, 0xed, 0xdc),
    selected: (0xec, 0xe9, 0xdf),
    float: (0xff, 0xfb, 0xeb),
    inset: (0xef, 0xed, 0xdc),
    line: (0xcf, 0xcf, 0xde),
    text: (0x1f, 0x1f, 0x1f),
    text2: (0x6c, 0x66, 0x4b),
    text3: (0x6c, 0x66, 0x4b),
    need: (0xa3, 0x4d, 0x14),
    work: (0x03, 0x6a, 0x96),
    ok: (0x14, 0x71, 0x0a),
    bad: (0xcb, 0x3a, 0x2a),
};
const ONE_DARK: Tokens = Tokens {
    canvas: (0x28, 0x2c, 0x34),
    chrome: (0x21, 0x25, 0x2b),
    raised: (0x21, 0x25, 0x2b),
    selected: (0x2c, 0x31, 0x3a),
    float: (0x2c, 0x31, 0x3a),
    inset: (0x21, 0x25, 0x2b),
    line: (0x3e, 0x44, 0x51),
    text: (0xab, 0xb2, 0xbf),
    text2: (0xab, 0xb2, 0xbf),
    text3: (0xab, 0xb2, 0xbf),
    need: (0xe5, 0xc0, 0x7b),
    work: (0x56, 0xb6, 0xc2),
    ok: (0x98, 0xc3, 0x79),
    bad: (0xe0, 0x6c, 0x75),
};
const ONE_LIGHT: Tokens = Tokens {
    canvas: (0xfa, 0xfa, 0xfa),
    chrome: (0xea, 0xea, 0xeb),
    raised: (0xea, 0xea, 0xeb),
    selected: (0xe5, 0xe5, 0xe6),
    float: (0xff, 0xff, 0xff),
    inset: (0xea, 0xea, 0xeb),
    line: (0xa0, 0xa1, 0xa7),
    text: (0x38, 0x3a, 0x42),
    text2: (0x38, 0x3a, 0x42),
    text3: (0x38, 0x3a, 0x42),
    need: (0x98, 0x68, 0x01),
    work: (0x01, 0x84, 0xbc),
    ok: (0x50, 0xa1, 0x4f),
    bad: (0xca, 0x12, 0x43),
};

const CARBON_DARK: Tokens = Tokens {
    canvas: (0x05, 0x05, 0x05),
    chrome: (0x05, 0x05, 0x05),
    raised: (0x16, 0x16, 0x16),
    selected: (0x1f, 0x1f, 0x1f),
    float: (0x14, 0x14, 0x14),
    inset: (0x0a, 0x0a, 0x0a),
    line: (0x22, 0x22, 0x22),
    text: (0xed, 0xed, 0xed),
    text2: (0xbd, 0xbd, 0xbd),
    text3: (0x99, 0x99, 0x99),
    need: (0xd9, 0xad, 0x5b),
    work: (0x78, 0xa9, 0xe6),
    ok: (0x69, 0xb8, 0x87),
    bad: (0xf0, 0x71, 0x6a),
};

const CARBON_LIGHT: Tokens = Tokens {
    canvas: (0xfc, 0xfc, 0xfc),
    chrome: (0xfc, 0xfc, 0xfc),
    raised: (0xf1, 0xf1, 0xf1),
    selected: (0xe9, 0xe9, 0xe9),
    float: (0xff, 0xff, 0xff),
    inset: (0xf6, 0xf6, 0xf6),
    line: (0xe6, 0xe6, 0xe6),
    text: (0x17, 0x17, 0x17),
    text2: (0x45, 0x45, 0x45),
    text3: (0x5c, 0x5c, 0x5c),
    need: (0x8a, 0x56, 0x00),
    work: (0x2f, 0x62, 0xb8),
    ok: (0x1e, 0x7a, 0x44),
    bad: (0xc4, 0x28, 0x1f),
};

/// The tokens for an app theme, dark or light. High contrast keeps perch's
/// surfaces; a dark-only theme ignores `light`.
pub fn tokens(theme: ColorTheme, light: bool) -> &'static Tokens {
    let light = light && !theme.dark_only();
    match (theme, light) {
        (ColorTheme::Perch, false) => &DARK,
        (ColorTheme::Perch, true) => &LIGHT,
        (ColorTheme::HighContrast, false) => &DARK_CONTRAST,
        (ColorTheme::HighContrast, true) => &LIGHT_CONTRAST,
        (ColorTheme::Catppuccin, false) => &CATPPUCCIN_DARK,
        (ColorTheme::Catppuccin, true) => &CATPPUCCIN_LIGHT,
        (ColorTheme::TokyoNight, false) => &TOKYO_NIGHT_DARK,
        (ColorTheme::TokyoNight, true) => &TOKYO_NIGHT_LIGHT,
        (ColorTheme::RosePine, false) => &ROSE_PINE_DARK,
        (ColorTheme::RosePine, true) => &ROSE_PINE_LIGHT,
        (ColorTheme::Gruvbox, false) => &GRUVBOX_DARK,
        (ColorTheme::Gruvbox, true) => &GRUVBOX_LIGHT,
        (ColorTheme::Solarized, false) => &SOLARIZED_DARK,
        (ColorTheme::Solarized, true) => &SOLARIZED_LIGHT,
        (ColorTheme::Nord, _) => &NORD_DARK,
        (ColorTheme::Dracula, false) => &DRACULA_DARK,
        (ColorTheme::Dracula, true) => &DRACULA_LIGHT,
        (ColorTheme::One, false) => &ONE_DARK,
        (ColorTheme::One, true) => &ONE_LIGHT,
        (ColorTheme::Carbon, false) => &CARBON_DARK,
        (ColorTheme::Carbon, true) => &CARBON_LIGHT,
    }
}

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
        let theme = appearance.map(|a| a.theme).unwrap_or_default();
        let light = match appearance.map(|a| a.mode) {
            Some(ColorMode::System) => terminal_uses_light_colors(),
            Some(ColorMode::Light) => true,
            Some(ColorMode::Dark) => false,
            None => t.variant == "light",
        } && !theme.dark_only();
        let k = tokens(theme, light);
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

    /// The CSS block for `selector` in web/src/ui/tokens.css, as name -> #rrggbb.
    fn css_block(selector: &str) -> std::collections::HashMap<String, String> {
        let css = include_str!("../web/src/ui/tokens.css");
        let at = css
            .find(&format!("{selector} {{"))
            .unwrap_or_else(|| panic!("no {selector} in tokens.css"));
        let body = &css[at..at + css[at..].find('}').unwrap()];
        body.lines()
            .filter_map(|line| {
                let (name, value) = line.trim().strip_prefix("--")?.split_once(':')?;
                Some((
                    name.to_string(),
                    value.trim().trim_end_matches(';').to_string(),
                ))
            })
            .collect()
    }

    #[test]
    fn app_theme_tokens_match_the_web_tokens() {
        let hex = |(r, g, b): Rgb| format!("#{r:02x}{g:02x}{b:02x}");
        for theme in ColorTheme::ALL {
            if matches!(theme, ColorTheme::Perch | ColorTheme::HighContrast) {
                continue;
            }
            for light in [false, true] {
                if light && theme.dark_only() {
                    continue;
                }
                let scheme = if light { "light" } else { "dark" };
                let css = css_block(&format!(
                    "[data-theme=\"{}\"][data-color-scheme=\"{scheme}\"]",
                    theme.name()
                ));
                let k = tokens(theme, light);
                let at = format!("{} {scheme}", theme.name());
                for (name, value) in [
                    ("canvas", k.canvas),
                    ("chrome", k.chrome),
                    ("raised", k.raised),
                    ("raised-2", k.selected),
                    ("float", k.float),
                    ("inset", k.inset),
                    ("text", k.text),
                    ("text-2", k.text2),
                    ("text-3", k.text3),
                    ("need", k.need),
                    ("work", k.work),
                    ("ok", k.ok),
                    ("bad", k.bad),
                ] {
                    assert_eq!(css.get(name), Some(&hex(value)), "{at} --{name}");
                }
            }
        }
    }

    #[test]
    fn app_themes_colour_the_tui_and_dark_only_ones_stay_dark() {
        let palette = |theme, mode| {
            Palette::for_appearance(
                &Theme::default(),
                Depth::True,
                Some(Appearance {
                    mode,
                    theme,
                    ..Appearance::default()
                }),
            )
        };
        let p = palette(ColorTheme::Catppuccin, ColorMode::Dark);
        assert_eq!(p.canvas, Color::Rgb(0x1e, 0x1e, 0x2e));
        assert_eq!(p.text, Color::Rgb(0xcd, 0xd6, 0xf4));
        let p = palette(ColorTheme::Catppuccin, ColorMode::Light);
        assert_eq!(p.canvas, Color::Rgb(0xef, 0xf1, 0xf5));
        let p = palette(ColorTheme::Nord, ColorMode::Light);
        assert_eq!(p.canvas, Color::Rgb(0x2e, 0x34, 0x40));
        for theme in ColorTheme::ALL {
            for mode in [ColorMode::Dark, ColorMode::Light] {
                let p = palette(theme, mode);
                let at = format!("{theme:?} {mode:?}");
                assert_ne!(p.text, p.canvas, "{at}");
                assert_ne!(p.sidebar_bg, p.text, "{at}");
                assert_ne!(p.attention, p.canvas, "{at}");
            }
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
