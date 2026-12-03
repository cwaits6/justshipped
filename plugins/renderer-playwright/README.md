# renderer-playwright

Optional screenshots of new features. The renderer opens a **preview** deployment in Chromium, logs in with a demo account when asked, and captures the route an item points to as `images/screenshot-<n>.png` in the bundle.

Screenshots are never required: when the browser library, the browser, or the preview URL is missing, the run warns and the bundle is written without them.

## Setup

The browser library is an optional package. Install it and a browser where the run happens:

```sh
npm install playwright-core
npx playwright-core install chromium
```

```yaml
app:
  name: Pebble
  site: https://pebble.example.com
outputs:
  screenshots:
    plugin: playwright
    base_url_env: PREVIEW_URL        # the variable holding the preview's URL
    login:                           # optional
      url_path: /login
      email_env: DEMO_EMAIL
      password_env: DEMO_PASSWORD
    viewport: { width: 1280, height: 800, scale: 2 }   # the default
    frame: false                     # true draws each capture in the screenshot-frame template
    allow_production: false
```

Every credential is given by the **name** of an environment variable. Values are never logged or written to the bundle, and errors name the preview by its origin only.

## Which routes

An item gets a screenshot when:

- a pull or merge request of the item has a line `screenshot: /path` in its body, or
- the grouping model names a clear UI route for an item of importance 3 or higher.

The path must start with one `/` and may not carry a scheme or a host. It is only ever opened on the preview's own origin. A route that redirects to another origin, or a page that navigates itself there, is refused before the other address is requested, and nothing is captured. Redirects that stay on the preview are followed, up to five. Frames and files the preview's own pages load from other origins are left alone. Service workers are blocked, so every page comes from the preview itself. Each step (opening a page, filling the login form, taking the picture) is given 30 seconds; a route whose page never stops making requests is not captured. At most five screenshots are taken per release.

## Production is refused

When the preview URL's origin equals `app.site`, or a page redirects there, nothing is captured. Set `allow_production: true` only for an app whose production site holds no private data.

The login form is filled through `input[type="email"], input[name="email"]` and `input[type="password"]`, then submitted with Enter. The demo account is typed only on the preview's own origin: when the login path redirects to another origin, nothing is typed and the capture is refused.
