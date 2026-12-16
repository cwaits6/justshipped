# Just Shipped 0.4.0

This release changes a few defaults you will notice on your next run. It also adds a readiness gate, a cost estimate before model calls, progress output, and a way to rewrite one piece without redoing the rest.

## Changes to what happens when you run it

**A silent model failure now fails the run.** If your configured model produces nothing usable, the run exits 5 and prints the redacted cause. Before, it exited 0. Nothing is written, so an existing bundle stays as it was. To get the old fallback to rules, pass --allow-rules-fallback or turn on the matching option under model.

**A dry run costs less.** With a model, generate --dry-run now stops after classify and group. It prints the table and an estimate of tokens and cost for the write stages, and it skips the model calls for them. Pass --dry-run=full, or set the matching model setting to full, to keep the old full run. Cost and model reported by the Claude and Codex CLIs are now recorded and shown as "as reported by the CLI". An optional setting can refuse a run whose estimate is over a set amount.

**publish and ship say what they did.** They now print "Shared as drafts" or "Drafts created" instead of "Published". You get one line per target and a launch checklist of what still needs a person. The checklist is stored in the bundle, and --no-checklist turns it off. With --strict (or the publish.strict setting), the command exits 7 when anything is left out. The check command has a new finding, pieces-not-approved, for unapproved pieces. A re-run after a partial failure creates only what is missing.

**Re-runs keep unchanged pieces.** A piece whose inputs haven't changed is kept. A new review setting for unchanged pieces, or generate --unchanged-pieces for one run, switches back to rewriting. generate --retry-fallbacks calls the model only for pieces that rules wrote.

## New in this release

**Readiness gate.** Run ship --check or publish --check, or set the readiness config option to errors or warnings. A ship with findings then stops before anything is sent and exits 7. The default is off.

**Approve from the pull request.** An approving review, or a /justshipped approve comment, on the pull request can now approve pieces. Two new review settings turn this on. Both are off by default, and the author needs write access. The README now says which command to use when.

**Rewrite one piece.** The new justshipped rewrite command redoes a single piece. Add --instruction to tell it what to change.

**Progress, verbose output and a log file.** The generate, preview, ship and roundup commands print one line per stage on standard error, with a spinner when standard error is a terminal. New global flags help you debug a run: --verbose, --quiet, --no-progress, --log and --log-prompts. An environment variable can also name the log file. generate --show-prompts prints what would be sent to the model without calling it. Output is redacted, and standard output gains no extra lines.

**Use the release note from the pull request.** A "Release note" or "Release notes" section in a pull or merge request body is now used as the author's note for that change. A note that is only none, internal, n/a or skip keeps the change out of the public notes. Tune it in the new author note block in the rules settings. init can also offer a pull request template snippet.

**Keep shipped bundles, or build the site from them.** The new outputs.keep setting can save each shipped bundle to a separate orphan branch or to a pull request. It never writes to the default branch. The site command accepts --from-releases to build from bundle zips on Releases. It now fails with a plain message when it finds no bundles, unless you pass --allow-empty. init can also write a Pages workflow example.

**init asks what to set up.** In a terminal, init now asks four questions: platforms, scheduler, model and bundle choice. Each has a flag, and --yes takes the defaults. It also adds a forge source for GitHub, GitLab and recognisable Gitea/Forgejo origins. init and doctor look for claude and codex on your PATH.

## Also in this release

**Review and preview**
- justshipped review request-changes records a change request on one or more pieces. The studio kit can approve every piece that has no open findings.
- MCP gets review tools. review.mcp sets whether they have full access or can only read.
- A new setting for the Site feed's approval takes changelog, own or none.
- preview --local writes the comment to a file and posts nothing. ship --plan shows what every target would do without sending.
- justshipped pull, given a version, fetches the bundle branch. justshipped studio --from-branch, given a version, fetches it and opens the studio.
- ship now checks all target settings before it pushes the bundle branch. A missing git remote gets one plain message.
- The preview comment, studio review screen and bundle now list changes that were left out, with a reason, and entries that are close calls. The check command adds an unsure-entries warning that never blocks.
- check warns with edited-file-missing-items when a file you edited doesn't mention items added later. A new review setting for edited files can be keep (the default) or append. append adds the new items without rewording your text.

**Items and images**
- justshipped item list and justshipped item edit (with --title, --summary and --clear) let you set an item's title or summary once. Every output uses it. The studio has a Rename button beside Why? and Move. A new review setting, with a matching flag and the values rewrite or mark, controls how files that still use the old title are handled.
- The new outputs.images.public setting (none, release or site) says where release images get a public address. With release, the Release targets upload the images as assets and pass the addresses to later targets. With site, justshipped site copies them. doctor and check warn when a target needs an image address and nothing provides one.

**Targets**
- The new channels command, run with a target, lists the channels or accounts your scheduler key can see and prints the YAML to paste. Add --write to put the ids into your config. It works for Buffer, Mixpost, Postiz, Publer and Typefully.
- The GitHub, Gitea and GitLab Release targets have a new layout choice for the merged body. append is the default. The other two options put the release tool's notes in a collapsed block, or put the public notes first. The release is no longer described twice.
- With outputs.credits on skip (the default), the credits line is dropped when every author is an owner or maintainer.
- The GitHub target now keeps the old asset until its replacement uploads.

**Studio**
- The studio reads the config from disk on each request. It shows a notice when the file changed, and returns a 409 if the file is unreadable or invalid.
- After you save Settings, it offers "Write it now" for any platform that is on but has no piece.
- Each card shows one state. A rewrite shows old and new text side by side so you can Keep or Discard it. The studio.rewrite setting chooses between propose and write.

**Fewer false alarms and clearer messages**
- The claim check no longer flags questions, greetings or calls to action, and it gives the same verdict across runs. Accept a sentence with review approve or the studio's "remember this for later releases". A new claim strictness setting offers standard, off and strict.
- Rules-only notes no longer end items with the pull request number in brackets. Junk commits such as wip are folded away, and a commit and its revert cancel out. generate prints a "Rules-only draft" note when no model was used.
- doctor warns when a release tool opens its pull request with the default token GitHub Actions provides, so your preview or ship workflow never starts. The example workflows cancel only superseded pull request runs, never a release run.
- doctor and check flag the case where the require approval setting is on, the share on branch setting is off and CI ships. doctor also checks that your agent CLI model is installed and signed in.
- Workflows that init writes now include a manual run trigger. They also bind the key variable your config names.
- doctor and publish --plan check targets the same way, with plain messages. publish --plan shows each target's plan and reports an invalid one inline. A nested settings: key now gets a message saying to move it.
- init no longer writes the feature card template file unless you pass --template. The new app.description key holds the app description, separate from app.audience.
- The "Cannot tell the version" error now names the last tag. It prints two commands to copy: justshipped generate with --to set to the last tag, and justshipped generate with --version set to the next version. With no tags, it says so and gives the command that works without them. The exit code is unchanged, and the docs now state that a release tag is not required.
- plugins now shows real plugin versions. roundup places releases by tag date, and --place-by bundle keeps the old rule.
- voice learn waits for enough edits (five by default, set with --min-edits or a voice setting). Typing "voice learn" as one word now suggests the spaced form.

Full source and issues: https://github.com/cwaits6/justshipped