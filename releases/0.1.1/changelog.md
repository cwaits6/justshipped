---
app: Just Shipped
version: 0.1.1
date: 2026-12-05
---

## Fixed

- Fixed missing command after npm publish

  Publishing with npm 11 no longer strips the command from the package. The command is now there after install, so running the tool through npx works again.
