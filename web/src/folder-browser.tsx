// The folder browser on New task (#75): the sub-folders of the machine the
// daemon runs on, one folder at a time, and the listing hook the folder
// field's autocomplete shares.

import { useEffect, useRef, useState } from "react";
import { Icon } from "./icons";
import { basename } from "./model";
import { type Asked, type BrowseFn, type Listing, covers } from "./folder-browse";
import { shortPath } from "./sidebar";
import { Button, Checkbox, IconButton, Pressable } from "./ui";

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
  return (
    <div className="pop home-pop" role="group" aria-label={`Browse folders on ${env}`}>
      <div className="pop-in">
        <IconButton label="Back to the folder list" size="small" onClick={onBack}>
          <Icon name="chevLeft" />
        </IconButton>
        <span className="mono" title={here ?? undefined}>
          {here ? shortPath(here) : loading ? "Loading..." : `On ${env}`}
        </span>
      </div>
      {listing?.parent != null && (
        <Pressable className="pop-o" onClick={() => setDir(listing.parent)}>
          <Icon name="arrowUp" />
          Up
          <span className="r mono faint">{shortPath(listing.parent)}</span>
        </Pressable>
      )}
      {listing?.dirs.map((d) => (
        <Pressable key={d.name} className="pop-o" onClick={() => setDir(`${here === "/" ? "" : here}/${d.name}`)}>
          <Icon name="folder" />
          {d.name}
          <Icon name="chevRight" className="r" />
        </Pressable>
      ))}
      {listing && listing.dirs.length === 0 && <p className="pop-f faint">No folders in here.</p>}
      {listing?.truncated && <p className="pop-f faint">Only the first folders are listed. Type the path to reach the rest.</p>}
      {error && (
        <p className="pop-f home-err" role="status">
          {error}
        </p>
      )}
      <label className="pop-o">
        <Checkbox checked={hidden} onChange={(e) => setHidden(e.target.checked)} />
        Show hidden folders
      </label>
      <div className="pop-f">
        <Button disabled={!here} onClick={() => here && onUse(here)}>
          {here ? `Use ${basename(here) || "/"}` : "Use this folder"}
        </Button>
      </div>
    </div>
  );
}
