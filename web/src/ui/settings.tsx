// The settings layout (#109): groups with short headings, rows with a label and
// one line of help on the left and the control on the right. A problem is said
// on the row it belongs to, with the action that fixes it.

import { type ReactNode, useId } from "react";
import { Toggle } from "./form.tsx";
import { cx } from "./cx.ts";

export function SettingsGroup({ title, note, children }: { title?: string; note?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <div className="k-group" role="group" aria-labelledby={title ? id : undefined} data-group={title}>
      {title && (
        <h4 className="k-group-t" id={id}>
          {title}
        </h4>
      )}
      {note && <p className="k-group-note">{note}</p>}
      <div className="k-group-card">{children}</div>
    </div>
  );
}

export function SettingRow({ label, help, children, htmlFor, status, below }: {
  label: ReactNode;
  help?: ReactNode;
  /** The control. */
  children?: ReactNode;
  /** The control's id, so the label focuses it. */
  htmlFor?: string;
  status?: ReactNode;
  /** A control too wide for the right side (a ThemeGrid): under the label, full width. */
  below?: ReactNode;
}) {
  return (
    <div className="k-set-row" data-row="">
      <div className="k-set-text">
        {htmlFor ? <label htmlFor={htmlFor}>{label}</label> : <span>{label}</span>}
        {help && <span className="k-set-help">{help}</span>}
      </div>
      {children && <div className="k-set-control">{children}</div>}
      {below && <div className="k-set-below">{below}</div>}
      {status}
    </div>
  );
}

/** A row that is one switch; pressing anywhere on its text flips it. */
export function SwitchRow({ label, help, checked, disabled, onChange }: {
  label: string;
  help?: ReactNode;
  checked: boolean;
  disabled?: boolean;
  onChange(on: boolean): void;
}) {
  const id = useId();
  return (
    <SettingRow label={label} help={help} htmlFor={id}>
      <Toggle id={id} aria-label={label} checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    </SettingRow>
  );
}

/** What is wrong with a row, or what happened to it, with the next step. */
export function RowStatus({ tone = "need", children, action }: {
  tone?: "need" | "bad" | "ok" | "info";
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className={cx("k-status", tone)} role={tone === "bad" ? "alert" : "status"} data-row="">
      <span className="k-status-dot" aria-hidden="true" />
      <span>{children}</span>
      {action}
    </div>
  );
}
