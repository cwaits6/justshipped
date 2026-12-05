---
app: Just Shipped
version: 0.1.1
date: 2026-12-05
---

## Improved

- "Regenerate all" now remakes images too

  In the studio, "Regenerate all" (**Rewrite with these choices** on the release review screen) now redraws the kit's images as well as the text, the same way the generate command does. It first asks you to confirm with **Rewrite** or **Not now**, and notes that new pictures may cost money when an image model is set up. Your own edits are kept.

## Fixed

- Global Codex instructions no longer leak into Codex runs

  The Codex provider no longer loads your global Codex instructions file, history, sessions or memories into release-writing runs. Each run uses a private temporary Codex home that links only your saved login file and is deleted afterward. If no login file is found, the error now tells you to log in with Codex first.
- Each person is thanked once, and generic lines sit under Fixed

  Contributors are no longer credited twice under both their git author name and their forge login. In the changelog, "Bug fixes and performance improvements." and "Security improvements." now appear as the last bullets under the Fixed heading, and that heading is added if there wasn't one.
- The justshipped command is kept when publishing to npm

  The published package now keeps its command entry under npm 11, so running it through npx works. Before, npm 11 dropped the entry on publish and the package shipped without the command.
- Bug fixes and performance improvements.
