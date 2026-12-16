# Just Shipped 0.4.0

This release changes a few defaults in how runs behave, and adds a lot around review, previews and debugging. Read the first section before you update your CI.

## Changes that affect existing runs

- **A silent model failure now fails the run.** If a configured model produces nothing usable, the run exits 5 and prints the redacted cause. Before, it exited 0. Nothing is written, so an existing bundle stays as it was. To fall back to rules, pass --allow-rules-fallback or turn on the matching option in the model settings.
- **Re-runs keep unchanged pieces.** A piece whose inputs haven't changed is kept. To rewrite everything, use the new review setting for unchanged pieces, or pass the generate flag --unchanged-pieces for one run. The generate flag --retry-fallbacks calls the model only for pieces that rules wrote.
- **The generate dry run is lighter.** With a model, --dry-run now stops after classify and group. It prints the table and an estimate of tokens and cost for the write stages, and skips those model calls. Pass --dry-run=full, or set the matching model setting to full, to get the old full run. An optional setting can refuse a run whose estimate is over a set amount.
- **Publish and ship now say "Shared as drafts" / "Drafts created"** instead of "Published". They print one line per target and a launch checklist of what still needs a person. The checklist is stored in the bundle, and --no-checklist turns it off. With --strict (or the publish.strict setting), the command exits 7 when anything is left out. The check command has a new finding, pieces-not-approved, for unapproved pieces. A re-run after a partial failure creates only what is missing.
- **The Site feed can be approved.** The new Site feed approval setting in the review section lets the feed follow the changelog's approval (the default), have its own approval, or never be held back. In the default mode, approving the feed directly is refused. A changelog approved before this update does not cover the feed until you approve it again.

## Gate a ship and approve from the pull request

- Run ship --check or publish --check, or set the readiness config option to errors or warnings. A ship with findings then stops before anything is sent and exits 7. The default is off.
- An approving review, or a /justshipped approve comment, on the pull request can now approve pieces. Two new review settings turn this on. Both are off by default, and the author needs write access.
- The new review request-changes command records a change request from the CLI. It takes --comment, --by and --bundle.
- The studio kit has "Approve all that have no open findings". It leaves flagged pieces for a person.
- New MCP review tools let an assistant read review state, approve pieces and request changes. The review.mcp setting can limit them to read-only access.
- The README now says which command to use when.

## Rehearse before you push

- The preview command with --local writes the comment body to a file and prints its path. It pushes nothing, posts nothing and needs no token.
- The ship command with --plan shows what each target would do. A normal ship now checks every target's settings before it pushes the bundle branch.
- The pull command with a version fetches the bundle branch. The studio command with --from-branch and a version fetches it and opens the studio. Local edits are never overwritten unless you pass --take-branch.
- A missing git remote now gives one plain message. Git's own text appears only with --verbose.

## See what a run is doing

- The generate, preview, ship and roundup commands print one line per stage on standard error. There is a spinner when standard error is a terminal. Standard output gains no extra lines.
- New global flags: --verbose, --quiet, --no-progress, --log and --log-prompts. An environment variable can also name the log file.
- The generate flag --show-prompts prints what would be sent to the model without calling it. Output is redacted.

## Set up faster

- The init command now asks four questions: platforms, scheduler, model and bundle choice. Each has a flag, and --yes takes the defaults. With no terminal and no --yes, it stops and tells you to pass --yes or the flags.
- It adds a GitHub, GitLab or recognisable Gitea/Forgejo forge source. The flag --forge none skips that.
- It looks for the Claude Code and Codex tools on your PATH.
- Depending on your bundle choice, it writes ignore lines to your git ignore file or tells you to commit the bundle folder.
- It can also write a Pages workflow example and offer a pull request template snippet.
- It no longer writes the feature card template file unless you pass --template.

## Better input and output

