// SPDX-License-Identifier: Apache-2.0
// The changelog site's search box and filters, from `justshipped site` (`assets/search.js`). It
// works over the releases the index page already lists: nothing is fetched, kept or sent, and
// text is only ever set as text, never parsed as HTML. Without it the page reads the same.
// The choice lives in the page's address (`?q=&area=&version=&month=`) so a filtered view can be
// linked; a value the page does not have is ignored.
(() => {
  const list = document.querySelector("ol.releases[data-search]");
  if (!list || typeof URLSearchParams === "undefined") return;

  // @include areas.js

  const MAX_QUERY = 200;
  const FILTERS = ["area", "version", "month"];
  const MONTH = /^\d{4}-(?:0[1-9]|1[0-2])$/;
  const lang = usableLocale(document.documentElement.getAttribute("lang") || undefined);
  const wanted = new Set(listOf(list.getAttribute("data-filters") || ""));

  /** An element with attributes and text children, never parsed as HTML. */
  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(attrs || {})) {
      if (value !== undefined && value !== null && value !== false)
        node.setAttribute(name, String(value));
    }
    for (const child of children) {
      if (child !== undefined && child !== null) node.append(child);
    }
    return node;
  }

  /** The page's language if `Intl` knows it; a tag such as `en-abc` passes the config but throws. */
  function usableLocale(tag) {
    try {
      return tag && Intl.getCanonicalLocales(tag).length ? tag : undefined;
    } catch {
      return undefined;
    }
  }

  function lower(value) {
    return String(value || "").toLocaleLowerCase(lang);
  }

  /** The release line a version is on: `2` for 2.1.0 (shown as 2.x), else the whole version. */
  function lineOf(version) {
    const major = /^(v?\d+)\./.exec(version);
    return major ? major[1] : version;
  }

  /** Whether `version` is `value` or a version under it at a dot (`2.1` holds 2.1.0, not 2.10). */
  function inLine(version, value) {
    return version === value || version.startsWith(`${value}.`);
  }

  function monthName(month) {
    try {
      return new Intl.DateTimeFormat(lang, {
        year: "numeric",
        month: "long",
        timeZone: "UTC",
      }).format(new Date(`${month}-01T00:00:00Z`));
    } catch {
      return month;
    }
  }

  const releases = Array.from(list.children)
    .filter((node) => node.tagName === "LI")
    .map((node) => {
      const month = node.getAttribute("data-month") || "";
      return {
        node,
        version: node.getAttribute("data-version") || "",
        month: MONTH.test(month) ? month : "",
        title: lower(node.querySelector("h2")?.textContent),
        items: Array.from(node.querySelectorAll(".items > li")).map((item) => ({
          node: item,
          areas: listOf(item.getAttribute("data-areas") || ""),
          text: lower(item.textContent),
        })),
      };
    });

  // The names a person reads for each area, in the config's order.
  const names = new Map();
  const template = document.querySelector("template.search-areas");
  if (template && "content" in template) {
    for (const node of template.content.querySelectorAll("[data-area]")) {
      const id = node.getAttribute("data-area");
      if (id && !names.has(id)) names.set(id, node.textContent || id);
    }
  }

  /** Each filter's choices as [value, label], in the order they are offered. */
  function choicesOf(filter) {
    const seen = new Map();
    if (filter === "area") {
      const used = new Set(releases.flatMap((release) => release.items.flatMap((i) => i.areas)));
      for (const [id, name] of names) if (used.has(id)) seen.set(id, name);
      for (const id of [...used].sort()) if (!seen.has(id)) seen.set(id, id);
    } else if (filter === "version") {
      for (const { version } of releases) {
        if (version === "") continue;
        const line = lineOf(version);
        if (!seen.has(line)) seen.set(line, line === version ? version : `${line}.x`);
      }
    } else {
      for (const { month } of releases)
        if (month && !seen.has(month)) seen.set(month, monthName(month));
    }
    return [...seen];
  }

  const ALL = { area: "All areas", version: "All versions", month: "All months" };
  const LABEL = { area: "Area", version: "Version", month: "Month" };

  // In the order the site lists them. A filter with one choice is kept aside: it shows only when
  // the address picks it (such as `?version=1.1` on a site whose releases are all 1.x).
  const fields = new Map();
  const lone = new Set();
  for (const filter of wanted) {
    if (!FILTERS.includes(filter)) continue;
    const choices = choicesOf(filter);
    if (choices.length === 0) continue;
    if (choices.length === 1) lone.add(filter);
    const select = el(
      "select",
      { id: `search-${filter}`, name: filter },
      el("option", { value: "" }, ALL[filter]),
      ...choices.map(([value, label]) => el("option", { value }, label)),
    );
    fields.set(filter, select);
  }

  /** Whether the address's `version` holds at least one release on the page. */
  function knownVersion(value) {
    return releases.some((release) => inLine(release.version, value));
  }

  /** The address's one value for `key`, or "" when it is missing, repeated or not offered. */
  function fromAddress(params, key) {
    const values = params.getAll(key);
    if (values.length !== 1) return "";
    const value = values[0];
    if (key === "q") return value.trim().slice(0, MAX_QUERY);
    const select = fields.get(key);
    if (!select) return "";
    if (Array.from(select.options).some((option) => option.value === value && value !== ""))
      return value;
    if (key === "version" && /^v?\d+(?:\.\d+)+$/.test(value) && knownVersion(value)) {
      // A finer line than the offered ones, such as 2.1: offered for as long as it is chosen.
      select.append(el("option", { value }, `${value}.x`));
      return value;
    }
    return "";
  }

  const params = new URLSearchParams(location.search);
  for (const [filter, select] of fields) {
    select.value = fromAddress(params, filter);
    if (lone.has(filter) && select.value === "") fields.delete(filter);
  }

  const query = el("input", {
    type: "search",
    id: "search-q",
    name: "q",
    autocomplete: "off",
    spellcheck: "false",
    maxlength: String(MAX_QUERY),
  });
  const clear = el("button", { type: "button", class: "search-clear" }, "Clear");
  const status = el("p", { class: "search-status", role: "status", "aria-live": "polite" });
  const form = el(
    "form",
    { class: "search", role: "search", "aria-label": "Search releases" },
    el("div", { class: "search-field" }, el("label", { for: "search-q" }, "Search"), query),
    ...[...fields].map(([filter, select]) =>
      el(
        "div",
        { class: "search-field" },
        el("label", { for: `search-${filter}` }, LABEL[filter]),
        select,
      ),
    ),
    clear,
  );

  function state() {
    const now = { q: query.value.trim().slice(0, MAX_QUERY) };
    for (const [filter, select] of fields) now[filter] = select.value;
    return now;
  }

  function apply() {
    const now = state();
    const words = lower(now.q).split(/\s+/).filter(Boolean);
    const areas = new Set(now.area ? [now.area] : []);
    let shown = 0;
    for (const release of releases) {
      let keep =
        (!now.version || inLine(release.version, now.version)) &&
        (!now.month || release.month === now.month);
      const titleMatches = words.every((word) => release.title.includes(word));
      let items = 0;
      for (const item of release.items) {
        const show =
          keep &&
          (areas.size === 0 || touches(item, areas)) &&
          (titleMatches ||
            words.every((word) => item.text.includes(word) || release.title.includes(word)));
        item.node.hidden = !show;
        if (show) items++;
      }
      if (areas.size > 0 || !titleMatches) keep = keep && items > 0;
      release.node.hidden = !keep;
      if (keep) shown++;
    }
    const total = releases.length;
    const active = words.length > 0 || [...fields.values()].some((select) => select.value !== "");
    status.textContent = !active
      ? `${total} ${total === 1 ? "release" : "releases"}`
      : shown === 0
        ? "No release matches. Try fewer words or clear the filters."
        : `${shown} of ${total} ${total === 1 ? "release matches" : "releases match"}`;
    clear.hidden = !active;
    return now;
  }

  /** Puts the choice in the address, so the view can be linked, without loading anything. */
  function remember(now) {
    const params = new URLSearchParams();
    for (const key of ["q", ...FILTERS]) if (now[key]) params.set(key, now[key]);
    const search = params.toString();
    try {
      history.replaceState(
        history.state,
        "",
        `${location.pathname}${search ? `?${search}` : ""}${location.hash}`,
      );
    } catch {
      // A page opened from a file may not be allowed to change its address: the filter still works.
    }
  }

  query.value = fromAddress(params, "q");

  form.addEventListener("submit", (event) => event.preventDefault());
  form.addEventListener("input", () => remember(apply()));
  form.addEventListener("change", () => remember(apply()));
  clear.addEventListener("click", () => {
    query.value = "";
    for (const select of fields.values()) select.value = "";
    remember(apply());
    query.focus();
  });

  list.before(form, status);
  const now = apply();
  // Values the page does not have leave the address now, so a copied link is a clean one.
  if (location.search !== "") remember(now);
})();
