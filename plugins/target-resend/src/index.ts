// SPDX-License-Identifier: Apache-2.0
import {
  EmailAddress,
  HeaderText,
  headerImage,
  headerImageHtml,
  headerImageNote,
  ImageBaseUrl,
  type Newsletter,
  readNewsletter,
} from "@justshipped/core/newsletter";
import {
  type Ctx,
  defineTargetPlugin,
  EnvVarName,
  PartlyPublishedError,
  type PublicImages,
  type RequesterDraft,
} from "@justshipped/sdk";
import { z } from "zod";

/** Resend's API. Fixed: the API key only ever goes here. */
export const RESEND_API = "https://api.resend.com";
/** Where a person opens a broadcast in Resend. */
export const RESEND_APP = "https://resend.com/broadcasts";

/** A Resend id, which goes into a URL path: letters, digits and dashes only. */
const BroadcastId = z.string().regex(/^[A-Za-z0-9-]{1,64}$/, "must be a Resend broadcast id");
/** A Resend inbox id, which goes into a URL path: letters, digits and dashes only. */
const InboxId = z.string().regex(/^[A-Za-z0-9-]{1,64}$/, "must be a Resend inbox id");
/** A segment (formerly audience) id: it goes in a body only, but is checked the same way. */
const SegmentId = z.string().regex(/^[A-Za-z0-9-]{1,64}$/, "must be a Resend segment id");

