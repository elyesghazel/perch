// Pull requests that wake their thread (#182): one row per link above the
// composer, with what waits and what a person can do about it.
import { useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./icons";
import { modeLabel } from "./modes";
import { prNeedsAllow, prStatus } from "./pr-links";
import type { AgentMeta, PrAction, PrLinkMeta } from "./protocol";
import { Button, Dialog } from "./ui";

export type PrWatch = (pr: string, action: PrAction, confirm: boolean) => Promise<string | null>;

export function PrBar({ agent, live, act }: { agent: AgentMeta; live: boolean; act: PrWatch }) {
  const links = agent.pull_requests ?? [];
  const [error, setError] = useState<string | null>(null);
  const [allowing, setAllowing] = useState<PrLinkMeta | null>(null);
  if (!links.length) return null;
  const mode = agent.permission_mode;
  const run = async (link: PrLinkMeta, action: PrAction, confirm = false) => {
    setError(await act(`${link.repo}#${link.number}`, action, confirm));
  };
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
            {link.held && <span className="pr-held faint">{link.held}</span>}
            {!link.held && allow && (
              <span className="pr-held faint">events wait while this thread runs in {modeLabel(agent.provider, mode)}</span>
            )}
            <span className="spacer" />
            {link.waiting > 0 && (
              <Button disabled={!live} onClick={() => void run(link, "deliver")}>
                Send now
              </Button>
            )}
            {allow && (
              <Button variant="quiet" disabled={!live} onClick={() => setAllowing(link)}>
                Wake in {modeLabel(agent.provider, mode)}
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
      {error && <p className="error">{error}</p>}
      {allowing &&
        createPortal(
          <Dialog label={`Wake this thread in ${modeLabel(agent.provider, mode)}`} size="small" onClose={() => setAllowing(null)}>
            <div className="dlg-warn" onKeyDown={(e) => e.key === "Escape" && setAllowing(null)}>
              <span className="dlg-warn-ic">
                <Icon name="alert" />
              </span>
              <h2>
                Let {allowing.repo}#{allowing.number} wake this thread in {modeLabel(agent.provider, mode)}?
              </h2>
              <p>
                <strong>
                  Reviews and comments are text other people wrote on GitHub. It goes into the thread's next turn and can
                  steer an agent that {mode === "bypassPermissions" ? "never asks" : "doesn't ask for most tools"}.
                </strong>
              </p>
              <ul>
                <li>Only people with access to the repository; never the thread's own comments</li>
                <li>Only in {modeLabel(agent.provider, mode)}: another mode waits for you again</li>
                <li>The thread's mode stays as it is</li>
              </ul>
              <div className="dialog-actions">
                <Button autoFocus onClick={() => setAllowing(null)}>
                  Cancel
                </Button>
                <span className="spacer" />
                <Button
                  variant="danger"
                  onClick={() => {
                    const link = allowing;
                    setAllowing(null);
                    void run(link, "allow_elevated", true);
                  }}
                >
                  Wake in {modeLabel(agent.provider, mode)}
                </Button>
              </div>
            </div>
          </Dialog>,
          document.body,
        )}
    </div>
  );
}
