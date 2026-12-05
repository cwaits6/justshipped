---
app: Just Shipped
version: 0.1.1
date: 2026-12-05
---

## Fixed

- The justshipped command now survives npm publish

  Publishing with npm 11 could strip the command from the package, so running it through npx would fail. The bin path is now written in a form npm keeps, and the published package includes the command.

Bug fixes and performance improvements.
