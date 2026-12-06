// The X on an error or notice banner (#120).

import { Icon } from "./icons";

export function Dismiss({ onClick, label = "Dismiss" }: { onClick(): void; label?: string }) {
  return (
    <button type="button" className="icon-btn dismiss" aria-label={label} title={label} onClick={onClick}>
      <Icon name="x" />
    </button>
  );
}
