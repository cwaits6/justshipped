// SPDX-License-Identifier: Apache-2.0
import { readFile } from "node:fs/promises";
import {
  BudgetExhaustedError,
  bundleFolderName,
  ConfigError,
  checkReadiness,
  editedFileGaps,
  isRequesterPath,
  ModelConfigError,
  ModelError,
  ModelOutputError,
  ModelRunError,
  openPieceFindings,
  ReleaseRangeError,
  RoundupError,
  SourceError,
  withPublicFolder,
  zipBundle,
} from "@justshipped/core";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { AddPluginRequest, addPlugin, isAddable } from "./add-plugin";
import { BackdropRequest, backdropStatus, makeBackdrop } from "./backdrop";
import { findBrand } from "./brand";
import {
  bundleFile,
  bytesHoldSecret,
  generatedKey,
  holdsSecret,
  listBundles,
  locateBundle,
  MAX_TEXT_BYTES,
  saveEdits,
  textFiles,
} from "./bundles";
import { ChecklistTickRequest, checklistOf, tickChecklist } from "./checklist";
import { AcceptClaimRequest, acceptClaim, acceptedView, claimSettings } from "./claims";
import { configFile, configStamp, freshConfig, patchConfig, readConfig } from "./config";
import {
  bundleBranch,
  createGitRunner,
  GitRemoteError,
  pushBundle,
  withoutCredentials,
} from "./core-internals";
import { dropDemo } from "./demos";
import { engagementView, refreshEngagementView } from "./engagement";
import { envStatus } from "./env-status";
import { HttpError, StudioStartError, warningsOf } from "./errors";
import { ItemOverrideRequest, renameItem } from "./items";
import { learnedView } from "./learned";
import {
  estimateNewRelease,
  NewReleaseRequest,
  newReleaseDraft,
  startNewRelease,
} from "./new-release";
import { OverridePatch, patchOverrides } from "./overrides";
import { ImagePreviewRequest, previewImage } from "./preview";
import { RegenerateRequest, regenerate } from "./regenerate";
import { renderImages, undrawnImages } from "./render";
import {
  ApproveAllRequest,
  addComment,
  approveAll,
  piecesOf,
  ReviewCommentRequest,
  ReviewStateRequest,
  reviewsOf,
  setState,
} from "./reviews";
import { canUndo, discardProposal, keepProposal, UndoRequest, undoRewrite } from "./rewrites";
import {
  listRoundups,
  locateRoundup,
  makeRoundupBackdrop,
  planRoundupTarget,
  publishRoundupTarget,
  regenerateRoundup,
  renderRoundupImages,
  saveRoundupEdits,
} from "./roundups";
import {
  crossSiteGuard,
  frameGuard,
  hostGuard,
  isLoopbackHost,
  passwordGuard,
  SESSION_PATH,
  sessionCookieName,
  sessionGuard,
  tokenExchange,
} from "./security";
import { contentType, serveAsset } from "./static";
import { createStudio, type StudioOptions } from "./studio";
import { planTarget, publishTarget } from "./targets";
import {
  listTemplates,
  previewTemplate,
  readTemplate,
  SaveTemplateRequest,
  saveTemplate,
  TemplatePreviewRequest,
} from "./templates";
import {
  LearnRequest,
  learnVoiceProfile,
  SaveVoiceRequest,
  saveVoiceProfile,
  voiceStatus,
} from "./voice";

const DEFAULT_HOST = "127.0.0.1";
const PLAN_REFUSED = "nothing was planned";
const PUBLISH_REFUSED = "nothing was sent";
/** The largest request body: one edited text file, or an override patch carrying one, JSON-escaped. */
const MAX_BODY_BYTES = 2 * MAX_TEXT_BYTES + 64 * 1024;

async function jsonBody(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    throw new HttpError(400, "The request body is not valid JSON.");
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, "The request body is not valid JSON.");
  }
}

const RenderRequest = z.object({
  images: z
    .array(
      z
        .string()
        .max(512)
        .regex(/\.png$/i),
    )
    .max(64)
    .optional(),
});

/**
 * The bundle-relative path after `/files/`. Each segment is decoded on its own, so an encoded
 * slash or a dot segment cannot stand in for a path separator or a parent folder.
 */
