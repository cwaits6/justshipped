---
app: Just Shipped
version: 0.1.1
date: 2026-12-05
---

## Fixed

- The justshipped command now installs from npm

  Publishing with npm 11 dropped the command from the package, so running it through npx failed. The bin path is now written so npm keeps it, and the published package includes the command again.

Bug fixes and performance improvements.
