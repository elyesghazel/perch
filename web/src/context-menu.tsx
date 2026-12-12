import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon, type IconName } from "./icons";
import { copyContextText, fieldActions, linkActions, routeContextMenu, selectionMenu } from "./context-menus";
import { menuKeyAction, menuKeyAria, menuKeyLabel, menuKeys } from "./menu-keys";
import { Menu, MenuItem, ErrorText } from "./ui";
import { visible } from "./visible";
import { PHONE_QUERY } from "./viewport";

export interface ContextAction {
  label: string;
  icon: IconName;
  run(): void | Promise<void>;
  disabled?: boolean;
  danger?: boolean;
}

type Actions = (anchor: HTMLElement) => ContextAction[];
const targets = new WeakMap<HTMLElement, Actions>();

/** Register actual UI elements, so agent-provided text can't name an action or a target. */
export function contextTarget(actions: Actions) {
  return (element: HTMLElement | null) => {
    if (!element) return;
    targets.set(element, actions);
    return () => { targets.delete(element); };
  };
}

/** Open the context menu of the registered target around `from` (a "More"
 * button inside a row), under it, as a right-click there would. */
export function openContextMenu(from: HTMLElement) {
  const rect = from.getBoundingClientRect();
  from.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: rect.left, clientY: rect.bottom + 4 }));
}

export { copyContextText };

const NATIVE_MENU = "perch.development.native-context-menu";

export function nativeContextMenu(): boolean {
  if (!import.meta.env.DEV) return false;
  try {
    return sessionStorage.getItem(NATIVE_MENU) === "true";
  } catch {
    return false;
  }
}

export function setNativeContextMenu(enabled: boolean) {
  if (import.meta.env.DEV) sessionStorage.setItem(NATIVE_MENU, String(enabled));
}

function hit(target: Element): { anchor: HTMLElement; actions: ContextAction[] } | null {
  const selection = document.getSelection();
  if (selection && !selection.isCollapsed && selection.containsNode(target, true)) {
    const text = selection.toString();
    if (text.trim() && target instanceof HTMLElement) {
      return { anchor: target, actions: selectionMenu(text) };
    }
  }
  for (let element: Element | null = target; element; element = element.parentElement) {
    if (!(element instanceof HTMLElement)) continue;
    const custom = targets.get(element);
    if (custom) return { anchor: element, actions: custom(element) };
    // xterm owns its hidden input and selection. Its registered host supplies the actions.
    if (!element.closest(".xterm")) {
      if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
        return { anchor: element, actions: fieldActions(element) };
      }
      if (element instanceof HTMLAnchorElement && element.hasAttribute("href")) {
        return { anchor: element, actions: linkActions(element) };
      }
    }
  }
  return null;
}

interface OpenMenu {
  target: Element;
  anchor: HTMLElement;
  before: HTMLElement | null;
  actions: ContextAction[];
  resolve(): ContextAction[];
  x: number;
  y: number;
  sheet: boolean;
  touch: boolean;
}

