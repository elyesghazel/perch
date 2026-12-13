// An agent asks the person for secret values (#184): a card in the thread and
// on Overview with a masked input per field. The label and reason are the
// agent's words, shown as plain text. The values go out in one request and
// the inputs are emptied before it is sent, so nothing typed stays in the
// page. The daemon writes them to private files; the agent gets the paths.
import { type FormEvent, useState } from "react";

import { visible } from "./visible";
import { Icon } from "./icons";
import type { PaneId, ReplyResult, Request, SecretRequestMeta } from "./protocol";
import { answerRequest, blankValues, isCodeField, secretOutcome, timeLeft } from "./secret-view.ts";
import { Button, Field, SecretInput, StatusTag, ErrorText } from "./ui";

type Send = (req: Request) => Promise<ReplyResult>;

export function SecretCard({
  request, thread, live, send, open, inThread = false,
}: {
  request: SecretRequestMeta;
  /** The asking thread's title. */
  thread: string;
  live: boolean;
  send: Send;
  /** Open the asking thread; left out in the thread itself. */
  open?: (pane: PaneId) => void;
  /** Shown in the thread (a block) rather than on Overview. */
  inThread?: boolean;
}) {
  const [values, setValues] = useState<Record<string, string>>(() => blankValues(request));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pane = request.pane;

  async function submit(e: FormEvent) {
    e.preventDefault();
    const built = answerRequest(request, values);
    if ("error" in built) {
      setError(built.error);
      return;
    }
    // Out of the page before it goes: a failure means typing it again.
    setValues(blankValues(request));
    setBusy(true);
    setError("");
    const failed = secretOutcome(await send(built.req));
    setBusy(false);
    if (failed) setError(failed);
  }
  async function decline() {
    setValues(blankValues(request));
    setBusy(true);
    setError("");
    const failed = secretOutcome(await send({ op: "secret_decline", id: request.id }));
    setBusy(false);
    if (failed) setError(failed);
  }
  const body = (
    <>
      <div className="ask-head">
        <span className="ask-who">
          <span className="title">{visible(thread)}</span>
          <span className="where">{timeLeft(request, Date.now())}</span>
        </span>
        <StatusTag tone="need" icon={<Icon name="needCircle" />}>Asks for a secret</StatusTag>
      </div>
      <p className="question secret-reason">{visible(request.reason)}</p>
      <form className="secret-form" autoComplete="off" onSubmit={(e) => void submit(e)}>
        {request.fields.map((field) => (
          <Field key={field.name} label={visible(field.label)}>
            <SecretInput
              value={values[field.name] ?? ""}
              code={isCodeField(field)}
              disabled={!live || busy}
              onChange={(e) => {
                const value = e.currentTarget.value;
                setValues((v) => ({ ...v, [field.name]: value }));
              }}
            />
          </Field>
        ))}
        <p className="muted secret-note">
          Goes to a private file only this thread is told about, deleted after 10 minutes. It is never part of the chat, its history or a notification.
        </p>
        <div className="actions">
          <Button type="submit" variant="primary" disabled={!live || busy}>
            Submit
          </Button>
          <Button variant="deny" disabled={!live || busy} onClick={() => void decline()}>
            Deny
          </Button>
          {open && pane !== undefined && (
            <Button variant="quiet" onClick={() => open(pane)}>
              Open thread
            </Button>
          )}
        </div>
      </form>
      {error && <ErrorText role="alert">{visible(error)}</ErrorText>}
    </>
  );
  return inThread ? (
    <div className="ask needs secret-card in-thread" data-secret={request.id}>{body}</div>
  ) : (
    <li className="ask needs secret-card" data-secret={request.id} data-pane={request.pane}>{body}</li>
  );
}
