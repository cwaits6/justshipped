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

/** The Marketing API's path on the account's data center. */
export const API_PATH = "/3.0";
/** A data center, such as `us6`. It becomes part of a host name, so it is checked strictly. */
const DATA_CENTER = /^[a-z]{2,4}[0-9]{1,3}$/;
/** The status of a campaign that has not been sent or scheduled. */
export const DRAFT_STATUS = "save";

/** A Mailchimp id, which goes into a URL path: letters and digits only. */
const CampaignId = z.string().regex(/^[A-Za-z0-9]{1,32}$/, "must be a Mailchimp campaign id");

const MailchimpSettings = z.object({
  /** Name of the env var holding the API key (`<key>-<data center>`). */
  api_key_env: EnvVarName.default("MAILCHIMP_API_KEY"),
  /** The data center, such as `us6`. Unset: read from the key's suffix. */
  server: z.string().regex(DATA_CENTER, "must be a data center such as us6").optional(),
  /** The audience (list) the campaign goes to. */
  list_id: z.string().regex(/^[A-Za-z0-9]{1,32}$/, "must be a Mailchimp audience id"),
  /** The sender's name (not an address). Unset: left to the audience's default in Mailchimp. */
  from_name: HeaderText.optional(),
  /** Where replies go. Mailchimp needs one before the campaign can be sent. */
  reply_to: EmailAddress.optional(),
  /** The subject. Unset: the snippet's title, else the app and version. */
  subject: HeaderText.optional(),
  /**
   * Where the app serves the bundle's files, so the header image can be shown. It wins over
   * `outputs.images.public`; with neither, no image.
   */
  image_base_url: ImageBaseUrl.optional(),
  /**
   * Also save a draft campaign to each person who asked for a change (`outputs.requesters`)
   * and whose source gave an email, sent to that address in `list_id` only. Never sent: a
   * person sends each one. It reaches the person only if they are on the audience.
   */
  requesters: z.boolean().default(false),
  /**
   * `campaign`: the id of the draft an earlier run made, which a re-run updates; and
   * `requester:<key>`, the drafts to the people who asked.
   */
  existing: z.record(z.string(), CampaignId).default({}),
});
type Settings = z.infer<typeof MailchimpSettings>;

const Campaign = z.object({
  id: CampaignId,
  status: z.string(),
  web_id: z.number().int().nonnegative().nullish(),
});

/**
 * The campaign's settings. Only these fields are ever sent: never a `status`, schedule or
 * send field, and the send, schedule and test actions are never called.
 */
export function campaignBody(email: Newsletter, settings: Settings, create: boolean) {
  const subject = settings.subject ?? email.subject;
  return {
    ...(create ? { type: "regular" as const } : {}),
    recipients: { list_id: settings.list_id },
    settings: {
      subject_line: subject,
      title: subject,
      ...(settings.from_name === undefined ? {} : { from_name: settings.from_name }),
      ...(settings.reply_to === undefined ? {} : { reply_to: settings.reply_to }),
    },
  };
}

/**
 * A draft campaign to one person who asked: the audience narrowed to their address. Only these
 * fields are ever sent, as for the newsletter.
 */
export function requesterCampaignBody(draft: RequesterDraft, settings: Settings, create: boolean) {
  return {
    ...(create ? { type: "regular" as const } : {}),
    recipients: {
      list_id: settings.list_id,
      segment_opts: {
        match: "all" as const,
        conditions: [{ condition_type: "EmailAddress", field: "EMAIL", op: "is", value: draft.to }],
      },
    },
    settings: {
      subject_line: draft.subject,
      title: draft.subject,
      ...(settings.from_name === undefined ? {} : { from_name: settings.from_name }),
      ...(settings.reply_to === undefined ? {} : { reply_to: settings.reply_to }),
    },
  };
}

/** The campaign's content: the snippet as HTML, and as plain text. */
export function contentBody(email: Newsletter, settings: Settings, images?: PublicImages) {
  let html = email.html;
  const image = headerImage(email, settings.image_base_url, images);
  if (image !== undefined && "url" in image) {
    html = headerImageHtml(image.url, settings.subject ?? email.subject) + html;
  }
  return { html: neutralizeHtml(html), plain_text: neutralizeText(email.text) };
}

/**
 * Mailchimp fills `*|TAG|*` merge tags. The snippet is model output that read collected text,
 * so a bar in its HTML is written as a character reference, which shows the same and fills
 * nothing.
 */
export function neutralizeHtml(html: string): string {
  return html.replace(/\|/g, "&#124;");
}