- **Release note from the pull request.** A "Release note" or "Release notes" section in a pull or merge request body is used as the author's note for that change. A note that is only none, internal, n/a or skip keeps the change out of the public notes. Tune this in the new author note block in the rules settings.
- **Search on the changelog site.** Index pages get a search box and filters for area, version and month. They run in the browser and are on by default. Turn them off with --no-search or in the site's search settings. Index pages now allow a small script, so their content security policy is a little looser. Release pages and the 404 page keep the old policy.
- **Rename an item once.** The commands justshipped item list and justshipped item edit (with --title, --summary and --clear) set an item's title or summary for every output. The studio has a Rename button beside Why? and Move. A new review setting, with a matching flag and the values rewrite or mark, controls how files that still use the old title are handled.
- **Rewrite one piece.** The new justshipped rewrite command redoes a single piece, with an optional --instruction.
- **See what was left out.** The preview comment, studio review screen and bundle now list changes that were left out, with a reason, and entries that are close calls. The check command adds an unsure-entries warning that never blocks.
- **Edited files.** The check command warns with edited-file-missing-items when a file you edited doesn't mention items added later. A new review setting for edited files can be keep (the default) or append, which adds the new items without rewording your text.

## Studio

- The studio reads the config from disk on every plan, publish and regenerate request. It shows a notice when the file changes under an open page. A studio setting turns off only that notice. An unreadable or invalid config returns an error instead of falling back to the old one.
- After you save Settings, the kit offers "Write it now" for each platform that is on but has no piece.
- Each card shows one state. A rewrite is held as a proposal with Keep or Discard, plus Undo for the last kept rewrite. The studio.rewrite setting chooses propose (the default) or write.

## Where bundles and images go

- The outputs.keep setting can save each shipped bundle to a separate orphan branch or to a pull request. It never writes to the default branch.
- The site command accepts --from-releases to build from bundle zips on Releases. It now fails with a plain message when it finds no bundles, unless you pass --allow-empty.
- The outputs.images.public setting (none, release or site) says where release images get a public address. With release, the Release targets upload the images as assets and pass the addresses to later targets. With site, justshipped site copies them. The doctor and check commands warn when a target needs an image address and nothing provides one.
- The GitHub, Gitea and GitLab Release targets have a new layout choice for the merged body: append (the default), collapse the release tool's notes into a collapsed block, or put the public notes first. The release is no longer described twice.
- With outputs.credits on skip (the default), the credits line is dropped when every author is an owner or maintainer.
- The GitHub target keeps the old asset until its replacement uploads.

## Other additions

- **Cost reporting.** Cost and model reported by the Claude and Codex CLIs are recorded and shown as "as reported by the CLI".
- **Scheduler channels.** The new channels command, run with a target, lists the channels or accounts your scheduler key can see and prints the YAML to paste. Add --write to put the ids into your config. It works for Buffer, Mixpost, Postiz, Publer and Typefully.

## Fixes

- **Doctor and check:**
  - They flag the case where the require approval setting is on, share on branch is off and CI ships.
  - The doctor command checks that your agent CLI model is installed and signed in.
  - It warns when a release tool opens its pull request with the default GitHub Actions token, so your preview or ship workflow never starts.
  - The doctor command and publish --plan now check targets the same way, with plain messages. Publish --plan reports an invalid target inline.
- **Workflows:** workflows from init now include a manual run trigger, and bind the key variable your config names. The example workflows cancel only superseded pull request runs, never a release run.
- **Claim check:**
  - It no longer flags questions, greetings or calls to action, and it gives the same verdict across runs.
  - Accept a sentence with the review approve command or the studio's "remember this for later releases".
  - A new claim strictness setting offers standard, off and strict.
- **Rules-only notes:**
  - Items no longer end with the pull request number in brackets.
  - Junk commits such as wip are folded away, and a commit and its revert cancel out.
  - The generate command prints a "Rules-only draft" note when no model was used.
- **Smaller fixes:**
  - The plugins command shows real plugin versions.
  - The roundup command places releases by tag date. Pass --place-by bundle to keep the old rule.
  - The voice learn command waits for enough edits (five by default, set with --min-edits or a voice setting). Typing "voice learn" as one word now suggests the spaced form.
  - A nested settings: key gets a message saying to move it.
  - The new app.description key holds the app description, separate from app.audience.
- **Unknown version:** the "Cannot tell the version" error now names the last tag. It prints two commands to copy: generate with --to and the last tag for the last release, and generate with --version and the next version for unreleased work. With no tags, it says so and gives a command that works without them. The exit code is unchanged. The docs now say a release tag is not required.

Full source and issues: https://github.com/cwaits6/justshipped