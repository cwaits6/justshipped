# @justshipped/plugin-source-gitlab

Source plugin `gitlab`: collects the merge requests merged in a release from GitLab's REST API (v4), for gitlab.com and self-managed hosts.

Each commit in the range is looked up with `GET /projects/:id/repository/commits/:sha/merge_requests`. Every merged merge request becomes one change, `mr:gitlab:<iid>`, with its title, description, labels, author, the commits it covers (`commit:<sha>`) and the same-project issues its description closes (`issue:gitlab:<iid>`).

| Setting | Default | What |
| --- | --- | --- |
| `project` | (required) | Project path such as `example/pebble`, or the numeric project id |
| `host` | `https://gitlab.com` | Where GitLab is served, for example `https://gitlab.pebble.example.com`; https only |
| `token_env` | `GITLAB_TOKEN` | Name of the env var holding the token. Unset or empty means unauthenticated requests |
| `paths` | `[]` | Globs; only commits touching a matching path are looked up |

In GitLab CI, set `token_env: CI_JOB_TOKEN`: the job token is sent in the `JOB-TOKEN` header. Which endpoints a job token may read depends on the GitLab version and the project's job token settings; use a project or personal access token with `read_api` when it is refused.

## Release note section

The plugin passes each merge request's description on whole. The core reads a named section of it (`## Release note` by default) as the author's note for the app's users: the starting text of the change's item, or, when it is only a skip word such as `none`, the reason the change stays out of the public notes. The names, the skip words and the length cap are `rules.author_note` in the config; nothing is set on this plugin. See [Release note section](../../docs/config.md#release-note-section).
