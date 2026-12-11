// An agent's proposal as an inbox card: a schedule for its own thread
// (#183), a new thread, or settling or archiving a thread (#186). Nothing
// happens until Accept (or Save after Edit, for a schedule): the card shows
// the exact prompt, time, folder or target as plain text.
import { useState } from "react";

import { visible } from "./agent";
import type { PaneId, ProposalMeta, ReplyResult, Request, ScheduleSpec } from "./protocol";
import {
  editedSpec, isScheduleProposal, proposalHeading, proposalNote, proposalOutcome, proposalQuestion, proposalSpec,
} from "./proposal-view.ts";
import { ScheduleForm } from "./schedules";
import { Button } from "./ui";

type Send = (req: Request) => Promise<ReplyResult>;

export function ProposalCard({
  proposal, thread, preset, live, request, open,
}: {
  proposal: ProposalMeta;
  /** The proposing thread's title. */
  thread: string;
  /** Any agent preset: the form needs one, the daemon uses its own choice. */
  preset: string;
  live: boolean;
  request: Send;
  open(pane: PaneId): void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(false);
  const pane = proposal.pane;
  const target = proposal.target_pane;
  const schedule = isScheduleProposal(proposal);

  async function send(req: Request): Promise<string | null> {
    setBusy(true);
    setError("");
    const failed = proposalOutcome(await request(req));
    setBusy(false);
    return failed;
  }
  async function decide(req: Request) {
    const failed = await send(req);
    if (failed) setError(failed);
  }
  return (
    <li className="ask needs proposal-card" data-proposal={proposal.id}>
      <div className="ask-head">
        <span className="title">{visible(thread)}</span>
        <span className="where muted">{proposalHeading(proposal)}</span>
      </div>
      <p className="question">{visible(proposalQuestion(proposal))}</p>
      {proposal.reason && <p className="muted proposal-reason">{visible(proposal.reason)}</p>}
      {proposal.folder && <p className="muted proposal-folder">In {visible(proposal.folder)}</p>}
      {proposal.prompt && <pre className="watcher-text proposal-prompt">{visible(proposal.prompt)}</pre>}
      <p className="muted proposal-note">{proposalNote(proposal)}</p>
      <div className="actions">
        <Button variant="primary" disabled={!live || busy} onClick={() => void decide({ op: "proposal_accept", id: proposal.id })}>
          Accept
        </Button>
        {schedule && (
          <Button disabled={!live || busy} onClick={() => setEditing(true)}>
            Edit
          </Button>
        )}
        <Button variant="deny" disabled={!live || busy} onClick={() => void decide({ op: "proposal_reject", id: proposal.id })}>
          Reject
        </Button>
        {pane !== undefined && (
          <Button variant="quiet" onClick={() => open(pane)}>
            Open thread
          </Button>
        )}
        {target !== undefined && target !== pane && (
          <Button variant="quiet" onClick={() => open(target)}>
            Open target
          </Button>
        )}
      </div>
      {error && <p className="error" role="alert">{visible(error)}</p>}
      {schedule && editing && (
        <ScheduleForm
          lock={{ thread: visible(thread), title: "Edit proposed schedule", submit: "Accept schedule" }}
          initial={proposalSpec(proposal, preset)}
          presets={[preset]}
          modes={{}}
          threads={[]}
          live={live}
          onSave={async (spec: ScheduleSpec) => {
            const failed = await send({ op: "proposal_accept", id: proposal.id, schedule: editedSpec(proposal, spec) });
            if (!failed) setEditing(false);
            return failed;
          }}
          onCancel={() => setEditing(false)}
        />
      )}
    </li>
  );
}
