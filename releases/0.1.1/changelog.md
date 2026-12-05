---
app: Just Shipped
version: 0.1.1
date: 2026-12-05
---

## New

- Bundle branch now carries backdrop pictures

  The bundle branch now keeps the pictures behind the words along with the text files. The preview and ship commands restore them from the branch and redraw each image with its backdrop. Pictures over 8 MiB, or past 32 MiB per bundle, are left off the branch with a warning.

## Improved

- Regenerate all now remakes images too

  "Regenerate all" in the studio (**Rewrite with these choices**) now redraws the kit's images as well as the text, the same way the generate command does. It asks you to confirm first, keeps your own edits, and warns that new pictures may cost money if an image model is set.

## Fixed

- Codex runs ignore your global AGENTS.md

  The Codex provider no longer pulls your global AGENTS.md, history, sessions or memories into release-writing runs. Each run uses a private temporary Codex home that links only your saved login file, and it is removed afterward. If there is no login file, the error tells you to run codex login.
- Thank each person once, keep fixed lines under Fixed

  A contributor is now credited once, even when the git author name and the forge login differ. "Bug fixes and performance improvements." and "Security improvements." now appear as the last bullets in the Fixed section of the changelog.
- Keep the justshipped command when publishing to npm

  The published package now keeps its justshipped command, so running it through npx works. npm 11 had been dropping the command entry from the package manifest on publish.
- Bug fixes and performance improvements.
