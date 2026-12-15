---
app: Just Shipped
version: 0.4.0
date: 2026-12-15
---

## New

- Progress, verbose output and a log file

  The generate, preview, ship and roundup commands now print one line per stage on standard error, with a spinner only in a terminal. New flags --verbose, --quiet, --no-progress, --log <file> and --log-prompts add detail or write a log file, and generate --show-prompts prints what would be sent to the model without calling it.
- init asks what to set up

  The init command now asks about platforms, scheduler, model and bundle choice, and writes the forge source for GitHub, GitLab and Gitea/Forgejo origins. Each question has a flag, --yes takes the defaults, and without a terminal it stops and tells you to pass --yes or the flags.
- Request changes and approve a whole kit from the CLI

  New justshipped review request-changes records a change request the same way the studio does. The studio kit can approve every piece with no open findings. A new setting for the Site feed lets it follow the changelog's approval, get its own approval, or never be held back. MCP gets review tools and a review.mcp setting.
- Rehearse preview and ship locally

  The preview command takes --local to write the comment to a file, and ship takes --plan to show what each target would do, with nothing sent. New justshipped pull <version> and justshipped studio --from-branch <version> fetch a bundle branch, and a missing git remote now gets one plain message.
- Cost estimate and cheaper dry runs

  With a model, generate --dry-run now stops after classify and group and prints an estimate for the write stages instead of running them. Use --dry-run=full for the old behaviour. Costs and model ids reported by the Claude and Codex CLIs are recorded and shown, and an optional setting refuses a run whose estimate is too high.
- Use the author's release note from the pull request

  A "Release note" or "Release notes" section in a pull or merge request body is now the starting text for that change in every piece. A note that is only a skip word such as none keeps the change out. You control this with a new block of settings under rules.
- Rename an item once, everywhere

  New justshipped item list and justshipped item edit set a title or summary that every piece then uses. The studio has Rename beside Why? and Move. A new review setting chooses whether files still using the old title are rewritten or marked.
- Public addresses for release images

  The new outputs.images.public setting (none, release or site) gives images a public address, either by uploading them to the Release or by copying them when you run the site command. The doctor and check commands warn when a target needs an image address and nothing provides one.
- Launch checklist after drafts are created

  The publish and ship commands now say "Shared as drafts" or "Drafts created" and print a launch checklist of what still needs a person. It is stored in the bundle, and --strict exits 7 when anything is left out. Partly failed sends are recorded so a re-run creates only what is missing.
- Keep shipped bundles or build the site from releases

  The new outputs.keep setting (none, branch or pr) saves each shipped bundle to a branch or a pull request. The site command takes --from-releases to build from Release zips, and it now fails with no bundles unless you pass --allow-empty.
- See what was left out and what is unsure

  The preview comment, studio review screen and bundle now list changes left out of the public notes and entries that are close calls. The check command adds an unsure-entries warning that never blocks.
- Warn when an edited file misses new changes

  The check command now warns with edited-file-missing-items when a file you edited does not mention items added later. Set review.edited_files to append to have new items added without rewording your text; the default, keep, leaves the file as it is.
- List scheduler channels

  New justshipped channels <target> lists the channels or accounts your configured key can see and prints the YAML to paste. Add --write to put the ids into your config. It works for Buffer, Mixpost, Postiz, Publer and Typefully.

## Fixed

- A silent model failure now fails the run

  If a configured model produces nothing usable, the run exits 5 and prints the cause, and the bundle is left untouched. Pass --allow-rules-fallback, or turn on the matching model setting, to let rules write pieces that have no text yet.
- Cleaner init and clearer target errors

  The init command no longer writes the feature card template file unless you ask with --template. The publish --plan command now shows each target's plan and flags an invalid one inline, --skip-invalid can send the valid targets, and the new app.description key keeps the app description apart from app.audience.
- Fewer false alarms from the claim check

  The claim check no longer flags questions, greetings or calls to action, and a sentence keeps its verdict while it stays unchanged. You can accept sentences for later releases, run justshipped review approve <piece>, and set claim strictness to standard, off or strict.
- doctor flags approvals that can't reach CI

  The doctor and check commands now warn when approvals are required, CI ships, and approvals are not shared on the branch. Workflows written by init gain a trigger so you can re-run them by hand, and doctor checks that your agent CLI model is installed and signed in.
- Cleaner rules-only notes

  Rules-only drafts drop trailing pull request numbers, fold junk subjects such as wip, and cancel out a commit and its revert. The generate command prints a "Rules-only draft" note when no model was used.
- doctor catches silent CI and target failures

  The doctor command warns when a release pull request opened with the default GitHub Actions token will leave your preview or ship workflow waiting. The generated workflows no longer run previews twice per update, and doctor now checks targets the same way publish --plan does.
- Help when the version is unknown

  The "Cannot tell the version" error now names the last tag and prints two commands to copy: justshipped generate --to <last tag> and justshipped generate --version <next>. With no tags, it says so and gives the command that works without them.
