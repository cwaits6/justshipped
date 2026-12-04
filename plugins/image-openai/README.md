# @justshipped/plugin-image-openai

Image plugin `openai`: paints the optional picture behind a template's words with OpenAI's image generation API (`POST /v1/images/generations`). It is used only when `outputs.images.backdrop` names it; see [`docs/outputs.md`](../../docs/outputs.md).

| Setting | Default | What it does |
| --- | --- | --- |
| `api_key_env` | `OPENAI_API_KEY` | The name of the environment variable that holds the API key. Never the key itself. |
| `model` | `gpt-image-2` | The image model id. |
| `quality` | `medium` | `low`, `medium`, `high` or `auto`. Higher quality costs more. |
| `moderation` | `auto` | `auto` or `low`: OpenAI's own content filter level. |

- What is sent: the backdrop prompt (a short description of an abstract picture or a scene in the brand's colors). No commit, pull request or ticket text is sent directly, but the description is written by the art director after reading the release's items, so it may reflect the featured item; it is checked before it is sent, the model, the size and the quality. Nothing else from the repository.
- The size asked for is the nearest of `1024x1024`, `1536x1024` and `1024x1536` to the image's shape; the renderer crops and scales the picture to fit.
- Each picture is billed by OpenAI to the key's account. A run makes at most `max_per_run` new pictures.
- The key is read from the environment only when a picture is made, and is never logged or put in an error.
