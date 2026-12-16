# @justshipped/plugin-voice-kokoro

Voice plugin `kokoro`: reads each item of a clip aloud for its [voice-over](../../docs/outputs.md#voice-over), using a [Kokoro-FastAPI](https://github.com/remsky/Kokoro-FastAPI) text-to-speech server that you run yourself. Kokoro-FastAPI is open source (Apache-2.0, model and server). The tool bundles and downloads nothing: no model weights, no container, no speech engine. It only sends HTTP requests to the server you name. The plugin is used only when `outputs.video.voice_over.plugin` is `kokoro`.

## Run the server

Run this on your own machine, or on a host you control:

```sh
docker run --rm -p 127.0.0.1:8880:8880 ghcr.io/remsky/kokoro-fastapi-cpu:latest
```

The project's README advises pinning a release tag rather than `:latest`, and covers its other images and options. The server answers on `http://localhost:8880`, which is this plugin's default. The `127.0.0.1:` part keeps the port off the network: the server has no key by default, so anyone who can reach it can use it. This needs Docker Engine 28.0.0 or later: earlier versions let other hosts on the same local network reach a port published on `127.0.0.1`. For a server on another host, publish the port only on an interface you choose, put a proxy with a token and `https` in front of it, and set `base_url` and `api_key_env` to match.

## Config

For Pebble:

```yaml
outputs:
  video:
    enabled: true
    voice_over:
      plugin: kokoro
      settings:
        base_url: http://localhost:8880    # the default
        voice: af_heart                    # the default; or a mix such as af_bella+af_sky
        speed: 1.1
      format: mp3                          # the tool's setting: mp3 or wav
```

| Setting | Default | What it does |
| --- | --- | --- |
| `base_url` | `http://localhost:8880` | Where your Kokoro server answers. http or https only, with no user name, password, query or fragment. A path prefix (`https://tts.pebble.example.com/kokoro`) is kept. |
| `voice` | `af_heart` | A voice your server has, such as `af_bella`, or voices mixed with `+` (and `-`), optionally weighted: `af_bella(2)+af_sky(1)`. A wrong name is an HTTP 400 from the server. |
| `model` | `kokoro` | The model name sent. The server also accepts `tts-1` and `tts-1-hd`. |
| `speed` | `1` | 0.25 to 4, the server's range. |
| `timeout_ms` | `120000` | How long one request may take, from 1000 (1 s) to 600000 (10 min). A CPU server reading a long summary can take a while. |
| `api_key_env` | none | The name of an environment variable holding a bearer token. Use it when you set `API_KEYS` on the server, or put it behind a proxy that asks for one. Unset: no `Authorization` header is sent. Set but the variable is empty: one warning naming the variable, and no call. |

The audio format is the tool's `outputs.video.voice_over.format` (`mp3` or `wav`), not a plugin setting. The language is taken from the voice by the server (its first letter), so pick a voice for the language of your clips.

## What is sent

One `POST <base_url>/v1/audio/speech` per item, with the JSON body `{ model, input, voice, response_format, speed, stream: false }`. The item's text is collected or model-written, so it goes only in `input`: never in the URL, a header or a log line. Nothing else from the repository is sent. A token, when `api_key_env` names one, goes only in the `Authorization: Bearer` header to `base_url`. With plain `http` to another machine, the text and token cross the network unencrypted: use `https`, or keep the server on `localhost`.

## What comes back

- At most 10 MiB of an answer is read; the rest is refused.
- The content type and the first bytes must be the asked container (`audio/mpeg` and an MP3 frame or ID3 tag, or `audio/wav` and `RIFF…WAVE`). Anything else is refused.
- The length is measured from the bytes: a WAV's data size over its byte rate, or an MP3's frames added up. The server's WAV may carry `0xFFFFFFFF` as its sizes, and then the bytes actually present count.

## When it cannot

No server reachable, a timeout, or an answer that is not 2xx: the plugin fails with a plain sentence that names the status (or the error's name) and the server's origin, such as `Kokoro at http://localhost:8880 refused the speech request (HTTP 400)`. It never includes the answer's body (a 400 lists the server's voices and may echo the request), a header or the token. The run warns once, asks for no more voice-overs, and makes the clips without them.

## Cost

$0. A server you run has no per-character price, so the plugin's `estimateUsd` answers 0: the run's cost line reads `Voice-over by kokoro: sent 412 characters for 3 items, about $0.00.`, and a voice-over adds nothing toward `model.max_estimated_cost`. Your own machine's time and power are not counted.

API shape from Kokoro-FastAPI's [README](https://github.com/remsky/Kokoro-FastAPI) and its `api/src/structures/schemas.py` and `api/src/routers/openai_compatible.py`, read 2026-12-16.