function filePath(c: Context): string {
  const segments = new URL(c.req.url).pathname.split("/").slice(5);
  const decoded: string[] = [];
  for (const segment of segments) {
    let name: string;
    try {
      name = decodeURIComponent(segment);
    } catch {
      name = "";
    }
    if (name === "" || name === "." || name === ".." || /[/\\\0]/.test(name)) {
      throw new HttpError(400, "That is not a path inside the bundle.");
    }
    decoded.push(name);
  }
  if (decoded.length === 0) throw new HttpError(400, "That is not a path inside the bundle.");
  return decoded.join("/");
}

/**
 * A bundle file path for the file routes. The notes for the people who asked
 * (`internal/requesters/`) hold personal data: the studio never serves or writes them, and
 * answers as if they were not there.
 */
function bundleFilePath(c: Context): string {
  const rel = filePath(c);
  if (isRequesterPath(rel)) throw new HttpError(404, "There is no such file in the bundle.");
  return rel;
}

/** One file of a bundle or roundup folder, checked for links and for text shaped like a secret. */
async function serveFile(dir: string, rel: string): Promise<Response> {
  const file = await bundleFile(dir, rel);
  if (!file.exists) throw new HttpError(404, "The bundle has no file at that path.");
  const bytes = await readFile(file.path);
  if (bytesHoldSecret(bytes)) {
    throw new HttpError(409, "That file holds text shaped like a secret, so it is not shown.");
  }
  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: {
      "content-type": contentType(rel),
      "x-content-type-options": "nosniff",
      // A bundle file can hold collected text; it is shown as a file, never run as a page.
      "content-security-policy": "default-src 'none'; sandbox",
      "cache-control": "no-store",
    },
  });
}

/**
 * The studio's HTTP app: the API under `/api`, and the UI's files everywhere else. Every route
 * reads and writes the bundle folder through the core, so what the studio saves is what
 * `generate` finds on its next run.
 *
 * Throws `StudioStartError` when `host` is not a loopback address and no password is given,
 * and when neither a password nor a session token is given.
 */
