---
app: Just Shipped
version: 0.1.1
date: 2026-12-05
---

## Fixed

- Fixed missing command after npm publish

  Publishing with npm 11 could drop the command entry from the package, so running the tool through npx would fail. The entry now survives publishing, and the command is included in the published package.

Bug fixes and performance improvements.
