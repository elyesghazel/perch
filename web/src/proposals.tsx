// An agent's proposal as a card on Overview: a schedule for its own thread
// (#183), a new thread, or settling or archiving a thread (#186). Nothing
// happens until Accept (or Save after Edit, for a schedule): the card shows
// the exact prompt, time, folder or target as plain text.
import { useState } from "react";

import { visible } from "./agent";
import type { PaneId, ProposalMeta, ReplyResult, Request, ScheduleSpec } from "./protocol";
import {
  editedSpec, isScheduleProposal, proposalCode, proposalHeading, proposalNote, proposalOutcome, proposalSpec,
} from "./proposal-view.ts";
import { ScheduleForm } from "./schedules";
import { folderName } from "./automation-row";
import { Icon } from "./icons";
import { Button, NeedCard, RingAvatar } from "./ui";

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
  const openPane = pane ?? target;
  return (
    <NeedCard className="proposal-card" data-proposal={proposal.id} data-pane={proposal.pane}
      title={visible(thread)} where={proposal.folder ? <span title={visible(proposal.folder)}>{visible(folderName(proposal.folder))}</span> : undefined}
      lead={<RingAvatar state="needs"><Icon name={schedule ? "clock" : "chat"} /></RingAvatar>}
      kind={proposalHeading(proposal)}
      code={visible(proposalCode(proposal))}
      label={proposal.reason ? "Why" : undefined} note={proposal.reason ? visible(proposal.reason) : proposalNote(proposal)}
      onOpen={openPane !== undefined ? () => open(openPane) : () => setEditing(schedule)}
      openLabel={pane !== undefined ? "Open" : target !== undefined ? "Open target" : "Edit"}
      error={error ? visible(error) : undefined}
      side={<>
        {target !== undefined && pane !== undefined && target !== pane && (
          <Button variant="quiet" size="small" onClick={() => open(target)}>Open target</Button>
        )}
        {schedule && openPane !== undefined && (
          <Button variant="quiet" size="small" disabled={!live || busy} onClick={() => setEditing(true)}>Edit</Button>
        )}
      </>}
      actions={<>
        <Button size="small" disabled={!live || busy} onClick={() => void decide({ op: "proposal_reject", id: proposal.id })}>
          Deny
        </Button>
        <Button size="small" variant="primary" disabled={!live || busy} title={proposal.reason ? proposalNote(proposal) : undefined}
          onClick={() => void decide({ op: "proposal_accept", id: proposal.id })}>
          {schedule ? "Add" : "Accept"}
        </Button>
      </>}>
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
    </NeedCard>
  );
}
