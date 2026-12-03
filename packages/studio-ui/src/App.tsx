// SPDX-License-Identifier: Apache-2.0
import { useCallback, useEffect, useState } from "react";
import logoOnDark from "../../../brand/logo-on-dark.svg";
import logoOnLight from "../../../brand/logo-on-light.svg";
import { type BundleDetail, getBundle } from "./api.js";
import { ChangelogEditor } from "./changelog/ChangelogEditor.js";
import { ExportPublish } from "./publish/ExportPublish.js";
import { ReleasesList, releaseHref } from "./releases/ReleasesList.js";
import { Settings } from "./settings/Settings.js";
import { SocialTab } from "./social/SocialTab.js";
import { SortingBoard } from "./sorting/SortingBoard.js";
import { type Announce, errorMessage } from "./util.js";

const TABS = [
  { id: "sorting", label: "Sorting" },
  { id: "changelog", label: "Changelog" },
  { id: "social", label: "Social" },
  { id: "export", label: "Export and publish" },
] as const;
type TabId = (typeof TABS)[number]["id"];

type Theme = "dark" | "light";
const THEME_KEY = "justshipped.theme";

interface Route {
  version?: string;
  tab: TabId;
  settings?: true;
}

export function parseRoute(hash: string): Route {
  const [, section, version, tab] = hash.replace(/^#/, "").split("/");
  if (section === "settings") return { tab: "sorting", settings: true };
  if (section !== "releases" || !version) return { tab: "sorting" };
  let decoded: string;
  try {
    decoded = decodeURIComponent(version);
  } catch {
    // A malformed percent escape names no release: show the list.
    return { tab: "sorting" };
  }
  return {
    version: decoded,
    tab: TABS.find((candidate) => candidate.id === tab)?.id ?? "sorting",
  };
}

function storedTheme(): Theme {
  try {
    return localStorage.getItem(THEME_KEY) === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}

export function App() {
  const [route, setRoute] = useState(() => parseRoute(window.location.hash));
  const [theme, setTheme] = useState<Theme>(storedTheme);
  const [status, setStatus] = useState("");
  const announce = useCallback<Announce>((message) => setStatus(message), []);

  useEffect(() => {
    const onHashChange = () => setRoute(parseRoute(window.location.hash));
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      // Storage can be unavailable; the choice then lasts for this visit only.
    }
  }, [theme]);

  return (
    <>
      {/* A button, not a link to #main: the hash is the route, and changing it would leave the release. */}
      <button
        type="button"
        className="skip-link"
        onClick={() => document.getElementById("main")?.focus()}
      >
        Skip to content
      </button>
      <header className="app-header">
        <a href="#/" className="logo-link">
          <img
            src={theme === "dark" ? logoOnDark : logoOnLight}
            alt="Just Shipped studio"
            height="28"
          />
        </a>
        <nav aria-label="Main">
          <a href="#/" aria-current={route.version || route.settings ? undefined : "page"}>
            Releases
          </a>
          <a href="#/settings" aria-current={route.settings ? "page" : undefined}>
            Settings
          </a>
        </nav>
        <button type="button" onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>
          {theme === "dark" ? "Light mode" : "Dark mode"}
        </button>
      </header>
      <main id="main" tabIndex={-1}>
        {route.settings ? (
          <Settings announce={announce} />
        ) : route.version ? (
          <ReleaseView
            key={route.version}
            version={route.version}
            tab={route.tab}
            announce={announce}
          />
        ) : (
          <ReleasesList />
        )}
      </main>
      <output className="status" aria-live="polite">
        {status}
      </output>
    </>
  );
}

interface ReleaseViewProps {
  version: string;
  tab: TabId;
  announce: Announce;
}

function ReleaseView({ version, tab, announce }: ReleaseViewProps) {
  const [detail, setDetail] = useState<BundleDetail>();
  const [error, setError] = useState<string>();
  // Lives here, not in the board, so it survives a visit to another tab.
  const [pendingRewrite, setPendingRewrite] = useState(false);

  const reload = useCallback(async () => {
    try {
      setDetail(await getBundle(version));
      setError(undefined);
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }, [version]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const changelogPath = detail?.release.outputs.changelog.path;

  return (
    <>
      <h1>
        {detail?.release.app ? `${detail.release.app} ` : ""}
        <span className="mono">{version}</span>
      </h1>
      <nav aria-label="Release" className="tabs">
        {TABS.map(({ id, label }) => (
          <a
            key={id}
            href={releaseHref(version, id)}
            aria-current={tab === id ? "page" : undefined}
          >
            {label}
          </a>
        ))}
      </nav>
      {error && (
        <p className="error">
          Could not load this release: {error}{" "}
          <button type="button" onClick={() => void reload()}>
            Try again
          </button>
        </p>
      )}
      {!detail && !error && <p>Loading…</p>}
      {detail && tab === "sorting" && (
        <SortingBoard
          version={version}
          release={detail.release}
          pendingRewrite={pendingRewrite}
          onPendingRewrite={setPendingRewrite}
          onChanged={reload}
          announce={announce}
        />
      )}
      {detail && tab === "changelog" && changelogPath !== undefined && (
        <ChangelogEditor
          version={version}
          path={changelogPath}
          source={detail.files[changelogPath] ?? ""}
          stale={error !== undefined}
          onChanged={reload}
          announce={announce}
        />
      )}
      {detail && tab === "social" && (
        <SocialTab
          version={version}
          release={detail.release}
          files={detail.files}
          onChanged={reload}
          announce={announce}
        />
      )}
      {tab === "export" && <ExportPublish version={version} announce={announce} />}
    </>
  );
}
