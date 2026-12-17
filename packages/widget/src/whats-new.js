// SPDX-License-Identifier: Apache-2.0
// Just Shipped's "What's new" widget, from the changelog site `justshipped site` builds:
//   <script src="https://pebble.example.com/changelog/widget/whats-new.js" defer></script>
//   <justshipped-whats-new src="https://pebble.example.com/changelog/whats-new.json"></justshipped-whats-new>
// It reads that one file, sent without cookies or a referrer, and nothing else. Its text is only
// ever set as text, never parsed as HTML. The last version seen is kept in localStorage on this
// device to show an unread dot; nothing is sent anywhere.
// The host page may say which parts of the app this person uses, and the widget puts the news
// about them first (or shows only that) on this device:
//   WhatsNew.mount(el, { areas: ["streaks"], role: "coach", only: true })
// or <justshipped-whats-new areas="streaks reminders" reader-role="coach" only>. The areas and
// the role are not sent anywhere.
(() => {
  const NAME = "justshipped-whats-new";
  if (typeof customElements === "undefined" || customElements.get(NAME)) return;
  const KEY = "justshipped-whats-new:";
  const CSS = `
:host { position: relative; display: inline-block; font: inherit; color: inherit;
  --jsw-ink: #1d2125; --jsw-paper: #ffffff; --jsw-accent: #3a6fd8; }
:host([hidden]), [hidden] { display: none !important; }
button { display: inline-flex; align-items: center; gap: 0.4em; font: inherit; color: inherit;
  background: transparent; border: 1px solid currentColor; border-radius: 999px;
  padding: 0.3em 0.8em; cursor: pointer; }
button:focus-visible, a:focus-visible, h2:focus-visible { outline: 3px solid var(--jsw-accent);
  outline-offset: 2px; }
.dot { width: 0.55em; height: 0.55em; border-radius: 50%; background: var(--jsw-accent); }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%);
  white-space: nowrap; }
.panel { position: absolute; z-index: 2147483000; top: calc(100% + 0.5em); right: 0;
  width: min(22rem, 90vw); max-height: min(28rem, 70vh); overflow: auto; text-align: start;
  padding: 0.75em 1em; border-radius: 0.75em; color: var(--jsw-ink);
  background: var(--jsw-paper); border: 1px solid color-mix(in srgb, var(--jsw-ink) 20%, transparent);
  box-shadow: 0 0.5em 2em rgb(0 0 0 / 0.18); line-height: 1.45; }
h2 { font-size: 1.05em; margin: 0.1em 0 0.5em; }
h3 { font-size: 1em; margin: 0.9em 0 0.1em; }
time { font-size: 0.85em; opacity: 0.75; }
.summary { display: block; }
ul { margin: 0.3em 0 0; padding-inline-start: 1.1em; }
li { margin: 0.25em 0; }
a { color: inherit; text-decoration-color: var(--jsw-accent); }
.all { display: block; margin-top: 0.9em; font-size: 0.9em; }
@media (prefers-color-scheme: dark) {
  .panel { color: var(--jsw-paper); background: var(--jsw-ink);
    border-color: color-mix(in srgb, var(--jsw-paper) 25%, transparent); }
}`;
  let count = 0;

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

  /** An absolute http(s) URL, or null. */
  function httpUrl(value, base) {
    try {
      const url = new URL(String(value), base);
      return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
    } catch {
      return null;
    }
  }

  function text(value) {
    return typeof value === "string" ? value : "";
  }

  // @include areas.js

  /**
   * The entries of a `whats-new.json` (version 1, before items had areas, 2, before they had
   * roles, 3, or a later one: only the fields read here are used, so a later version that adds
   * fields still shows), or null when it is not one. With `areas` or a `role`, each entry's items
   * about them (touching one of the areas or carrying the role) come first; with `only` too, the
   * rest are left out, and so is an entry left with none.
   */
  function entriesOf(data, max, areas, role, only) {
    const version = data?.schemaVersion;
    if (!Number.isInteger(version) || version < 1 || !Array.isArray(data.entries)) return null;
    const wanted = new Set(areas);
    const mine = (item) => touches(item, wanted) || (role !== "" && item.roles.includes(role));
    let entries = data.entries
      .filter((entry) => entry && typeof entry.version === "string" && entry.version !== "")
      .map((entry) => ({
        version: entry.version,
        date: text(entry.date),
        title: text(entry.title) || entry.version,
        url: typeof entry.url === "string" ? httpUrl(entry.url) : null,
        items: (Array.isArray(entry.items) ? entry.items : [])
          .filter((item) => item && typeof item.title === "string")
          .map((item) => ({
            title: item.title,
            summary: text(item.summary),
            areas: listOf(Array.isArray(item.areas) ? item.areas : []),
            roles: listOf(Array.isArray(item.roles) ? item.roles : []),
          })),
      }));
    if (wanted.size > 0 || role !== "") {
      entries = entries.map((entry) => ({
        ...entry,
        items: [
          ...entry.items.filter(mine),
          ...(only ? [] : entry.items.filter((item) => !mine(item))),
        ],
      }));
      if (only) entries = entries.filter((entry) => entry.items.length > 0);
    }
    return entries.slice(0, max);
  }

  function seen(key) {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  function remember(key, version) {
    try {
      window.localStorage.setItem(key, version);
    } catch {
      // Storage may be off (private mode, a sandboxed frame): the dot just shows again.
    }
  }

  class WhatsNew extends HTMLElement {
    static get observedAttributes() {
      return ["areas", "reader-role", "only"];
    }

    /** The areas this person uses, from `mount` or the `areas` attribute. */
    get areas() {
      return this.areaList ?? listOf(this.getAttribute("areas") || "");
    }

    set areas(value) {
      this.areaList = value === undefined || value === null ? undefined : listOf(value);
      this.render();
    }

    /**
     * This person's role (`coach`), from `mount` or the `reader-role` attribute (`role` on the
     * element is its ARIA role, left alone, so this property is `readerRole`), or "" for none.
     */
    get readerRole() {
      return this.givenRole ?? listOf(this.getAttribute("reader-role") || "")[0] ?? "";
    }

    set readerRole(value) {
      this.givenRole =
        value === undefined || value === null ? undefined : (listOf(String(value))[0] ?? "");
      this.render();
    }

    /** Whether to leave out the news about other areas and roles. */
    get only() {
      return this.onlyMine ?? this.hasAttribute("only");
    }

    set only(value) {
      this.onlyMine = value === undefined || value === null ? undefined : Boolean(value);
      this.render();
    }

    attributeChangedCallback() {
      this.render();
    }

    connectedCallback() {
      document.addEventListener("click", this);
      if (this.shadowRoot) return;
      const id = `${NAME}-${++count}`;
      const root = this.attachShadow({ mode: "open" });
      // A constructed sheet needs no 'unsafe-inline' under a Content Security Policy.
      if ("adoptedStyleSheets" in root && typeof CSSStyleSheet === "function") {
        try {
          const sheet = new CSSStyleSheet();
          sheet.replaceSync(CSS);
          root.adoptedStyleSheets = [sheet];
        } catch {
          root.append(el("style", {}, CSS));
        }
      } else {
        root.append(el("style", {}, CSS));
      }
      const label = this.getAttribute("label") || "What's new";
      this.dot = el("span", { class: "dot", part: "dot", hidden: true, "aria-hidden": "true" });
      this.unread = el("span", { class: "sr", hidden: true }, " (new)");
      this.button = el(
        "button",
        {
          type: "button",
          part: "button",
          "aria-expanded": "false",
          "aria-controls": `${id}-panel`,
        },
        el("span", {}, label),
        this.dot,
        this.unread,
      );
      this.heading = el("h2", { id: `${id}-title`, tabindex: "-1" }, label);
      this.list = el("div", {});
      this.all = el(
        "a",
        { class: "all", part: "all" },
        this.getAttribute("all-label") || "All releases",
      );
      this.panel = el(
        "div",
        {
          class: "panel",
          part: "panel",
          id: `${id}-panel`,
          role: "region",
          "aria-labelledby": `${id}-title`,
          hidden: true,
        },
        this.heading,
        this.list,
        this.all,
      );
      this.button.addEventListener("click", () => this.toggle(this.panel.hidden));
      root.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && !this.panel.hidden) {
          event.preventDefault();
          this.toggle(false);
          this.button.focus();
        }
      });
      root.append(this.button, this.panel);
      this.hidden = true;
      this.load();
    }

    disconnectedCallback() {
      document.removeEventListener("click", this);
    }

    /** A click outside the widget closes the panel. */
    handleEvent(event) {
      if (event.type === "click" && !this.panel.hidden && !event.composedPath().includes(this)) {
        this.toggle(false);
      }
    }

    async load() {
      const src = httpUrl(this.getAttribute("src") || "", document.baseURI);
      if (!src) return;
      let data;
      try {
        const response = await fetch(src, { credentials: "omit", referrerPolicy: "no-referrer" });
        if (!response.ok) return;
        data = await response.json();
      } catch {
        return;
      }
      this.feedUrl = src;
      this.feed = data;
      this.render();
    }

    /** Shows the feed read last for the areas and role given now: no new request. */
    render() {
      if (!this.feed || !this.list) return;
      const max = Math.min(
        20,
        Math.max(1, Number.parseInt(this.getAttribute("max") || "3", 10) || 3),
      );
      const entries = entriesOf(this.feed, max, this.areas, this.readerRole, this.only);
      if (!entries || entries.length === 0) {
        this.toggle(false);
        this.hidden = true;
        return;
      }
      this.key = KEY + this.feedUrl;
      // The dot is for the newest release with news this person sees.
      this.latest = entries[0].version;
      this.list.replaceChildren(...entries.map((entry) => this.entry(entry)));
      const all = httpUrl(this.getAttribute("href") || "./", this.feedUrl);
      if (all) this.all.setAttribute("href", all);
      else this.all.hidden = true;
      this.mark(seen(this.key) !== this.latest);
      this.hidden = false;
    }

    entry(entry) {
      const title = entry.url ? el("a", { href: entry.url }, entry.title) : entry.title;
      return el(
        "section",
        {},
        el("h3", {}, title),
        entry.date ? el("time", { datetime: entry.date }, this.date(entry.date)) : null,
        entry.items.length === 0
          ? null
          : el(
              "ul",
              {},
              ...entry.items.map((item) =>
                el(
                  "li",
                  {},
                  el("strong", {}, item.title),
                  item.summary ? el("span", { class: "summary" }, item.summary) : null,
                ),
              ),
            ),
      );
    }

    /** `2026-05-04` as `May 4, 2026` in the page's language, else as it is. */
    date(iso) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
      const lang = this.closest("[lang]")?.getAttribute("lang") || navigator.language || undefined;
      try {
        return new Intl.DateTimeFormat(lang, { dateStyle: "long", timeZone: "UTC" }).format(
          new Date(`${iso}T00:00:00Z`),
        );
      } catch {
        return iso;
      }
    }

    mark(unread) {
      this.dot.hidden = !unread;
      this.unread.hidden = !unread;
      this.toggleAttribute("unread", unread);
    }

    toggle(open) {
      this.panel.hidden = !open;
      this.button.setAttribute("aria-expanded", String(open));
      if (!open) return;
      if (this.latest) remember(this.key, this.latest);
      this.mark(false);
      this.heading.focus();
    }
  }

  customElements.define(NAME, WhatsNew);

  /**
   * Shows the widget in `target` (or sets up `target` when it is the widget) with `options`:
   * `src`, `label`, `allLabel`, `href` and `max` as the attributes, and `areas` (the ids of the
   * parts of the app this person uses), `role` (this person's role) and `only`. Everything stays
   * on this device.
   */
  function mount(target, options) {
    const given = options || {};
    const own = target instanceof WhatsNew;
    const node = own ? target : document.createElement(NAME);
    if (!own) {
      for (const [name, key] of [
        ["src", "src"],
        ["label", "label"],
        ["all-label", "allLabel"],
        ["href", "href"],
        ["max", "max"],
      ]) {
        if (given[key] !== undefined && given[key] !== null)
          node.setAttribute(name, String(given[key]));
      }
    }
    if (given.areas !== undefined) node.areas = given.areas;
    if (given.role !== undefined) node.readerRole = given.role;
    if (given.only !== undefined) node.only = given.only;
    if (!own) target.append(node);
    return node;
  }

  WhatsNew.mount = mount;
  if (typeof window !== "undefined" && !("WhatsNew" in window)) window.WhatsNew = { mount };
})();