export function ContextMenus() {
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const [error, setError] = useState("");
  const surface = useRef<HTMLDivElement>(null);
  const shown = useRef<OpenMenu | null>(null);

  function close(restore = false) {
    const before = shown.current?.before;
    shown.current = null;
    setMenu(null);
    if (restore && before?.isConnected) before.focus({ preventScroll: true });
  }

  useEffect(() => {
    let press: { id: number; x: number; y: number; timer: number } | null = null;
    let swallowed: { id: number; target: Element; until: number } | null = null;
    function cancelPress() {
      if (press) window.clearTimeout(press.timer);
      press = null;
    }
    function open(target: Element, x: number, y: number, touch = false) {
      const match = hit(target);
      if (!match?.actions.length || !target.isConnected) {
        close();
        return false;
      }
      const next = {
        x, y, target, anchor: match.anchor,
        before: document.activeElement instanceof HTMLElement ? document.activeElement : null,
        actions: match.actions,
        resolve: targets.has(match.anchor)
          ? () => targets.get(match.anchor)?.(match.anchor) ?? []
          : () => {
            if (match.anchor instanceof HTMLInputElement || match.anchor instanceof HTMLTextAreaElement) {
              return fieldActions(match.anchor);
            }
            if (match.anchor instanceof HTMLAnchorElement) return linkActions(match.anchor);
            return match.actions;
          },
        sheet: matchMedia(PHONE_QUERY).matches,
        touch,
      };
      shown.current = next;
      setError("");
      setMenu(next);
      return true;
    }
    function context(event: MouseEvent) {
      routeContextMenu(event, {
        native: nativeContextMenu(),
        isElement: (target) => target instanceof Element,
        inMenu: (target) => !!surface.current?.contains(target as Element),
        open() {
          const target = event.target as Element;
          cancelPress();
          if (swallowed?.target === target && performance.now() < swallowed.until) return;
          const rect = target.getBoundingClientRect();
          const keyboard = event.detail === 0 && !event.clientX && !event.clientY;
          open(target, keyboard ? rect.left : event.clientX, keyboard ? rect.bottom : event.clientY);
        },
      });
    }
    function key(event: KeyboardEvent) {
      const typed = shown.current ? menuKeyAction(event, shown.current.actions) : null;
      if (shown.current && (event.key === "Escape" || event.key === "Tab")) {
        event.preventDefault();
        event.stopImmediatePropagation();
        close(true);
      } else if (typed) {
        // An enabled item's key presses it; any other
        // typed key stops here so it never reaches the terminal or composer.
        event.preventDefault();
        event.stopImmediatePropagation();
        if (typed !== "swallow") surface.current?.querySelectorAll<HTMLElement>('[role="menuitem"]')[typed.run]?.click();
      } else if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
        if (nativeContextMenu() || !(event.target instanceof Element)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        const rect = event.target.getBoundingClientRect();
        open(event.target, rect.left, rect.bottom);
      }
    }
    function down(event: PointerEvent) {
      swallowed = null;
      if (event.target instanceof Node && surface.current?.contains(event.target)) return;
      close();
      cancelPress();
      if (nativeContextMenu() || event.pointerType !== "touch" || !event.isPrimary ||
          !(event.target instanceof Element) || !hit(event.target)?.actions.length) return;
      const { pointerId, clientX, clientY, target } = event;
      press = {
        id: pointerId, x: clientX, y: clientY,
        timer: window.setTimeout(() => {
          press = null;
          if (open(target, clientX, clientY, true)) swallowed = { id: pointerId, target, until: Infinity };
        }, 550),
      };
    }
    function move(event: PointerEvent) {
      if (press?.id === event.pointerId &&
          Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) cancelPress();
    }
    function up(event: PointerEvent) {
      if (press?.id === event.pointerId) cancelPress();
      if (swallowed?.id === event.pointerId) swallowed.until = performance.now() + 500;
    }
    function click(event: MouseEvent) {
      if (!swallowed || performance.now() >= swallowed.until || event.detail === 0) return;
      swallowed = null;
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    function resize() {
      cancelPress();
      close();
    }
    document.addEventListener("contextmenu", context, true);
    window.addEventListener("keydown", key, true);
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointermove", move, true);
    document.addEventListener("pointerup", up, true);
    document.addEventListener("pointercancel", up, true);
    document.addEventListener("click", click, true);
    window.addEventListener("resize", resize);
    return () => {
      cancelPress();
      document.removeEventListener("contextmenu", context, true);
      window.removeEventListener("keydown", key, true);
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointermove", move, true);
      document.removeEventListener("pointerup", up, true);
      document.removeEventListener("pointercancel", up, true);
      document.removeEventListener("click", click, true);
      window.removeEventListener("resize", resize);
    };
  }, []);

  useLayoutEffect(() => {
    const element = surface.current;
    if (!element || !menu) return;
    if (!menu.sheet) {
      element.style.left = `${Math.max(8, Math.min(menu.x, innerWidth - element.offsetWidth - 8))}px`;
      element.style.top = `${Math.max(8, Math.min(menu.y, innerHeight - element.offsetHeight - 8))}px`;
    }
    if (!menu.touch) (element.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? element).focus({ preventScroll: true });
  }, [menu]);

  const keys = menu ? menuKeys(menu.actions) : [];
  return createPortal(<>
    {menu && (
      <>
        {menu.sheet && <div className="context-scrim" />}
        <Menu ref={surface} label="Context actions" tabIndex={-1}
          className={menu.sheet ? "context-menu context-sheet" : "context-menu"}>
          {menu.actions.map((item, index) => (
            <MenuItem key={item.label} danger={item.danger} disabled={item.disabled}
              hint={keys[index] && !menu.sheet && !menu.touch ? menuKeyLabel(keys[index]) : undefined}
              aria-keyshortcuts={keys[index] ? menuKeyAria(keys[index]) : undefined} onClick={() => {
              // Resolve again: a row could have changed since the menu opened.
              const action = menu.target.isConnected && menu.anchor.isConnected
                ? menu.resolve().find((current) => current.label === item.label)
                : undefined;
              close(!menu.touch);
              if (!action || item.disabled || action.disabled) return;
              void (async () => {
                try {
                  await item.run();
                } catch (err) {
                  setError(err instanceof Error ? visible(err.message) : "The action failed.");
                }
              })();
            }}>
              <Icon name={item.icon} />
              {item.label}
            </MenuItem>
          ))}
        </Menu>
      </>
    )}
    {error && <ErrorText as="div" className="context-error" role="alert">{error}</ErrorText>}
  </>, document.body);
}
