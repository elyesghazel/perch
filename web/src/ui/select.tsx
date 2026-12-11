// A choice out of a list, drawn by perch (#125): a native select is drawn by
// the platform webview and clips its value in some of them. Takes the same
// <option> and <optgroup> children and reports changes like a select does
// (`event.target.value`), so it drops in where one was.

import {
  Children, type ComponentPropsWithRef, type KeyboardEvent, type ReactElement, type ReactNode, isValidElement,
  useEffect, useId, useLayoutEffect, useRef, useState,
} from "react";
import { createPortal } from "react-dom";
import { cx } from "./cx.ts";
import { type ListPlace, type SelectOption, moveOption, placeList, shouldCloseOnScroll, typeAhead } from "./select-model.ts";

export interface SelectChange {
  target: { value: string };
  currentTarget: { value: string };
}

type Props = Omit<ComponentPropsWithRef<"button">, "value" | "defaultValue" | "onChange" | "children" | "type"> & {
  value?: string | number;
  defaultValue?: string | number;
  onChange?(event: SelectChange): void;
  required?: boolean;
  name?: string;
  children?: ReactNode;
};

function textOf(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement(node)) return textOf((node.props as { children?: ReactNode }).children);
  return "";
}

/** The options a select's children describe. */
export function readOptions(children: ReactNode, group?: string): SelectOption[] {
  return Children.toArray(children).flatMap((child): SelectOption[] => {
    if (!isValidElement(child)) return [];
    const el = child as ReactElement<{ value?: string | number; disabled?: boolean; label?: string; children?: ReactNode }>;
    if (el.type === "option") {
      const label = textOf(el.props.children);
      return [{ value: String(el.props.value ?? label), label, disabled: el.props.disabled, group }];
    }
    if (el.type === "optgroup") return readOptions(el.props.children, el.props.label);
    return readOptions(el.props.children, group);
  });
}

