//! Speech shares dictation's admission budget and process supervision. Only
//! configuration selects the executable, its arguments and voice.
use super::*;
use crate::config::SpeechConfig;
use std::io::{Seek, SeekFrom};

const MAX_INPUT: u64 = 8192;
pub(super) const MAX_AUDIO: libc::rlim_t = 16 * 1024 * 1024;
const ENGINE_TIME: Duration = Duration::from_secs(60);

pub(super) fn program(cfg: &SpeechConfig) -> Option<PathBuf> {
    let name = match cfg.command.first() {
        Some(name) => name.as_str(),
        None => {
            cfg.voice
                .as_ref()
                .filter(|v| v.is_absolute() && v.is_file())?;
            "piper"
        }
    };
    let path = Path::new(name);
    if path.is_absolute() {
        return executable(path).then(|| path.to_owned());
    }
    if name.is_empty() || name.contains('/') {
        return None;
    }
    on_path(std::env::var_os("PATH"), name)
}

pub(super) fn parse(
    head: files::RequestHead,
    device: String,
    query: &str,
) -> Result<Request, Refusal> {
    if !query.is_empty() {
        return Err(Refusal::new(400, "unknown query parameter"));
    }
    let op = match head.method {
        "GET" => Op::SpeechStatus,
        "POST" => {
            if head.only("transfer-encoding")?.is_some() {
                return Err(Refusal::new(400, "chunked text is unsupported"));
            }
            let length = head
                .content_length()?
                .ok_or_else(|| Refusal::new(411, "Content-Length is missing"))?;
            if length > MAX_INPUT {
                return Err(Refusal::new(413, "speech text is too long"));
            }
            if length == 0 {
                return Err(Refusal::new(400, "speech text is empty"));
            }
            Op::Speak { length }
        }
        _ => return Err(Refusal::new(405, "method not allowed")),
    };
    let expect_continue = head
        .only("expect")?
        .is_some_and(|s| s.eq_ignore_ascii_case("100-continue"));
    Ok(Request {
        op,
        device,
        expect_continue,
    })
}

pub(super) fn synthesize(
    files: &Files,
    mut link: Link,
    admission: Option<Admitted>,
    rest: &[u8],
    length: u64,
    expect: bool,
    alive: &dyn Fn() -> bool,
) -> io::Result<()> {
    let Some(admission) = admission else {
        return answer(link.into_conn(), 500, &json!({"error":"not admitted"}));
    };
    if expect {
        link.send(b"HTTP/1.1 100 Continue\r\n\r\n")?;
    }
    let mut body = vec![0; length as usize];
    let mut n = rest.len().min(body.len());
    body[..n].copy_from_slice(&rest[..n]);
    while n < body.len() {
        n += link.receive(&mut body[n..])?;
    }
    if !std::str::from_utf8(&body).is_ok_and(|s| !s.trim().is_empty() && !s.contains('\0')) {
        return answer(
            link.into_conn(),
            400,
            &json!({"error":"expected plain UTF-8 text"}),
        );
    }
    let engine = files
        .dictation
        .engine
        .as_ref()
        .expect("checked during admission");
    let result = render(
        &mut link,
        &files.dictation.speech,
        &admission.program,
        &engine.scratch,
        &body,
    );
    match result {
        Ok(audio) if alive() => {
            let header = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: audio/wav\r\nContent-Length: {}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n",
                audio.len()
            );
            link.allow(Duration::from_secs(30));
            link.send(header.as_bytes())?;
            link.send(&audio)
        }
        Ok(_) => answer(link.into_conn(), 401, &json!({"error":"device revoked"})),
        Err(r) => answer(link.into_conn(), r.status, &json!({"error":r.message})),
    }
}

fn render(
    link: &mut Link,
    cfg: &SpeechConfig,
    program: &Path,
    root: &Path,
    text: &[u8],
) -> Result<Vec<u8>, Refusal> {
    let failed = || Refusal::new(502, "could not generate audio");
    let dir = scratch(root).map_err(|_| failed())?;
    // Unlinked input avoids putting the words in argv or a named file.
    let mut stdin = tempfile::tempfile_in(dir.path()).map_err(|_| failed())?;
    stdin
        .write_all(text)
        .and_then(|_| stdin.seek(SeekFrom::Start(0)))
        .map_err(|_| failed())?;
    let audio = dir.path().join("speech.wav");
    let args = if cfg.command.is_empty() {
        vec![
            "--model".into(),
            cfg.voice.as_ref().ok_or_else(failed)?.as_os_str().into(),
            "--output_file".into(),
            audio.as_os_str().into(),
        ]
    } else {
        cfg.command
            .iter()
            .skip(1)
            .map(|arg| OsString::from(arg.replace("{audio}", &audio.to_string_lossy())))
            .collect()
    };
    link.allow(ENGINE_TIME + TAIL * 2);
    run_engine(link, program, &args, dir.path(), ENGINE_TIME, Some(stdin))?;
    let mut bytes = Vec::new();
    fs::File::open(audio)
        .and_then(|f| f.take(MAX_AUDIO + 1).read_to_end(&mut bytes))
        .map_err(|_| failed())?;
    if bytes.len() < 44
        || bytes.len() as u64 > MAX_AUDIO
        || &bytes[..4] != b"RIFF"
        || &bytes[8..12] != b"WAVE"
    {
        return Err(failed());
    }
    dir.close().map_err(|_| failed())?;
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg(command: &[&str], voice: Option<&Path>) -> SpeechConfig {
        SpeechConfig {
            voice: voice.map(Path::to_owned),
            command: command.iter().map(|s| s.to_string()).collect(),
        }
    }

    #[test]
    fn only_the_config_names_the_engine() {
        let dir = tempfile::tempdir().unwrap();
        let voice = dir.path().join("voice.onnx");
        fs::write(&voice, b"model").unwrap();
        // Nothing configured, or a voice that is missing or relative: off.
        assert_eq!(program(&cfg(&[], None)), None);
        assert_eq!(
            program(&cfg(&[], Some(&dir.path().join("gone.onnx")))),
            None
        );
        assert_eq!(program(&cfg(&[], Some(Path::new("voice.onnx")))), None);
        // A relative path, an empty name or a missing program is refused.
        assert_eq!(program(&cfg(&["bin/say"], None)), None);
        assert_eq!(program(&cfg(&["../sh"], None)), None);
        assert_eq!(program(&cfg(&[""], None)), None);
        assert_eq!(program(&cfg(&["/nonexistent/piper"], None)), None);
        assert_eq!(program(&cfg(&["perch-no-such-speech-engine"], None)), None);
        // A file that is not executable is not an engine.
        assert_eq!(program(&cfg(&[voice.to_str().unwrap()], None)), None);
        assert_eq!(
            program(&cfg(&["/bin/sh", "-c", "true"], None)),
            Some(PathBuf::from("/bin/sh"))
        );
        // The default engine is piper with the configured voice, from PATH.
        let piper = dir.path().join("piper");
        fs::write(&piper, b"#!/bin/sh\n").unwrap();
        fs::set_permissions(&piper, fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(
            on_path(Some(dir.path().as_os_str().to_owned()), "piper"),
            Some(piper)
        );
    }
}