/** The text part cannot hold character references: a merge tag's `*|` and `|*` get a space. */
export function neutralizeText(text: string): string {
  return text.replace(/\*\|/g, "* |").replace(/\|\*/g, "| *");
}

/** The data center: the `server` setting, else the key's suffix. Never names the key. */
export function dataCenter(key: string, settings: Settings): string {
  if (settings.server !== undefined) return settings.server;
  const suffix = key.slice(key.lastIndexOf("-") + 1);
  if (!key.includes("-") || !DATA_CENTER.test(suffix)) {
    throw new Error(
      `Mailchimp: ${settings.api_key_env} has no data center suffix (such as -us6); set server`,
    );
  }
  return suffix;
}

/**
 * Saves the bundle's newsletter snippet (`email.md`) as a draft regular campaign in Mailchimp.
 * It never sends, schedules or test-sends a campaign, and never changes one that is no longer
 * a draft: a person sends it in Mailchimp.
 */
export function createMailchimpTarget() {
  return defineTargetPlugin({
    id: "mailchimp",
    kind: "target",
    version: "0.0.0",
    experimental: true,
    capabilities: { drafts: true, approval: false, media: "url", channels: [] },
    settings: MailchimpSettings,
    async plan(ctx, handle, settings) {
      const email = await readNewsletter(handle.dir);
      const subject = settings.subject ?? email.subject;
      const existing = settings.existing.campaign;
      const actions = [
        existing === undefined
          ? `create a draft campaign "${subject}" for audience ${settings.list_id}`
          : `update draft campaign ${existing} ("${subject}"), unless it is no longer a draft`,
      ];
      const note = headerImageNote(
        headerImage(email, settings.image_base_url, handle.images),
        "campaign",
      );
      if (note !== undefined) actions.push(note);
      if (!ctx.env(settings.api_key_env)) {
        actions.push(`set the ${settings.api_key_env} environment variable before publishing`);
      }
      return { summary: "Save the newsletter as a draft campaign in Mailchimp", actions };
    },
    async publish(ctx, handle, settings) {
      const email = await readNewsletter(handle.dir);
      const key = ctx.env(settings.api_key_env);
      if (!key) throw new Error(`Mailchimp: set the ${settings.api_key_env} environment variable`);
      const server = dataCenter(key, settings);
      const api: Api = { ctx, key, origin: `https://${server}.api.mailchimp.com` };
      const editor = (webId: number | null | undefined) => ({
        label: "Mailchimp draft campaign",
        url:
          webId === undefined || webId === null
            ? `https://${server}.admin.mailchimp.com/campaigns/`
            : `https://${server}.admin.mailchimp.com/campaigns/edit?id=${webId}`,
      });

      let update: string | undefined;
      const existing = settings.existing.campaign;
      if (existing !== undefined) {
        const answer = await call(api, "GET", `/campaigns/${existing}`, undefined, {
          missing: true,
        });
        if (answer === MISSING) {
          ctx.logger.warn(`mailchimp: campaign ${existing} is gone, so a new draft is made`);
        } else {
          const current = parse(Campaign, answer, "the campaign");
          if (current.status !== DRAFT_STATUS) {
            // A person sent or scheduled it: it is theirs now, and is left as it is.
            ctx.logger.warn(
              `mailchimp: campaign ${existing} is ${current.status}, no longer a draft, so it was left as it is. Remove existing.campaign (or published.json's entry) to make a new draft.`,
            );
            return { links: [editor(current.web_id)], ids: { campaign: existing } };
          }
          update = existing;
        }
      }
      const image = headerImage(email, settings.image_base_url, handle.images);
      const note = headerImageNote(image, "campaign");
      // Said at once for an image left out; an address that may not answer yet is said by the run.
      if (note !== undefined && image !== undefined && "missing" in image) {
        ctx.logger.warn(`mailchimp: ${note}`);
      }

      const saved = parse(
        Campaign,
        update === undefined
          ? await call(api, "POST", "/campaigns", campaignBody(email, settings, true))
          : await call(api, "PATCH", `/campaigns/${update}`, campaignBody(email, settings, false)),
        "the saved campaign",
      );
      if (saved.status !== DRAFT_STATUS) {
        throw new Error(
          `Mailchimp saved campaign ${saved.id} as ${saved.status}, not as a draft: check it in Mailchimp`,
        );
      }
      const made = { links: [editor(saved.web_id)], ids: { campaign: saved.id } };
      try {
        await call(
          api,
          "PUT",
          `/campaigns/${saved.id}/content`,
          contentBody(email, settings, handle.images),
        );
      } catch (error) {
        if (update !== undefined) throw error;
        // The new draft is kept and recorded, so the next run fills it in rather than making
        // another. Nothing is ever deleted.
        throw new PartlyPublishedError(
          `Mailchimp made draft campaign ${saved.id} (${made.links[0]?.url}) but could not set its content: ${error instanceof Error ? error.message : String(error)}. The next run updates that draft (existing.campaign: ${saved.id}); or delete it in Mailchimp.`,
          made,
          { cause: error },
        );
      }
      ctx.logger.info(
        `mailchimp: ${update === undefined ? "created" : "updated"} draft campaign ${saved.id}`,
      );
      return made;
    },
    /**
     * Saves one draft campaign per person who asked (`POST /campaigns`, then its content); on a
     * re-run, reads it and, while its status is `save`, updates it. One that is no longer a
     * draft is left as it is. Never sends, schedules or tests.
     */
    async requesterDrafts(ctx, request, settings) {
      const key = ctx.env(settings.api_key_env);
      if (!key) throw new Error(`Mailchimp: set the ${settings.api_key_env} environment variable`);
      const server = dataCenter(key, settings);
      const api: Api = { ctx, key, origin: `https://${server}.api.mailchimp.com` };
      const ids: Record<string, string> = {};
      let left = 0;
      for (const draft of request.drafts) {
        const content = {
          html: neutralizeHtml(draft.html),
          plain_text: neutralizeText(draft.text),
        };
        try {
          let update: string | undefined;
          const existing = request.existing[draft.key];
          if (existing !== undefined && CampaignId.safeParse(existing).success) {
            const answer = await call(api, "GET", `/campaigns/${existing}`, undefined, {
              missing: true,
            });
            if (answer !== MISSING) {
              const current = parse(Campaign, answer, "the campaign");
              if (current.status !== DRAFT_STATUS) {
                left++;
                ids[draft.key] = existing;
                continue;
              }
              update = existing;
            }
          }
          const saved = parse(
            Campaign,
            update === undefined
              ? await call(api, "POST", "/campaigns", requesterCampaignBody(draft, settings, true))
              : await call(
                  api,
                  "PATCH",
                  `/campaigns/${update}`,
                  requesterCampaignBody(draft, settings, false),
                ),
            "the saved campaign",
          );
          if (saved.status !== DRAFT_STATUS) {
            throw new Error(
              `Mailchimp saved campaign ${saved.id} as ${saved.status}, not as a draft: check it in Mailchimp`,
            );
          }
          ids[draft.key] = saved.id;
          await call(api, "PUT", `/campaigns/${saved.id}/content`, content);
        } catch (error) {
          if (Object.keys(ids).length === 0) throw error;
          throw new PartlyPublishedError(
            error instanceof Error ? error.message : String(error),
            { links: [], ids },
            { cause: error },
          );
        }
      }
      if (left > 0) {
        ctx.logger.warn(
          `mailchimp: ${left} draft${left === 1 ? " was" : "s were"} to people who asked no longer a draft, so left as they are`,
        );
      }
      return { links: [], ids };
    },
  });
}