export function createStudioApp(options: StudioOptions): Hono {
  const host = options.host ?? DEFAULT_HOST;
  const password = options.password ?? "";
  if (!isLoopbackHost(host) && password === "") {
    throw new StudioStartError(
      "The studio only listens beyond this computer with a password. Set STUDIO_PASSWORD, or use a loopback host such as 127.0.0.1.",
    );
  }
  const token = options.token ?? "";
  if (password === "" && token === "") {
    throw new StudioStartError("The studio needs a session token or a password to start.");
  }
  const studio = createStudio(options);
  const app = new Hono();

  app.use(frameGuard());
  app.use(hostGuard({ host, port: options.port, allowedHosts: options.allowedHosts }));
  if (password !== "") {
    app.use(passwordGuard(password));
  } else {
    // The UI's files hold no data, so only the API needs the session.
    const cookieName = sessionCookieName(options.port);
    // The launch file's form holds the token and a launch id, nothing more.
    app.use(
      SESSION_PATH,
      bodyLimit({
        maxSize: 4096,
        onError: (c) => c.json({ error: "The request body is too large." }, 413),
      }),
    );
    app.use(tokenExchange(token, cookieName, options.onSession));
    app.use("/api/*", sessionGuard(token, cookieName));
  }
  app.use("/api/*", crossSiteGuard());
  app.use(
    "/api/*",
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: (c) => c.json({ error: "The request body is too large." }, 413),
    }),
  );

  app.onError((error, c) => {
    // Warnings gathered before the failure (a docs page left out, say) go with any status.
    const said = warningsOf(error);
    const warnings = said.length === 0 ? {} : { warnings: said };
    if (error instanceof HttpError) {
      const issues = error.issues === undefined ? {} : { issues: error.issues };
      return c.json({ error: error.message, ...issues, ...warnings }, error.status);
    }
    if (error instanceof z.ZodError) {
      const problems = error.issues
        .slice(0, 10)
        .map((issue) => `${issue.path.join(".") || "(body)"}: ${issue.message}`);
      return c.json(
        { error: `The request is not valid: ${problems.join("; ")}`, ...warnings },
        400,
      );
    }
    if (error instanceof RoundupError) return c.json({ error: error.message, ...warnings }, 409);
    if (error instanceof ConfigError || error instanceof ReleaseRangeError) {
      return c.json({ error: error.message, ...warnings }, 400);
    }
    if (
      error instanceof ModelConfigError ||
      error instanceof ModelError ||
      error instanceof ModelRunError ||
      error instanceof ModelOutputError ||
      error instanceof BudgetExhaustedError ||
      error instanceof SourceError
    ) {
      return c.json({ error: error.message, ...warnings }, 409);
    }
    // A known git failure, in plain words. What git itself said stays out of the browser.
    if (error instanceof GitRemoteError) return c.json({ error: error.message, ...warnings }, 409);
    const message = error instanceof Error ? error.message : "The studio server failed.";
    return c.json({ error: withoutCredentials(message), ...warnings }, 500);
  });

  const bundleOf = (c: Context) => locateBundle(studio, c.req.param("version") ?? "");

  app.get("/api/bundles", async (c) => c.json(await listBundles(studio)));

  // New release: the next release as detected (git only, outside the writer queue), its cost,
  // the run itself through the writer queue, and how the run is going.
  app.get("/api/releases/new", async (c) =>
    c.json(await newReleaseDraft(studio), 200, { "cache-control": "no-store" }),
  );
  app.post("/api/releases/new/estimate", async (c) => {
    const request = NewReleaseRequest.parse(await jsonBody(c));
    return c.json(await estimateNewRelease(studio, request), 200, { "cache-control": "no-store" });
  });
  app.post("/api/releases/new", async (c) => {
    const request = NewReleaseRequest.parse(await jsonBody(c));
    return c.json(await startNewRelease(studio, request));
  });
  app.get("/api/releases/new/status", (c) =>
    c.json(studio.newRelease, 200, { "cache-control": "no-store" }),
  );

  app.get("/api/bundles/:version", async (c) => {
    const { dir, bundle } = await bundleOf(c);
    // The core checks `release.json` when it writes it; one edited by hand has had no check.
    if (holdsSecret(JSON.stringify(bundle))) {
      throw new HttpError(
        409,
        "This bundle's release.json holds text shaped like a secret, so it is not shown. Remove it from the file.",
      );
    }
    return c.json({
      release: bundle,
      files: await textFiles(dir),
      undrawn: await undrawnImages(dir),
    });
  });

  app.patch("/api/bundles/:version/overrides", async (c) => {
    const patch = OverridePatch.parse(await jsonBody(c));
    await studio.exclusive(async () => patchOverrides(studio, await bundleOf(c), patch));
    return c.body(null, 204);
  });

  app.put("/api/bundles/:version/files/*", async (c) => {
    const rel = bundleFilePath(c);
    const text = await c.req.text();
    await studio.exclusive(async () => {
      const { dir, bundle } = await bundleOf(c);
      await saveEdits(
        dir,
        bundle,
        { [generatedKey(bundle, rel)]: text },
        { claims: await claimSettings(studio) },
      );
    });
    return c.body(null, 204);
  });

  app.get("/api/bundles/:version/files/*", async (c) => {
    const rel = bundleFilePath(c);
    const { dir } = await bundleOf(c);
    return serveFile(dir, rel);
  });

  app.post("/api/bundles/:version/regenerate", async (c) => {
    const request = RegenerateRequest.parse(await jsonBody(c));
    const result = await studio.exclusive(async () => {
      // A platform turned on, or a rewrite setting changed, outside the studio counts at once.
      await freshConfig(studio, "nothing was rewritten");
      return regenerate(studio, await bundleOf(c), request);
    });
    return result === undefined
      ? c.body(null, 204)
      : c.json(result, 200, { "cache-control": "no-store" });
  });

  // A proposed rewrite: kept (written as the model's edit) or discarded (nothing is touched).
  app.post("/api/bundles/:version/rewrites/:id/keep", async (c) =>
    c.json(
      await studio.exclusive(async () =>
        keepProposal(studio, await bundleOf(c), c.req.param("id")),
      ),
    ),
  );

  app.delete("/api/bundles/:version/rewrites/:id", async (c) => {
    discardProposal(studio, await bundleOf(c), c.req.param("id"));
    return c.body(null, 204);
  });

  // Whether the last kept rewrite of a file can be undone, and the undo itself.
  app.get("/api/bundles/:version/rewrites/last", async (c) => {
    const { path } = UndoRequest.parse({ path: c.req.query("path") });
    return c.json({ undo: canUndo(studio, await bundleOf(c), path) }, 200, {
      "cache-control": "no-store",
    });
  });

  app.post("/api/bundles/:version/rewrites/undo", async (c) => {
    const { path } = UndoRequest.parse(await jsonBody(c));
    await studio.exclusive(async () => undoRewrite(studio, await bundleOf(c), path));
    return c.body(null, 204);
  });

  // How the last full rewrite is going. Not queued behind the rewrite: it answers while one runs.
  app.get("/api/bundles/:version/rewrite-status", async (c) => {
    const { bundle } = await bundleOf(c);
    const status = studio.rewrites.get(bundle.version) ?? { running: false };
    return c.json(status, 200, { "cache-control": "no-store" });
  });

  app.post("/api/bundles/:version/render", async (c) => {
    // No body draws every image; `{ images: [...] }` draws only those.
    const text = await c.req.text();
    const { images } = RenderRequest.parse(text.trim() === "" ? {} : parseJson(text));
    await studio.exclusive(async () => renderImages(studio, await bundleOf(c), images));
    return c.body(null, 204);
  });

  // Drops an item's recorded demo from the clips, and keeps it dropped on the next run.
  app.post("/api/bundles/:version/demos/:itemId/drop", async (c) => {
    const itemId = c.req.param("itemId") ?? "";
    const clips = await studio.exclusive(async () => dropDemo(studio, await bundleOf(c), itemId));
    return c.json({ clips });
  });

  // A person's own title and summary for one item, as `justshipped item edit` records them.
  app.post("/api/bundles/:version/items/:itemId/override", async (c) => {
    const itemId = c.req.param("itemId") ?? "";
    const request = ItemOverrideRequest.parse(await jsonBody(c));
    return c.json(
      await studio.exclusive(async () => renameItem(studio, await bundleOf(c), itemId, request)),
    );
  });

  // Draws one design of an image, or the chosen one with unsaved words, and saves nothing.
  app.post("/api/bundles/:version/images/preview", async (c) => {
    const request = ImagePreviewRequest.parse(await jsonBody(c));
    return c.json(await previewImage(studio, await bundleOf(c), request), 200, {
      "cache-control": "no-store",
    });
  });

  // Whether an image has a picture behind its words, and whether a new one can be made.
  app.get("/api/bundles/:version/images/backdrop", async (c) => {
    const { image } = BackdropRequest.parse({ image: c.req.query("image") });
    return c.json(await backdropStatus(studio, await bundleOf(c), image), 200, {
      "cache-control": "no-store",
    });
  });

  // Asks the image model for one new picture: it may cost money, so only on this request.
  app.post("/api/bundles/:version/images/backdrop", async (c) => {
    const { image } = BackdropRequest.parse(await jsonBody(c));
    const status = await studio.exclusive(async () =>
      makeBackdrop(studio, await bundleOf(c), image),
    );
    return c.json(status);
  });

  // Comments and approvals per piece, in the bundle's `reviews.json`.
  const releaseReviews = async (c: Context) => {
    const { dir, bundle } = await bundleOf(c);
    return piecesOf(dir, bundle, studio.config.review.feed_approval);
  };

  // "Is it ready?": the list `justshipped check` prints and the preview comment shows. Reads only.
  app.get("/api/bundles/:version/check", async (c) => {
    const { dir, bundle } = await bundleOf(c);
    const findings = await checkReadiness({
      dir,
      bundle,
      config: studio.config,
      plugins: studio.targets,
      env: studio.env,
      acceptedFrom: { cwd: studio.cwd, configFile: (await configFile(studio)).file },
    });
    // A message may quote an item's title from a hand-edited release.json.
    if (holdsSecret(JSON.stringify(findings))) {
      throw new HttpError(
        409,
        "This bundle's release.json holds text shaped like a secret, so it is not shown. Remove it from the file.",
      );
    }
    return c.json({ findings }, 200, { "cache-control": "no-store" });
  });

  // What each file a person edited does not mention, or still mentions, of the release's
  // items as they are now: the Refine screen lists it for the open file. Reads only.
  app.get("/api/bundles/:version/edited-files", async (c) => {
    const { bundle } = await bundleOf(c);
    const files = editedFileGaps(bundle);
    // A title comes from a commit, or from a hand-edited release.json.
    if (holdsSecret(JSON.stringify(files))) {
      throw new HttpError(
        409,
        "This bundle's release.json holds text shaped like a secret, so it is not shown. Remove it from the file.",
      );
    }
    return c.json({ files }, 200, { "cache-control": "no-store" });
  });

  app.get("/api/bundles/:version/reviews", async (c) =>
    c.json(await reviewsOf(studio, await releaseReviews(c)), 200, { "cache-control": "no-store" }),
  );

  // Approves every piece with nothing open on it: no flagged sentence, no edited-file warning,
  // no changes requested. The findings are read inside the same turn as the write.
  app.post("/api/bundles/:version/reviews/approve-all", async (c) => {
    const request = ApproveAllRequest.parse(await jsonBody(c));
    return c.json(
      await studio.exclusive(async () => {
        const { dir, bundle } = await bundleOf(c);
        const held = await openPieceFindings({
          dir,
          bundle,
          config: studio.config,
          acceptedFrom: { cwd: studio.cwd, configFile: (await configFile(studio)).file },
        });
        return approveAll(studio, await releaseReviews(c), held, request);
      }),
    );
  });

  app.post("/api/bundles/:version/reviews/:piece/state", async (c) => {
    const request = ReviewStateRequest.parse(await jsonBody(c));
    return c.json(
      await studio.exclusive(async () =>
        setState(studio, await releaseReviews(c), c.req.param("piece"), request),
      ),
    );
  });

  app.post("/api/bundles/:version/reviews/:piece/comments", async (c) => {
    const request = ReviewCommentRequest.parse(await jsonBody(c));
    return c.json(
      await studio.exclusive(async () =>
        addComment(studio, await releaseReviews(c), c.req.param("piece"), request),
      ),
    );
  });

  // The launch checklist: what still needs a person after sharing, with its ticks.
  app.get("/api/bundles/:version/checklist", async (c) =>
    c.json(await checklistOf(studio, await bundleOf(c)), 200, { "cache-control": "no-store" }),
  );

  app.post("/api/bundles/:version/checklist/:item", async (c) => {
    const { done } = ChecklistTickRequest.parse(await jsonBody(c));
    return c.json(
      await studio.exclusive(async () =>
        tickChecklist(studio, await bundleOf(c), c.req.param("item"), done),
      ),
    );
  });

  // Plans and publishes act on the config file as it is now, never on the one the studio
  // started with, so a review gate or a target changed outside the studio applies at once.
  // Every read of the file is queued with the writers, so a slow read never replaces the
  // config a publish or rewrite loaded and is still acting on.
  app.get("/api/bundles/:version/targets/:id/plan", async (c) => {
    await studio.exclusive(() => freshConfig(studio, PLAN_REFUSED));
    return c.json(await planTarget(studio, await bundleOf(c), c.req.param("id")));
  });

  app.post("/api/bundles/:version/targets/:id/publish", async (c) =>
    c.json(
      await studio.exclusive(async () => {
        await freshConfig(studio, PUBLISH_REFUSED);
        return publishTarget(studio, await bundleOf(c), c.req.param("id"));
      }),
    ),
  );

  // How the posts did: the last numbers read, and a refresh that only reads (GET) the posts
  // `published.json` records. Nothing is posted, edited or sent to a target.
  app.get("/api/bundles/:version/engagement", async (c) =>
    c.json(await engagementView(studio, (await bundleOf(c)).dir), 200, {
      "cache-control": "no-store",
    }),
  );

  app.post("/api/bundles/:version/engagement", async (c) =>
    c.json(
      await studio.exclusive(async () =>
        refreshEngagementView(studio, (await bundleOf(c)).dir, { learn: true }),
      ),
    ),
  );

  // The accepted-claims file: sentences accepted as true of the app, never flagged again.
  app.get("/api/claims/accepted", async (c) =>
    c.json(await acceptedView(studio), 200, { "cache-control": "no-store" }),
  );
  // "Remember for later releases". With `version`, that bundle's flags are settled again.
  app.post("/api/claims/accepted", async (c) => {
    const request = AcceptClaimRequest.parse(await jsonBody(c));
    const version = c.req.query("version");
    const view = await studio.exclusive(async () =>
      acceptClaim(
        studio,
        request,
        version === undefined ? undefined : await locateBundle(studio, version),
      ),
    );
    return c.json(view, 200, { "cache-control": "no-store" });
  });

  // What worked: the learned file's verdicts (numbers and ids only), for the kit's panel.
  app.get("/api/learned", async (c) =>
    c.json(await learnedView(studio), 200, { "cache-control": "no-store" }),
  );

  app.post("/api/bundles/:version/push", async (c) => {
    const result = await studio.exclusive(async () => {
      const { dir, bundle } = await bundleOf(c);
      return pushBundle({
        git: createGitRunner(studio.cwd, studio.gitEnv),
        dir,
        branch: bundleBranch(bundle.version),
        message: `chore: refine ${bundle.app} ${bundle.version} in the studio`,
        reviews: studio.config.review.share_on_branch,
      });
    });
    // Said in plain words, with no path: the person only needs to know an image lost its picture.
    const left = result.leftOff.length;
    const warnings =
      left === 0
        ? []
        : [
            left === 1
              ? "1 picture was too large to save on the release branch, so that image will be drawn without it."
              : `${left} pictures were too large to save on the release branch, so those images will be drawn without them.`,
          ];
    return c.json({
      commit: result.commit,
      created: result.created,
      changed: result.changed,
      warnings,
    });
  });

  app.get("/api/bundles/:version/zip", async (c) => {
    // Read between saves, so the archive's files and its `release.json` are one state.
    const { bundle, bytes } = await studio.exclusive(async () => {
      const located = await bundleOf(c);
      // Without `internal/`: the support memo is copied or downloaded on its own, so a zip
      // shared outside the team never carries it.
      return { bundle: located.bundle, bytes: await withPublicFolder(located.dir, zipBundle) };
    });
    const name = `${bundleFolderName(bundle.app)}-${bundleFolderName(bundle.version)}.zip`;
    return c.body(new Uint8Array(bytes), 200, {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="${name}"`,
      "cache-control": "no-store",
    });
  });

  // Roundups, beside the releases: the same file routes and checks, through the core's
  // roundup paths for writing again and sharing.
  const roundupOf = (c: Context) => locateRoundup(studio, c.req.param("name") ?? "");

  app.get("/api/roundups", async (c) => c.json(await listRoundups(studio)));

  app.get("/api/roundups/:name", async (c) => {
    const { dir, roundup } = await roundupOf(c);
    if (holdsSecret(JSON.stringify(roundup))) {
      throw new HttpError(
        409,
        "This roundup's roundup.json holds text shaped like a secret, so it is not shown. Remove it from the file.",
      );
    }
    return c.json({ roundup, files: await textFiles(dir) });
  });

  app.put("/api/roundups/:name/files/*", async (c) => {
    const rel = filePath(c);
    const text = await c.req.text();
    await studio.exclusive(async () => {
      const { dir, roundup } = await roundupOf(c);
      await saveRoundupEdits(dir, roundup, { [generatedKey(roundup, rel)]: text });
    });
    return c.body(null, 204);
  });

  app.get("/api/roundups/:name/files/*", async (c) => {
    const rel = filePath(c);
    const { dir } = await roundupOf(c);
    return serveFile(dir, rel);
  });

  app.post("/api/roundups/:name/regenerate", async (c) => {
    const request = RegenerateRequest.parse(await jsonBody(c));
    await studio.exclusive(async () => {
      // As for a release: a change to the config file outside the studio counts at once.
      await freshConfig(studio, "nothing was rewritten");
      return regenerateRoundup(studio, await roundupOf(c), request);
    });
    return c.body(null, 204);
  });

  app.post("/api/roundups/:name/render", async (c) => {
    const text = await c.req.text();
    const { images } = RenderRequest.parse(text.trim() === "" ? {} : parseJson(text));
    await studio.exclusive(async () => renderRoundupImages(studio, await roundupOf(c), images));
    return c.body(null, 204);
  });

  app.post("/api/roundups/:name/images/preview", async (c) => {
    const request = ImagePreviewRequest.parse(await jsonBody(c));
    return c.json(await previewImage(studio, await roundupOf(c), request), 200, {
      "cache-control": "no-store",
    });
  });

  // A roundup image's picture behind the words, as a release image's.
  app.get("/api/roundups/:name/images/backdrop", async (c) => {
    const { image } = BackdropRequest.parse({ image: c.req.query("image") });
    return c.json(await backdropStatus(studio, await roundupOf(c), image), 200, {
      "cache-control": "no-store",
    });
  });

  // Asks the image model for one new picture: it may cost money, so only on this request.
  app.post("/api/roundups/:name/images/backdrop", async (c) => {
    const { image } = BackdropRequest.parse(await jsonBody(c));
    const status = await studio.exclusive(async () =>
      makeRoundupBackdrop(studio, await roundupOf(c), image),
    );
    return c.json(status);
  });

  const roundupReviews = async (c: Context) => {
    const { dir, roundup } = await roundupOf(c);
    return piecesOf(dir, roundup);
  };

  app.get("/api/roundups/:name/reviews", async (c) =>
    c.json(await reviewsOf(studio, await roundupReviews(c)), 200, { "cache-control": "no-store" }),
  );

  // A roundup has no checked sentences or edited-file findings: only changes requested holds.
  app.post("/api/roundups/:name/reviews/approve-all", async (c) => {
    const request = ApproveAllRequest.parse(await jsonBody(c));
    return c.json(
      await studio.exclusive(async () =>
        approveAll(studio, await roundupReviews(c), new Map(), request),
      ),
    );
  });

  app.post("/api/roundups/:name/reviews/:piece/state", async (c) => {
    const request = ReviewStateRequest.parse(await jsonBody(c));
    return c.json(
      await studio.exclusive(async () =>
        setState(studio, await roundupReviews(c), c.req.param("piece"), request),
      ),
    );
  });

  app.post("/api/roundups/:name/reviews/:piece/comments", async (c) => {
    const request = ReviewCommentRequest.parse(await jsonBody(c));
    return c.json(
      await studio.exclusive(async () =>
        addComment(studio, await roundupReviews(c), c.req.param("piece"), request),
      ),
    );
  });

  app.get("/api/roundups/:name/targets/:id/plan", async (c) => {
    await studio.exclusive(() => freshConfig(studio, PLAN_REFUSED));
    return c.json(await planRoundupTarget(studio, await roundupOf(c), c.req.param("id")));
  });

  app.post("/api/roundups/:name/targets/:id/publish", async (c) =>
    c.json(
      await studio.exclusive(async () => {
        await freshConfig(studio, PUBLISH_REFUSED);
        return publishRoundupTarget(studio, await roundupOf(c), c.req.param("id"));
      }),
    ),
  );

  app.get("/api/roundups/:name/engagement", async (c) =>
    c.json(await engagementView(studio, (await roundupOf(c)).dir), 200, {
      "cache-control": "no-store",
    }),
  );

  app.post("/api/roundups/:name/engagement", async (c) =>
    c.json(
      await studio.exclusive(async () => refreshEngagementView(studio, (await roundupOf(c)).dir)),
    ),
  );

  app.get("/api/roundups/:name/zip", async (c) => {
    const { roundup, bytes } = await studio.exclusive(async () => {
      const located = await roundupOf(c);
      // Without `internal/`, `published.json` and `engagement.json`, as a release's zip.
      return { roundup: located.roundup, bytes: await withPublicFolder(located.dir, zipBundle) };
    });
    const name = `${bundleFolderName(roundup.app)}-roundup-${roundup.name}.zip`;
    return c.body(new Uint8Array(bytes), 200, {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="${name}"`,
      "cache-control": "no-store",
    });
  });

  // The config holds env var names only (`*_env`); no value is ever read into it. One with
  // a credential pasted in by hand (a target's settings take any key) is not shown.
  app.get("/api/config", async (c) => {
    // Read outside the writer queue, and not made the studio's own: a page opened during a
    // long rewrite or publish still gets its settings, and that run keeps the config it has.
    const config = await readConfig(studio, "the settings are not shown");
    if (holdsSecret(JSON.stringify(config))) {
      throw new HttpError(
        409,
        "The config file holds text shaped like a secret, so it is not shown. Put the secret in an environment variable and name it in a *_env setting.",
      );
    }
    return c.json(config);
  });

  // Whether the config file changed since a page loaded: a hash of its bytes, never its text.
  app.get("/api/config/stamp", async (c) =>
    c.json(await configStamp(studio), 200, { "cache-control": "no-store" }),
  );

  app.patch("/api/config", async (c) => {
    const patch = await jsonBody(c);
    // Its own queue: a settings save never waits behind a rewrite or a publish.
    return c.json(await patchConfig(studio, patch));
  });

  // Adds a first-party source or target with its settings; nothing that runs a command.
  app.post("/api/config/plugins", async (c) => {
    const request = AddPluginRequest.parse(await jsonBody(c));
    return c.json(await addPlugin(studio, request));
  });

  // The app's own logo, colors and fonts found in the repository. Read only: nothing is saved.
  app.get("/api/brand/detect", async (c) => c.json(await findBrand(studio)));

  app.get("/api/plugins", (c) =>
    c.json(
      studio.plugins.map((plugin) => {
        let settingsSchema: unknown;
        try {
          settingsSchema = z.toJSONSchema(plugin.settings);
        } catch {
          // A schema JSON Schema cannot express: the plugin is listed without a form.
        }
        return {
          id: plugin.id,
          kind: plugin.kind,
          // Offered by Settings' add lists: a first-party source or target that runs no command.
          addable: isAddable(studio, plugin),
          ...(settingsSchema === undefined ? {} : { settingsSchema }),
        };
      }),
    ),
  );

  // Image templates: the list, one declarative template, a preview of unsaved changes (saves
  // nothing), and saving one the person reviewed into the repository's templates folder.
  app.get("/api/templates", async (c) =>
    c.json(await listTemplates(studio), 200, { "cache-control": "no-store" }),
  );

  app.post("/api/templates/preview", async (c) => {
    const request = TemplatePreviewRequest.parse(await jsonBody(c));
    return c.json(await previewTemplate(studio, request), 200, { "cache-control": "no-store" });
  });

  app.get("/api/templates/:name", async (c) =>
    c.json(await readTemplate(studio, c.req.param("name")), 200, { "cache-control": "no-store" }),
  );

  app.put("/api/templates/:name", async (c) => {
    const request = SaveTemplateRequest.parse(await jsonBody(c));
    return c.json(await studio.exclusive(() => saveTemplate(studio, c.req.param("name"), request)));
  });

  // Names and booleans only: the settings screen shows "set" or "not set", never a value.
  app.get("/api/env-status", (c) => c.json(envStatus(studio)));

  // The voice profile, checked on read: one that cannot be used is not shown, only why.
  app.get("/api/voice", async (c) =>
    c.json(await voiceStatus(studio), 200, { "cache-control": "no-store" }),
  );

  // Asks the write model for a profile learned from the edits. Saves nothing.
  app.post("/api/voice/learn", async (c) => {
    const text = await c.req.text();
    const request = LearnRequest.parse(text.trim() === "" ? {} : parseJson(text));
    return c.json(await learnVoiceProfile(studio, request), 200, { "cache-control": "no-store" });
  });

  // Saves the profile the person chose, only when they ask.
  app.put("/api/voice", async (c) => {
    const request = SaveVoiceRequest.parse(await jsonBody(c));
    return c.json(await studio.exclusive(() => saveVoiceProfile(studio, request)));
  });

  app.all("/api/*", (c) => c.json({ error: "No such API route." }, 404));
  app.all("/api", (c) => c.json({ error: "No such API route." }, 404));

  app.get("*", (c) => {
    const response = serveAsset(options.assets, new URL(c.req.url).pathname);
    return response ?? c.json({ error: "The studio UI is not included in this build." }, 404);
  });

  return app;
}
