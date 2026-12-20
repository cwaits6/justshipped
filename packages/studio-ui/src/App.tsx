// SPDX-License-Identifier: Apache-2.0
import type { Config } from "@justshipped/sdk";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type BundleDetail,
  type BundleSummary,
  getBundle,
  getConfig,
  getReviews,
  getRoundup,
  listBundles,
  listRoundups,
  type Reviews,
  type RoundupSummary,
  render,
} from "./api.js";
import { KitScreen } from "./kit/KitScreen.js";
import type { AppInfo } from "./kit/Previews.js";
import { editedPaths } from "./kit/pieces.js";
import { UndrawnContext, type UndrawnState } from "./kit/Undrawn.js";
import { NewRelease } from "./NewRelease.js";
import { RefineScreen } from "./refine/RefineScreen.js";
import { ReviewScreen } from "./review/ReviewScreen.js";
import {
  type RoundupInfo,
  roundupInfo,
  roundupKey,
  roundupName,
  roundupRelease,
} from "./roundup.js";
import { kitHref, parseRoute, type Route, routeHref } from "./routes.js";
import { Settings } from "./settings/Settings.js";
import { ConfigNotice, useConfigNotice } from "./shell/ConfigNotice.js";
import { Rail, type Theme } from "./shell/Rail.js";
import { TemplateEditor } from "./templates/TemplateEditor.js";
import { TemplatesScreen } from "./templates/TemplatesScreen.js";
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
  const [roundups, setRoundups] = useState<RoundupSummary[]>();
  const [info, setInfo] = useState<AppInfo>({});
  // The settings as the page loaded them: what the kit compares the release's pieces with.
  const [config, setConfig] = useState<Config>();
  const settingsSaved = useRef(false);
  const notice = useConfigNotice();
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
    // Roundups are listed beside the releases; without them the releases still show.
    const listed = listRoundups().then(setRoundups, () => setRoundups(undefined));
    try {
      setBundles(await listBundles());
      setBundlesError(undefined);
    } catch (error) {
      setBundlesError(errorMessage(error));
    }
    await listed;
  }, []);

  useEffect(() => {
    void loadBundles();
    let current = true;
    getConfig()
      .then((loaded) => {
        // Settings saved before this answer came hold the newer config.
        if (!current || loaded === undefined || settingsSaved.current) return;
        setInfo(infoFrom(loaded));
        setConfig(loaded);
      })
      .catch(() => {
        // The release's own app name is used instead.
      });
    return () => {
      current = false;
    };
  }, [loadBundles]);

  useEffect(() => () => clearTimeout(clear.current), []);

  // The home route opens the newest release's kit; with no release yet, the newest roundup's.
  const newestRoundup = roundups?.[0]?.name;
  const first =
    bundles?.[0]?.version ??
    (bundles !== undefined && newestRoundup !== undefined ? roundupKey(newestRoundup) : undefined);
  useEffect(() => {
    if (route.view !== "home" || first === undefined) return;
    const next: Route = { view: "kit", version: first };
    window.history.replaceState(null, "", routeHref(next));
    setRoute(next);
  }, [route.view, first]);

  const version = "version" in route ? route.version : undefined;
  const roundup = version === undefined ? undefined : roundupName(version);
  const published =
    (roundup === undefined
      ? bundles?.find((bundle) => bundle.version === version)?.published
      : roundups?.find((summary) => summary.name === roundup)?.published) ?? false;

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
        roundups={roundups}
        appName={info.name}
        provider={info.provider}
        theme={theme}
        onTheme={setTheme}
      />
      <main id="main" tabIndex={-1} className="main">
        {notice.changed !== undefined && (
          <ConfigNotice file={notice.changed} onDismiss={notice.dismiss} />
        )}
        {route.view === "new" ? (
          <NewRelease
            announce={announce}
            onMade={(made) => {
              void loadBundles();
              window.location.hash = kitHref(made);
            }}
            onMadeElsewhere={() => void loadBundles()}
          />
        ) : route.view === "templates" ? (
          <TemplatesScreen />
        ) : route.view === "template" ? (
          <TemplateEditor
            key={`${route.name}/${route.from ?? ""}`}
            name={route.name}
            {...(route.from ? { from: route.from } : {})}
            announce={announce}
          />
        ) : route.view === "settings" ? (
          <Settings
            announce={announce}
            onSaved={(saved) => {
              settingsSaved.current = true;
              setInfo(infoFrom(saved));
              setConfig(saved);
            }}
            {...(route.section ? { section: route.section } : {})}
          />
        ) : version !== undefined ? (
          <ReleaseView
            key={version}
            version={version}
            route={route}
            published={published}
            info={info}
            config={config}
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
            Start the first one here, or run <code>justshipped generate</code> in your repository.
            Each release shows up here with its launch kit.
          </p>
          <p>
            <a className="btn primary" href={routeHref({ view: "new" })}>
              New release
            </a>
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
  /** The settings, when they could be read: the kit offers to write a piece turned on in them. */
  config?: Config | undefined;
  onShared: () => void;
  announce: Announce;
}

/** A release's detail, or a roundup's read as one, with what the kit says about the roundup. */
type Detail = BundleDetail & { roundup?: RoundupInfo };

async function loadDetail(version: string): Promise<Detail> {
  const name = roundupName(version);
  if (name === undefined) return getBundle(version);
  const { roundup, files } = await getRoundup(name);
  return { release: roundupRelease(roundup), files, roundup: roundupInfo(roundup) };
}

function ReleaseView({
  version,
  route,
  published,
  info,
  config,
  onShared,
  announce,
}: ReleaseViewProps) {
  const [detail, setDetail] = useState<Detail>();
  const [error, setError] = useState<string>();
  // Comments and approvals; without them the kit and refine screens still work.
  const [reviews, setReviews] = useState<Reviews>();
  const [edited, setEdited] = useState<ReadonlySet<string>>(new Set());
  // Lives here, not in the review screen, so it survives a visit to the kit.
  const [pendingRewrite, setPendingRewrite] = useState(false);
  // The language the kit and the refine screen show; the release's first until one is picked.
  const [language, setLanguage] = useState<string>();

  const reload = useCallback(async () => {
    // Reviews that cannot be read leave the kit as it was without them.
    const reviewed = Promise.resolve()
      .then(() => getReviews(version))
      .then(
        (loaded) => setReviews(loaded ?? undefined),
        () => setReviews(undefined),
      );
    try {
      setDetail(await loadDetail(version));
      setError(undefined);
    } catch (caught) {
      setError(errorMessage(caught));
    }
    await reviewed;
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
      Could not load this {roundupName(version) === undefined ? "release" : "roundup"}: {error}{" "}
      <button type="button" className="sm" onClick={() => void reload()}>
        Try again
      </button>
    </p>
  );

  // Images with details and no picture: shown as "Not drawn yet", with a button that draws one.
  const undrawn = useMemo<UndrawnState>(
    () => ({
      paths: new Set(detail?.undrawn ?? []),
      draw: async (path) => {
        await render(version, [path]);
        await reload();
      },
    }),
    [detail, version, reload],
  );

  if (!detail) {
    return (
      <div className="page">
        {failed}
        {!error && <p className="muted">Loading…</p>}
      </div>
    );
  }

  const { release, files, roundup } = detail;
  return (
    <UndrawnContext.Provider value={undrawn}>
      {failed}
      {route.view === "review" && roundup === undefined ? (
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
          {...(roundup === undefined ? {} : { roundup })}
          {...(reviews === undefined ? {} : { reviews })}
          onReviews={setReviews}
          info={info}
          onChanged={reload}
          announce={announce}
        />
      ) : (
        <KitScreen
          onReviews={setReviews}
          version={version}
          release={release}
          files={files}
          language={language ?? release.languages[0] ?? ""}
          onLanguage={setLanguage}
          edited={edited}
          published={published}
          {...(roundup === undefined ? {} : { roundup })}
          {...(reviews === undefined ? {} : { reviews })}
          info={info}
          config={config}
          onShared={onShared}
          onChanged={reload}
          announce={announce}
        />
      )}
    </UndrawnContext.Provider>
  );
}
