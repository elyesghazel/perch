// Folding panes (#238): the rail the folded panes collect in, the collapse
// button in a pane's header and the Helpers chip in a parent's header.

import { Icon, type IconName, ProviderMark } from "./icons";
import { providerHint } from "./provider-hint";
import { type Activity, activity } from "./model";
import { panePreview } from "./preview";
import type { PaneMeta } from "./protocol";
import { useThreadTitle } from "./thread-titles";
import { IconButton, MenuButton, MenuCheck, MenuItem, MenuLabel, MenuSeparator, PaneRail, PaneStrip, StatusTag, type StatusTone } from "./ui";
import type { PaneFold } from "./use-pane-fold";
import { MOOD_LABEL, petMood } from "./pets";
import { railLabel } from "./helper-panes";
import { Avatar } from "./rooms";

interface Look {
  tone?: StatusTone;
  icon: IconName;
  word: string;
  spin?: boolean;
}

/** How a pane's state reads on its strip and in the chip's menu. */
export function helperLook(meta: PaneMeta, state: Activity = activity(meta)): Look {
  // A pet reads the way its header chip does: asleep, working, needs you,
  // busy. Only a failed exit and a pause keep the thread words.
  const failed = state === "exited" && meta.exited !== null && meta.exited !== 0;
  if (meta.agent?.profile && !failed && state !== "parked") {
    const mood = petMood(meta.agent);
    const word = MOOD_LABEL[mood].replace(/^./, (c) => c.toUpperCase());
    if (mood === "need") return { tone: "need", icon: "needCircle", word };
    if (mood === "work" || mood === "hot") return { tone: "work", icon: "arc", word, spin: true };
    return { icon: "moon", word };
  }
  switch (state) {
    case "needs":
      return { tone: "need", icon: "needCircle", word: "Needs you" };
    case "working":
      return { tone: "work", icon: "arc", word: "Working", spin: true };
    case "done":
      return { tone: "done", icon: "doneCircle", word: "Done" };
    case "parked":
      return { tone: "pause", icon: "pauseCircle", word: "Paused" };
    case "exited":
      return meta.exited !== null && meta.exited !== 0
        ? { tone: "bad", icon: "failCircle", word: "Failed" }
        : { icon: "doneCircle", word: "Exited" };
    default:
      return { icon: "doneCircle", word: "Idle" };
  }
}

const lookIcon = (look: Look) => <Icon name={look.icon} className={look.spin ? "k-spin" : undefined} />;

/** A folded pane in the rail; a press unfolds it into its place. A pet
 * shows its bird. */
function RailItem({ meta, fold }: { meta: PaneMeta; fold: PaneFold }) {
  const titleOf = useThreadTitle();
  const look = helperLook(meta);
  const name = titleOf(meta);
  const detail = panePreview(meta) || null;
  const profile = meta.agent?.profile;
  // A failed or paused pet reads as a thread does.
  const icon = profile && meta.agent && look.tone !== "bad" && look.tone !== "pause" ? <Avatar profile={profile} mood={petMood(meta.agent)} still={false} /> : lookIcon(look);
  return (
    <PaneStrip rail name={name} state={look.word} tone={look.tone} icon={icon} detail={detail}
      label={railLabel(name, look.word, detail)} onExpand={() => fold.fold([meta], false)} />
  );
}

/** The folded panes of the view, in layout order, at the right edge. */
export function FoldRail({ panes, fold }: { panes: PaneMeta[]; fold: PaneFold }) {
  return (
    <PaneRail>
      {panes.map((meta) => <RailItem key={meta.id} meta={meta} fold={fold} />)}
    </PaneRail>
  );
}

/** What the collapse control says: the thread goes on in the rail. */
export const FOLD_HINT = "Collapse into the rail on the right. The thread keeps running.";

/** The collapse button in a pane's header. The last pane open can't fold. */
export function FoldButton({ meta, fold }: { meta: PaneMeta; fold: PaneFold }) {
  const last = fold.canFold?.(meta.id) === false;
  return (
    <IconButton size="small" className="pane-fold" label="Collapse pane" title={FOLD_HINT}
      disabledReason={last && "The last open pane can't collapse"} onClick={() => fold.fold([meta], true)}>
      <Icon name="minimize" />
    </IconButton>
  );
}

/** The parent's "Helpers N" chip: fold or unfold them all or one by one. */
export function HelpersChip({ helpers, fold }: { helpers: PaneMeta[]; fold: PaneFold }) {
  const titleOf = useThreadTitle();
  const needing = helpers.filter((h) => activity(h) === "needs").length;
  const allFolded = helpers.every((h) => fold.folded.has(h.id));
  const noneFolded = helpers.every((h) => !fold.folded.has(h.id));
  return (
    <MenuButton chip className="pane-helpers" label={`Helpers: ${helpers.length}${needing ? `, ${needing} need you` : ""}`}
      content={
        <>
          <Icon name="panelRight" />
          <b><span className="pane-helpers-word">Helpers </span>{helpers.length}</b>
          {needing > 0 && (
            <StatusTag tone="need">· {needing}<span className="pane-helpers-word"> {needing === 1 ? "needs" : "need"} you</span></StatusTag>
          )}
        </>
      }>
      {(close) => (
        <>
          <MenuItem disabled={allFolded} onClick={() => { fold.fold(helpers, true); close(); }}>Collapse all helpers</MenuItem>
          <MenuItem disabled={noneFolded} onClick={() => { fold.fold(helpers, false); close(); }}>Expand all helpers</MenuItem>
          <MenuSeparator />
          <MenuLabel>Helpers</MenuLabel>
          {helpers.map((h) => {
            const look = helperLook(h);
            const folded = fold.folded.has(h.id);
            return (
              <MenuItem key={h.id} title={[providerHint(h.agent), `${titleOf(h)}: ${look.word}. ${folded ? "Expand" : "Collapse"}`].filter(Boolean).join("\n")}
                onClick={() => fold.fold([h], !folded)}>
                <StatusTag tone={look.tone ?? "pause"} icon={lookIcon(look)} />
                {h.agent && <span className="side-sub-mark" role="img" aria-label={providerHint(h.agent)}><ProviderMark provider={h.agent.provider} /></span>}
                <span className="pane-helper-name">{titleOf(h)}</span>
                <span className={look.tone === "need" ? "r pane-helper-need" : "r faint"}>{folded ? "collapsed" : "open"}</span>
              </MenuItem>
            );
          })}
          <MenuSeparator />
          <MenuCheck checked={fold.autoExpand} onClick={() => fold.setAutoExpand(!fold.autoExpand)}>Expand when it needs me</MenuCheck>
        </>
      )}
    </MenuButton>
  );
}
