---
app: Just Shipped
version: 0.1.1
date: 2026-12-05
---

## Fixed

- Each person is thanked once, and fixed lines move under Fixed

  A contributor is no longer credited twice, once by git author name and once by forge login. The generic "Bug fixes and performance improvements." and "Security improvements." lines now appear as the last bullets in the Fixed section instead of as loose sentences after the list. If no item is a fix, a Fixed section is added for them.
- The justshipped command now survives npm publish

  npm 11 dropped the command entry from the published package, so running the tool through npx would fail. The path is now written so npm keeps it, and the command works after install.
- Bug fixes and performance improvements.
