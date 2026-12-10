// The repository field of a GitHub watcher (#74): suggestions while typing
// and a check after, both asked of the daemon, so no token reaches here.
import { useEffect, useRef, useState } from "react";

import { Icon } from "./icons";
import type { ReplyResult, Request } from "./protocol";
import { type RepoCheck, type Suggestions, checkLine, checkOf, shownSuggestions, suggestQuery, suggestionsOf, validRepo } from "./repo-lookup";
import { Chip, Field, Input, StatusTag, Suggestions as SuggestionRow } from "./ui";

/** How long typing rests before the daemon is asked. */
const REST = 400;

type Ask = (req: Request) => Promise<ReplyResult>;

function body(reply: ReplyResult): unknown {
  if ("Err" in reply) return null;
  const ok = reply.Ok as { ok?: boolean } | null;
  return ok?.ok ? ok : null;
}

export function RepoField({ value, onChange, request }: { value: string; onChange(repo: string): void; request?: Ask }) {
  const [suggested, setSuggested] = useState<Suggestions | null>(null);
  const [check, setCheck] = useState<{ repo: string; result: RepoCheck | null } | null>(null);
  const seq = useRef(0);
  const text = value.trim();
  // The caller's function may change on every render; asking follows typing only.
  const asking = useRef(request);
  asking.current = request;
  const can = request !== undefined;

  // Suggestions: once when the field opens, then as typing rests.
  useEffect(() => {
    const query = suggestQuery(text);
    if (!can || query === null) return;
    const mine = ++seq.current;
    const timer = setTimeout(() => {
      void asking.current?.({ op: "repo_suggest", query }).then((reply) => {
        if (reply && mine === seq.current) setSuggested(suggestionsOf(body(reply)));
      });
    }, REST);
    return () => clearTimeout(timer);
  }, [can, text]);

  // The check, for a full name that has rested.
  useEffect(() => {
    if (!can || !validRepo(text)) return;
    let live = true;
    const timer = setTimeout(() => {
      void asking.current?.({ op: "repo_check", repo: text }).then((reply) => {
        if (live && reply) setCheck({ repo: text, result: checkOf(body(reply)) });
      });
    }, REST);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [can, text]);

  const shown = shownSuggestions(suggested?.repos ?? [], value);
  const line = check?.repo === text && check.result ? checkLine(check.result) : null;
  return (
    <Field label="Repository">
      <Input required placeholder="owner/repo" value={value} autoComplete="off" spellCheck={false}
        onChange={(event) => onChange(event.target.value)} />
      {shown.length > 0 && (
        <SuggestionRow label="Suggested repositories">
          {shown.map((s) => (
            <Chip key={s.repo} size="small" onClick={() => onChange(s.repo)}
              title={s.source === "remote" ? "A remote of an open folder" : "From the server's GitHub account"}>
              {s.repo}
            </Chip>
          ))}
        </SuggestionRow>
      )}
      {line && (
        <StatusTag tone={line.tone} icon={<Icon name={line.tone === "done" ? "check" : line.tone === "bad" ? "x" : "pauseCircle"} />}>
          {line.text}
        </StatusTag>
      )}
    </Field>
  );
}
