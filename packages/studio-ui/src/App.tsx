// SPDX-License-Identifier: Apache-2.0
import type { Config } from "@justshipped/sdk";
import { useCallback, useEffect, useRef, useState } from "react";
import { type BundleDetail, type BundleSummary, getBundle, getConfig, listBundles } from "./api.js";
import { KitScreen } from "./kit/KitScreen.js";
import type { AppInfo } from "./kit/Previews.js";
import { editedPaths } from "./kit/pieces.js";
import { RefineScreen } from "./refine/RefineScreen.js";
import { ReviewScreen } from "./review/ReviewScreen.js";
import { parseRoute, type Route, routeHref } from "./routes.js";
import { Settings } from "./settings/Settings.js";
import { Rail, type Theme } from "./shell/Rail.js";
import { type Announce, errorMessage } from "./util.js";

export { parseRoute };

const THEME_KEY = "justshipped.theme";

/** What the shell shows about the app, from the config. */
function infoFrom(config: Config): AppInfo {
  const colors = config.brand?.colors ?? {};
  return {
    ...(config.app.name ? { name: config.app.name } : {}),
    ...(config.app.site ? { site: config.app.site } : {}),
    ...(colors.ink ? { ink: colors.ink } : {}),
    ...(colors.accent ? { accent: colors.accent } : {}),
    ...(config.model.provider ? { provider: config.model.provider } : {}),
    pictures: config.outputs.images.backdrop !== undefined,
    brandSet:
      config.brand?.logo !== undefined ||
      Object.values(colors).some((value) => value !== undefined) ||
      Object.values(config.brand?.fonts ?? {}).some((value) => value !== undefined),
  };
}

