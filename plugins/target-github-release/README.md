# @justshipped/plugin-target-github-release

Target plugin `github-release`: writes the GitHub Release body from a release bundle and attaches the full bundle as a zip asset.

- It never publishes a release and never creates a tag. The release for the tag must already exist, published or as a draft; a missing one is an error that names the command that creates it: ``No release for tag "v1.2.0" in example/pebble. Create it with: gh release create v1.2.0 --draft (or set create_draft_release: true on this target).`` A tag that would need quoting is shown as `<tag>`.
- With `create_draft_release: true` (off by default) a missing release is created as a **draft**, and the body and the zip are written to it. A draft only: the one create request sends the tag's name, a title and `draft: true`, and nothing ever sets `draft` to false, publishes, or writes a tag or a ref. On GitHub a draft for a tag that does not exist yet makes the tag only when a person publishes the draft.
- A draft is not answered for by its tag, so when the tag has no release the target looks for the release id an earlier run recorded in `published.json` (`existing.release`), then for a draft with that tag in the release list (the first 300 releases). A re-run therefore updates the same draft and never makes a second one. The link is labelled `Draft Release` while the release is a draft.
- Re-runs are idempotent: the body lives between `<!-- justshipped:start -->` and `<!-- justshipped:end -->` markers and is replaced in place, and the zip asset is replaced, never duplicated.
- `mode: merge` (the default) keeps whatever a release tool already wrote and puts the notes after it. `mode: replace` writes only the notes.

| Setting | Default | What |
| --- | --- | --- |
| `repo` | (required) | `owner/name`, for example `example/pebble` |
| `token_env` | `GITHUB_TOKEN` | Name of the env var holding the token |
| `api_url` | `https://api.github.com` | API root; GitHub Enterprise uses `https://<host>/api/v3` |
| `tag` | `v<version>` | The release's tag |
| `attach_zip` | `true` | Attach `<app>-<version>-bundle.zip` |
| `image_assets` | `false` | Upload the release's social, blog and newsletter images as assets, so targets that take an image only by address can link them. Turned on by `outputs.images.public: release` |
| `mode` | `merge` | `merge` or `replace` |
| `credits` | `true` | Add the "Thanks to" line |
| `internal_authors` | `[]` | Names never credited |
| `create_draft_release` | `false` | Create a draft release when the tag has none. Never a published release, never a tag |
| `existing` | `{}` | `release`: the id of the release an earlier run wrote to. Filled in from `published.json` |
