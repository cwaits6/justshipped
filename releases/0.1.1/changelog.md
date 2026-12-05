---
app: Just Shipped
version: 0.1.1
date: 2026-12-05
---

## Fixed

- Fixed missing justshipped command after npm publish

  Packages published with npm 11 could lose the justshipped command, so running it through npx would fail. The command now stays in the published package.

Bug fixes and performance improvements.
