# @justshipped/plugin-target-gitlab-release

Target plugin `gitlab-release`: writes the GitLab Release description from a release bundle and attaches the full bundle zip as a release link. Works with gitlab.com and self-managed hosts.

- It never creates or publishes a release. The release for the tag must already exist; a missing one is an error that names the command that creates it: ``No release for tag "v1.2.0" in example/pebble. Create it with: glab release create v1.2.0``. A tag that would need quoting is shown as `<tag>`.
- There is no `create_draft_release` setting here, unlike the GitHub and Gitea targets: GitLab has no draft releases, and creating a release there creates the tag when it is missing.
- Re-runs are idempotent: the description lives between `<!-- justshipped:start -->` and `<!-- justshipped:end -->` markers and is replaced in place, and the release link named `<app>-<version>-bundle.zip` is updated in place, never duplicated.
- `mode: merge` (the default) keeps whatever a release tool already wrote and puts the notes after it. `mode: replace` writes only the notes.
- The zip is stored in the project's generic package registry as package `justshipped-bundle`, version `<version>`, and the link points at that file. The token needs to write releases and packages (`api` scope, or a CI job token in a job that may do both).

| Setting | Default | What |
| --- | --- | --- |
| `project` | (required) | Project path such as `example/pebble`, or the numeric project id |
| `host` | `https://gitlab.com` | Where GitLab is served, for example `https://gitlab.pebble.example.com`; https only |
| `token_env` | `GITLAB_TOKEN` | Name of the env var holding the token. `CI_JOB_TOKEN` is sent as a job token |
| `tag` | `v<version>` | The release's tag |
| `attach_zip` | `true` | Attach `<app>-<version>-bundle.zip` |
| `image_assets` | `false` | Upload the release's social, blog and newsletter images as assets, so targets that take an image only by address can link them. Turned on by `outputs.images.public: release` |
| `mode` | `merge` | `merge` or `replace` |
| `credits` | `true` | Add the "Thanks to" line |
| `internal_authors` | `[]` | Names never credited |
