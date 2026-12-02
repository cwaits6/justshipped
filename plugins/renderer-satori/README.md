# @justshipped/plugin-renderer-satori

Renderer plugin (id `satori`) that turns a template and text fields into a PNG, with Satori for layout and `@resvg/resvg-wasm` for rasterizing. It runs on Node and Bun and reads nothing from disk except a custom template, font or logo inside the repo.

## Default templates

| Id | Size | Fields |
| --- | --- | --- |
| `feature-card` | 1080 × 1080 | `title`, `summary`, `version`, `app` |
| `release-summary` | 1200 × 675 | `version`, `item1`, `item2`, `item3` |
| `screenshot-frame` | 1280 × 800 | `image` (a data URL), `caption` |

## Custom templates

`job.template` can be a `.tsx` or `.jsx` path relative to the repo. Templates are trusted code from the app's own repo; they are not sandboxed. A template cannot import modules: `h` and `Fragment` are already in scope, and `process`, `globalThis`, `fetch` and the other I/O globals read as `undefined`.

```tsx
export const meta = { id: "pebble-card", width: 1200, height: 630, fields: ["title"] };

export default ({ fields, brand }) => (
  <div
    style={{
      width: "100%",
      height: "100%",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: brand.colors.ink,
      color: brand.colors.paper,
      fontFamily: brand.fonts.heading,
      fontSize: 64,
    }}
  >
    {fields.title}
  </div>
);
```

Satori lays out with flexbox: an element with more than one child needs `display: "flex"`. Images must be data URLs; the renderer never fetches.

## Assets

`src/assets.generated.ts` holds the resvg WASM, the fonts in `fonts/` and the templates in `templates/` as string constants. After changing any of them, or the `@resvg/resvg-wasm` version, run `bun run gen:assets` here.
