---
app: Just Shipped
version: 0.1.1
date: 2026-12-05
---

## Improved

- Regenerate all now remakes images too

  In the studio, Regenerate all (the Rewrite with these choices button on the release review screen) now redraws the kit's images as well as the text, the same way the command-line generate run does. It asks you to confirm first, keeps your own edits, and warns about cost when an image model is set up.

## Fixed

- Codex runs ignore your global instructions file

  The Codex provider no longer loads your global Codex instructions file, history, sessions or memories into release-writing runs. Each run uses a private temporary Codex home that links only to your login file. If no login file is found, the error tells you to log in with Codex first.
- Credits thank each person once, fixes grouped under Fixed

  A contributor is no longer thanked twice under their git name and their forge login. In the changelog, "Bug fixes and performance improvements." and "Security improvements." now appear as the last bullets under the Fixed heading.
- The justshipped command survives npm publish

  The published package now keeps its command entry, so running the tool through npx works. npm 11 was dropping that entry during publish.
- Bug fixes and performance improvements.
