//! Pets: profiles drawn as small birds, or with a picture of their own.
//!
//! A profile may name its bird (`bird = "owl"`). Without one, perch picks it
//! from words in the role, name or handle ("Reviewer" is an owl), else from a
//! stable hash of the handle, so a pet keeps its look on every device. Its own
//! picture is a square PNG, WebP or JPEG next to the profile file, checked by
//! its bytes, never by a name.

/// Every bird a pet can be, in the order clients offer them.
pub(crate) const BIRDS: [&str; 9] = [
    "owl",
    "woodpecker",
    "magpie",
    "parrot",
    "crow",
    "hummingbird",
    "sparrow",
    "robin",
    "pigeon",
];

/// Word starts that pick a bird by role: the first that matches wins.
const BIRD_WORDS: &[(&str, &[&str])] = &[
    ("owl", &["review"]),
    ("woodpecker", &["test", "qa"]),
    ("magpie", &["secur", "audit", "secret"]),
    ("parrot", &["doc", "writ", "readme", "changelog"]),
    ("crow", &["research", "search", "explor", "investig"]),
    (
        "hummingbird",
        &["quick", "fast", "small", "chore", "triage"],
    ),
];

/// The most bytes of a pet's own picture.
pub(crate) const MAX_PICTURE_BYTES: usize = 1 << 20;
/// Picture sides perch accepts, in pixels.
const PICTURE_SIDES: std::ops::RangeInclusive<u32> = 16..=4096;
/// The file extensions a picture is stored with, one per type.
pub(crate) const PICTURE_EXTS: [&str; 3] = ["png", "webp", "jpg"];

/// A known bird by name.
pub(crate) fn known_bird(name: &str) -> Option<&'static str> {
    BIRDS.iter().copied().find(|bird| *bird == name)
}

/// The bird that draws a profile: its own when it names a known one, else
/// one picked by its role, name or handle, else by a hash of the handle.
pub(crate) fn bird_for(
    handle: &str,
    name: &str,
    role: Option<&str>,
    bird: Option<&str>,
) -> &'static str {
    if let Some(bird) = bird.and_then(known_bird) {
        return bird;
    }
    for text in [role, Some(name), Some(handle)].into_iter().flatten() {
        let lower = text.to_lowercase();
        for word in lower.split(|c: char| !c.is_alphanumeric()) {
            for (bird, starts) in BIRD_WORDS {
                if starts.iter().any(|start| word.starts_with(start)) {
                    return bird;
                }
            }
        }
    }
    // FNV-1a: the same on every platform and in the web client.
    let hash = handle.bytes().fold(0x811c_9dc5_u32, |hash, byte| {
        (hash ^ u32::from(byte)).wrapping_mul(0x0100_0193)
    });
    BIRDS[hash as usize % BIRDS.len()]
}

/// A picture as its bytes show it: the extension it is stored with, its
/// MIME type and its sides.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Picture {
    pub ext: &'static str,
    pub mime: &'static str,
    pub width: u32,
    pub height: u32,
}

/// What `bytes` are, read from the bytes alone: a PNG, WebP or JPEG of
/// sensible, square size, or an error that says why not.
pub(crate) fn sniff_picture(bytes: &[u8]) -> Result<Picture, String> {
    if bytes.len() > MAX_PICTURE_BYTES {
        return Err("a pet's picture is at most 1 MiB".into());
    }
    let (ext, mime, size) = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        ("png", "image/png", png_size(bytes))
    } else if bytes.len() > 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        ("webp", "image/webp", webp_size(bytes))
    } else if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        ("jpg", "image/jpeg", jpeg_size(bytes))
    } else {
        return Err("a pet's picture is a PNG, WebP or JPEG image".into());
    };
    let (width, height) = size.ok_or("the picture's header could not be read")?;
    if !PICTURE_SIDES.contains(&width) || !PICTURE_SIDES.contains(&height) {
        return Err("a pet's picture is 16 to 4096 pixels a side".into());
    }
    if width != height {
        return Err("a pet's picture is square: crop it first".into());
    }
    Ok(Picture {
        ext,
        mime,
        width,
        height,
    })
}

fn be16(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from(u16::from_be_bytes(
        bytes.get(at..at + 2)?.try_into().ok()?,
    )))
}

fn le16(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from(u16::from_le_bytes(
        bytes.get(at..at + 2)?.try_into().ok()?,
    )))
}

fn le24(bytes: &[u8], at: usize) -> Option<u32> {
    let b = bytes.get(at..at + 3)?;
    Some(u32::from(b[0]) | u32::from(b[1]) << 8 | u32::from(b[2]) << 16)
}

fn png_size(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.get(12..16)? != b"IHDR" {
        return None;
    }
    let side = |at: usize| Some(u32::from_be_bytes(bytes.get(at..at + 4)?.try_into().ok()?));
    Some((side(16)?, side(20)?))
}

