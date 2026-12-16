// SPDX-License-Identifier: Apache-2.0
// The dark rail: the mark, the releases and roundups with their state, the brand kit and settings.
import type { BundleSummary, RoundupSummary } from "../api.js";
import { MoonIcon, PaletteIcon, SettingsIcon, SunIcon } from "../icons.js";
import { shortDate } from "../kit/Previews.js";
import { roundupKey, roundupLabel } from "../roundup.js";
import { kitHref, type Route, routeHref } from "../routes.js";

export type Theme = "dark" | "light";

interface Props {
  route: Route;
  bundles: BundleSummary[] | undefined;
  bundlesError: string | undefined;
  /** Listed under their own heading, only when there is one. */
  roundups?: RoundupSummary[] | undefined;
  appName: string | undefined;
  provider: string | undefined;
  theme: Theme;
  onTheme: (theme: Theme) => void;
}

/**
 * What leaves the computer, said plainly. Only Ollama keeps the AI's work here; every other
 * provider, Claude Code included, sends the text it writes from to that provider.
 */
export function localNote(provider: string | undefined): string {
  return provider === "ollama"
    ? "Runs on this computer, AI included. Nothing is posted until you share."
    : "Runs on this computer. Text goes to your AI provider only when it writes or rewrites; nothing is posted until you share.";
}

export function Rail({
  route,
  bundles,
  bundlesError,
  roundups,
  appName,
  provider,
  theme,
  onTheme,
}: Props) {
  const current = "version" in route ? route.version : undefined;
  const settings = route.view === "settings";
  return (
    <aside className="rail" aria-label="Studio">
      <a className="logo" href="#/">
        <span className="visually-hidden">Just Shipped studio</span>
        <span className="m" aria-hidden="true">
          &gt;
        </span>
        <span aria-hidden="true"> justshipped</span>
        <span className="m cursor" aria-hidden="true">
          _
        </span>
      </a>
      <nav aria-labelledby="rail-releases" className="rail-releases">
        <h2 id="rail-releases" className="rail-label">
          Releases
        </h2>
        {bundlesError && <p className="rail-note">Could not load the releases.</p>}
        {bundles?.length === 0 && <p className="rail-note">No releases yet.</p>}
        <a
          className={`item${route.view === "new" ? " on" : ""}`}
          href={routeHref({ view: "new" })}
          aria-current={route.view === "new" ? "page" : undefined}
        >
          New release
        </a>
        <ul>
          {bundles?.map((bundle) => {
            const on = bundle.version === current;
            return (
              <li key={bundle.version}>
                <a
                  className={`item rel${on ? " on" : ""}`}
                  href={kitHref(bundle.version)}
                  aria-current={on ? "page" : undefined}
                >
                  <b>
                    {appName ? `${appName} ` : ""}
                    <span className="mono">{bundle.version}</span>
                  </b>
                  <small>
                    {!bundle.published && <span className="dot" aria-hidden="true" />}
                    {bundle.published ? "Shared" : "Ready to share"} · {shortDate(bundle.date)}
                  </small>
                </a>
              </li>
            );
          })}
        </ul>
      </nav>
      {roundups !== undefined && roundups.length > 0 && (
        <nav aria-labelledby="rail-roundups" className="rail-releases rail-roundups">
          <h2 id="rail-roundups" className="rail-label">
            Roundups
          </h2>
          <ul>
            {roundups.map((roundup) => {
              const key = roundupKey(roundup.name);
              const on = key === current;
              return (
                <li key={roundup.name}>
                  <a
                    className={`item rel${on ? " on" : ""}`}
                    href={kitHref(key)}
                    aria-current={on ? "page" : undefined}
                  >
                    <b>{roundupLabel(roundup.period)}</b>
                    <small>
                      {!roundup.published && <span className="dot" aria-hidden="true" />}
                      {roundup.published ? "Shared" : "Ready to share"} ·{" "}
                      {shortDate(roundup.date, true)}
                    </small>
                  </a>
                </li>
              );
            })}
          </ul>
        </nav>
      )}
      <div className="spacer" />
      <nav aria-label="Studio settings" className="rail-tools">
        <a
          className={`item${settings && route.section === "brand" ? " on" : ""}`}
          href={routeHref({ view: "settings", section: "brand" })}
          aria-current={settings && route.section === "brand" ? "page" : undefined}
        >
          <PaletteIcon />
          Brand kit
        </a>
        <a
          className={`item${settings && route.section !== "brand" ? " on" : ""}`}
          href={routeHref({ view: "settings" })}
          aria-current={settings && route.section !== "brand" ? "page" : undefined}
        >
          <SettingsIcon />
          Settings
        </a>
        <button
          type="button"
          className="item"
          onClick={() => onTheme(theme === "dark" ? "light" : "dark")}
        >
          {theme === "dark" ? <SunIcon /> : <MoonIcon />}
          {theme === "dark" ? "Light mode" : "Dark mode"}
        </button>
      </nav>
      <p className="local">{localNote(provider)}</p>
    </aside>
  );
}
