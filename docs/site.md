# Changelog site and "What's new" widget

`justshipped site` builds a static changelog site from every release bundle in your bundle folder, and puts a small "What's new" widget beside it for your app's own pages. It also writes the same notes as one Markdown file and an `llms.txt`, so support bots and coding agents answer "what changed?" from your release notes rather than from a scraped page. There is no hosted service: put the folder on any static host, such as GitHub Pages.

```sh
justshipped site                       # writes site/
justshipped site --out public/changelog --url https://pebble.example.com/changelog/
justshipped site --from-releases       # also read the bundle zips on your Releases
```

With no release to show, `justshipped site` writes nothing and exits 1: see [Where the bundles come from](#where-the-bundles-come-from).

The site shows shipped releases only. To look over a release's drafts before it ships, build its [launch kit page](kit.md) instead: it is never written into the site's folder.

## What it writes

| Path | What |
| --- | --- |
| `index.html` | Every release, newest first, with its items. |
| `releases/<version>/index.html` | One page per release: its `changelog.md` as a person left it, edits included, and the blog post's picture when there is one (`image.png`). |
| `releases/<version>/<image path>` | Only with [`outputs.images.public: site`](#release-images-at-a-public-address): each release's social, blog and newsletter images, under their bundle path (`releases/2.1.0/images/social-x.png`). |
| `feed.xml` | An Atom feed of the newest 20 releases. |
| `whats-new.json` | The newest 20 releases for the widget or your own code. Schema: `whats-new.schema.json`. |
| `changelog.md` | Every release's notes in Markdown, newest first, for support bots and coding agents. See [The Markdown changelog](#the-markdown-changelog-and-llmstxt). |
| `llms.txt` | An index for language models ([llmstxt.org](https://llmstxt.org)): links to `changelog.md`, `whats-new.json` and `feed.xml`, in each language. |
| `support/changelog.md` | Only when you turn on `outputs.site.support`: each release's support memo, newest first. Off by default. |
| `widget/whats-new.js` | The widget's script. |
| `assets/search.js` | The [search box and filters](#search-and-filters) on each index, while `outputs.site.search.enabled` is on. |
| `assets/site.css`, `assets/logo.*`, `assets/fonts/*` | The stylesheet made from your [`brand`](config.md#brand): its `ink`, `paper` and `accent` (else `primary`) colors, its logo, and its heading and body font files. Without them, plain colors and the system font. |
| `404.html` | The page a host shows for a missing path. |
| `<tag>/...` | The same pages, feeds, `whats-new.json` and `changelog.md` for each language of [`outputs.languages`](config.md#outputs) after the first. A release made before that language was added is left out of it. |
| `.nojekyll` | Tells GitHub Pages to serve the folder as is. |
| `.justshipped-site.json` | What this build wrote, so the next build can remove pages it no longer makes. |

Every link between pages is relative, so the folder works from any path, and from your disk. The pages need no JavaScript, carry a Content Security Policy that allows only their own stylesheet, fonts and pictures (and, on an index with search, the site's own `assets/search.js`), and load nothing from another host: no web fonts, no analytics.

Pages are in the language of each folder (`<html lang>`), and a release links to itself in the other languages. The few words the site adds around your notes ("All releases", "Atom feed") are in English.

## Settings

| Key | Flag | What |
| --- | --- | --- |
| `outputs.site.url` | `--url` | Where the site's index is served, such as `https://pebble.example.com/changelog/`. With it, `feed.xml` and `whats-new.json` link each release's page, and the command prints the widget's snippet with the real address. |
| `outputs.site.base_path` | `--base-path` | The path the site is served under, such as `/changelog/`. Default: the path of `url` (or `/`, with a warning, when that path is not plain folders), else `/`. Only `404.html` uses it, since a host shows that page at any path. |
| `outputs.site.support` | | Publish each release's support memo (`internal/support.md`, from [`outputs.versions.support`](config.md#outputs)) as `support/changelog.md`, listed in `llms.txt`, for a support bot. Anyone who can reach the site can read it, so turn it on only for a site your team alone can reach, or when the memo is fine to be public. Default `false`. |
| `outputs.site.from_releases` | `--from-releases`, `--no-from-releases` | Also read the bundle zips attached to your forge's Releases. Default `false`: nothing is fetched. |
| `outputs.site.releases_limit` | | How many of the newest Releases are looked at for a bundle zip. Default `100`, at most `500`. |
| `outputs.site.search.enabled` | `--search`, `--no-search` | Put a [search box and filters](#search-and-filters) on each index. Default `true`. |
| `outputs.site.search.filters` | | The filters beside the search box, in this order: any of `area`, `version`, `month`. Default all three; `[]` shows the search box alone. A filter is repeated at most once. |
| | `--allow-empty` | Build a site with no release in it, for a first deploy. Without it, a build with no release fails. |
| | `--out` | The folder to write, default `site/`. |

Roundups are not part of the site.

## Release images at a public address

Some targets (Buffer, the email targets, dev.to, Hashnode, the webhook with `images: url`) take an image only as a public address. With [`outputs.images.public: site`](config.md#outputs), the site is where those images live:

- `justshipped site` copies each release's social images, blog share image and newsletter header, in every language, to `releases/<version>/<the image's bundle path>`. The path is stable: the same release and image always land at the same address, so a re-run of a target links the same file.
- The targets link `outputs.site.url` plus that path (`https://pebble.example.com/changelog/releases/2.1.0/images/social-x.png`). `outputs.site.url` must be an `https` address; `doctor` says so when it is not.
- **The address may not answer yet.** Drafts are made at `ship`; the site is built and deployed after. Until the site is deployed with this release, an image in a draft does not load. The run says so, the launch checklist says it on each such draft, and nothing fetches the address to check. Build and deploy the site, then look at the drafts before posting.
- Only the pictures a piece of the bundle names are copied, from the bundle's own file list: never a file under `internal/`, never through a symlink, and not a screenshot or backdrop no piece names. An image that is no longer in the bundle is counted in a warning and left out.
- The images must be in the bundle the site is built from. A bundle restored from the keep branch has no rendered images; build from the bundle folder, or with `--from-releases`, whose zips hold them. A bundle on disk wins over the zip of the same version, and with `outputs.keep.mode: branch` the bundle restored from the branch is on disk: `--from-releases` then gives a kept release no images, so build where the bundle folder has them.
- With `none` (the default) or `release`, no image is copied and the site is as it was. The blog post's picture on a release's page (`image.png`) is not affected by this setting.

An explicit `image_base_url` on a target wins over the setting. The other choice, `release`, and the full rules are in [Public image addresses](targets.md#public-image-addresses).

## Where the bundles come from

The site is built from release bundles, and it looks in three places:

1. **The bundle folder**, [`outputs.bundle_dir`](config.md#outputs) in your checkout. This is all it needs when you generate releases locally, or commit the folder.
2. **The keep branch**, when [`outputs.keep.mode`](release-flow.md#keeping-bundles) is `branch`: `ship` keeps each bundle on `justshipped/bundles`, and the site reads every version there that is not already in the bundle folder. The branch must be in the clone, which in CI is one step after the checkout:

   ```sh
   git fetch --no-tags --depth=1 origin "+refs/heads/justshipped/bundles:refs/remotes/origin/justshipped/bundles"
   ```

   Nothing is fetched by the site itself. A release page built this way has no blog picture, since rendered images are not kept on the branch.
3. **The Releases**, with `--from-releases` or `outputs.site.from_releases: true`, for a repository that keeps nothing: the site downloads the `*-bundle.zip` attached to each of your newest Releases and builds from those. A bundle in the bundle folder wins over the zip of the same version.

A CI checkout after `ship` has no bundle folder, so pick the second or the third for a site built in CI.

**No release, no site.** When none of these gives a release of your app, `justshipped site` says where it looked, writes nothing and exits 1. An empty site deployed over a real one would look like a green build. For the very first deploy, before anything has shipped, pass `--allow-empty`.

### Reading the Releases

| Forge | What is read | Token |
| --- | --- | --- |
| GitHub | The releases of the repository and the asset named `<app>-<version>-bundle.zip` that the `github-release` target attaches. | `GITHUB_TOKEN`. Optional for a public repository. |
| GitLab | The releases of the project and the release link of that name, which the `gitlab-release` target stores as a generic package. | `GITLAB_TOKEN`, or the variable the target's `token_env` names. A link that points off the GitLab host is downloaded without the token. |
| Gitea, Forgejo | The releases of the repository and the attachment of that name. | `GITEA_TOKEN`. |

The forge and repository are the ones of your config's `github-release`, `gitlab-release` or `gitea-release` target, else the ones the forge's own CI names, else an `origin` on github.com, gitlab.com or codeberg.org. A self-hosted server outside its own CI needs the target in the config, with an `https` address. Draft releases are skipped, and so is a release with no bundle zip.

A downloaded zip is treated as untrusted: anyone who can attach a file to a release wrote it. It is read only when it is at most 64 MiB, lists at most 2,000 entries and unpacks to at most 64 MiB (16 MiB a file); a zip with a file name that could land outside its folder, a symlink, two files that share the same data, or a file that is not what the zip declares is refused whole. A file that holds more than the zip declares is not unpacked to its end. It is unpacked into a temporary folder that is removed when the build ends, only the text files and pictures the site reads are written, and it is used only when it holds a bundle of your app. A zip that is left out is named in a warning by its place in the list, never by its contents. The token is sent to the forge's API only, never to another host a download redirects to.

## What the site shows, and what it never does

The site is a public place, so it follows the same rules as the targets:

- No file under `internal/` (the support memo) is read, unless you turn on `outputs.site.support`; then only each release's support memo is, written to `support/changelog.md` and nowhere else. A memo that may name a change hidden since it was written, or that repeats a private change's title or link, is left out with a warning.
- Only items whose audience is `public` and whose changes may all be shown are listed: never a security, embargoed or excluded change, nor one stored with a label your current config names for embargo or security.
- Each release page shows the release's changelog. When a change it may still name was hidden after it was written (excluded, or labeled since), or its text repeats a private change's title or link, the page lists the release's shown items instead, with a warning. Generate that release again to write its notes without it.
- The text is rendered through the Markdown tree with raw HTML dropped: no script, style or embedded picture from the text reaches a page, only `http` and `https` links become links, and a picture in the text is shown as its alt text.
- `changelog.md` holds exactly what the release pages show, as Markdown: the same notes, or the same list of shown items, with front matter and raw HTML dropped, each picture as its alt text, and a link that does not lead to an `http` or `https` address as its words only.
- Nothing is fetched while building, unless you ask for the Releases (`--from-releases`); then only your forge is asked, for the list of releases and their bundle zips.

The command writes only into a new or empty folder, or one it wrote before. It refuses a folder inside the bundle folder or one that holds it, and refuses to write through a symlink. A file you add to the folder yourself (a `CNAME`, say) is left alone.

## Search and filters

Each language's `index.html` has a search box and filters, so a reader who wants "what changed in sync" or "what shipped in October" does not scroll every release:

- **Search** matches every word typed, in any case, against a release's title (`Pebble 2.1.0`) and its items' titles and summaries. A release whose title matches is shown whole; otherwise only its matching items are.
- **Area** shows only the items that touch one area of [`app.areas`](config.md#app), by the name you gave it (else its id), and the releases that have one. It is the same rule as the widget's [`only`](#show-each-person-their-news), from the same code.
- **Version** shows one release line, such as `2.x`. A version that is not `<number>.<...>` is its own choice.
- **Month** shows the releases of one month, named in the page's language.

The filters show in the order `filters` lists them. A filter with fewer than two choices on the page is not shown, unless a linked address picks its one choice or a finer release line (`?version=1.1` on a site whose releases are all 1.x). A status line under the controls says how many releases match ("2 of 9 releases match"), and screen readers hear it as it changes. Every control is a native, labelled field, in reading order.

**A view can be linked.** The choice is kept in the page's address and read back when the page opens:

```text
https://pebble.example.com/changelog/index.html?area=sync&month=2026-10
https://pebble.example.com/changelog/index.html?q=streak+freeze&version=2
```

`q` is the search (at most 200 characters), `area` an area id, `version` a release line (`2`), or a finer one at a dot (`2.1` holds 2.1.0, not 2.10.0), `month` is `YYYY-MM`. A value the page has no release for, a malformed one, a key given twice, or one for a filter you turned off is ignored, and dropped from the address. Changing a control rewrites the address in place: no page load, no history entry.

**Without JavaScript the page reads as it does without search.** The script builds the controls itself; the page carries only data it does not show (`data-` attributes and an inert `<template>` naming the areas). With the script blocked or switched off, every release and item is listed as before.

**Nothing leaves the reader's browser.** The script is the site's own small file, `assets/search.js`, with no dependency and nothing fetched: it works over the releases the index already lists, so it does not even read `whats-new.json` (which holds only the newest 20). It keeps nothing (no cookie, no storage), sends nothing, and sets text from the address or your notes only as text, never as HTML. On an index with search the Content Security Policy adds exactly `script-src 'self'` and `require-trusted-types-for 'script'`: no inline script, no `eval`, no connection to anywhere (`connect-src` stays `'none'`). Release pages and `404.html` load no script and keep the policy above.

The control words ("Search", "All areas", "Clear") are in English, like the other words the site adds. Turn search off with `outputs.site.search.enabled: false`, or for one build with `--no-search`; the next build removes `assets/search.js`.

## The Markdown changelog and llms.txt

`changelog.md` is the authoritative answer to "what changed?" in a form support bots, help-center assistants and coding agents fetch. It starts with a title and one sentence on what it holds, then one section per release, newest first:

```md
# Pebble changelog

What changed in each release of Pebble, newest first, as its release notes say it to the people who use it.

## 2.1.0 (2026-06-01)

### New

- Streak freeze: keep a streak through a day off.
```

Each section's text is what that release's page shows. Its headings are moved below the release's own `##`, its front matter and raw HTML are dropped, pictures become their alt text, links to anything but an `http` or `https` address keep only their words, and a pre-release says so. Each language has its own `changelog.md` in its folder.

It holds the newest 50 releases, or as many of the newest as fit in 200 KB, whichever is fewer. When older releases are left out, the file says so below its title ("Older releases are omitted: this file holds the newest 50 of 64 releases."), with a link to the site's index when `outputs.site.url` is set.

`llms.txt` sits at the site's root and points to `changelog.md`, `whats-new.json` and `feed.xml`, then to each other language's `changelog.md` and `whats-new.json`, and to `support/changelog.md` when it is published. Its links are full addresses when `outputs.site.url` is set, else relative.

A coding agent using [`justshipped mcp`](mcp.md#resources) reads the same text as the resource `justshipped://changelog`, without the site being built or hosted.

### The support notes

With `outputs.site.support: true`, the site also writes `support/changelog.md`: each release's support memo (turn the memo on with `outputs.versions.support.enabled`), under the same limits, for a support bot to read. Releases without a memo are left out of it. It is off by default, and the public `changelog.md` never holds the memo's text either way. The memo is written for your team: it can name changes the public notes leave out, so publish it only where that is fine.

## The "What's new" widget

One dependency-free script, about 3 KB gzipped, that defines a custom element. Add it to your app's pages:

```html
<script src="https://pebble.example.com/changelog/widget/whats-new.js" defer></script>
<justshipped-whats-new src="https://pebble.example.com/changelog/whats-new.json"></justshipped-whats-new>
```

It shows a "What's new" button with a dot when there is a release the person has not seen, and opens a panel with the recent releases. The last version seen is kept in `localStorage` on that device. It reads the one file in `src` without cookies or a referrer, and sends nothing else anywhere: no tracking, no cookies. It sets text only, never HTML, and links only to `http` and `https` pages. Until the file is read, or when it cannot be, the element stays hidden.

| Attribute | Default | What |
| --- | --- | --- |
| `src` | | The `whats-new.json` to read. Relative to the page, or a full address. |
| `label` | `What's new` | The button's and the panel's words. |
| `all-label` | `All releases` | The words of the link to the site. |
| `href` | the folder of `src` | Where that link goes. |
| `max` | `3` | How many releases the panel shows (1 to 20). |
| `areas` | | The parts of the app this person uses, as ids separated by spaces or commas. See below. |
| `reader-role` | | This person's role, one id from the `roles` of [`app.areas`](config.md#app). See below. |
| `only` | | With `areas` or `reader-role`, show only the news about them. |

The element is keyboard friendly: the button says whether the panel is open (`aria-expanded`), opening moves focus into the panel, and Escape or a click outside closes it. It follows `prefers-color-scheme`. Style it with the custom properties `--jsw-ink`, `--jsw-paper` and `--jsw-accent`, the parts `button`, `dot`, `panel` and `all` (`justshipped-whats-new::part(button)`), and the `unread` attribute, which is set while the dot shows.

It works under a strict Content Security Policy: it needs no inline script or style (its styles are a constructed stylesheet) and no `eval`. Allow the script's address in `script-src` and the JSON's in `connect-src`. When the site is on another host than your app, that host must allow the request with CORS; GitHub Pages does.

## Show each person their news

Each item in `whats-new.json` lists the parts of the app it touches, from [`app.areas`](config.md#app) in your config (`"areas": ["streaks"]`). Your app knows what each person uses; tell the widget, and it puts the news about those parts first:

```html
<div id="whats-new"></div>
<script src="https://pebble.example.com/changelog/widget/whats-new.js"></script>
<script src="/js/app.js" defer></script>
```

```js
// /js/app.js, your app's own script: run after whats-new.js
WhatsNew.mount(document.getElementById("whats-new"), {
  src: "https://pebble.example.com/changelog/whats-new.json",
  areas: ["streaks", "reminders"], // what this person uses, from your app
  role: "coach",                   // who this person is, from your app (optional)
  only: false,                     // true: hide the news about the other parts
});
```

Call it from a script file of your own, as above, so a strict Content Security Policy with no `'unsafe-inline'` still allows it; an inline `<script>` needs a nonce or hash in `script-src`.

`WhatsNew.mount(element, options)` puts a widget inside `element` and returns it. The options are the attributes above (`src`, `label`, `allLabel`, `href`, `max`) plus `areas`, `role` and `only`. Given a widget it returned (or any `<justshipped-whats-new>` element), it sets only that widget's `areas`, `role` and `only`. `WhatsNew` is defined on `window` unless your page already uses that name; the element's class carries the same `mount` (`customElements.get("justshipped-whats-new").mount`). The same works as attributes: `<justshipped-whats-new src="..." areas="streaks reminders" reader-role="coach" only>` (the attribute is `reader-role`, and the element property `readerRole`, because `role` on an element is its ARIA role, which the widget leaves alone). Change the areas or the role later (mount again, or set the attribute) and the widget sorts the feed it already read again.

- Within each release, the items about this person come first, in their order, then the rest. An item is about them when it touches one of the given areas or carries the given role. With `only`, the rest are left out, and so is a release with nothing about them; with nothing left at all, the widget stays hidden. With no areas and no role given, `only` does nothing and every item shows.
- The unread dot is for the newest release this person is shown, so with `only` they are not told about news they will not see.
- The widget reads `whats-new.json` versions 1, 2 and 3, and a later version too, using only the fields it knows, so a newer feed never hides the widget on a page still serving an older copy of the script.
- An item with no areas (a `whats-new.json` from before areas, or an item touching none) is never about the given areas: it comes after them, or is left out with `only`. Likewise an item with no roles never matches a role.

### By role

Some news is for one kind of person: Pebble's team check-ins matter to coaches, not to everyone tracking a habit. Give an area the `roles` of the people who use it in [`app.areas`](config.md#app):

```yaml
app:
  areas:
    teams: { name: Teams, paths: [app/teams], roles: [coach] }
    streaks: { name: Streaks, paths: [app/streaks], roles: [member, coach] }
```

Each item in `whats-new.json` then carries the roles of the areas it touches (`"roles": ["coach"]`), and `WhatsNew.mount(element, { src, role: "coach" })` puts the news for coaches first (with `only`, shows only that). Roles come from your config each time the feed is written, so earlier releases in the feed get them too. The feed still holds public items only: a role only orders and filters what everyone can already read, and is never a way to publish news meant for some people only.

All of this happens on the person's device. There is no tracking and no server: the areas and the role are never sent anywhere, the widget makes no request but reading the one `whats-new.json`, and it keeps nothing but the last version seen, as before. The changelog site's pages and `feed.xml` do not use areas or roles.

## Publish to GitHub Pages

First choose [where the bundles come from](#where-the-bundles-come-from) in CI: `outputs.keep.mode: branch`, or `outputs.site.from_releases: true`. Turn on Pages with **Settings > Pages > Source: GitHub Actions**. Then write the workflow:

```sh
justshipped init --site-workflow       # writes .github/workflows/changelog-site.yml
```

It is [`examples/workflows/changelog-site.yml`](../examples/workflows/changelog-site.yml), with your `outputs.keep.branch` in place of the default name. One file serves both choices: it fetches the keep branch when there is one, and hands the run's token to `justshipped site` for the Releases. The build job only reads (`contents: read`); the deploy job alone may publish to Pages. It runs when your ship workflow has finished with success, and by hand. It does not run on the release being published: `ship` keeps the bundle and attaches the zip at its end, so a build started by the release itself would be one release behind. The workflow names the ship workflow by its `name:`, `Release notes` in every example and in what `justshipped init` writes; if you renamed yours, put that name under `workflow_run.workflows`. GitHub starts a `workflow_run` workflow only from the copy on your default branch, and a run after a preview on a pull request is skipped. Nothing that exists is replaced without `--force`.

Before your first release has shipped there is nothing to build from. With a ship workflow that runs on a release, the site workflow first runs after your first ship, so nothing needs changing. A run of the ship workflow that shipped nothing starts it too (with the merge-to-main flow, each push to the default branch): until a release has shipped such a run fails with "No release to build the site from", which deploys nothing and can be ignored. To put an empty site up earlier, change the workflow's `args` to `site --out site --allow-empty`, run it by hand, then take the flag out.

The workflow, as written for the default branch name:

```yaml
# The changelog site on GitHub Pages, rebuilt after each release has shipped.
#
# `justshipped site` builds from the bundles it can find, and fails when it finds none, so an
# empty site is never deployed over a real one. Choose where they come from in
# justshipped.config.yaml:
#   outputs.keep.mode: branch         ship keeps each bundle on the justshipped/bundles branch,
#                                     which the step below fetches
#   outputs.site.from_releases: true  the site downloads the bundle zips from the Releases
# A bundle folder committed to the repository is read as well, with neither set.
#
# It runs when the workflow that ships has finished, not when the release is published: ship
# keeps the bundle and attaches the zip at its end, so a build started by the release itself
# would miss the release it is for. `workflows` below must hold the `name:` of your ship
# workflow, which is "Release notes" in the workflow `justshipped init` writes.
#
# Turn on Pages first: Settings > Pages > Source: GitHub Actions. Before any release has shipped
# there is nothing to build: a run by hand then needs `args: site --out site --allow-empty`.
name: Changelog site

on:
  workflow_run:
    workflows: ["Release notes"]
    types: [completed]
  workflow_dispatch:

permissions:
  contents: read # the checkout, the kept bundles, and the Releases

concurrency:
  group: pages
  cancel-in-progress: false

jobs:
  build:
    # After a ship that succeeded, never after a preview on a pull request; or by hand.
    if: >-
      github.event_name == 'workflow_dispatch' ||
      (github.event.workflow_run.conclusion == 'success' &&
      github.event.workflow_run.event != 'pull_request')
    runs-on: ubuntu-latest
    steps:
      # The checkout keeps its credential: the next step fetches with it in a private repository.
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - name: Fetch the branch bundles are kept on, when there is one
        run: |
          # Status 2 is "no such branch". Anything else that fails stops the build, so a site
          # missing the kept bundles is never deployed over the real one.
          status=0
          git ls-remote --exit-code --heads origin refs/heads/justshipped/bundles > /dev/null || status=$?
          if [ "$status" -eq 0 ]; then
            git fetch --no-tags --depth=1 origin "+refs/heads/justshipped/bundles:refs/remotes/origin/justshipped/bundles"
          elif [ "$status" -ne 2 ]; then
            exit "$status"
          fi
      - uses: actions/configure-pages@45bfe0192ca1faeb007ade9deae92b16b8254a0d # v6.0.0
      - uses: cwaits6/justshipped@2eb3f03ec8200032ad9ce1893626097897a5481e # 0.4.0
        with:
          args: site --out site
        env:
          GITHUB_TOKEN: ${{ github.token }} # reads the Releases when outputs.site.from_releases is on
      - uses: actions/upload-pages-artifact@fc324d3547104276b827a68afc52ff2a11cc49c9 # v5.0.0
        with:
          path: site

  deploy:
    needs: build
    runs-on: ubuntu-latest
    permissions:
      pages: write
      id-token: write
    environment:
      name: github-pages
      url: ${{ steps.deployment.outputs.page_url }}
    steps:
      - id: deployment
        uses: actions/deploy-pages@368f82528645a54fb793d4d04e342629a3f51346 # v5.0.1
```

A project site is served under the repository's name, such as `https://example.github.io/pebble/`: set `outputs.site.url` to that address so the feeds link the pages and `404.html` finds the stylesheet. With a custom domain, use that address instead.

## Publish from GitLab, Gitea and other hosts

`init --site-workflow` writes a workflow for GitHub Pages only. Elsewhere the site is still one command, and the folder goes wherever your host serves static files.

On GitLab, [GitLab Pages](https://docs.gitlab.com/user/project/pages/) serves a job's `public` folder:

```yaml
pages:
  image:
    name: ghcr.io/cwaits6/justshipped:latest
    entrypoint: [""]
  script:
    # With outputs.keep.mode: branch. Leave this line out with outputs.site.from_releases.
    - git fetch --no-tags --depth=1 origin "+refs/heads/justshipped/bundles:refs/remotes/origin/justshipped/bundles"
    - justshipped site --out public
  artifacts:
    paths: [public]
  rules:
    - if: $CI_COMMIT_TAG
```

Set `GITLAB_TOKEN` in the project's CI/CD variables when the site reads the Releases of a private project. Bundles get onto the keep branch there with `justshipped keep`, since GitLab has no `ship` step: see [Keeping bundles](release-flow.md#on-gitlab-gitea-and-other-ci).

Gitea and Forgejo have no Pages host of their own. Build the site in a workflow the same way (fetch the keep branch or use `--from-releases`, then `justshipped site`) and copy the folder to the static host you run, or to Codeberg Pages.