fn webp_size(bytes: &[u8]) -> Option<(u32, u32)> {
    match bytes.get(12..16)? {
        b"VP8 " => {
            // A key frame: its start code, then 14-bit sides.
            if bytes.get(23..26)? != [0x9d, 0x01, 0x2a] {
                return None;
            }
            Some((le16(bytes, 26)? & 0x3fff, le16(bytes, 28)? & 0x3fff))
        }
        b"VP8L" => {
            if *bytes.get(20)? != 0x2f {
                return None;
            }
            let bits = u32::from_le_bytes(bytes.get(21..25)?.try_into().ok()?);
            Some(((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1))
        }
        b"VP8X" => Some((le24(bytes, 24)? + 1, le24(bytes, 27)? + 1)),
        _ => None,
    }
}

fn jpeg_size(bytes: &[u8]) -> Option<(u32, u32)> {
    let mut at = 2;
    loop {
        if *bytes.get(at)? != 0xff {
            return None;
        }
        let marker = *bytes.get(at + 1)?;
        match marker {
            0xff => at += 1,
            // Markers without a length.
            0x01 | 0xd0..=0xd7 => at += 2,
            // Start of scan or end of image before any frame header.
            0xd9 | 0xda => return None,
            0xc0..=0xcf if !matches!(marker, 0xc4 | 0xc8 | 0xcc) => {
                return Some((be16(bytes, at + 7)?, be16(bytes, at + 5)?));
            }
            _ => at += 2 + be16(bytes, at + 2)? as usize,
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// A PNG header of the given sides, no pixels: enough for the sniffing.
    pub(crate) fn png(width: u32, height: u32) -> Vec<u8> {
        let mut bytes = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR".to_vec();
        bytes.extend(width.to_be_bytes());
        bytes.extend(height.to_be_bytes());
        bytes.extend([8, 6, 0, 0, 0]);
        bytes
    }

    fn jpeg(width: u16, height: u16) -> Vec<u8> {
        let mut bytes = vec![0xff, 0xd8, 0xff, 0xe0, 0, 4, b'J', b'F'];
        bytes.extend([0xff, 0xc0, 0, 11, 8]);
        bytes.extend(height.to_be_bytes());
        bytes.extend(width.to_be_bytes());
        bytes.extend([1, 1, 0x11, 0]);
        bytes
    }

    fn webp(chunk: &[u8; 4], body: &[u8]) -> Vec<u8> {
        let mut bytes = b"RIFF\0\0\0\0WEBP".to_vec();
        bytes.extend(chunk);
        bytes.extend([0, 0, 0, 0]);
        bytes.extend(body);
        bytes
    }

    #[test]
    fn a_profile_names_its_bird_or_gets_one_by_role_name_or_handle() {
        assert_eq!(bird_for("x", "X", Some("Reviewer"), Some("robin")), "robin");
        // A bird perch does not know is left to the fallback.
        assert_eq!(bird_for("x", "X", Some("Reviewer"), Some("dragon")), "owl");
        assert_eq!(bird_for("x", "X", Some("Code reviewer"), None), "owl");
        assert_eq!(bird_for("x", "Tester", None, None), "woodpecker");
        assert_eq!(bird_for("security", "Fuse", None, None), "magpie");
        assert_eq!(bird_for("x", "X", Some("Docs writer"), None), "parrot");
        assert_eq!(bird_for("x", "X", Some("Research"), None), "crow");
        assert_eq!(bird_for("x", "X", Some("Quick jobs"), None), "hummingbird");
        // The role comes before the name.
        assert_eq!(bird_for("x", "Tester", Some("Reviewer"), None), "owl");
        // No word fits: a hash of the handle, the same every time.
        let picked = bird_for("ada", "Ada", None, None);
        assert_eq!(
            picked,
            bird_for("ada", "Someone else", Some("Helper"), None)
        );
        assert!(BIRDS.contains(&picked));
        // The same vectors as the web client's test.
        assert_eq!(bird_for("ada", "Ada", None, None), "woodpecker");
        assert_eq!(bird_for("kip", "Kip", None, None), "robin");
        assert_eq!(bird_for("fern", "Fern", None, None), "sparrow");
        assert_eq!(bird_for("pip", "Pip", None, None), "pigeon");
    }

    #[test]
    fn a_picture_is_known_by_its_bytes() {
        let png = sniff_picture(&png(256, 256)).unwrap();
        assert_eq!((png.ext, png.mime, png.width), ("png", "image/png", 256));
        let jpg = sniff_picture(&jpeg(64, 64)).unwrap();
        assert_eq!((jpg.ext, jpg.height), ("jpg", 64));
        let lossy = webp(b"VP8 ", &[0, 0, 0, 0x9d, 0x01, 0x2a, 128, 0, 128, 0]);
        assert_eq!(sniff_picture(&lossy).unwrap().ext, "webp");
        let lossless = (127u32) | (127u32 << 14);
        let mut body = vec![0x2f];
        body.extend(lossless.to_le_bytes());
        assert_eq!(sniff_picture(&webp(b"VP8L", &body)).unwrap().width, 128);
        let extended = webp(b"VP8X", &[0, 0, 0, 0, 99, 0, 0, 99, 0, 0]);
        assert_eq!(sniff_picture(&extended).unwrap().height, 100);
    }

    #[test]
    fn anything_else_is_refused() {
        for (bytes, why) in [
            (b"GIF89a....".to_vec(), "PNG, WebP or JPEG"),
            (b"<svg xmlns=".to_vec(), "PNG, WebP or JPEG"),
            (b"\x89PNG\r\n\x1a\nxxxx".to_vec(), "header"),
            (png(300, 200), "square"),
            (png(8, 8), "16 to 4096"),
            (png(5000, 5000), "16 to 4096"),
            (vec![0xff, 0xd8, 0xff, 0xda, 0, 2], "header"),
            (vec![0xff, 0xd8, 0xff], "header"),
        ] {
            let error = sniff_picture(&bytes).unwrap_err();
            assert!(error.contains(why), "{error}");
        }
        let mut big = png(64, 64);
        big.resize(MAX_PICTURE_BYTES + 1, 0);
        assert!(sniff_picture(&big).unwrap_err().contains("1 MiB"));
    }
}
