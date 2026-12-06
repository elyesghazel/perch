// The X on an error or notice banner (#120).

import { Icon } from "./icons";
import { IconButton } from "./ui";

export function Dismiss({ onClick, label = "Dismiss" }: { onClick(): void; label?: string }) {
  return (
    <IconButton className="dismiss" label={label} onClick={onClick}>
      <Icon name="x" />
    </IconButton>
  );
}
