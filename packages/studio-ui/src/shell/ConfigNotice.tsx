// SPDX-License-Identifier: Apache-2.0
// Says when the config file changed on disk since this page loaded. Plans and publishes read
// the file anyway; this is for what the page itself shows from the settings.
import { useCallback, useEffect, useRef, useState } from "react";
import { type ConfigStamp, getConfigStamp } from "../api.js";

/** How often an open, visible page looks at the config file's stamp. */
const CHECK_MS = 10_000;

// The stamps this page's own settings saves left. The server's `byStudio` is true for a save
// from any page, so another open page still shows the notice.
const ownStamps = new Set<string>();
let ownSaving = 0;

/** Runs a settings save from this page, so the file it writes brings this page no notice. */
export async function savedHere<T>(save: () => Promise<T>): Promise<T> {
  ownSaving += 1;
  try {
    const result = await save();
    try {
      const stamp = await getConfigStamp();
      if (stamp?.byStudio === true) ownStamps.add(stamp.stamp);
    } catch {
      // The save is done either way; a later look may then show this page the notice.
    }
    return result;
  } finally {
    ownSaving -= 1;
  }
}

export interface ConfigNoticeState {
  /** The config file's name, while the notice is shown. */
  changed: string | undefined;
  dismiss: () => void;
}

export function useConfigNotice(): ConfigNoticeState {
  const baseline = useRef<string>(undefined);
  const latest = useRef<ConfigStamp>(undefined);
  const asked = useRef(0);
  const [changed, setChanged] = useState<string>();

  const check = useCallback(async () => {
    asked.current += 1;
    const ask = asked.current;
    let stamp: ConfigStamp | undefined;
    try {
      stamp = await getConfigStamp();
    } catch {
      // The server is away: there is nothing to compare, and nothing to say.
      return;
    }
    // A later look was started: its answer is the newer one.
    if (stamp === undefined || ask !== asked.current) return;
    latest.current = stamp;
    if (
      baseline.current === undefined ||
      ownStamps.has(stamp.stamp) ||
      (stamp.byStudio && ownSaving > 0)
    ) {
      // The studio's own save is what the page already shows.
      baseline.current = stamp.stamp;
      return;
    }
    if (stamp.stamp !== baseline.current && stamp.notice) setChanged(stamp.file);
  }, []);

  useEffect(() => {
    void check();
    const onFocus = () => void check();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void check();
    }, CHECK_MS);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [check]);

  const dismiss = useCallback(() => {
    if (latest.current !== undefined) baseline.current = latest.current.stamp;
    setChanged(undefined);
  }, []);

  return { changed, dismiss };
}

export function ConfigNotice({ file, onDismiss }: { file: string; onDismiss: () => void }) {
  return (
    <div className="config-notice" role="status">
      <span>
        Settings changed in <code>{file}</code> since this page opened. Reload to use them.
      </span>
      <button type="button" className="sm" onClick={() => window.location.reload()}>
        Reload
      </button>
      <button type="button" className="ghost sm" onClick={onDismiss}>
        Dismiss
      </button>
    </div>
  );
}
