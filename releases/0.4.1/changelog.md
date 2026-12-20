---
app: Just Shipped
version: 0.4.1
date: 2026-12-20
---

## Improved

- Draw missing images from the studio

  A bundle pulled from a preview's branch has image details but no picture yet, and the studio used to show a broken image. Now it shows **Not drawn yet** with a **Draw this image** button that draws that one image without an AI call. Opening a bundle does not draw anything on its own; to draw every image, use the render command on the bundle.

## Fixed

- Image text now ends on a whole word

  When text is too long for an image card, it is now cut at a whole word and ends in an ellipsis. Before, the last word could be chopped mid-word. Text that fits is unchanged, and this covers the built-in feature card and release summary images, plus custom specs.
