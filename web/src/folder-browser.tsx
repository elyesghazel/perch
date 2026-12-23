// The folder browser on New task (#75): the sub-folders of the machine the
// daemon runs on, one folder at a time, and the listing hook the folder
// field's autocomplete shares.

import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Icon } from "./icons";
import { basename } from "./model";
import { type Asked, type BrowseFn, type Listing, covers } from "./folder-browse";
import { shortPath } from "./sidebar";
import { Button, IconButton, MenuCheck, MenuHead, MenuItem, MenuNote, Popover, ErrorText } from "./ui";

/** How long typing rests before the daemon is asked. */
const REST = 150;

interface Have {
  asked: Asked;
  listing: Listing;
}

/** The listing for `want`, asked after typing rests and only when the one
 * held doesn't already cover it. Answers that arrive late are dropped. */
export function useListing(browse: BrowseFn | undefined, want: Asked | null) {
  const [have, setHave] = useState<Have | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);
  const held = useRef<Have | null>(null);
  held.current = have;
  const key = want ? `${want.dir}\n${want.prefix}\n${want.hidden}` : "";
  useEffect(() => {
    if (!browse || !want) {
      seq.current++;
      setLoading(false);
      setError(null);
      return;
    }
    if (covers(held.current && { asked: held.current.asked, truncated: held.current.listing.truncated }, want)) {
      setError(null);
      setLoading(false);
      return;
    }
    const mine = ++seq.current;
    setLoading(true);
    const timer = setTimeout(() => {
      browse(want.dir, want.prefix, want.hidden)
        .then((r) => {
          if (mine !== seq.current) return;
          setLoading(false);
          if ("error" in r) setError(r.error);
          else {
            setError(null);
            setHave({ asked: want, listing: r.listing });
          }
        })
        .catch((e: unknown) => {
          if (mine !== seq.current) return;
          setLoading(false);
          setError(String(e));
        });
    }, REST);
    return () => clearTimeout(timer);
    // `want` is read through its key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [browse, key]);
  return { have, error, loading };
}

/** Fit a popover under its anchor to the room really there: capped to the
 * space below (above the phone tab bar and the on-screen keyboard), or opened
 * upward when there is more room above. Sets `data-up` and `max-height` on
 * the element itself, after every render and on resize. */
export function useFit(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      const anchor = el.offsetParent?.getBoundingClientRect();
      if (!anchor) return;
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const gap = 0.25 * rem;
      const edge = 0.5 * rem;
      el.style.maxHeight = "";
      delete el.dataset.up;
      // The phone's sheet is placed by CSS.
      if (getComputedStyle(el).position === "fixed") return;
      const natural = el.offsetHeight;
      const vv = window.visualViewport;
      let bottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
      const tabs = document.querySelector(".ph-tabs")?.getBoundingClientRect();
      if (tabs && tabs.height > 0) bottom = Math.min(bottom, tabs.top);
      const bar = document.querySelector(".statusbar")?.getBoundingClientRect();
      if (bar && bar.height > 0) bottom = Math.min(bottom, bar.top);
      // Also stop at the nearest ancestor that clips or scrolls.
      for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) {
        const o = getComputedStyle(n);
        if (/(auto|scroll|hidden|clip)/.test(o.overflowY)) bottom = Math.min(bottom, n.getBoundingClientRect().bottom);
      }
      const below = bottom - (anchor.bottom - gap) - edge;
      const above = anchor.top - gap - edge;
      if (natural > below && above > below) {
        el.dataset.up = "";
        el.style.maxHeight = `${Math.max(above, 0)}px`;
      } else {
        el.style.maxHeight = `${Math.max(below, 0)}px`;
      }
    };
    fit();
    window.addEventListener("resize", fit);
    window.visualViewport?.addEventListener("resize", fit);
    return () => {
      window.removeEventListener("resize", fit);
      window.visualViewport?.removeEventListener("resize", fit);
    };
  });
}

/** Walk the server's folders: tap one to go in, Up to go out, then use the
 * one shown. Starts in `start`, else the home folder. */
export function FolderBrowser({ browse, env, start, onUse, onBack }: {
  browse: BrowseFn;
  env: string;
  start: string | null;
  onUse(path: string): void;
  onBack(): void;
}) {
  const [dir, setDir] = useState<string | null>(start);
  const [hidden, setHidden] = useState(false);
  const { have, error, loading } = useListing(browse, { dir, prefix: "", hidden });
  const [failedStart, setFailedStart] = useState(false);
  // A start folder that no longer lists falls back to home, once.
  useEffect(() => {
    if (error && dir !== null && !failedStart && !have) {
      setFailedStart(true);
      setDir(null);
    }
  }, [error, dir, failedStart, have]);
  const listing = have && have.asked.hidden === hidden ? have.listing : null;
  const here = listing?.path ?? null;
  const root = useRef<HTMLDivElement>(null);
  useFit(root);
  return (
    <Popover ref={root} className="home-pop fb" role="group" aria-label={`Browse folders on ${env}`}>
      <MenuHead>
        <IconButton label="Back to the folder list" size="small" onClick={onBack}>
          <Icon name="chevLeft" />
        </IconButton>
        <span className="mono" title={here ?? undefined}>
          {here ? shortPath(here) : loading ? "Loading…" : `On ${env}`}
        </span>
      </MenuHead>
      {listing?.parent != null && (
        <MenuItem
          role={undefined}
          icon={<Icon name="arrowUp" />}
          end={<span className="mono faint">{shortPath(listing.parent)}</span>}
          onClick={() => setDir(listing.parent)}
        >
          Up
        </MenuItem>
      )}
      <div className="fb-list">
        {listing?.dirs.map((d) => (
          <MenuItem
            key={d.name}
            role={undefined}
            icon={<Icon name="folder" />}
            end={<Icon name="chevRight" />}
            onClick={() => setDir(`${here === "/" ? "" : here}/${d.name}`)}
          >
            <span className="pop-l">{d.name}</span>
          </MenuItem>
        ))}
        {listing && listing.dirs.length === 0 && <MenuNote className="faint">No folders in here.</MenuNote>}
        {listing?.truncated && <MenuNote className="faint">Only the first folders are listed. Type the path to reach the rest.</MenuNote>}
        {error && (
          <MenuNote role="status">
            <ErrorText as="span">{error}</ErrorText>
          </MenuNote>
        )}
      </div>
      <MenuCheck role="checkbox" checked={hidden} onClick={() => setHidden(!hidden)}>
        Show hidden folders
      </MenuCheck>
      <MenuNote>
        <Button disabled={!here} onClick={() => here && onUse(here)}>
          {here ? `Use ${basename(here) || "/"}` : "Use this folder"}
        </Button>
      </MenuNote>
    </Popover>
  );
}
