// Daemon settings in config.toml (#173): read with `settings`, changed with
// `settings_set`. The daemon checks every value and keeps the file's comments;
// secrets never come back, only whether one is set.

import { useCallback, useEffect, useState } from "react";
import type { ReplyResult, Request } from "./protocol";

type Ask = (req: Request) => Promise<ReplyResult>;

export type SettingValue = string | number | boolean | string[] | null;

export type Field = { key: string; label: string; help?: string } & (
  | { kind: "bool" }
  | { kind: "int"; min: number; max: number }
  | { kind: "text"; placeholder?: string; mono?: boolean }
  /** Comma-separated items. */
  | { kind: "list"; placeholder?: string }
  | { kind: "preset"; agent?: boolean }
);

/** Keys the daemon reads once at start: a change waits for a restart. Mirrors the
 * `live: false` keys of the daemon's list, so the row says so before it is changed. */
export const RESTART_KEYS: readonly string[] = [
  "agents.enabled",
  "agents.ask_before_spawn",
  "server.max_upload_mb",
  "server.max_download_mb",
  "server.exit_when_empty",
  "dictation.enabled",
  "dictation.max_seconds",
];

export interface DaemonSettings {
  values: Record<string, SettingValue>;
  /** Keys changed on disk that wait for a restart of the daemon. */
  restart: string[];
  /** Enabled presets, for preset pickers. */
  presets: string[];
  /** Enabled presets that start an agent. */
  agentPresets: string[];
  /** What keeps the small model from working, if anything. */
  small_model_problem: string | null;
  /** The last change moved the small model to another endpoint, so its key was dropped. */
  keyDropped: boolean;
}

/** The reply to `settings` or `settings_set`, or why there is none. */
export function readSettings(result: ReplyResult): DaemonSettings | { error: string } {
  if ("Err" in result) return { error: result.Err };
  const body = result.Ok as Partial<DaemonSettings> & { ok?: boolean; error?: string; key_dropped?: boolean; agent_presets?: string[] } | null;
  if (body?.ok !== true) return { error: body?.error ?? "perch did not answer" };
  if (!body.values || typeof body.values !== "object") {
    return { error: "Update the daemon to change these settings here." };
  }
  return {
    values: body.values,
    restart: Array.isArray(body.restart) ? body.restart : [],
    presets: Array.isArray(body.presets) ? body.presets : [],
    agentPresets: Array.isArray(body.agent_presets) ? body.agent_presets : [],
    small_model_problem: typeof body.small_model_problem === "string" ? body.small_model_problem : null,
    keyDropped: body.key_dropped === true,
  };
}

/** Text as the daemon keeps it: trimmed, and empty means unset. */
export function textChange(typed: string, saved: SettingValue): string | null | undefined {
  const next = typed.trim();
  const before = typeof saved === "string" ? saved : "";
  if (next === before) return undefined;
  return next === "" ? null : next;
}

export function useDaemonSettings(request: Ask, live: boolean) {
  const [settings, setSettings] = useState<DaemonSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!live) return;
    let current = true;
    void request({ op: "settings" }).then((result) => {
      if (!current) return;
      const got = readSettings(result);
      if ("error" in got) setError(got.error);
      else {
        setError(null);
        setSettings(got);
      }
    });
    return () => { current = false; };
  }, [live, request]);
  /** Save `values`; true when they were kept. */
  const save = useCallback(async (values: Record<string, SettingValue>) => {
    setBusy(true);
    const got = readSettings(await request({ op: "settings_set", values }));
    setBusy(false);
    if ("error" in got) {
      setError(got.error);
      return false;
    }
    setError(null);
    setSettings(got);
    return true;
  }, [request]);
  return { settings, error, busy, save };
}

/** How a saved value reads in a text field. */
export function shown(value: SettingValue | undefined): string {
  if (value === null || value === undefined) return "";
  return Array.isArray(value) ? value.join(", ") : String(value);
}

/** What a text field holds as the value to save; `undefined` when it isn't one. */
export function parsed(field: Field, text: string | null): SettingValue | undefined {
  if (text === null) return null;
  if (field.kind === "int") {
    const n = Number(text);
    return Number.isInteger(n) && n >= field.min && n <= field.max ? n : undefined;
  }
  if (field.kind === "list") return text.split(",").map((item) => item.trim()).filter(Boolean);
  return text;
}
