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
  listedModels,
  modelEfforts,
  modelName,
  validModel,
} from "./model-choice";
import { Chip, Pressable } from "./ui";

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
  /** Open the list below the chip (a composer at the top of the page). */
  below?: boolean;
  /** Ask the daemon again for the accounts' models. */
  onOpen?(): void;
  /** Apply the pick; resolves to an error to show, or null. */
  onPick(choice: ModelChoice, account: Account | null): Promise<string | null>;
}

export function ModelPicker({ accounts: given, preset, provider, choice, named, running, disabled, below, onOpen, onPick }: ModelPickerProps) {
  const [open, setOpen] = useState(false);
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
  const efforts = modelEfforts(account, provider, choice.model);
  const fallbackName = defaultName(account);
  const shown =
    named ??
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
    if (same && next.model === choice.model && next.effort === choice.effort) return;
    // A level the new model doesn't take goes back to its default.
    const effort =
      next.effort && !modelEfforts(to ?? account, to?.provider ?? provider, next.model).includes(next.effort)
        ? null
        : next.effort;
    setError(await onPick({ model: next.model, effort }, to));
  }

  const key = (a: Account) => `${a.provider}:${a.preset}`;
  const own = (a: Account) => a.preset === account?.preset && a.provider === provider;
  // Several accounts: one list open at a time, the picked account's first.
  const [expanded, setExpanded] = useState<string | null>(null);
  const openKey = expanded ?? (account ? key(account) : null);
  useLayoutEffect(() => {
    const el = pop.current;
    const chip = box.current;
    if (!open || !el || !chip) {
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
    // Opened up it hangs from the chip's right edge, down from its left.
    const left = up ? r.right - w : r.left;
    let shift = Math.max(0, left + w - (vw - edge));
    if (left - shift < edge) shift = left - edge;
    setPlace({ up, max, shift });
  }, [open, expanded, below, resized]);

  // "Other model id" is for the account whose list is open.
  const target = accounts.find((a) => key(a) === openKey) ?? account;
  const targetName = target ? accountName(target) : who;

  function rows(a: Account) {
    const here = own(a);
    const models = listedModels(a);
    const is = (m: { id: string; resolved?: string }) =>
      here && choice.model !== null && (m.id === choice.model || m.resolved === choice.model);
    const custom = here && choice.model !== null && !models.some(is);
    const def = defaultName(a);
    const list = [...models, ...(custom ? [{ id: choice.model!, name: modelName(a, choice.model!) }] : [])];
    return (
      <>
        <Pressable
          role="option"
          aria-selected={here && choice.model === null}
          className="pop-o"
          onClick={() => void pick({ ...choice, model: null }, a, true)}
        >
          Default
          <span className="r faint">
            {a.provider === "acp" ? "from its own config" : (def ?? "the preset's")}
          </span>
          {here && choice.model === null && <Icon name="check" className="ok" />}
        </Pressable>
        {list.map((m) => (
          <Pressable
            key={m.id}
            role="option"
            aria-selected={is(m)}
            className="pop-o"
            title={m.id}
            onClick={() => void pick({ ...choice, model: m.id }, a, true)}
          >
            {m.name}
            {is(m) && <Icon name="check" className="ok" />}
          </Pressable>
        ))}
      </>
    );
  }

  function group(a: Account) {
    const open = openKey === key(a);
    return (
      <Fragment key={key(a)}>
        <Pressable
          className="pop-o model-acct"
          aria-expanded={open}
          onClick={() => setExpanded(key(a))}
        >
          <AccountMark provider={a.provider} color={a.color} />
          {accountName(a)}
          {own(a) && !open && (
            <span className="r faint">{choice.model === null ? (defaultName(a) ?? "Default") : modelName(a, choice.model)}</span>
          )}
          <Icon name={open ? "chevDown" : "chevRight"} className={own(a) && !open ? "cv" : "cv r-end"} />
        </Pressable>
        {open && <div className="model-rows">{rows(a)}</div>}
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
            setExpanded(null);
          }
          setOpen(!open);
        }}
      >
        <AccountMark provider={provider} color={account?.color ?? null} />
        <span className="model-chip-name">{label}</span>
        <Icon name="chevDown" className="cv" />
      </Chip>
      {open && (
        <div
          ref={pop}
          className={`pop mode-pop model-pop${(place ? place.up : !below) ? " up" : ""}`}
          style={
            place
              ? { maxHeight: `min(32rem, ${place.max}px)`, transform: place.shift ? `translateX(${-place.shift}px)` : undefined }
              : undefined
          }
          role="listbox"
          aria-label="Model"
        >
          {/* An entry above the accounts goes here (#159: Auto model). */}
          {several ? (
            accounts.map(group)
          ) : (
            <>
              <div className="pop-h model-head">
                <AccountMark provider={provider} color={account?.color ?? null} />
                {who}
              </div>
              {rows(accounts[0])}
            </>
          )}
          {(target?.provider ?? provider) !== "acp" && (
            <form
              className="pop-in"
              onSubmit={(e) => {
                e.preventDefault();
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
              <Icon name="pencil" />
              <input
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                placeholder={several ? `Other model id for ${targetName}` : "Other model id"}
                aria-label="Other model id"
                maxLength={100}
              />
            </form>
          )}
          {efforts.length > 0 && (
            <>
              <div className="pop-sep" />
              <div className="pop-h">Reasoning effort</div>
              <div className="effort-row" role="group" aria-label="Reasoning effort">
                {[null, ...efforts].map((e) => (
                  <Pressable
                    key={e ?? "default"}
                    className="effort-o"
                    aria-pressed={e === choice.effort}
                    onClick={() => void pick({ ...choice, effort: e }, null, false)}
                  >
                    {e ?? "default"}
                  </Pressable>
                ))}
              </div>
            </>
          )}
        </div>
      )}
      {error && (
        <span className="mode-err" role="alert">
          {error}
        </span>
      )}
    </span>
  );
}
