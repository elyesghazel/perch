// Turn a No folder chat into a workspace (#111): move its folder out of the
// chats dir, then start a new thread there with the same provider.
import { useState } from "react";
import { basename } from "./model";
import { Button, Dialog, Field, Input, ErrorText } from "./ui";

export function ChatMove({
  cwd,
  chatsDir,
  live,
  onMove,
  onClose,
}: {
  cwd: string;
  chatsDir: string;
  live: boolean;
  onMove(dest: string): Promise<string | null>;
  onClose(): void;
}) {
  const parent = chatsDir.replace(/\/+$/, "").replace(/\/[^/]+$/, "");
  const [dest, setDest] = useState(`${parent}/${basename(cwd)}`);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit() {
    const path = dest.trim();
    if (!path.startsWith("/")) return setError("Use a full path, starting with /");
    setBusy(true);
    setError(await onMove(path));
    setBusy(false);
  }
  return (
    <Dialog label="Turn this chat into a workspace" title="Turn this chat into a workspace" size="small" onClose={onClose}>
      <form
        className="dialog-stack"
        onKeyDown={(e) => e.key === "Escape" && onClose()}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <p className="muted">
          Moves the folder out of Chats to the path below. The chat's thread closes first (its history stays in
          Search); a new thread then starts in the moved folder. The folder stays untrusted.
        </p>
        <Field label="New folder path">
          <Input
            className="mono"
            value={dest}
            onChange={(e) => setDest(e.target.value)}
            spellCheck={false}
            autoFocus
          />
        </Field>
        {error && <ErrorText role="alert">{error}</ErrorText>}
        <div className="dialog-actions">
          <Button variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={busy || !live}>
            Move
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
