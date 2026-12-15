// SPDX-License-Identifier: Apache-2.0
// Says when the config file changed on disk since this page loaded. Plans and publishes read
// the file anyway; this is for what the page itself shows from the settings.
import { useCallback, useEffect, useRef, useState } from "react";
import { type ConfigStamp, getConfigStamp } from "../api.js";

/** How often an open, visible page looks at the config file's stamp. */
const CHECK_MS = 10_000;

export interface ConfigNoticeState {
  /** The config file's name, while the notice is shown. */
  changed: string | undefined;
  dismiss: () => void;
}

export function useConfigNotice(): ConfigNoticeState {
  const baseline = useRef<string>(undefined);
  const latest = useRef<ConfigStamp>(undefined);
  const [changed, setChanged] = useState<string>();

  const check = useCallback(async () => {
    let stamp: ConfigStamp | undefined;
    try {
      stamp = await getConfigStamp();
    } catch {
      // The server is away: there is nothing to compare, and nothing to say.
      return;
    }
    if (stamp === undefined) return;
    latest.current = stamp;
    if (baseline.current === undefined || stamp.byStudio) {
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
