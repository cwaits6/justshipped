# @justshipped/plugin-renderer-satori

Renderer plugin (id `satori`) that turns a template and text fields into a PNG, with Satori for layout and `@resvg/resvg-wasm` for rasterizing. It runs on Node and Bun and reads nothing from disk except a custom template, font or logo inside the repo.

## Default templates

| Id | Size | Fields |
| --- | --- | --- |
| `feature-card` | 1080 × 1080 | `title`, `summary`, `version`, `app`, `variant` (`panel`, `poster`, `minimal`), `emphasis` (`bold`, `quiet`) |
| `release-summary` | 1200 × 675 | `version`, `item1`, `item2`, `item3` (else `title` and `summary`), `title` as a headline, `app`, `variant` (`list`, `spotlight`, `cards`), `emphasis` |
| `screenshot-frame` | 1280 × 800 | `image` (a data URL), `caption` |

The size in `meta` is the template's own; a job sets the size it is drawn at. A template whose `meta` has `responsive: true` reads `width` and `height` and lays itself out for them, so the core draws it at each platform's size; any other template is drawn at its own `meta` size everywhere. `feature-card` and `release-summary` are responsive: side by side on a wide image (1.91:1, 16:9), stacked on a tall one (4:5), led by the words on a square. `templateMeta(cwd, template)` returns a shipped or custom template's `meta`.

A template may list layouts in `meta.variants` and read the chosen one from `fields.variant` (the first is the default); the core's art director picks among them. An element that shows a field can carry `data-field="<field>"`: `render` then returns `regions`, where each such field was drawn, so the studio can put a click target over the words.

## Custom templates

`job.template` can be a `.tsx` or `.jsx` path relative to the repo. Templates are trusted code from the app's own repo; they are not sandboxed. A template cannot import modules: `h` and `Fragment` are already in scope, and `process`, `globalThis`, `fetch` and the other I/O globals read as `undefined`.

```tsx
export const meta = {
  id: "pebble-card",
  width: 1200,
  height: 630,
  fields: ["title"],
  // Lays itself out for any size, so it is drawn at each platform's size.
  responsive: true,
};

export default ({ fields, brand, width, height }) => (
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
      // `width` and `height` are the size the image is drawn at: scale to them.
      fontSize: Math.round(64 * Math.sqrt(width * height) / 1080),
    }}
  >
    {fields.title}
  </div>
);
```

Satori lays out with flexbox: an element with more than one child needs `display: "flex"`. Images must be data URLs; the renderer never fetches.

## Assets

`src/assets.generated.ts` holds the resvg WASM, the fonts in `fonts/` and the templates in `templates/` as string constants. After changing any of them, or the `@resvg/resvg-wasm` version, run `bun run gen:assets` here.
