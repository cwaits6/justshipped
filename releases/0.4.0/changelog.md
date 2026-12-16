---
app: Just Shipped
version: 0.4.0
date: 2026-12-16
---

## New

- Search and filter on the changelog site

  The changelog site's index pages now have a search box and filters for area, version and month. They run in the browser and are on by default. Turn them off with the --no-search option or in the site's search settings. The index pages now allow a small script, so their content security policy is a little looser. Release pages and the 404 page keep the old policy.
- Readiness gate, approve from the pull request, clearer command guide

  Run ship --check or publish --check, or set the readiness config option to errors or warnings, and a ship with findings now stops before anything is sent and exits 7. The default is off. An approving review, or a /justshipped approve comment, on the pull request can now approve pieces. Two new review settings turn this on, both are off by default, and the author needs write access. The README now says which command to use when.
- Keep unchanged pieces and rewrite one piece

  A re-run now keeps any piece whose inputs haven't changed. A new review setting for unchanged pieces, or the generate flag --unchanged-pieces for one run, switches that back to rewriting. The generate --retry-fallbacks flag calls the model only for pieces that rules wrote. The new justshipped rewrite command redoes a single piece, with an optional --instruction.}
- Progress, verbose output and a log file

  The generate, preview, ship and roundup commands now print one line per stage on standard error, with a spinner when standard error is a terminal. New global flags --verbose, --quiet, --no-progress, --log and --log-prompts help you debug a run, and an environment variable can also name the log file. generate --show-prompts prints what would be sent to the model without calling it. Output is redacted, and standard output gains no extra lines.
- init asks what to set up

  The init command now asks four questions: platforms, scheduler, model and bundle choice. Each has a flag, and the --yes flag takes the defaults. With no terminal and no --yes, it stops and tells you to pass --yes or the flags. It adds a GitHub, GitLab or recognisable Gitea/Forgejo forge source, and the --forge none flag skips that. It also looks for the Claude Code and Codex tools on your PATH. Depending on your bundle choice, it writes the ignore lines to your git ignore file or tells you to commit the bundle folder.
- Request changes and approve whole kits

  The new review request-changes command records a change request from the CLI. It takes --comment, --by and --bundle options. The studio kit has "Approve all that have no open findings", which leaves flagged pieces for a person. New MCP review tools let an assistant read review state, approve pieces and request changes, and the review.mcp setting can limit them to read-only access. A new Site feed approval setting in the review section lets the feed follow the changelog's approval (the default), have its own approval, or never be held back. In the default mode, approving the feed directly is refused. A changelog approved before this update does not cover the feed until you approve it again.
- Rehearse preview and ship, open a preview in the studio

  The preview command with --local writes the comment body to a file and prints its path. It pushes nothing, posts nothing and needs no token. The ship command with --plan shows what each target would do. A normal ship now checks every target's settings before it pushes the bundle branch. The pull command with a version fetches the bundle branch. The studio command with --from-branch and a version fetches it and opens the studio. Local edits are never overwritten unless you pass --take-branch. A missing git remote now gives one plain message, and git's own text appears only with --verbose.
- Cost estimate before a run, lighter dry run

  With a model, a dry run from generate (--dry-run) now stops after classify and group, prints the table and an estimate of tokens and cost for the write stages, and skips the model calls for them. Pass --dry-run=full, or set the matching model setting to full, to keep the old full run. Cost and model reported by the Claude and Codex CLIs are now recorded and shown as "as reported by the CLI", and an optional setting can refuse a run whose estimate is over a set amount.
- Use the release note from the pull request

  A "Release note" or "Release notes" section in a pull or merge request body is now used as the author's note for that change. A note that is only none, internal, n/a or skip keeps the change out of the public notes. Tune it in a new author note block in the rules settings; init can also offer a pull request template snippet.}
- Launch checklist after drafts are created

  The publish and ship commands now print "Shared as drafts" / "Drafts created" instead of "Published", with one line per target and a launch checklist of what still needs a person. The checklist is stored in the bundle, and --no-checklist turns it off. With --strict (or the publish.strict setting), the command exits 7 when anything is left out. The check command has a new finding, pieces-not-approved, for unapproved pieces, and a re-run after a partial failure creates only what is missing.
- Keep shipped bundles on a branch or build the site from releases

  The new outputs.keep setting can save each shipped bundle to a separate orphan branch or to a pull request, and never writes to the default branch. The site command accepts --from-releases to build from bundle zips on Releases, and it now fails with a plain message when it finds no bundles unless you pass --allow-empty. The init command can also write a Pages workflow example.