function storedTheme(): Theme {
  try {
    return localStorage.getItem(THEME_KEY) === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}

/** The route the hash names, written back in its current form when it used an older one. */
function currentRoute(): Route {
  const route = parseRoute(window.location.hash);
  const canonical = routeHref(route);
  const hash = window.location.hash || "#/";
  if (route.view !== "home" && hash !== canonical) {
    window.history.replaceState(null, "", canonical);
  }
  return route;
}

export function App() {
  const [route, setRoute] = useState(currentRoute);
  const [theme, setTheme] = useState<Theme>(storedTheme);
  const [status, setStatus] = useState("");
  const [bundles, setBundles] = useState<BundleSummary[]>();
  const [bundlesError, setBundlesError] = useState<string>();
  const [info, setInfo] = useState<AppInfo>({});
  const clear = useRef<ReturnType<typeof setTimeout>>(undefined);
  const announce = useCallback<Announce>((message) => {
    setStatus(message);
    clearTimeout(clear.current);
    clear.current = setTimeout(() => setStatus(""), 6000);
  }, []);

  useEffect(() => {
    const onHashChange = () => setRoute(currentRoute());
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

  const loadBundles = useCallback(async () => {
    try {
      setBundles(await listBundles());
      setBundlesError(undefined);
    } catch (error) {
      setBundlesError(errorMessage(error));
    }
  }, []);

  useEffect(() => {
    void loadBundles();
    let current = true;
    getConfig()
      .then((config) => {
        if (current) setInfo(infoFrom(config));
      })
      .catch(() => {
        // The release's own app name is used instead.
      });
    return () => {
      current = false;
    };
  }, [loadBundles]);

  useEffect(() => () => clearTimeout(clear.current), []);

  // The home route opens the newest release's kit.
  const first = bundles?.[0]?.version;
  useEffect(() => {
    if (route.view !== "home" || first === undefined) return;
    const next: Route = { view: "kit", version: first };
    window.history.replaceState(null, "", routeHref(next));
    setRoute(next);
  }, [route.view, first]);

  const version = "version" in route ? route.version : undefined;
  const published = bundles?.find((bundle) => bundle.version === version)?.published ?? false;

  return (
    <div className="app">
      {/* A button, not a link to #main: the hash is the route, and changing it would leave the release. */}
      <button
        type="button"
        className="skip-link"
        onClick={() => document.getElementById("main")?.focus()}
      >
        Skip to content
      </button>
      <Rail
        route={route}
        bundles={bundles}
        bundlesError={bundlesError}
        appName={info.name}
        provider={info.provider}
        theme={theme}
        onTheme={setTheme}
      />
      <main id="main" tabIndex={-1} className="main">
        {route.view === "settings" ? (
          <Settings
            announce={announce}
            onSaved={(config) => setInfo(infoFrom(config))}
            {...(route.section ? { section: route.section } : {})}
          />
        ) : version !== undefined ? (
          <ReleaseView
            key={version}
            version={version}
            route={route}
            published={published}
            info={info}
            onShared={() => void loadBundles()}
            announce={announce}
          />
        ) : (
          <Home bundles={bundles} error={bundlesError} />
        )}
      </main>
      <output className="status" aria-live="polite">
        {status}
      </output>
    </div>
  );
}

function Home({
  bundles,
  error,
}: {
  bundles: BundleSummary[] | undefined;
  error: string | undefined;
}) {
  return (
    <div className="page">
      {error ? (
        <>
          <h1>Could not load the releases</h1>
          <p className="error">{error}</p>
        </>
      ) : bundles === undefined ? (
        <p className="muted">Loading…</p>
      ) : (
        <>
          <h1>No releases yet</h1>
          <p className="sub">
            Run <code>justshipped generate</code> in your repository. Each release shows up here
            with its launch kit.
          </p>
        </>
      )}
    </div>
  );
}

interface ReleaseViewProps {
  version: string;
  route: Route;
  published: boolean;
  info: AppInfo;
  onShared: () => void;
  announce: Announce;
}

function ReleaseView({ version, route, published, info, onShared, announce }: ReleaseViewProps) {
  const [detail, setDetail] = useState<BundleDetail>();
  const [error, setError] = useState<string>();
  const [edited, setEdited] = useState<ReadonlySet<string>>(new Set());
  // Lives here, not in the review screen, so it survives a visit to the kit.
  const [pendingRewrite, setPendingRewrite] = useState(false);
  // The language the kit and the refine screen show; the release's first until one is picked.
  const [language, setLanguage] = useState<string>();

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

  useEffect(() => {
    if (!detail) return;
    let current = true;
    void editedPaths(detail.release, detail.files).then((paths) => {
      if (current) setEdited(paths);
    });
    return () => {
      current = false;
    };
  }, [detail]);

  // A new screen starts at the top.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the screen changes
  useEffect(() => {
    if (document.scrollingElement) document.scrollingElement.scrollTop = 0;
  }, [route.view, route.view === "refine" ? route.piece : ""]);

  const failed = error && (
    <p className="error banner">
      Could not load this release: {error}{" "}
      <button type="button" className="sm" onClick={() => void reload()}>
        Try again
      </button>
    </p>
  );

  if (!detail) {
    return (
      <div className="page">
        {failed}
        {!error && <p className="muted">Loading…</p>}
      </div>
    );
  }

  const { release, files } = detail;
  return (
    <>
      {failed}
      {route.view === "review" ? (
        <ReviewScreen
          version={version}
          release={release}
          info={info}
          pendingRewrite={pendingRewrite}
          onPendingRewrite={setPendingRewrite}
          onChanged={reload}
          announce={announce}
        />
      ) : route.view === "refine" ? (
        <RefineScreen
          version={version}
          pieceId={route.piece}
          release={release}
          files={files}
          language={language ?? release.languages[0] ?? ""}
          onLanguage={setLanguage}
          edited={edited}
          stale={error !== undefined}
          info={info}
          onChanged={reload}
          announce={announce}
        />
      ) : (
        <KitScreen
          version={version}
          release={release}
          files={files}
          language={language ?? release.languages[0] ?? ""}
          onLanguage={setLanguage}
          edited={edited}
          published={published}
          info={info}
          onShared={onShared}
          announce={announce}
        />
      )}
    </>
  );
}