export const mailchimpTarget = createMailchimpTarget();

interface Api {
  ctx: Ctx;
  key: string;
  /** `https://<dc>.api.mailchimp.com`. */
  origin: string;
}

const MISSING = Symbol("missing");

const HINTS: Record<number, string> = {
  400: ": Mailchimp refused the campaign; check list_id, from_name and reply_to",
  401: ": check the API key and its data center",
  403: ": the API key may not do this",
  404: ": check list_id",
  429: ": Mailchimp is limiting requests; run again later",
};

/**
 * One request to the Marketing API. The key goes only to the account's data center, a
 * redirect fails, and an error names the method, path and status: never the key or the
 * response body.
 */
async function call(
  api: Api,
  method: "GET" | "POST" | "PATCH" | "PUT",
  path: string,
  body?: object,
  options: { missing?: boolean } = {},
): Promise<unknown> {
  const url = new URL(`${API_PATH}${path}`, api.origin);
  const headers: Record<string, string> = {
    Authorization: `Basic ${btoa(`justshipped:${api.key}`)}`,
    Accept: "application/json",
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
    throw new Error(`Mailchimp ${method} ${url.pathname} could not be sent`);
  }
  if (options.missing && response.status === 404) return MISSING;
  if (!response.ok) {
    throw new Error(
      `Mailchimp ${method} ${url.pathname} answered ${response.status}${HINTS[response.status] ?? ""}`,
    );
  }
  try {
    return await response.json();
  } catch {
    throw new Error(`Mailchimp ${method} ${url.pathname} sent a body that is not JSON`);
  }
}

function parse<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new Error(`Mailchimp sent ${what} in a shape not expected`);
  return result.data;
}