- Rename an item once, in every piece

  The new item list and item edit commands (run as justshipped item list and justshipped item edit, with --title, --summary and --clear) let you set an item's title or summary once, and every output uses it. The studio has a Rename button beside Why? and Move. A new review setting, with a matching flag and the values rewrite or mark, controls how files that still use the old title are handled.
- Public addresses for release images

  The new outputs.images.public setting (none, release or site) says where release images get a public address. With release, the Release targets upload the images as assets and pass the addresses to later targets. With site, justshipped site copies them. doctor and check warn when a target needs an image address and nothing provides one.
- See what was left out and what is unsure

  The preview comment, studio review screen and bundle now list changes that were left out, with a reason, and entries that are close calls. The check command adds an unsure-entries warning that never blocks.
- Warn when an edited file misses new changes

  The check command now warns with edited-file-missing-items when a file you edited doesn't mention items added later. A new review setting for edited files can be keep (the default) or append, which adds the new items without rewording your text.}
- List scheduler channels from the CLI

  The new channels command, run with a target, lists the channels or accounts your scheduler key can see and prints the YAML to paste. Add --write to put the ids into your config. It works for Buffer, Mixpost, Postiz, Publer and Typefully.

## Improved

- Studio picks up config edits and previews rewrites

  The studio now reads the config from disk on every plan, publish and regenerate request. It shows a notice when the file changes under an open page, and a studio setting turns only that notice off. An unreadable or invalid config returns an error instead of falling back to the old one. After you save Settings, the kit offers "Write it now" for each platform that is on but has no piece. Each card shows one state, and a rewrite is held as a proposal with Keep or Discard, plus Undo for the last kept rewrite. The studio.rewrite setting chooses propose (the default) or write.
- Cleaner merged Release body and safer asset uploads

  The GitHub, Gitea and GitLab Release targets have a new layout choice for the merged body: append (the default), collapse the release tool's notes into a collapsed block, or put the public notes first. So the release is no longer described twice. With the outputs.credits setting on skip (the default), the credits line is dropped when every author is an owner or maintainer. The GitHub target now keeps the old asset until its replacement uploads.
- Clearer error when the version is unknown

  When the "Cannot tell the version" error appears, the message now names the last tag. It prints two commands you can copy: generate with --to and the last tag for the last release, and generate with --version and the next version for unreleased work. With no tags, it says so and gives a command that works without them. The exit code is unchanged. The docs now say a release tag is not required.

## Fixed

- A silent model failure now fails the run

  When a configured model produces nothing usable, the run now exits 5 and prints the redacted cause instead of exiting 0. Nothing is written, so an existing bundle stays as it was. Pass --allow-rules-fallback, or turn on the matching option under model, to fall back to rules.}
- Real plugin versions and smaller setup and voice fixes

  The plugins command now shows real plugin versions. The roundup command places releases by tag date, and --place-by bundle keeps the old rule. The voice learn command waits for enough edits (five by default, set with --min-edits or a voice setting). Typing "voice learn" as one word now suggests the spaced form, and the workflow init writes binds the key variable your config names.}
- Tidier init and clearer target errors

  The init command no longer writes the feature card template file unless you pass --template. The publish --plan command shows each target's plan and reports an invalid one inline. A nested settings: key now gets a message saying to move it. The new app.description key holds the app description, separate from app.audience.
- Fewer false alarms from the claim check

  The claim check no longer flags questions, greetings or calls to action, and it gives the same verdict across runs. Accept a sentence with the review approve command or the studio's "remember this for later releases". A new claim strictness setting offers standard, off and strict.
- Flag approvals that can't reach CI and a model CLI that isn't ready

  The doctor and check commands now flag the case where the require approval setting is on, the share on branch setting is off and CI ships. Workflows that init writes now include a manual run trigger so you can re-run by hand. The doctor command also checks that your agent CLI model is installed and signed in.}
- Cleaner rules-only notes

  Rules-only notes no longer end items with the pull request number in brackets. Junk commits such as wip are folded away, and a commit and its revert now cancel out. The generate command prints a "Rules-only draft" note when no model was used.}
- doctor catches silent CI and target problems

  The doctor command now warns when a release tool opens its pull request with the default token GitHub Actions provides, so your preview or ship workflow never starts. The example workflows cancel only superseded pull request runs, never a release run. The doctor and publish --plan commands now check targets the same way, with plain messages.}
