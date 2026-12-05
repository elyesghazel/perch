use serde::{Deserialize, Serialize};

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ColorMode {
    #[default]
    System,
    Light,
    Dark,
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ColorTheme {
    #[default]
    Perch,
    HighContrast,
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Appearance {
    pub mode: ColorMode,
    pub theme: ColorTheme,
    /// None uses the client's responsive default.
    pub chat_size: Option<u8>,
    pub terminal_size: Option<u8>,
}

impl Appearance {
    pub fn validate(self) -> Result<Self, &'static str> {
        if [self.chat_size, self.terminal_size]
            .into_iter()
            .flatten()
            .all(|size| (10..=28).contains(&size))
        {
            Ok(self)
        } else {
            Err("Font sizes must be whole numbers from 10 to 28.")
        }
    }
}

/// Single-control changes leave all other preferences at the daemon's current
/// value. Import replaces the complete set in one operation.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(tag = "field", content = "value", rename_all = "snake_case")]
pub enum AppearanceEdit {
    Mode(ColorMode),
    Theme(ColorTheme),
    ChatSize(Option<u8>),
    TerminalSize(Option<u8>),
    Import(Appearance),
}

impl AppearanceEdit {
    pub fn apply(self, mut current: Appearance) -> Result<Appearance, &'static str> {
        match self {
            Self::Mode(mode) => current.mode = mode,
            Self::Theme(theme) => current.theme = theme,
            Self::ChatSize(size) => current.chat_size = size,
            Self::TerminalSize(size) => current.terminal_size = size,
            Self::Import(appearance) => current = appearance,
        }
        current.validate()
    }
}
