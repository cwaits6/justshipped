# Just Shipped 0.4.0

This release makes runs easier to watch, rehearse and trust. You see more of what the tool does, you can try the preview and ship commands without sending anything, and a silent model failure no longer slips through.

## A silent model failure now fails the run

If a configured model produces nothing usable, the run now exits 5 and prints the cause. The bundle is left untouched. If you want rules to write the pieces that have no text yet, pass --allow-rules-fallback or turn on the matching model setting.

## Progress, verbose output and a log file

The generate, preview, ship and roundup commands now print one line per stage on standard error. A spinner shows only in a terminal.

- --verbose and --quiet change how much is printed.
- --no-progress turns progress off.
- --log \<file> writes a log file. --log-prompts adds the prompts to it.
- generate --show-prompts prints what would be sent to the model, without calling it.

## Cost estimate and cheaper dry runs

With a model, generate --dry-run now stops after the classify and group stages. It prints an estimate for the write stages instead of running them. Use --dry-run=full for the old behaviour.

Costs and model ids reported by the Claude and Codex CLIs are now recorded and shown. An optional setting refuses a run whose estimate is too high.

## init asks what to set up

The init command now asks about platforms, scheduler, model and bundle choice. It writes the forge source for GitHub, GitLab and Gitea/Forgejo origins.

- Each question has a flag.
- --yes takes the defaults.
- Without a terminal, init stops and tells you to pass --yes or the flags.

init also no longer writes the feature card template file unless you ask with --template.

## Rehearse preview and ship locally

- preview --local writes the comment to a file.
- ship --plan shows what each target would do. Nothing is sent.
- justshipped pull \<version> and justshipped studio --from-branch \<version> fetch a bundle branch.
- A missing git remote now gets one plain message.

## Use the author's release note from the pull request

A "Release note" or "Release notes" section in a pull or merge request body is now the starting text for that change in every piece. If the note is only a skip word such as none, the change stays out. A new block of settings under rules controls this.

## Rename an item once, everywhere

justshipped item list and justshipped item edit set a title or summary that every piece then uses. The studio has Rename beside Why? and Move. A new review setting decides whether files that still use the old title are rewritten or marked.

## Request changes and approve a whole kit

- justshipped review request-changes records a change request the same way the studio does.
- The studio kit can approve every piece with no open findings.
- A new setting for the Site feed lets it follow the changelog's approval, get its own approval, or never be held back.
- MCP gets review tools and a review.mcp setting.

## Public addresses for release images

The new outputs.images.public setting (none, release or site) gives images a public address. It either uploads them to the Release or copies them when you run the site command. The doctor and check commands warn when a target needs an image address and nothing provides one.

## Launch checklist after drafts are created

The publish and ship commands now say "Shared as drafts" or "Drafts created". They print a launch checklist of what still needs a person, and the checklist is stored in the bundle. --strict exits 7 when anything is left. Partly failed sends are recorded, so a re-run creates only what is missing.

## Keep shipped bundles, or build the site from releases

- The new outputs.keep setting (none, branch or pr) saves each shipped bundle to a branch or a pull request.
- site --from-releases builds from Release zips.
- The site command now fails when there are no bundles, unless you pass --allow-empty.

## See what was left out and what is unsure

The preview comment, the studio review screen and the bundle now list changes left out of the public notes. They also list entries that are close calls. The check command adds an unsure-entries warning that never blocks.

## Edited files and new changes

The check command now warns with edited-file-missing-items when a file you edited does not mention items added later. To have new items added without rewording your text, set the review setting for edited files to append. The default, keep, leaves the file as it is.

## List scheduler channels

justshipped channels \<target> lists the channels or accounts your configured key can see and prints the YAML to paste. Add --write to put the ids into your config. It works for Buffer, Mixpost, Postiz, Publer and Typefully.

## Fewer false alarms from the claim check

The claim check no longer flags questions, greetings or calls to action. A sentence keeps its verdict while it stays unchanged. You can accept sentences for later releases and run justshipped review approve \<piece>. Claim strictness can be set to standard, off or strict.

## Better doctor and CI checks

- doctor and check warn when approvals are required, CI ships, and approvals are not shared on the branch.
- doctor warns when a release pull request opened with the default GitHub Actions token will leave your preview or ship workflow waiting.
- Workflows written by init gain a trigger so you can re-run them by hand. They no longer run previews twice per update.
- doctor checks that your agent CLI model is installed and signed in.
- doctor now checks targets the same way publish --plan does.

## Clearer errors for targets and versions

- publish --plan now shows each target's plan and flags an invalid one inline. --skip-invalid sends the valid targets.
- The new app.description key keeps the app description apart from app.audience.
- The "Cannot tell the version" error now names the last tag and prints two commands to copy: justshipped generate --to \<last tag> and justshipped generate --version \<next>. With no tags, it says so and gives the command that works without them.

## Cleaner rules-only notes

Rules-only drafts now drop trailing pull request numbers and fold junk subjects such as wip. A commit and its revert cancel out. The generate command prints a "Rules-only draft" note when no model was used.

Full project: https://github.com/cwaits6/justshipped