/** The sender, `Name <address>` or a bare address. One line, so it cannot add headers. */
const From = z
  .string()
  .trim()
  .max(320)
  .regex(
    /^(?:[^\r\n<>@]{1,200} <[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+>|[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+)$/,
    "must be an address, or a name and an address as `Pebble <news@pebble.example.com>`",
  );

const ResendSettings = z
  .object({
    /** Name of the env var holding the Resend API key. */
    api_key_env: EnvVarName.default("RESEND_API_KEY"),
    /** The segment the broadcast goes to (Resend calls audiences segments now). */
    segment_id: SegmentId.optional(),
    /** The older name for `segment_id`. */
    audience_id: SegmentId.optional(),
    /** The sender, on a domain verified in Resend. */
    from: From,
    /** The subject. Unset: the snippet's title, else the app and version. */
    subject: HeaderText.optional(),
    /** Where replies go. */
    reply_to: EmailAddress.optional(),
    /**
     * Where the app serves the bundle's files, so the header image can be shown. It wins over
     * `outputs.images.public`; with neither, no image.
     */
    image_base_url: ImageBaseUrl.optional(),
    /**
     * Also save a draft email to each person who asked for a change (`outputs.requesters`) and
     * whose source gave an email, in the inbox `inbox_id`. Never sent: a person sends each one.
     */
    requesters: z.boolean().default(false),
    /** The Resend inbox the drafts to the people who asked are saved in. */
    inbox_id: InboxId.optional(),
    /**
     * `broadcast`: the id of the draft an earlier run made, which a re-run updates; and
     * `requester:<key>`, the drafts to the people who asked.
     */
    existing: z.record(z.string(), BroadcastId).default({}),
  })
  .refine((settings) => !settings.requesters || settings.inbox_id !== undefined, {
    message: "set inbox_id, the Resend inbox the drafts to the people who asked are saved in",
    path: ["inbox_id"],
  })
  .refine((settings) => (settings.segment_id ?? settings.audience_id) !== undefined, {
    message: "set segment_id, the Resend segment (or audience) the broadcast goes to",
    path: ["segment_id"],
  })
  .refine(
    (settings) =>
      settings.segment_id === undefined ||
      settings.audience_id === undefined ||
      settings.segment_id === settings.audience_id,
    { message: "set segment_id or audience_id, not both", path: ["audience_id"] },
  );
type Settings = z.infer<typeof ResendSettings>;

const Created = z.object({ id: BroadcastId });
const Draft = z.object({ id: BroadcastId, email_id: z.string().nullish() });

/**
 * The only body a draft to a person who asked is saved with: one address, the subject and the
 * note. Nothing that sends or schedules (`send`, `scheduled_at`) is ever added, and no send
 * endpoint is called.
 */
export function requesterDraftBody(draft: RequesterDraft) {
  return {
    to: [draft.to],
    subject: draft.subject,
    html: neutralizeHtml(draft.html),
    text: neutralizeText(draft.text),
  };
}
const Broadcast = z.object({ id: BroadcastId, status: z.string() });

/**
 * The only broadcast body this target sends. Nothing that sends or schedules a broadcast
 * (`send`, `scheduled_at`) is ever added here, and the send endpoint is never called.
 */
export function draftBody(email: Newsletter, settings: Settings, images?: PublicImages) {
  const subject = settings.subject ?? email.subject;
  let html = email.html;
  const image = headerImage(email, settings.image_base_url, images);
  if (image !== undefined && "url" in image) html = headerImageHtml(image.url, subject) + html;
  return {
    segment_id: (settings.segment_id ?? settings.audience_id) as string,
    from: settings.from,
    subject,
    name: subject,
    html: neutralizeHtml(html),
    text: neutralizeText(email.text),
    ...(settings.reply_to === undefined ? {} : { reply_to: settings.reply_to }),
  };
}

/**
 * Resend fills `{{{contact.*}}}` placeholders in a broadcast. The snippet is model output that
 * read collected text, so braces in its HTML are written as character references, which show
 * the same and fill nothing.
 */
export function neutralizeHtml(html: string): string {
  return html.replace(/\{/g, "&#123;").replace(/\}/g, "&#125;");
}

/** The text part cannot hold character references: runs of braces are split with a space. */
export function neutralizeText(text: string): string {
  return text.replace(/\{(?=\{)/g, "{ ").replace(/\}(?=\})/g, "} ");
}

/**
 * Saves the bundle's newsletter snippet (`email.md`) as a draft broadcast in Resend. It never
 * sends, schedules or test-sends a broadcast, and never changes one that is no longer a draft:
 * a person sends it in Resend.
 */
export function createResendTarget() {
  return defineTargetPlugin({
    id: "resend",
    kind: "target",
    version: "0.0.0",
    experimental: true,
    capabilities: { drafts: true, approval: false, media: "url", channels: [] },
    settings: ResendSettings,
    async plan(ctx, handle, settings) {
      const email = await readNewsletter(handle.dir);
      const subject = settings.subject ?? email.subject;
      const existing = settings.existing.broadcast;
      const actions = [
        existing === undefined
          ? `create a draft broadcast "${subject}"`
          : `update draft broadcast ${existing} ("${subject}"), unless it is no longer a draft`,
      ];
      const note = headerImageNote(
        headerImage(email, settings.image_base_url, handle.images),
        "broadcast",
      );
      if (note !== undefined) actions.push(note);
      if (!ctx.env(settings.api_key_env)) {
        actions.push(`set the ${settings.api_key_env} environment variable before publishing`);
      }
      return { summary: "Save the newsletter as a draft broadcast in Resend", actions };
    },
    async publish(ctx, handle, settings) {
      const email = await readNewsletter(handle.dir);
      const key = ctx.env(settings.api_key_env);
      if (!key) throw new Error(`Resend: set the ${settings.api_key_env} environment variable`);
      const api: Api = { ctx, key };

      let update: string | undefined;
      const existing = settings.existing.broadcast;
      if (existing !== undefined) {
        const answer = await call(api, "GET", `/broadcasts/${existing}`, undefined, {
          missing: true,
        });
        if (answer === MISSING) {
          ctx.logger.warn(`resend: broadcast ${existing} is gone, so a new draft is made`);
        } else {
          const current = parse(Broadcast, answer, "the broadcast");
          if (current.status !== "draft") {
            // A person sent or scheduled it: it is theirs now, and is left as it is.
            ctx.logger.warn(
              `resend: broadcast ${existing} is ${current.status}, no longer a draft, so it was left as it is. Remove existing.broadcast (or published.json's entry) to make a new draft.`,
            );
            return { links: [link(existing)], ids: { broadcast: existing } };
          }
          update = existing;
        }
      }
      const image = headerImage(email, settings.image_base_url, handle.images);
      const note = headerImageNote(image, "broadcast");
      // Said at once for an image left out; an address that may not answer yet is said by the run.
      if (note !== undefined && image !== undefined && "missing" in image) {
        ctx.logger.warn(`resend: ${note}`);
      }

      const body = draftBody(email, settings, handle.images);
      const saved = parse(
        Created,
        update === undefined
          ? await call(api, "POST", "/broadcasts", body)
          : await call(api, "PATCH", `/broadcasts/${update}`, body),
        "the saved broadcast",
      );
      ctx.logger.info(
        `resend: ${update === undefined ? "created" : "updated"} draft broadcast ${saved.id}`,
      );
      return { links: [link(saved.id)], ids: { broadcast: saved.id } };
    },
    /**
     * Saves one draft per person who asked in the inbox `inbox_id`
     * (`POST /inboxes/{inbox}/drafts`); on a re-run, reads the draft and, while it has not been
     * sent (no `email_id`), updates it (`PATCH`). A sent draft is left as it is. Never sends.
     */
    async requesterDrafts(ctx, request, settings) {
      const inbox = settings.inbox_id;
      if (inbox === undefined) throw new Error("Resend: set inbox_id to save drafts to people");
      const key = ctx.env(settings.api_key_env);
      if (!key) throw new Error(`Resend: set the ${settings.api_key_env} environment variable`);
      const api: Api = { ctx, key };
      const base = `/inboxes/${encodeURIComponent(inbox)}/drafts`;
      const ids: Record<string, string> = {};
      let sent = 0;
      for (const draft of request.drafts) {
        const body = requesterDraftBody(draft);
        try {
          const existing = request.existing[draft.key];
          if (existing !== undefined && BroadcastId.safeParse(existing).success) {
            const answer = await call(api, "GET", `${base}/${existing}`, undefined, {
              missing: true,
            });
            if (answer !== MISSING) {
              const current = parse(Draft, answer, "the draft");
              if (current.email_id != null) {
                // Sent by a person: theirs now. Counted, never named.
                sent++;
                ids[draft.key] = existing;
                continue;
              }
              const saved = parse(
                Created,
                await call(api, "PATCH", `${base}/${existing}`, body),
                "the saved draft",
              );
              ids[draft.key] = saved.id;
              continue;
            }
          }
          const saved = parse(Created, await call(api, "POST", base, body), "the saved draft");
          ids[draft.key] = saved.id;
        } catch (error) {
          if (Object.keys(ids).length === 0) throw error;
          throw new PartlyPublishedError(
            error instanceof Error ? error.message : String(error),
            { links: [], ids },
            { cause: error },
          );
        }
      }
      if (sent > 0) {
        ctx.logger.warn(
          `resend: ${sent} draft${sent === 1 ? " was" : "s were"} to people who asked already sent, so left as they are`,
        );
      }
      ctx.logger.info(
        `resend: saved ${Object.keys(ids).length - sent} draft(s) to people who asked`,
      );
      return { links: [], ids };
    },
  });
}

export const resendTarget = createResendTarget();

function link(id: string) {
  return { label: "Resend draft broadcast", url: `${RESEND_APP}/${id}` };
}

interface Api {
  ctx: Ctx;
  key: string;
}

const MISSING = Symbol("missing");

const HINTS: Record<number, string> = {
  401: ": check the API key",
  403: ": the API key may not do this; use a key with full access",
  404: ": check segment_id (or inbox_id)",
  409: ": the broadcast is no longer a draft",
  422: ": Resend refused the broadcast; check from (a verified domain) and segment_id",
  429: ": Resend is limiting requests; run again later",
};

/**
 * One request to Resend's API. The key goes only to Resend, a redirect fails, and an error
 * names the method, path and status: never the key or the response body.
 */
async function call(
  api: Api,
  method: "GET" | "POST" | "PATCH",
  path: string,
  body?: object,
  options: { missing?: boolean } = {},
): Promise<unknown> {
  const url = new URL(path, RESEND_API);
  const headers: Record<string, string> = {
    Authorization: `Bearer ${api.key}`,
    Accept: "application/json",
    "User-Agent": "justshipped",
  };
  const init: RequestInit = { method, headers, redirect: "error", signal: api.ctx.signal };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  let response: Response;
  try {
    response = await api.ctx.fetch(url, init);
  } catch (error) {
    if (api.ctx.signal.aborted) throw error;
    throw new Error(`Resend ${method} ${url.pathname} could not be sent`);
  }
  if (options.missing && response.status === 404) return MISSING;
  if (!response.ok) {
    throw new Error(
      `Resend ${method} ${url.pathname} answered ${response.status}${HINTS[response.status] ?? ""}`,
    );
  }
  try {
    return await response.json();
  } catch {
    throw new Error(`Resend ${method} ${url.pathname} sent a body that is not JSON`);
  }
}

function parse<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new Error(`Resend sent ${what} in a shape not expected`);
  return result.data;
}
