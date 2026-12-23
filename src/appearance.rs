use serde::{Deserialize, Serialize};

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ColorMode {
    #[default]
    System,
    Light,
    Dark,
}

/// The app theme: perch's own two and well-known colour schemes (the web
/// lists them in web/src/themes.ts). A name this build does not know, from a
/// newer client or file, reads as Perch instead of failing the whole value.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ColorTheme {
    #[default]
    Perch,
    HighContrast,
    Catppuccin,
    TokyoNight,
    RosePine,
    Gruvbox,
    Solarized,
    Nord,
    Dracula,
    One,
    Carbon,
}

impl ColorTheme {
    pub const ALL: [ColorTheme; 11] = [
        Self::Perch,
        Self::HighContrast,
        Self::Catppuccin,
        Self::TokyoNight,
        Self::RosePine,
        Self::Gruvbox,
        Self::Solarized,
        Self::Nord,
        Self::Dracula,
        Self::One,
        Self::Carbon,
    ];

    pub fn name(self) -> &'static str {
        match self {
            Self::Perch => "perch",
            Self::HighContrast => "high_contrast",
            Self::Catppuccin => "catppuccin",
            Self::TokyoNight => "tokyo_night",
            Self::RosePine => "rose_pine",
            Self::Gruvbox => "gruvbox",
            Self::Solarized => "solarized",
            Self::Nord => "nord",
            Self::Dracula => "dracula",
            Self::One => "one",
            Self::Carbon => "carbon",
        }
    }

    /// Nord has no light variant: it stays dark in light mode.
    pub fn dark_only(self) -> bool {
        self == Self::Nord
    }
}

impl<'de> Deserialize<'de> for ColorTheme {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let name = std::borrow::Cow::<str>::deserialize(deserializer)?;
        Ok(Self::ALL
            .into_iter()
            .find(|theme| theme.name() == name)
            .unwrap_or_default())
    }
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn theme_names_round_trip_and_unknown_ones_read_as_perch() {
        for theme in ColorTheme::ALL {
            let json = serde_json::to_string(&theme).unwrap();
            assert_eq!(json, format!("\"{}\"", theme.name()));
            assert_eq!(serde_json::from_str::<ColorTheme>(&json).unwrap(), theme);
        }
        assert_eq!(
            serde_json::from_str::<ColorTheme>(r#""tokyo_night""#).unwrap(),
            ColorTheme::TokyoNight
        );
        for unknown in [r#""solarized_osaka""#, r#""""#, r#""Perch""#] {
            assert_eq!(
                serde_json::from_str::<ColorTheme>(unknown).unwrap(),
                ColorTheme::Perch
            );
        }
        assert!(serde_json::from_str::<ColorTheme>("7").is_err());
        let saved: Appearance = serde_json::from_str(
            r#"{"mode":"light","theme":"a_newer_theme","chat_size":16,"terminal_size":null}"#,
        )
        .unwrap();
        assert_eq!(
            saved,
            Appearance {
                mode: ColorMode::Light,
                theme: ColorTheme::Perch,
                chat_size: Some(16),
                terminal_size: None,
            }
        );
        let edit: AppearanceEdit =
            serde_json::from_str(r#"{"field":"theme","value":"rose_pine"}"#).unwrap();
        assert_eq!(
            edit.apply(Appearance::default()).unwrap().theme,
            ColorTheme::RosePine
        );
    }

    #[test]
    fn only_nord_is_dark_only() {
        let dark_only: Vec<_> = ColorTheme::ALL
            .into_iter()
            .filter(|t| t.dark_only())
            .collect();
        assert_eq!(dark_only, [ColorTheme::Nord]);
    }
}
