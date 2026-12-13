// The model chip (#77, #174) in the home and agent composers: one picker for
// the account, the model and its reasoning effort. The chip shows the
// provider's mark and the model's own name ("Opus 5.5"); several accounts of
// one provider are told apart by their colour and name. Names come from the
// daemon (the provider's report or its fallback table); an id it can't name
// shows as itself.
import { Fragment, type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Icon, ProviderMark } from "./icons";
import {
  type Account,
  type ModelChoice,
  accountName,
  brandName,
  defaultName,
  isModel,
  listedModels,
  modelEfforts,
  modelName,
  validModel,
} from "./model-choice";
import type { CatalogModel } from "./protocol";
import { Chip, MenuHead, MenuItem, MenuLabel, MenuSeparator, Popover, ProviderAvatar, Segmented, Input, ErrorText } from "./ui";

/** A provider's mark, with the account's colour as a dot when it has one. */
export function AccountMark({ provider, color }: { provider: string; color: string | null }) {
  return (
    <span
      className={color ? "acct-mark has-dot" : "acct-mark"}
      style={color ? ({ "--acct": color } as CSSProperties) : undefined}
    >
      <ProviderMark provider={provider} />
    </span>
  );
}

/** A model's name, or a bare alias the provider hasn't named yet
 * capitalised ("opus" as "Opus"). */
function aliasName(account: Account | undefined, id: string): string {
  const name = modelName(account, id);
  return name === id ? id.charAt(0).toUpperCase() + id.slice(1) : name;
}

/** "xhigh" as "XHigh", "low" as "Low". */
function effortLabel(effort: string): string {
  return effort === "xhigh" ? "XHigh" : effort.charAt(0).toUpperCase() + effort.slice(1);
}

export interface ModelPickerProps {
  /** The accounts to offer: every agent preset on the home composer, the
   * thread's own one in a thread (its provider can't change there). */
  accounts: Account[];
  /** The account picked; null: the first of `provider`'s. */
  preset: string | null;
  provider: string;
  choice: ModelChoice;
  /** A thread's model as the daemon names it; wins over the list. */
  named?: string | null;
  /** The model id a thread reports running (shown on Default). */
  running?: string | null;
  disabled?: boolean;
  /** Leave out the reasoning effort row (a pet's model has no effort). */
  noEffort?: boolean;
  /** Open the list below the chip (a composer at the top of the page). */
  below?: boolean;
  /** Ask the daemon again for the accounts' models. */
  onOpen?(): void;
  /** Apply the pick; resolves to an error to show, or null. */
  onPick(choice: ModelChoice, account: Account | null): Promise<string | null>;
  /** Auto model (#159): offered with this, in the new-task box only (never
   * in a running thread). `on`: it is the pick; `picked`: the model it chose
   * for the message, once asked. */
  auto?: { on: boolean; picked: string | null };
  /** Auto model was picked, on Claude account `account`. */
  onAuto?(account: Account): void;
}

/** The account's mark in the chip and over its models: the provider's mark,
 * bare, with the account's colour as a dot. */
function Mark({ provider, color }: { provider: string; color: string | null }) {
  return <ProviderAvatar bare mark={<ProviderMark provider={provider} />} color={color} />;
}

