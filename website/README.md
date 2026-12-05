# website

The landing page at <https://justshipped.codywaits.com>, served by GitHub Pages from this folder by `.github/workflows/website.yml` on every push to `main` that touches it.

It is plain static files with no build step:

| Path | What |
| --- | --- |
| `index.html` | The landing page |
| `assets/css/site.css` | Tokens, base styles and components shared by every page, then the landing page's own sections |
| `assets/js/site.js`, `assets/js/motion-gate.js` | Copy buttons, the hero and ledger motion, tabs. The page reads fine without them |
| `assets/fonts/` | JetBrains Mono and Inter (SIL OFL), self-hosted: the pages load nothing from another host |
| `assets/img/pebble/` | The example bundle's images, converted to WebP from `examples/pebble/releases/2.0.0/images/` |

Rules:

- Follow `brand/BRAND.md`. The example app is always Pebble and is always labeled as made up.
- No third-party requests: the Content Security Policy in each page allows only this site's own files.
- Docs pages go under `docs/` here, link `../assets/css/site.css`, and reuse the header and footer markup. The changelog can later be built into `changelog/` with `justshipped site --out website/changelog`.
- Preview locally with `python3 -m http.server -d website` or any static server.