export function Select({ value, defaultValue, onChange, required, name, children, className, disabled, id, onKeyDown, onClick, ...rest }: Props) {
  const options = readOptions(children);
  const [own, setOwn] = useState(defaultValue === undefined ? undefined : String(defaultValue));
  const current = value === undefined ? own : String(value);
  const picked = current === undefined ? options.findIndex((o) => !o.disabled) : options.findIndex((o) => o.value === current);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [place, setPlace] = useState<ListPlace | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  /** Where the trigger was when the list opened. */
  const opened = useRef<{ top: number; left: number } | null>(null);
  const typed = useRef({ text: "", at: 0 });
  const listId = useId();
  const optionId = (i: number) => `${listId}-${i}`;

  const choose = (i: number) => {
    const o = options[i];
    if (!o || o.disabled) return;
    setOpen(false);
    trigger.current?.focus();
    if (o.value === (picked >= 0 ? options[picked].value : undefined)) return;
    if (value === undefined) setOwn(o.value);
    onChange?.({ target: { value: o.value }, currentTarget: { value: o.value } });
  };

  const show = () => {
    setActive(picked >= 0 && !options[picked].disabled ? picked : moveOption(options, -1, "ArrowDown"));
    setPlace(null);
    setOpen(true);
  };

  // Place the list once it has a size, and keep it in view.
  useLayoutEffect(() => {
    if (!open || !trigger.current || !list.current) return;
    const a = trigger.current.getBoundingClientRect();
    const el = list.current;
    el.style.maxHeight = "none";
    const natural = { width: el.scrollWidth, height: el.scrollHeight };
    opened.current = { top: a.top, left: a.left };
    const vv = window.visualViewport;
    setPlace(placeList(
      { top: a.top, left: a.left, width: a.width, height: a.height },
      { width: vv?.width ?? window.innerWidth, height: vv?.height ?? window.innerHeight },
      natural,
    ));
  }, [open, children]);

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const away = (e: Event) => {
      const t = e.target as Node;
      if (!list.current?.contains(t) && !trigger.current?.contains(t)) setOpen(false);
    };
    const scroll = (e: Event) => {
      if (shouldCloseOnScroll(e.target as Node, list.current, opened.current, trigger.current?.getBoundingClientRect())) {
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", away, true);
    window.addEventListener("scroll", scroll, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", away, true);
      window.removeEventListener("scroll", scroll, true);
      window.removeEventListener("resize", close);
    };
  }, [open]);

  useEffect(() => {
    // Only the list scrolls: scrollIntoView would also move the dialog or page.
    const opt = open && active >= 0 ? document.getElementById(optionId(active)) : null;
    const box = list.current;
    if (opt && box) {
      const from = opt.offsetTop;
      if (from < box.scrollTop) box.scrollTop = from;
      else if (from + opt.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = from + opt.offsetHeight - box.clientHeight;
    }
  }, [open, active, place]);

  const key = (event: KeyboardEvent<HTMLButtonElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented || disabled || event.altKey || event.ctrlKey || event.metaKey) return;
    const k = event.key;
    const swallow = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    if (k === "Tab") {
      setOpen(false);
      return;
    }
    if (k.length === 1 && k !== " " || (k === " " && typed.current.text)) {
      swallow();
      const now = Date.now();
      typed.current = { text: (now - typed.current.at < 700 ? typed.current.text : "") + k, at: now };
      const from = open ? active : picked;
      const hit = typeAhead(options, typed.current.text, from);
      if (hit >= 0) open ? setActive(hit) : choose(hit);
      return;
    }
    if (!open) {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(k)) {
        swallow();
        show();
      }
      return;
    }
    if (k === "Escape") swallow(), setOpen(false);
    else if (k === "Enter" || k === " ") swallow(), choose(active);
    else if (["ArrowDown", "ArrowUp", "Home", "End", "PageDown", "PageUp"].includes(k)) {
      swallow();
      setActive(moveOption(options, active, k));
    }
  };

  const label = picked >= 0 ? options[picked].label : "";
  let lastGroup: string | undefined;
  return (
    <>
      <button
        {...rest}
        id={id}
        ref={trigger}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open && active >= 0 ? optionId(active) : undefined}
        aria-required={required || undefined}
        disabled={disabled}
        className={cx("k-input", "k-select", className)}
        onClick={(event) => {
          onClick?.(event);
          if (!event.defaultPrevented) open ? setOpen(false) : show();
        }}
        onKeyDown={key}
        onBlur={(event) => {
          rest.onBlur?.(event);
          if (!list.current?.contains(event.relatedTarget as Node)) setOpen(false);
        }}
      >
        <span className="k-select-v">{label}</span>
      </button>
      {required && <input className="k-select-req" tabIndex={-1} aria-hidden="true" required readOnly value={current ?? (picked >= 0 ? options[picked].value : "")} onChange={() => undefined} />}
      {name && <input type="hidden" name={name} value={current ?? ""} />}
      {open && createPortal(
        <div
          ref={list}
          id={listId}
          role="listbox"
          aria-label={rest["aria-label"]}
          aria-labelledby={rest["aria-labelledby"]}
          className={cx("pop", "k-select-list", place?.above && "is-above")}
          style={place ? { top: place.top, left: place.left, minWidth: place.minWidth, maxWidth: place.maxWidth, maxHeight: place.maxHeight } : { visibility: "hidden" }}
          onPointerDown={(event) => event.preventDefault()}
        >
          {options.map((o, i) => {
            const head = o.group !== lastGroup && o.group ? <div className="pop-h" role="presentation" key={`g${i}`}>{o.group}</div> : null;
            lastGroup = o.group;
            return [
              head,
              <div
                key={i}
                id={optionId(i)}
                role="option"
                aria-selected={i === picked}
                aria-disabled={o.disabled || undefined}
                className={cx("pop-o", "k-select-o", i === active && "is-active", i === picked && "is-picked")}
                onPointerEnter={() => !o.disabled && setActive(i)}
                onClick={() => choose(i)}
              >
                <span className="k-select-o-t">{o.label}</span>
              </div>,
            ];
          })}
        </div>,
        document.body,
      )}
    </>
  );
}
