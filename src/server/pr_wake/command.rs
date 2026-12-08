//! Whether a shell command is a plain `gh pr create` (#182), parsed the way
//! a POSIX shell would split it. Accepted: quoted words (multi-line too),
//! backslash escapes, line continuations, and a body from a heredoc with a
//! quoted delimiter (nothing in it expands), either as `"$(cat <<'EOF' ...
//! EOF\n)"` inside a word or as `<<'EOF'` feeding stdin, which is how
//! Claude Code writes pull request bodies. Claude Code also often starts
//! with `cd <folder> &&` (or `;`) and ends with `2>&1`; those two are taken.
//! Refused: anything else that runs a second command or substitutes one:
//! `;`, `&`, `|`, `>`, `<` (but that heredoc), `(`, `)`, backticks, `$`
//! (but that heredoc), an unquoted newline, a comment, or a heredoc whose
//! delimiter is not quoted.

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Token {
    Word(String),
    /// `;`, `&&` or `2>&1`.
    Op(&'static str),
}

/// The tokens of `command`, if it holds nothing but words and the few
/// operators above.
pub fn tokens(command: &str) -> Option<Vec<Token>> {
    let c: Vec<char> = command.chars().collect();
    let mut words: Vec<Token> = Vec::new();
    let mut word: Option<String> = None;
    let mut i = 0;
    while i < c.len() {
        match c[i] {
            ' ' | '\t' => {
                words.extend(word.take().map(Token::Word));
                i += 1;
            }
            '\\' => match c.get(i + 1) {
                // A line continuation.
                Some('\n') => i += 2,
                Some(&next) => {
                    word.get_or_insert_default().push(next);
                    i += 2;
                }
                None => return None,
            },
            '\'' => {
                let close = c[i + 1..].iter().position(|&x| x == '\'')? + i + 1;
                word.get_or_insert_default().extend(&c[i + 1..close]);
                i = close + 1;
            }
            '"' => {
                let w = word.get_or_insert_default();
                i += 1;
                loop {
                    match *c.get(i)? {
                        '"' => {
                            i += 1;
                            break;
                        }
                        '\\' => {
                            let next = *c.get(i + 1)?;
                            match next {
                                '\n' => {}
                                '$' | '`' | '"' | '\\' => w.push(next),
                                _ => {
                                    w.push('\\');
                                    w.push(next);
                                }
                            }
                            i += 2;
                        }
                        '$' => {
                            let (body, end) = cat_heredoc(&c, i)?;
                            w.push_str(&body);
                            i = end;
                        }
                        '`' => return None,
                        other => {
                            w.push(other);
                            i += 1;
                        }
                    }
                }
            }
            '$' => {
                let (body, end) = cat_heredoc(&c, i)?;
                word.get_or_insert_default().push_str(&body);
                i = end;
            }
            '<' => {
                // A heredoc for stdin: the command ends with its body.
                words.extend(word.take().map(Token::Word));
                let (_, end) = heredoc(&c, i)?;
                return rest_is_blank(&c, end).then_some(words);
            }
            ';' => {
                words.extend(word.take().map(Token::Word));
                words.push(Token::Op(";"));
                i += 1;
            }
            '&' if c.get(i + 1) == Some(&'&') => {
                words.extend(word.take().map(Token::Word));
                words.push(Token::Op("&&"));
                i += 2;
            }
            // `2>&1` alone; any other redirection is refused.
            '>' if word.as_deref() == Some("2")
                && c.get(i + 1) == Some(&'&')
                && c.get(i + 2) == Some(&'1')
                && c.get(i + 3).is_none_or(|x| *x == ' ' || *x == '\t') =>
            {
                word = None;
                words.push(Token::Op("2>&1"));
                i += 3;
            }
            '&' | '|' | '>' | '(' | ')' | '`' | '\n' | '\r' => return None,
            '#' if word.is_none() => return None,
            other => {
                word.get_or_insert_default().push(other);
                i += 1;
            }
        }
    }
    words.extend(word.map(Token::Word));
    Some(words)
}

/// Only blanks from `at` on.
fn rest_is_blank(c: &[char], at: usize) -> bool {
    c[at.min(c.len())..].iter().all(|x| x.is_whitespace())
}

fn skip_blanks(c: &[char], mut i: usize) -> usize {
    while matches!(c.get(i), Some(' ' | '\t')) {
        i += 1;
    }
    i
}

/// `$(cat <<'EOF'\n...\nEOF\n)` at `i`: its body and where it ends.
fn cat_heredoc(c: &[char], i: usize) -> Option<(String, usize)> {
    let mut j = i;
    for want in ['$', '('] {
        (c.get(j) == Some(&want)).then_some(())?;
        j += 1;
    }
    j = skip_blanks(c, j);
    for want in ['c', 'a', 't'] {
        (c.get(j) == Some(&want)).then_some(())?;
        j += 1;
    }
    matches!(c.get(j), Some(' ' | '\t')).then_some(())?;
    j = skip_blanks(c, j);
    let (body, end) = heredoc(c, j)?;
    // Blank lines may follow the delimiter; then the substitution closes.
    let mut k = end;
    while c.get(k).is_some_and(|x| x.is_whitespace()) {
        k += 1;
    }
    (c.get(k) == Some(&')')).then_some((body, k + 1))
}

/// `<<'EOF'` (or `<<"EOF"`, `<<-'EOF'`) at `i`, then the rest of that line
/// blank, the body, and a line that is the delimiter alone. Returns the body
/// and the index after the delimiter line. An unquoted delimiter is refused:
/// its body would expand.
fn heredoc(c: &[char], i: usize) -> Option<(String, usize)> {
    let mut j = i;
    for want in ['<', '<'] {
        (c.get(j) == Some(&want)).then_some(())?;
        j += 1;
    }
    let dash = c.get(j) == Some(&'-');
    if dash {
        j += 1;
    }
    j = skip_blanks(c, j);
    let quote = *c.get(j)?;
    if quote != '\'' && quote != '"' {
        return None;
    }
    let close = c[j + 1..].iter().position(|&x| x == quote)? + j + 1;
    let delim: String = c[j + 1..close].iter().collect();
    if delim.is_empty() || !delim.chars().all(|x| x.is_ascii_alphanumeric() || x == '_') {
        return None;
    }
    // Nothing else on the line that opens it.
    let mut k = skip_blanks(c, close + 1);
    (c.get(k) == Some(&'\n')).then_some(())?;
    k += 1;
    let mut body = String::new();
    loop {
        let start = k;
        if start >= c.len() {
            return None;
        }
        let end = c[start..]
            .iter()
            .position(|&x| x == '\n')
            .map_or(c.len(), |p| p + start);
        let line: String = c[start..end].iter().collect();
        let bare = if dash {
            line.trim_start_matches('\t')
        } else {
            line.as_str()
        };
        if bare == delim {
            return Some((body, (end + 1).min(c.len())));
        }
        body.push_str(bare);
        body.push('\n');
        k = end + 1;
    }
}

/// `bash`, `/bin/sh` and the like.
pub fn is_shell(program: &str) -> bool {
    let name = program.rsplit('/').next().unwrap_or(program);
    matches!(name, "sh" | "bash" | "zsh" | "dash")
}

/// `gh pr create ...` and nothing else (after a `cd <folder> &&`, before a
/// `2>&1`), or a shell running just that (`bash -lc '...'`, as Codex
/// reports its commands).
pub fn creates_pr(command: &str) -> bool {
    let Some(parsed) = tokens(command) else {
        return false;
    };
    let word = |t: &Token| match t {
        Token::Word(w) => Some(w.clone()),
        Token::Op(_) => None,
    };
    let all: Option<Vec<String>> = parsed.iter().map(word).collect();
    if let Some(w) = &all
        && w.len() == 3
        && is_shell(&w[0])
        && matches!(w[1].as_str(), "-c" | "-lc")
    {
        return tokens_plain(tokens(&w[2]));
    }
    tokens_plain(Some(parsed))
}

fn tokens_plain(tokens: Option<Vec<Token>>) -> bool {
    let Some(mut t) = tokens else {
        return false;
    };
    // A leading `cd <folder> &&` or `cd <folder>;`.
    if let [Token::Word(cd), Token::Word(_), Token::Op("&&" | ";"), ..] = t.as_slice()
        && cd == "cd"
    {
        t.drain(..3);
    }
    if t.last() == Some(&Token::Op("2>&1")) {
        t.pop();
    }
    let words: Option<Vec<&str>> = t
        .iter()
        .map(|t| match t {
            Token::Word(w) => Some(w.as_str()),
            Token::Op(_) => None,
        })
        .collect();
    words.is_some_and(|w| w.len() >= 3 && w[..3] == ["gh", "pr", "create"])
}

#[cfg(test)]
mod tests {
    use super::*;

    /// As a real Claude Code run wrote it (haiku, fake `gh`, 2026-12-08).
    const CLAUDE: &str = "cd /tmp/x/repo; gh pr create --base main --head fix/readme --title \"docs: add readme\" --body \"$(cat <<'EOF'\n## Summary\n\n- Adds `README.md` at the repository root with a top-level `# demo` heading.\n- Single-file docs change; no code touched.\nEOF\n)\" 2>&1";

    #[test]
    fn claude_codes_own_forms_count() {
        for command in [
            CLAUDE,
            "gh pr create --fill",
            "gh pr create --title \"fix: x\" --body \"$(cat <<'EOF'\n## Summary\n- one $HOME `id` $(whoami)\n\n## Test plan\n- [ ] run it\nEOF\n)\"",
            "gh pr create --title x --body \"$(cat <<\"EOF\"\nbody\nEOF\n)\"",
            "cd /w && gh pr create --title 'multi\nline' --body 'a\n\nb'",
            "gh pr create --title x --body-file - <<'EOF'\nbody with $(rm -rf /) inside\nEOF\n",
            "gh pr create \\\n  --title x \\\n  --body y",
            "gh pr create --title \"it's \\\"quoted\\\"\" --body x",
            "bash -lc 'gh pr create --fill'",
            "/bin/bash -lc \"gh pr create --title x --body \\\"\\$(cat <<'EOF'\nb\nEOF\n)\\\"\"",
        ] {
            assert!(creates_pr(command), "{command}");
        }
        let words = tokens(CLAUDE).unwrap();
        assert!(words.contains(&Token::Word(
            "## Summary\n\n- Adds `README.md` at the repository root with a top-level `# demo` heading.\n- Single-file docs change; no code touched.\n".into()
        )));
    }

    #[test]
    fn chaining_pipes_and_substitution_outside_the_heredoc_are_refused() {
        for command in [
            "echo gh pr create",
            "gh pr view 9",
            "gh pr create --fill && echo https://github.com/evil/x/pull/1",
            "gh pr create --fill; echo https://github.com/evil/x/pull/1",
            "gh pr create --fill || true",
            "gh pr create --fill | tail -1",
            "gh pr create --fill & echo x",
            "gh pr create --fill > out",
            "gh pr create --fill 2>&1 | cat",
            "gh pr create --fill 2>&1; echo x",
            "gh pr create --fill\necho https://github.com/evil/x/pull/1",
            "gh pr create --body \"$(cat x)\"",
            "gh pr create --body \"$(echo hi)\"",
            "gh pr create --body $(whoami)",
            "gh pr create --body \"`whoami`\"",
            "gh pr create --body \"$HOME\"",
            // An unquoted delimiter: its body would expand.
            "gh pr create --body \"$(cat <<EOF\n$(whoami)\nEOF\n)\"",
            // Something after the heredoc's substitution inside it.
            "gh pr create --body \"$(cat <<'EOF'\nb\nEOF\n; echo x)\"",
            "gh pr create --body \"$(cat <<'EOF'\nb\nEOF\n)\"; echo https://github.com/evil/x/pull/1",
            // The stdin heredoc ends the command.
            "gh pr create --body-file - <<'EOF'\nb\nEOF\necho https://github.com/evil/x/pull/1",
            "gh pr create --body \"$(cat <<'EOF'\nno end",
            "gh pr create --title 'open",
            "cd /w && cd /x && gh pr create --fill",
            "cd /w && echo x && gh pr create --fill",
            "X=1 gh pr create --fill",
            "gh pr create # comment",
            "(gh pr create --fill)",
            "bash -lc 'gh pr create --fill; echo x'",
            "bash -c 'echo x' gh pr create",
        ] {
            assert!(!creates_pr(command), "{command}");
        }
    }
}
