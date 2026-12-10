// Rows for daemon settings (#173), described as data: each field names its
// config.toml key and how it is edited. The daemon checks every value again
// and says which ones wait for a restart.

import { Fragment, type ReactNode, useEffect, useId, useState } from "react";
import { type DaemonSettings, type Field, RESTART_KEYS, type SettingValue, parsed, shown, textChange } from "./daemon-settings";
import { Input, RowStatus, Select, SettingRow, SwitchRow } from "./ui";

/** One line of text that saves when it is left or on Enter. */
export function TextSetting({ id, value, saved, placeholder, disabled, mono, type, onChange, onSave }: {
  id: string;
  value: string;
  saved: SettingValue;
  placeholder?: string;
  disabled: boolean;
  mono?: boolean;
  type?: "text" | "number";
  onChange(value: string): void;
  onSave(value: string | null): void;
}) {
  const change = textChange(value, saved === null || typeof saved === "string" ? saved : String(saved));
  return (
    <Input
      id={id}
      type={type}
      className={mono ? "mono" : undefined}
      value={value}
      placeholder={placeholder}
      disabled={disabled}
      spellCheck={false}
      autoComplete="off"
      data-unsaved={change === undefined ? undefined : ""}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
      }}
      onBlur={() => {
        // Leaving a field keeps it; switching to another window doesn't.
        if (change !== undefined && document.hasFocus()) onSave(change);
      }}
    />
  );
}

/** The row's help, with the restart note for keys read once at start. */
function helpFor(field: Field): string | undefined {
  if (!RESTART_KEYS.includes(field.key)) return field.help;
  return field.help ? `${field.help}. Applies after perch restarts.` : "Applies after perch restarts.";
}

function TypedRow({ field, settings, disabled, save, status }: {
  field: Exclude<Field, { kind: "bool" | "preset" }>;
  settings: DaemonSettings;
  disabled: boolean;
  save(values: Record<string, SettingValue>): Promise<boolean>;
  status: ReactNode;
}) {
  const id = useId();
  const saved = settings.values[field.key];
  const [text, setText] = useState(shown(saved));
  const [bad, setBad] = useState<string | null>(null);
  useEffect(() => setText(shown(saved)), [saved]);
  const range = field.kind === "int" ? `${field.min} to ${field.max}` : undefined;
  return (
    <SettingRow
      label={field.label}
      help={helpFor(field)}
      htmlFor={id}
      status={bad ? <RowStatus tone="bad">{bad}</RowStatus> : status}
    >
      <TextSetting
        id={id}
        type={field.kind === "int" ? "number" : "text"}
        mono={field.kind !== "int" && (field.kind === "list" || field.mono)}
        value={text}
        saved={shown(saved)}
        placeholder={field.kind === "int" ? range : field.placeholder}
        disabled={disabled}
        onChange={(next) => {
          setBad(null);
          setText(next);
        }}
        onSave={(next) => {
          const value = parsed(field, next);
          if (value === undefined) {
            setBad(`Use a whole number from ${range}.`);
            return;
          }
          void save({ [field.key]: value });
        }}
      />
    </SettingRow>
  );
}

/** The rows for `fields`, saved through `save`. */
export function DaemonFields({ fields, settings, live, busy, save }: {
  fields: Field[];
  settings: DaemonSettings | null;
  live: boolean;
  busy: boolean;
  save(values: Record<string, SettingValue>): Promise<boolean>;
}) {
  const presetId = useId();
  if (!settings) return null;
  const disabled = !live || busy;
  return (
    <>
      {fields.map((field) => {
        const status = settings.restart.includes(field.key)
          ? <RowStatus tone="info">Saved. Waiting for perch to restart.</RowStatus>
          : undefined;
        const value = settings.values[field.key];
        if (field.kind === "bool") {
          return (
            <Fragment key={field.key}>
              <SwitchRow label={field.label} help={helpFor(field)} checked={value === true} disabled={disabled}
                onChange={(on) => void save({ [field.key]: on })} />
              {status}
            </Fragment>
          );
        }
        if (field.kind === "preset") {
          const names = field.agent ? settings.agentPresets : settings.presets;
          const current = typeof value === "string" ? value : "";
          const id = `${presetId}-${field.key}`;
          return (
            <SettingRow key={field.key} label={field.label} help={helpFor(field)} htmlFor={id} status={status}>
              <Select id={id} value={current} disabled={disabled}
                onChange={(e) => void save({ [field.key]: e.target.value })}>
                {!names.includes(current) && <option value={current}>{current || "None"}</option>}
                {names.map((name) => <option key={name} value={name}>{name}</option>)}
              </Select>
            </SettingRow>
          );
        }
        return <TypedRow key={field.key} field={field} settings={settings} disabled={disabled} save={save} status={status} />;
      })}
    </>
  );
}
