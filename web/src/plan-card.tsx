// The plan card (#46, #141): the agent's todo list as a card in the chat,
// at the end of the log while it is worked on. A finished plan folds to one
// line that opens into the list.

import { useId, useState } from "react";
import { providerName } from "./agent";
import { Icon } from "./icons";
import { planSummary } from "./plan";
import type { AgentMeta, AgentPlanItem } from "./protocol";
import { visible } from "./visible";
import { Card, Pressable, cx } from "./ui";

const statusLabel = { pending: "to do", in_progress: "in progress", completed: "done" } as const;

function Item({ item }: { item: AgentPlanItem }) {
  const text = visible(item.status === "in_progress" && item.active ? item.active : item.text);
  return (
    <li className={`plan-item ${item.status}`}>
      <span className={item.status === "in_progress" ? "spin-ring" : "plan-mark"} aria-hidden="true">
        {item.status === "completed" ? <Icon name="check" /> : null}
      </span>
      <span className="plan-text">
        {text}
        <span className="sr">, {statusLabel[item.status]}</span>
      </span>
    </li>
  );
}

export function PlanCard({ agent }: { agent: AgentMeta }) {
  const [open, setOpen] = useState(false);
  const body = useId();
  const plan = agent.plan;
  if (!plan || plan.items.length === 0) return null;
  const { done, total } = planSummary(plan);
  const finished = done === total;
  const shown = !finished || open;
  const at = new Date(plan.updated_ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const head = (
    <>
      <span className="plan-title">Plan</span>
      <span className="plan-count">
        {done} of {total}
      </span>
      {plan.provider !== agent.provider && <span className="plan-from">{providerName(plan.provider)}'s plan</span>}
      {finished && !open && <span className="plan-from">all done</span>}
      <span className="spacer" />
      <span className="plan-progress" aria-hidden="true">
        <span style={{ width: `${(done / total) * 100}%` }} />
      </span>
      {finished && (
        <span className="plan-chevron" aria-hidden="true">
          <Icon name={open ? "minus" : "plus"} />
        </span>
      )}
    </>
  );
  return (
    <Card className={cx("plan-card", finished && "is-done")} aria-label="Agent plan" title={`Plan updated ${at}`}>
      {finished ? (
        <Pressable className="plan-head" aria-expanded={open} aria-controls={body} onClick={() => setOpen(!open)}>
          {head}
        </Pressable>
      ) : (
        <h2 className="plan-head">{head}</h2>
      )}
      {shown && (
        <div id={body}>
          <ol className="plan-list">
            {plan.items.map((item, i) => (
              <Item key={i} item={item} />
            ))}
          </ol>
          {plan.explanation && <p className="plan-note">{visible(plan.explanation)}</p>}
        </div>
      )}
    </Card>
  );
}
