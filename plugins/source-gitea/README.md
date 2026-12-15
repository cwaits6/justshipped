# @justshipped/plugin-source-gitea

Source plugin `gitea`: collects the pull requests merged in a release from a Gitea or Forgejo instance (Codeberg included). Each becomes a change `pr:gitea:<n>`, linked to the commits it covers and to the issues its body closes.

How a commit is matched to its pull request:

1. The release's commits are read with git, merge commits included.
2. Each commit is looked up with `GET /repos/{owner}/{repo}/commits/{sha}/pull`, which answers with the pull request whose merge commit it is: the squash commit, or the merge commit itself.
3. A 404 means "no pull request" or a server without that lookup, and the two cannot be told apart. So for commits still unmatched, closed pull requests are listed most recently updated first and matched by `merge_commit_sha`, stopping at the first page older than those commits.
4. For a merge commit, the pull request also covers the commits the merge brought in.

Only merged pull requests count. The token is sent as `Authorization: token <value>` and only to the configured `host`.

| Setting | Default | What |
| --- | --- | --- |
| `repo` | (required) | `owner/name`, for example `example/pebble` |
| `host` | (required) | The instance's https address, for example `https://git.pebble.example.com`; a subpath is kept |
| `token_env` | `GITEA_TOKEN` | Name of the env var holding the token; unset means unauthenticated requests |
| `paths` | `[]` | Globs; when set, only pull requests touching a matching path are collected |

## Release note section

The plugin passes each pull request's body on whole. The core reads a named section of it (`## Release note` by default) as the author's note for the app's users: the starting text of the change's item, or, when it is only a skip word such as `none`, the reason the change stays out of the public notes. The names, the skip words and the length cap are `rules.author_note` in the config; nothing is set on this plugin. See [Release note section](../../docs/config.md#release-note-section).
