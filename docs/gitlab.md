# GitLab CI/CD

The component in [`templates/gitlab/justshipped.yml`](../templates/gitlab/justshipped.yml) adds one job that runs Just Shipped in its Docker image and keeps the release bundle (`releases/`) as a job artifact.

## Usage

In the `.gitlab-ci.yml` of the Pebble repository (`example/pebble`):

```yaml
include:
  - remote: https://raw.githubusercontent.com/cwaits6/justshipped/1.2.3/templates/gitlab/justshipped.yml
    inputs:
      image_version: "1.2.3"
```

Pin the URL to a tag or a commit SHA, and set `image_version` to the same release, so the job definition and the image never change under you.

Once the component is in the GitLab CI/CD Catalog, the include becomes:

```yaml
include:
  - component: gitlab.com/<namespace>/justshipped/justshipped@1.2.3
    inputs:
      image_version: "1.2.3"
```

The catalog entry does not exist yet; use `include: remote:` until it does. GitLab names a catalog component after its file directly in the project's `templates/` folder, so the GitLab project carries this file as `templates/justshipped.yml`.

## Inputs

| Input | Default | What it does |
| --- | --- | --- |
| `args` | `generate` | Arguments passed to `justshipped`. Only letters, digits, spaces, and `._=/:,@+-` are accepted, because the value is placed in the job's shell script. |
| `image_version` | `latest` | Tag of the `ghcr.io/cwaits6/justshipped` image to run. Must be a valid image tag. |
| `stage` | `deploy` | Pipeline stage the job runs in. Use a stage your pipeline defines. |

## Running only on tags

The job is named `justshipped`. Add keys to it in your own `.gitlab-ci.yml`, such as a rule that runs it only for a tag:

```yaml
include:
  - remote: https://raw.githubusercontent.com/cwaits6/justshipped/1.2.3/templates/gitlab/justshipped.yml
    inputs:
      image_version: "1.2.3"

justshipped:
  rules:
    - if: $CI_COMMIT_TAG
```

## Secrets

Just Shipped reads secrets by environment variable name only. For AI, add the provider key (such as `ANTHROPIC_API_KEY`) as a masked and protected CI/CD variable under **Settings > CI/CD > Variables**; the job sees it as an environment variable. Without a provider key the run is rules-only.

## The bundle

The job saves `releases/` as an artifact, without the bundle's `internal/` folder (`releases/**/internal/**`). Download it from the job page or the pipeline's artifacts menu.

> [!WARNING]
> `internal/` holds notes for your team only, such as the support memo. On a public project with public pipelines, anyone who can see the pipeline may be able to download its artifacts, so `internal/` must never go into one. If you change `outputs.bundle_dir` or add `artifacts` of your own to the job, keep `internal/` out of them. To keep the whole artifact to project members, add `access: developer` under the job's `artifacts`.
>
> The bundle's `release.json` goes into the artifact as it is: it is the full manifest, so it names every output, internal ones included (such as `internal/support.md`), and may hold the text of a person's edits to them. On a public project, set `access: developer` so only project members can download the artifact:
>
> ```yaml
> justshipped:
>   artifacts:
>     access: developer
> ```

## Notes

- The job sets `GIT_DEPTH: "0"`, because the release range is resolved from the full history and tags.
- The image runs as a non-root user. GitLab's Docker and Kubernetes executors make the checkout writable for any user by default; if your runner changes that (`FF_DISABLE_UMASK_FOR_DOCKER_EXECUTOR`), the job needs write access to the project directory to save `releases/`.
- The image carries Chromium, which screenshots use.
- A `## Release note` section in a merge request's description is read as its author's note for users. `justshipped init --pr-template` writes `.gitlab/merge_request_templates/Default.md` with the section. See [Release note section](config.md#release-note-section).