export function ModelPicker({ accounts: given, preset, provider, choice, named, running, disabled, noEffort, below, onOpen, onPick, auto, onAuto }: ModelPickerProps) {
  const [open, setOpen] = useState(false);
  // In the phone layout the list is a sheet from the bottom edge (02).
  const [sheet, setSheet] = useState(false);
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLSpanElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  // Where the list fits (#174): up or down, as high as the room there, moved
  // sideways to stay inside the window. Measured before the first paint.
  const [place, setPlace] = useState<{ up: boolean; max: number; shift: number } | null>(null);
  const [resized, setResized] = useState(0);

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const again = () => setResized((n) => n + 1);
    window.addEventListener("resize", again);
    window.visualViewport?.addEventListener("resize", again);
    return () => {
      window.removeEventListener("resize", again);
      window.visualViewport?.removeEventListener("resize", again);
    };
  }, [open]);

  // No account known (an older daemon): the provider's Default still shows.
  const accounts: Account[] = given.length
    ? given
    : [{ preset: preset ?? "", provider, color: null, model: null, extra: [], models: [], fallback: true }];
  const account =
    accounts.find((a) => a.preset === preset && a.provider === provider) ?? accounts.find((a) => a.provider === provider);
  // Auto model is for Claude accounts: the one picked, else the first.
  const autoAccount = onAuto && auto ? (account?.provider === "claude" ? account : accounts.find((a) => a.provider === "claude")) : undefined;
  const autoOn = !!autoAccount && !!auto?.on && provider === "claude";
  const efforts = noEffort ? [] : modelEfforts(account, provider, autoOn ? (auto?.picked ?? null) : choice.model);
  const fallbackName = defaultName(account);
  const shown = autoOn
    ? auto?.picked
      ? `Auto: ${aliasName(account, auto.picked)}`
      : "Auto model"
    : named ??
    (choice.model !== null
      ? modelName(account, choice.model)
      : running
        ? modelName(account, running)
        : (fallbackName ?? "Default"));
  const label = choice.effort ? `${shown} · ${choice.effort}` : shown;
  const who = account ? accountName(account) : brandName(provider);
  // Two accounts of one provider: each list says whose it is.
  const several = accounts.length > 1;

  async function pick(next: ModelChoice, to: Account | null, close: boolean) {
    if (close) setOpen(false);
    const same = (to?.preset ?? null) === (account?.preset ?? null) || !to;
    // With Auto on, picking the remembered model is still a pick.
    if (same && next.model === choice.model && next.effort === choice.effort && !(autoOn && to)) return;
    // A level the new model doesn't take goes back to its default.
    const effort =
      next.effort && !modelEfforts(to ?? account, to?.provider ?? provider, next.model).includes(next.effort)
        ? null
        : next.effort;
    setError(await onPick({ model: next.model, effort }, to));
  }

  const key = (a: Account) => `${a.provider}:${a.preset}`;
  const own = (a: Account) => a.preset === account?.preset && a.provider === provider;
  useLayoutEffect(() => {
    const el = pop.current;
    const chip = box.current;
    if (!open || !el || !chip || sheet) {
      setPlace(null);
      return;
    }
    const edge = 8;
    const gap = 6;
    const r = chip.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    // The visible band: the window, cut to the first ancestor that scrolls
    // or clips (it ends above a status bar or a phone's tab bar).
    let top = 0;
    let bottom = window.visualViewport?.height ?? window.innerHeight;
    for (let p = chip.parentElement; p && p !== document.body; p = p.parentElement) {
      if (getComputedStyle(p).overflowY !== "visible") {
        const c = p.getBoundingClientRect();
        top = Math.max(top, c.top);
        bottom = Math.min(bottom, c.bottom);
        break;
      }
    }
    const roomBelow = bottom - r.bottom - gap - edge;
    const roomAbove = r.top - top - gap - edge;
    const need = el.scrollHeight;
    // The side asked for while the list fits there, else the roomier one.
    const up = below ? need > roomBelow && roomAbove > roomBelow : !(need > roomAbove && roomBelow > roomAbove);
    const max = Math.max(160, Math.floor(up ? roomAbove : roomBelow));
    const w = el.getBoundingClientRect().width;
    // It hangs from the chip's left edge: the chips start the composer's row.
    const left = r.left;
    let shift = Math.max(0, left + w - (vw - edge));
    if (left - shift < edge) shift = left - edge;
    setPlace({ up, max, shift });
  }, [open, below, resized, sheet]);

  // "Other model id" is for the account the thread or task runs on.
  const target = account;

  function rows(a: Account) {
    const here = own(a);
    const def = defaultName(a);
    // The default model is the Default row: it is not listed a second time.
    const models = listedModels(a).filter(
      (m) => def === null || m.name !== def || (here && choice.model !== null && isModel(a, m, choice.model)),
    );
    const is = (m: CatalogModel) => here && !autoOn && choice.model !== null && isModel(a, m, choice.model);
    const custom = here && choice.model !== null && !models.some(is);
    const list = [...models, ...(custom ? [{ id: choice.model!, name: modelName(a, choice.model!) }] : [])];
    return (
      <>
        <MenuItem
          role="option"
          aria-selected={here && !autoOn && choice.model === null}
          title={a.provider === "acp" ? "The model from the agent's own config" : undefined}
          end={<span className="faint">Default</span>}
          checked={here && !autoOn && choice.model === null}
          onClick={() => void pick({ ...choice, model: null }, a, true)}
        >
          {a.provider === "acp" ? "From its own config" : (def ?? "Default")}
        </MenuItem>
        {list.map((m) => (
          <MenuItem
            key={m.id}
            role="option"
            aria-selected={is(m)}
            title={m.id}
            checked={is(m)}
            onClick={() => void pick({ ...choice, model: m.id }, a, true)}
          >
            {m.name}
          </MenuItem>
        ))}
      </>
    );
  }

  /** An account's models under its name: every account's list is open. */
  function group(a: Account) {
    return (
      <Fragment key={key(a)}>
        <MenuLabel className="model-grp">
          <Mark provider={a.provider} color={a.color} />
          {accountName(a)}
        </MenuLabel>
        {rows(a)}
      </Fragment>
    );
  }

  return (
    <span className="mode-pick" ref={box}>
      <Chip
        data-k="model"
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        title={`${who}: ${label}${disabled ? ", not while the agent is stopped" : ""}`}
        onClick={() => {
          if (!open) {
            onOpen?.();
            setSheet(!!box.current?.closest(".phone"));
          }
          setOpen(!open);
        }}
      >
        <Mark provider={provider} color={account?.color ?? null} />
        <span className="model-chip-name">{label}</span>
        <Icon name="chevDown" className="cv" />
      </Chip>
      {open && sheet && <div className="sheet-scrim" aria-hidden="true" onPointerDown={() => setOpen(false)} />}
      {open && (
        <Popover
          ref={pop}
          className={`mode-pop model-pop${sheet ? " is-sheet" : (place ? place.up : !below) ? " up" : ""}`}
          style={
            place
              ? { maxHeight: `min(32rem, ${place.max}px)`, transform: place.shift ? `translateX(${-place.shift}px)` : undefined }
              : undefined
          }
          role="listbox"
          aria-label="Model"
        >
          {sheet && <div className="sheet-grab" aria-hidden="true" />}
          {sheet && <div className="sheet-h">Model</div>}
          {autoAccount && (
            <MenuItem
              role="option"
              aria-selected={autoOn}
              className="model-auto"
              title="A quick Haiku call reads the task and picks Haiku, Sonnet or Opus before it starts"
              icon={<Icon name="brain" />}
              end={<span className="faint">picks per task</span>}
              checked={autoOn}
              onClick={() => {
                setOpen(false);
                setError(null);
                onAuto?.(autoAccount);
              }}
            >
              Auto model
            </MenuItem>
          )}
          {accounts.map(group)}
          <MenuSeparator />
          {(target?.provider ?? provider) !== "acp" && (
            <MenuHead
              onSubmit={(e) => {
                e.preventDefault();
                // Inside another form (a pet's editor) this must not submit it too.
                e.stopPropagation();
                const id = typed.trim();
                if (!id) return;
                if (!validModel(id)) {
                  setError("Model ids use letters, digits and . _ - [ ] only, not starting with -");
                  return;
                }
                setTyped("");
                void pick({ ...choice, model: id }, target ?? null, true);
              }}
            >
              <Input bare
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                placeholder={several ? `Other model id for ${who}` : "Other model id"}
                aria-label="Other model id"
                maxLength={100}
              />
              <Icon name="pencil" />
            </MenuHead>
          )}
          {efforts.length > 0 && (
            <div className="model-effort">
              <span>Effort</span>
              <Segmented
                size="small"
                label="Reasoning effort"
                value={choice.effort ?? ""}
                options={[{ value: "", label: "Default" }, ...efforts.map((e) => ({ value: e, label: effortLabel(e) }))]}
                onChange={(e) => void pick({ ...choice, effort: e || null }, null, false)}
              />
            </div>
          )}
        </Popover>
      )}
      {error && (
        <ErrorText as="span" className="mode-err" role="alert">
          {error}
        </ErrorText>
      )}
    </span>
  );
}
