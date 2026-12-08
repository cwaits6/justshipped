# website

The site at <https://justshipped.codywaits.com>, built and deployed to GitHub Pages by `.github/workflows/website.yml` on every push to `main` that touches `website/` or `docs/`. Pull requests that touch them run the build without deploying.

Two parts:

| URL | Source | Build |
| --- | --- | --- |
| `/` | `index.html` and `assets/`: plain static files | None |
| `/docs/` | `docs-app/`: [Fumadocs](https://fumadocs.dev) on Next.js, exported to static files | `bun run build` in `docs-app/` |

## Landing page

| Path | What |
| --- | --- |
| `index.html` | The landing page |
| `assets/css/site.css` | Tokens, base styles and the page's sections |
| `assets/js/site.js`, `assets/js/motion-gate.js` | Copy buttons, the hero and ledger motion, tabs, and the "Try the rules" demo. The page reads fine without them |
| `assets/fonts/` | JetBrains Mono and Inter (SIL OFL), self-hosted: the site loads nothing from another host. Fraunces (SIL OFL, subset to Latin from `examples/pebble/fonts/`) is Pebble's heading face, used only inside the example pieces |
| `assets/img/pebble/` | Pebble's example output: `feature-card-*.webp` converted from `examples/pebble/releases/2.0.0/images/`, `screen-*.webp` from `examples/pebble/screenshots/`, and its mark and wordmark from `examples/pebble/brand/` |
| `assets/img/studio.webp` | The studio on the Pebble example, scaled from `docs/images/studio.webp` (made by `scripts/studio-screenshot.ts`) |
| `assets/img/og.png` | The link preview, rendered from `og/card.html` by `og/render.mjs` (not deployed) |

The "Try the rules" demo repeats the default classification rules of `packages/core/src/classify/rules.ts` in `assets/js/site.js`. Change both together.

## Docs

`docs/` at the repository root stays the only source. `docs-app/scripts/sync-docs.mjs` copies its user-facing pages into `docs-app/content/docs` before every dev run and build (that folder is gitignored): it takes each page's `# Title` and first paragraph as title and description, turns links between pages into site routes, and points links to other repository files at GitHub. The page list and sidebar sections are at the top of that script. `decisions.md` and `eval.md` are for contributors and stay on GitHub.

`docs-app` has its own `package.json` and `bun.lock` and is not a workspace package, so the CLI's install, typecheck and tests never load Next.js.

```sh
cd website/docs-app
bun install
bun run dev      # http://localhost:3000/docs
bun run build    # static files in out/
```

## Rules

- Follow `brand/BRAND.md`. The example app is always Pebble and is always labeled as made up.
- No third-party requests: fonts are self-hosted on both parts, and the landing page's Content Security Policy allows only this site's own files.
- Preview the whole site as it deploys: build the docs, then run the workflow's "Assemble the site" step and serve `_site/`.
