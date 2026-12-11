// The Accounts card on the Usage page (#319): account, default model and
// open threads; Manage opens Settings, Accounts.

import { accountLines } from "./account-lines.ts";
import { ProviderMark } from "./icons";
import type { Account } from "./model-choice";
import type { PaneMeta } from "./protocol";
import { Card, CardHead, ListRow, Pressable, ProviderAvatar } from "./ui";

export function AccountsCard({ accounts, panes, compact, onManage }: {
  accounts: Account[];
  panes: PaneMeta[];
  /** On a phone: "Manage" instead of "Manage in Settings". */
  compact?: boolean;
  onManage(): void;
}) {
  const lines = accountLines(accounts, panes);
  return (
    <Card className="u-card" aria-label="Accounts">
      <CardHead
        title="Accounts"
        aside={
          <Pressable className="link" onClick={onManage}>
            {compact ? "Manage" : "Manage in Settings"}
          </Pressable>
        }
      />
      {lines.length === 0 && <p className="u-pop-f">No agent account is set up yet.</p>}
      {lines.map((line) => (
        <ListRow
          key={`${line.account.provider}:${line.account.preset}`}
          lead={<ProviderAvatar mark={<ProviderMark provider={line.account.provider} />} color={line.account.color} />}
          title={line.title}
          note={line.note ?? undefined}
          end={<span className="u-acct-n">{line.open} open</span>}
        />
      ))}
    </Card>
  );
}
