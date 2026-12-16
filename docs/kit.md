# Launch kit page

`justshipped kit` builds one release bundle into a read-only page that anyone on the team can open and look over without running anything: every piece as it will go out, its images, the readiness findings and the launch checklist. It is a folder of static files, like the [changelog site](site.md), but it is not part of it. A release's drafts are not public before it ships.

```sh
justshipped kit            # the newest bundle under outputs.bundle_dir, into launch-kit/
justshipped kit 2.1.0      # a version, or a bundle folder
justshipped kit --out /tmp/pebble-kit --pieces changelog,social,store
```

Open `launch-kit/index.html` in a browser. Nothing has to be served: links are relative and the page needs no server.

## What the page shows

- **Every piece** of the bundle, in the order the studio's kit shows them: the changelog, the blog post, the newsletter, each social post (and its thread), the store text, the Slack and Discord copy, the launch copy, the site feed, the developer notes and the short videos. Long-form pieces (changelog, blog post, newsletter, developer notes) are shown rendered from their Markdown, with the text as written below them; the rest are shown as written, as they will be pasted.
- **A copy button** on each piece and **a download link** on each image and clip, so a person can post by hand from the page. The download links work without JavaScript; the copy buttons are an addition (select the text and copy it by hand without them).
- **The images**: each piece's images beside it, with their alt text, and any other image of the release (screenshots) at the end.
- **Is it ready?**: the findings [`justshipped check`](release-flow.md) gives, each with where to fix it.
- **The launch checklist**: the same list [`publish`](targets.md#the-launch-checklist) prints, built from the bundle as it stands. The bundle is not changed: nothing is ticked or written into it.
- **Each language** of the bundle: the first at `index.html`, every other one at `<tag>/index.html`, with links between them, as the changelog site does.

The page is read-only. It has no form and no button that approves, edits or sends anything: approve and edit in the [studio](studio.md), the CLI (`justshipped review`, `justshipped rewrite`) or the release pull request.

## What it never does

- **Nothing under `internal/`** (the support memo) is shown unless `outputs.kit.internal` or `--internal` turns it on, and then it is marked as for the team only. Requester notes are never shown.
- **It is never written into the changelog site's folder**: not `site/`, not a folder `justshipped site` wrote (it holds `.justshipped-site.json`) or one inside it, and not over or inside the bundle folder. Like the site, it writes only into a new or empty folder or one it wrote before (it holds `.justshipped-kit.json`), and removes the files of the earlier build it no longer makes.
- **Nothing loads from another host**: no fonts, no analytics, no pictures. The page carries the same content security policy as the changelog site's index (`default-src 'none'`, its own stylesheet, fonts, pictures and one script file, `form-action 'none'`), and tells crawlers not to index it.
- **Bundle text is never set as HTML.** Every text from the bundle is escaped; Markdown goes through the site's renderer, which drops raw HTML and shows a picture as its words, and only plain `https:` links become links. Images are copied only from the bundle's own list in `release.json`, never through a symlink and never from outside the bundle.
- **No secret reaches the page.** The bundle holds none by rule, but each piece is checked against the same secret shapes the bundle writer refuses; a piece that matches is left off with a warning that names the piece only, and the page says it was left off.

## Settings

Under `outputs.kit` in the config, with flags for one run:

| Setting | Default | Flag | What it does |
| --- | --- | --- | --- |
| `out` | `launch-kit` | `--out <dir>` | The folder to write, relative to the repository. |
| `internal` | `false` | `--internal`, `--no-internal` | Show the pieces under `internal/` (the support memo), marked as for the team only. |
| `pieces` | every kind | `--pieces <a,b>` | The kinds of piece to show: `changelog`, `post`, `email`, `social`, `store`, `chat`, `launch`, `feed`, `developer`, `video`, `support` (only with `internal` on). |

```yaml
outputs:
  kit:
    out: review/launch-kit
    pieces: [changelog, post, social, store]
```

The page uses the brand's colors, fonts and logo, as the changelog site does.

## In CI

A release's drafts are for the team until the release ships. Keep the folder somewhere only the team can see.

**GitHub Actions**: set the action's `launch-kit` input to `true`. After the run, the action builds the newest bundle's page and uploads it as a workflow artifact, and the preview comment links the run's artifacts. See [Launch kit page](action.md#launch-kit-page).

**Any other CI**: run the command after `preview` or `generate`, and keep the folder as the job's artifact however your CI does it. On GitLab CI/CD:

```yaml
launch-kit:
  stage: release
  needs: [justshipped]
  script:
    - justshipped kit --out launch-kit
  artifacts:
    name: launch-kit
    access: developer # project members only: the drafts are not public yet
    paths: [launch-kit/]
    expire_in: 14 days
```

On Woodpecker, Jenkins or anything else, the same: `justshipped kit --out <dir>`, then archive `<dir>`. The [executable](ci.md#install-the-executable-with-curl) and the [Docker image](ci.md#run-the-docker-image) both carry the command.

> [!WARNING]
> On a public project, a job's artifacts can often be downloaded by anyone who can see the pipeline, and on GitHub a public repository's workflow artifacts can be downloaded by any signed-in user. The page then shows the release's drafts before it ships. Keep the artifact to project members where your CI can (GitLab's `access: developer`), turn the kit on only in private repositories, or leave it off.

## Options

```text
justshipped kit [bundle] [--out <dir>] [--internal | --no-internal] [--pieces <kinds>] [--config <path>] [--json]
```

`--json` prints one object on stdout: the folder, the page, the version, the languages, the pieces shown, the pieces left off, the number of findings, and the files written and removed.
