---
app: Just Shipped
version: 0.4.0
date: 2026-12-15
---

## New

- See what was left out and what is unsure

  The preview comment, the studio review screen and the bundle now show two short lists. "Left out" gives each change that missed the public notes with a one-line reason, and "Unsure" gives each close call with why. The check command also warns about unsure entries, with a count. The warning never blocks a run, even in strict mode.
- Launch checklist after drafts are created

  The publish and ship commands no longer say "Published". They print "Shared as drafts" or "Drafts created", one line per target with its link, and a launch checklist of what still needs a person. Pass --no-checklist to skip the checklist. With --strict, the run exits 7 when anything is left out, and a re-run after a partial failure creates only what is missing.
- Warn when an edited file misses new changes

  Once you edit a file by hand, later runs report which release items it does not mention. You see this in the check command, the preview comment and the studio Refine screen. A new review setting for edited files lets you switch from keep to append, which adds new items without rewording your text. The default, keep, leaves the file whole.
- Keep shipped bundles or build the site from releases

  A new outputs.keep setting saves each shipped bundle on a branch or in a pull request, so the site, roundup, voice learn and engagement commands can still find it. The site command also takes --from-releases to build from Release zips. With no bundles, site now fails unless you pass --allow-empty.
- List scheduler channels from the command line

  The new channels command, run as justshipped channels with a target name, uses your configured key to list the channels or accounts it can see. It prints the YAML to paste. Add --write to put the ids into your config. It works with Buffer, Mixpost, Postiz, Publer and Typefully, and only reads.

## Improved

- Fewer false alarms from the claim check

  The claim check no longer flags questions, greetings or calls to action, and it gives the same count across runs on the same commits. You can accept a sentence for later releases with the review approve command or in the studio. Claim strictness is now a setting with three levels: standard, off and strict.
- Cleaner rules-only notes

  Rules-only drafts no longer show trailing pull request numbers in item text. They fold away junk commits such as "wip", and drop a commit and its revert together. The generate command now prints a "Rules-only draft" note when no model was used.

## Fixed

- A silent model failure now fails the run

  If a configured model produces nothing, the run now exits 5, prints the cause and leaves your bundle untouched. To fall back to rules, pass --allow-rules-fallback or turn on the matching setting in the model section of your config. After a first timeout, later model calls in the run are skipped, and the check command flags text written by rules only.
- Tidier init and clearer target config errors

  The init command no longer writes the feature card template file unless you pass --template. The publish --plan command shows an invalid target beside the valid plans, and a settings: key nested in a target gets a message saying to move it up. Pass --skip-invalid to send the valid targets anyway. A new app.description key holds your app description, and init leaves app.audience for you to fill in.
- Catch approvals that can't reach CI and model CLIs that aren't ready

  The doctor command now fails, and check reports approvals-not-shared, when approvals are required, CI ships, and sharing approvals on the branch is off. Workflows written by init now include a manual run trigger so you can re-run by hand. Doctor also checks that your agent CLI model is installed and signed in.
- doctor catches silent CI and target set-up problems

  The doctor command now warns when a release tool opens its pull request or release with the default GitHub token, so your Just Shipped workflow never starts. Preview runs no longer cancel a release run. Doctor also checks targets the same way publish --plan does, giving plain messages and exit 2.
- Clearer error when the version is unknown

  When the run says "Cannot tell the version", it now names your last tag and prints two commands to copy: justshipped generate --to with that tag, and justshipped generate --version with the next version. With no tags, it says so and gives a command that works. The docs now state that a release tag is not required.
