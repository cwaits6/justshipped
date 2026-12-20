---
app: Just Shipped
version: 0.4.1
date: 2026-12-20
---

## Fixed

- Studio shows images that are not drawn yet

  A bundle pulled from a preview's branch can hold image details but no picture yet, and the studio used to show a broken image. Now it shows **Not drawn yet** with a **Draw this image** button, which draws that one image without an AI call. Opening a bundle does not draw missing images on its own; to draw them all, use the render command on the bundle.
