// Pull requests that wake their thread (#182): one row per link above the
// composer, with what waits and what a person can do about it.
import { useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./icons";
import { modeLabel } from "./modes";
import { prNeedsAllow, prPendingParts, prShownKeys, prStatus, prUnattended } from "./pr-links";
import type { AgentMeta, PrAction, PrLinkMeta } from "./protocol";
import { Button, Dialog, ErrorText } from "./ui";
import { visible } from "./visible";

export type PrWatch = (
  pr: string,
  action: PrAction,
  confirm: boolean,
  mode?: string,
  events?: string[],
) => Promise<string | null>;

/** Which confirm is open: let events wake the thread, or send what waits. */
type Asking = { link: PrLinkMeta; action: "allow_elevated" | "deliver" };

export function PrBar({ agent, live, act }: { agent: AgentMeta; live: boolean; act: PrWatch }) {
  const links = agent.pull_requests ?? [];
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  if (!links.length) return null;
  const mode = agent.permission_mode;
  const label = modeLabel(agent.provider, mode);
  const unattended = prUnattended(agent.provider, mode);
  // Confirms carry the mode the person saw: changed meanwhile, the daemon refuses.
  // "Send now" names what was shown: what arrives after the click waits.
  const run = async (link: PrLinkMeta, action: PrAction, confirm = false) => {
    const events = action === "deliver" ? prShownKeys(link) : undefined;
    setError(await act(`${link.repo}#${link.number}`, action, confirm, confirm ? mode : undefined, events));
  };
  const steer = mode === "bypassPermissions" ? "never asks" : "doesn't ask for most tools";
  return (
    <div className="pr-bar">
      {links.map((link) => {
        const name = `${link.repo}#${link.number}`;
        const allow = link.watching && prNeedsAllow(link, agent.provider, mode);
        return (
          <div key={name} className="pr-row">
            <a className="pr-name mono" href={link.url} target="_blank" rel="noopener noreferrer">
              {name}
            </a>
            <span className={link.held || allow ? "pr-state warn" : "pr-state"}>{prStatus(link)}</span>
            {link.held && <span className="pr-held faint">{visible(link.held)}</span>}
            {!link.held && allow && <span className="pr-held faint">events wait while this thread runs in {label}</span>}
            <span className="spacer" />
            {link.waiting > 0 && (
              <Button
                disabled={!live}
                onClick={() => (unattended ? setAsking({ link, action: "deliver" }) : void run(link, "deliver"))}
              >
                Send now
              </Button>
            )}
            {allow && (
              <Button variant="quiet" disabled={!live} onClick={() => setAsking({ link, action: "allow_elevated" })}>
                Wake in {label}
              </Button>
            )}
            {!link.ended &&
              (link.watching ? (
                <Button variant="quiet" disabled={!live} onClick={() => void run(link, "stop")}>
                  Stop
                </Button>
              ) : (
                <Button variant="quiet" disabled={!live} onClick={() => void run(link, "resume")}>
                  Watch again
                </Button>
              ))}
            <Button variant="quiet" disabled={!live} aria-label={`Unlink ${name}`} onClick={() => void run(link, "unlink")}>
              <Icon name="x" />
            </Button>
          </div>
        );
      })}
      {error && <ErrorText>{error}</ErrorText>}
      {asking &&
        createPortal(
          <Dialog
            label={asking.action === "deliver" ? `Send what waits in ${label}` : `Wake this thread in ${label}`}
            size="small"
            onClose={() => setAsking(null)}
          >
            <div className="dlg-warn" onKeyDown={(e) => e.key === "Escape" && setAsking(null)}>
              <span className="dlg-warn-ic">
                <Icon name="alert" />
              </span>
              {asking.action === "deliver" ? (
                <>
                  <h2>
                    Send this from {asking.link.repo}#{asking.link.number} to a thread in {label}?
                  </h2>
                  <p>
                    <strong>
                      It was written on GitHub and goes into the thread's next turn, where it can steer an agent that{" "}
                      {steer}. Read it first.
                    </strong>
                  </p>
                  <ul className="pr-waiting">
                    {(asking.link.pending ?? []).map((event) => {
                      const { head, body } = prPendingParts(event);
                      return (
                        <li key={event.key} className={event.left_out ? "faint" : undefined}>
                          <span className={event.own ? "pr-state warn" : undefined}>{visible(head)}</span>
                          {event.left_out && <span> (doesn't fit this message, keeps waiting)</span>}
                          {body && <pre className="pr-waiting-body">{visible(body)}</pre>}
                        </li>
                      );
                    })}
                    {asking.link.waiting > (asking.link.pending?.length ?? 0) && (
                      <li className="faint">
                        {asking.link.waiting - (asking.link.pending?.length ?? 0)} older events, left out
                      </li>
                    )}
                  </ul>
                  <p className="muted">Only this once, and only while the thread is still in {label}.</p>
                </>
              ) : (
                <>
                  <h2>
                    Let {asking.link.repo}#{asking.link.number} wake this thread in {label}?
                  </h2>
                  <p>
                    <strong>
                      Reviews and comments are text other people wrote on GitHub. It goes into the thread's next turn
                      and can steer an agent that {steer}.
                    </strong>
                  </p>
                  <ul>
                    <li>Only people who can push to the repository, never bots</li>
                    <li>Comments by perch's own GitHub account still wait for you</li>
                    <li>Only in {label}: another mode waits for you again</li>
                    <li>The thread's mode stays as it is</li>
                  </ul>
                </>
              )}
              <div className="dialog-actions">
                <Button autoFocus onClick={() => setAsking(null)}>
                  Cancel
                </Button>
                <span className="spacer" />
                <Button
                  variant="danger"
                  onClick={() => {
                    const { link, action } = asking;
                    setAsking(null);
                    void run(link, action, true);
                  }}
                >
                  {asking.action === "deliver" ? `Send in ${label}` : `Wake in ${label}`}
                </Button>
              </div>
            </div>
          </Dialog>,
          document.body,
        )}
    </div>
  );
}
