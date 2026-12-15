# Just Shipped 0.4.0

This release makes runs safer and cheaper. A failed model run now stops instead of passing. You can see the cost before you spend it. New commands let you fix names and set-up without editing files by hand.

## A failed model run now fails

If a configured model produces nothing usable, the run now exits 5. It prints the redacted cause and leaves the bundle untouched.

Before, it exited 0. It could replace reviewed AI text with commit subjects, and your CI would not have told you.

- To opt in to a rules fallback, pass --allow-rules-fallback or use the matching model setting.
- After the first timeout or failed CLI start, the run makes no more model calls.
- The check command has a new written-without-model finding.

## See the cost before you pay it

When a model is set, generate --dry-run now stops after classify and group. It prints the table, then prints a token and cost estimate for the write stages. It does not call the model.

For the old full dry run, use --dry-run=full or set the model's dry run setting to full.

Runs also record the cost and model that the Claude and Codex CLIs report in the release bundle data. A run that failed before any cost was reported shows "unknown".

## Use the release note from the pull request

A "Release note" or "Release notes" section in a pull or merge request body is now used as the author's note for that change. This works on GitHub, GitLab and Gitea/Forgejo.

A note that is only a skip word keeps the change out of the public notes. By default the skip words are none, internal, n/a and skip. A new author-note settings block under rules controls this. The init command can offer a pull request template snippet.

## Rename an item once

The new justshipped item list and justshipped item edit commands set a title or summary that every output reads. Use --title, --summary and --clear. You no longer edit each file by hand.

The studio gets a Rename button beside Why? and Move. A review setting for item renames takes rewrite or mark. It controls how files you edited are handled.

## Launch checklist after drafts are created

The publish and ship commands now say "Shared as drafts" or "Drafts created" instead of "Published". They print and store a launch checklist of what still needs a person.

- --strict (or the publish.strict setting) exits 7 when anything is left out.
- --no-checklist turns the checklist off.
- Re-runs after a partial failure create only what is missing.
- The GitHub and Gitea release targets have an opt-in setting to create a draft Release.

## Public addresses for release images

The new outputs.images.public setting says where images get a public address. Its values are none, release and site.

- With release, the GitHub, GitLab and Gitea/Forgejo Release targets upload images as Release assets.
- With site, the justshipped site command copies them, and targets use outputs.site.url.

The doctor and check commands warn (images-no-public-address) when a target needs an image address and none is set.

## Preview shows what was left out

The preview comment, the studio review screen and the bundle now show two lists. "Left out" gives a reason for each change. "Unsure" lists close calls. The check command has a new unsure-entries warning that never blocks. Settings control whether each list shows and how many rows appear.

## Warning when an edited file misses new changes

Each run now reports the release items that a file you edited does not mention. The check command shows an edited-file-missing-items warning, which is an error under --strict.

A new review setting for edited files takes keep or append. With append, the tool adds new items in the file's own format and does not reword your text. The default stays keep.

## Keep bundles on a branch, or build the site from releases

The new outputs.keep setting (none, branch or pr) saves each shipped bundle to a branch or a pull request. It never writes straight to the default branch. The branch is justshipped/bundles by default.

- The site command's --from-releases option builds the site from bundle zips on Releases.
- The site command with no bundles now fails with a plain message unless you pass --allow-empty.
- The init command can write a Pages workflow example.

## List scheduler channels with your key

The new justshipped channels command takes a target name. It uses the key from that target's *_env setting to list the channels or accounts it can see. It then prints the YAML to paste.

Add --write to put the ids into your YAML config. Comments and formatting stay. It works for Buffer, Mixpost, Postiz, Publer and Typefully, and it uses read-only requests.

## Doctor and CI checks

- The doctor command warns when release-please, Changesets or semantic-release opens its pull request or release with the default GitHub token. In that case your Just Shipped workflow never starts.
- The doctor and check commands flag (approvals-not-shared) a setup where approvals are required, a CI workflow ships, and approvals are not shared on the branch.
- The doctor command checks that the configured agent CLI model is installed and signed in. It says "could not check" when it can't tell.
- Workflows from init no longer cancel release runs and avoid duplicate preview runs. They and the examples gain a manual-run trigger.
- The doctor command and publish --plan now check targets the same way, with plain messages for missing values like repo.

## Better notes and fewer false alarms

- The claim check no longer flags questions, greetings and calls to action. It gives the same count on repeat runs over the same commits.
- Remember an accepted sentence for later releases in the studio or with justshipped review approve.
- The new claim strictness setting takes off, standard or strict. A sentence you edited yourself is not flagged.
- Rules-only drafts drop trailing pull request numbers and fold junk subjects like wip or misc. A commit and its revert cancel out. The generate command labels the output "Rules-only draft" when no model was used.

## Smaller changes

- The init command no longer writes the sample feature card template unless you pass --template.
- The publish --plan command shows an invalid target inline beside the valid plans. The new --skip-invalid flag lets a real publish send the valid ones.
- A settings: key nested in a target gets a message saying to move it up.
- A new app.description key holds the app description. app.audience is for who reads the notes.
- "Cannot tell the version" now names the last tag. It prints two commands to copy: justshipped generate --to with that tag, and justshipped generate --version with the next version. With no tags, it says so and gives a command that works without tags. The exit code is unchanged, and the docs now say a release tag is not required.

Full project: https://github.com/cwaits6/justshipped