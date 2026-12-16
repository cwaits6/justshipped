// SPDX-License-Identifier: Apache-2.0
// One smoke test per target not yet run against its live service. Secrets come from each
// plugin's own `*_env` defaults; the non-secret ids each needs come from `JS_SMOKE_*` vars.
// A cleanup deletes only through a delete the service documents, after checking the item is
// still a draft; where there is none, it says what a person deletes or restores by hand.
import { Buffer } from "node:buffer";
import {
  ACCEPT_VERSION,
  ADMIN_PATH,
  parseAdminKey,
  signToken,
} from "../plugins/target-ghost/src/index";
import {
  type CleanupIo,
  CleanupRefused,
  FIXTURE_VERSION,
  type Made,
  ok,
  type SmokeSpec,
} from "./live-smoke-lib";

const linksOf = (made: Made): string =>
  made.links.length > 0 ? made.links.map((link) => link.url).join(", ") : "the draft it made";

const idsOf = (made: Made): string =>
  Object.entries(made.ids)
    .map(([key, id]) => `${key} ${id}`)
    .join(", ") || "none recorded";

const str = (value: unknown): string => (typeof value === "string" ? value : "");
const trimmed = (url: unknown): string => str(url).replace(/\/+$/, "");

/** Reads the item, checks its status is a draft one, then deletes it. */
async function deleteDraft(
  io: CleanupIo,
  url: string,
  headers: Record<string, string>,
  isDraft: (body: unknown) => boolean,
): Promise<void> {
  const read = await ok(await io.fetch(url, { headers, redirect: "error" }));
  const body: unknown = await read.json().catch(() => undefined);
  if (!isDraft(body)) throw new CleanupRefused("it is no longer a draft");
  await ok(await io.fetch(url, { method: "DELETE", headers, redirect: "error" }));
}

const at = (value: unknown, ...path: (string | number)[]): unknown =>
  path.reduce<unknown>(
    (current, key) =>
      typeof current === "object" && current !== null
        ? (current as Record<string | number, unknown>)[key]
        : undefined,
    value,
  );

function onlyId(made: Made, key: string): string {
  const id = made.ids[key];
  if (id === undefined) throw new CleanupRefused(`no ${key} id was recorded`);
  return encodeURIComponent(id);
}

export const SMOKE_TARGETS: readonly SmokeSpec[] = [
  {
    id: "app-store",
    vars: [
      { name: "JS_SMOKE_APP_STORE_APP_ID" },
      { name: "JS_SMOKE_APP_STORE_VERSION" },
      { name: "JS_SMOKE_APP_STORE_PLATFORM", optional: true },
      { name: "JS_SMOKE_APP_STORE_LOCALE", optional: true },
    ],
    settings: (read) => ({
      app_id: read("JS_SMOKE_APP_STORE_APP_ID"),
      // The fixture's version is mapped onto the editable version the sandbox app has.
      version_map: { [FIXTURE_VERSION]: read("JS_SMOKE_APP_STORE_VERSION") },
      ...(read("JS_SMOKE_APP_STORE_PLATFORM")
        ? { platform: read("JS_SMOKE_APP_STORE_PLATFORM") }
        : {}),
      ...(read("JS_SMOKE_APP_STORE_LOCALE") ? { locale: read("JS_SMOKE_APP_STORE_LOCALE") } : {}),
    }),
    // App Store Connect has no draft to delete: the test wrote What's New on an editable version.
    manual: (made) =>
      `restore or clear What's New on the editable App Store version it wrote (${linksOf(made)})`,
  },
  {
    id: "play",
    vars: [
      { name: "JS_SMOKE_PLAY_PACKAGE_NAME" },
      { name: "JS_SMOKE_PLAY_TRACK", optional: true },
      { name: "JS_SMOKE_PLAY_LANGUAGE", optional: true },
    ],
    settings: (read) => ({
      package_name: read("JS_SMOKE_PLAY_PACKAGE_NAME"),
      ...(read("JS_SMOKE_PLAY_TRACK") ? { track: read("JS_SMOKE_PLAY_TRACK") } : {}),
      ...(read("JS_SMOKE_PLAY_LANGUAGE") ? { language: read("JS_SMOKE_PLAY_LANGUAGE") } : {}),
    }),
    // Play has no draft of its own to delete: the test wrote notes on an existing draft release.
    manual: (made) =>
      `restore or clear the release notes on the draft Play release it wrote (${linksOf(made)})`,
  },
  {
    id: "ghost",
    vars: [{ name: "JS_SMOKE_GHOST_URL" }],
    settings: (read) => ({ url: read("JS_SMOKE_GHOST_URL") }),
    async remove(made, io) {
      const id = onlyId(made, "post");
      const key = parseAdminKey(io.env("GHOST_ADMIN_API_KEY") ?? "");
      const url = `${trimmed(io.settings.url)}${ADMIN_PATH}/posts/${id}/`;
      // Ghost's tokens last minutes, so each request signs its own.
      const headers = async () => ({
        Authorization: `Ghost ${await signToken(key, Math.floor(Date.now() / 1000))}`,
        "Accept-Version": ACCEPT_VERSION,
        Accept: "application/json",
      });
      const read = await ok(await io.fetch(url, { headers: await headers(), redirect: "error" }));
      const body: unknown = await read.json().catch(() => undefined);
      if (at(body, "posts", 0, "status") !== "draft") {
        throw new CleanupRefused("it is no longer a draft");
      }
      await ok(
        await io.fetch(url, { method: "DELETE", headers: await headers(), redirect: "error" }),
      );
      return `deleted draft post ${made.ids.post}`;
    },
    manual: (made) => `delete the draft post ${linksOf(made)} in Ghost`,
  },
  {
    id: "wordpress",
    vars: [{ name: "JS_SMOKE_WORDPRESS_URL" }],
    settings: (read) => ({ url: read("JS_SMOKE_WORDPRESS_URL") }),
    async remove(made, io) {
      const id = onlyId(made, "post");
      const user = io.env("WORDPRESS_USER") ?? "";
      const password = io.env("WORDPRESS_APP_PASSWORD") ?? "";
      const auth = `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;
      const url = `${trimmed(io.settings.url)}/wp-json/wp/v2/posts/${id}`;
      const headers = { Authorization: auth, Accept: "application/json" };
      // Without `force`, a delete moves the post to the trash, where a person can still see it.
      await deleteDraft(
        io,
        `${url}?context=edit`,
        headers,
        (body) => at(body, "status") === "draft",
      );
      return `moved draft post ${made.ids.post} to the trash`;
    },
    manual: (made) => `delete the draft post ${linksOf(made)} in WordPress`,
  },
  {
    id: "devto",
    vars: [],
    settings: () => ({}),
    // Forem's API can unpublish an article but documents no delete.
    manual: (made) => `delete the unpublished article ${linksOf(made)} in DEV's dashboard`,
  },
  {
    id: "hashnode",
    vars: [{ name: "JS_SMOKE_HASHNODE_PUBLICATION_ID" }],
    settings: (read) => ({ publication_id: read("JS_SMOKE_HASHNODE_PUBLICATION_ID") }),
    // Hashnode's public docs document no draft delete.
    manual: (made) => `delete the draft ${linksOf(made)} in Hashnode`,
  },
  {
    id: "resend",
    vars: [{ name: "JS_SMOKE_RESEND_FROM" }, { name: "JS_SMOKE_RESEND_SEGMENT_ID" }],
    settings: (read) => ({
      from: read("JS_SMOKE_RESEND_FROM"),
      segment_id: read("JS_SMOKE_RESEND_SEGMENT_ID"),
      requesters: false,
    }),
    async remove(made, io) {
      const id = onlyId(made, "broadcast");
      const headers = { Authorization: `Bearer ${io.env("RESEND_API_KEY") ?? ""}` };
      await deleteDraft(
        io,
        `https://api.resend.com/broadcasts/${id}`,
        headers,
        (body) => at(body, "status") === "draft",
      );
      return `deleted draft broadcast ${made.ids.broadcast}`;
    },
    manual: (made) => `delete the draft broadcast ${linksOf(made)} in Resend`,
  },
  {
    id: "mailchimp",
    vars: [
      { name: "JS_SMOKE_MAILCHIMP_LIST_ID" },
      { name: "JS_SMOKE_MAILCHIMP_SERVER", optional: true },
    ],
    settings: (read) => ({
      list_id: read("JS_SMOKE_MAILCHIMP_LIST_ID"),
      ...(read("JS_SMOKE_MAILCHIMP_SERVER") ? { server: read("JS_SMOKE_MAILCHIMP_SERVER") } : {}),
      requesters: false,
    }),
    async remove(made, io) {
      const id = onlyId(made, "campaign");
      const key = io.env("MAILCHIMP_API_KEY") ?? "";
      const server = str(io.settings.server) || key.slice(key.lastIndexOf("-") + 1);
      if (!/^[a-z]+[0-9]+$/.test(server)) throw new CleanupRefused("no data center to call");
      const auth = `Basic ${Buffer.from(`justshipped:${key}`).toString("base64")}`;
      await deleteDraft(
        io,
        `https://${server}.api.mailchimp.com/3.0/campaigns/${id}`,
        { Authorization: auth },
        // Mailchimp calls a campaign that is neither sent nor scheduled `save`.
        (body) => at(body, "status") === "save",
      );
      return `deleted draft campaign ${made.ids.campaign}`;
    },
    manual: (made) => `delete the draft campaign ${linksOf(made)} in Mailchimp`,
  },
  {
    id: "loops",
    vars: [{ name: "JS_SMOKE_LOOPS_MAILING_LIST_ID", optional: true }],
    settings: (read) => ({
      ...(read("JS_SMOKE_LOOPS_MAILING_LIST_ID")
        ? { mailing_list_id: read("JS_SMOKE_LOOPS_MAILING_LIST_ID") }
        : {}),
      requesters: false,
    }),
    // Loops' campaigns API documents no delete.
    manual: (made) => `delete the draft campaign ${linksOf(made)} in Loops`,
  },
  {
    id: "buffer",
    vars: [{ name: "JS_SMOKE_BUFFER_CHANNELS", json: true }],
    settings: (read) => ({ channels: read("JS_SMOKE_BUFFER_CHANNELS") }),
    manual: (made) => `delete the drafts (${idsOf(made)}) in Buffer: ${linksOf(made)}`,
  },
  {
    id: "mixpost",
    vars: [
      { name: "JS_SMOKE_MIXPOST_HOST" },
      { name: "JS_SMOKE_MIXPOST_WORKSPACE" },
      { name: "JS_SMOKE_MIXPOST_CHANNELS", json: true },
    ],
    settings: (read) => ({
      host: read("JS_SMOKE_MIXPOST_HOST"),
      workspace: read("JS_SMOKE_MIXPOST_WORKSPACE"),
      channels: read("JS_SMOKE_MIXPOST_CHANNELS"),
    }),
    async remove(made, io) {
      const root = `${trimmed(io.settings.host)}/api/${encodeURIComponent(str(io.settings.workspace))}`;
      const headers = {
        Authorization: `Bearer ${io.env("MIXPOST_API_KEY") ?? ""}`,
        Accept: "application/json",
      };
      const deleted: string[] = [];
      for (const [channel, id] of Object.entries(made.ids)) {
        await deleteDraft(io, `${root}/posts/${encodeURIComponent(id)}`, headers, (body) => {
          const status = at(body, "status") ?? at(body, "data", "status");
          return typeof status === "string" && status.toLowerCase() === "draft";
        });
        deleted.push(`${channel} ${id}`);
      }
      return `deleted draft posts ${deleted.join(", ") || "(none made)"}`;
    },
    manual: (made) => `delete the draft posts (${idsOf(made)}) in Mixpost`,
  },
  {
    id: "postiz",
    vars: [
      { name: "JS_SMOKE_POSTIZ_HOST", optional: true },
      { name: "JS_SMOKE_POSTIZ_CHANNELS", optional: true, json: true },
    ],
    settings: (read) => ({
      ...(read("JS_SMOKE_POSTIZ_HOST") ? { host: read("JS_SMOKE_POSTIZ_HOST") } : {}),
      ...(read("JS_SMOKE_POSTIZ_CHANNELS") ? { channels: read("JS_SMOKE_POSTIZ_CHANNELS") } : {}),
    }),
    // Postiz's delete removes a whole post group and is rate limited, so a person does it.
    manual: (made) => `delete the drafts (${idsOf(made)}) in Postiz: ${linksOf(made)}`,
  },
  {
    id: "publer",
    vars: [
      { name: "JS_SMOKE_PUBLER_WORKSPACE_ID" },
      { name: "JS_SMOKE_PUBLER_CHANNELS", json: true },
    ],
    settings: (read) => ({
      workspace_id: read("JS_SMOKE_PUBLER_WORKSPACE_ID"),
      channels: read("JS_SMOKE_PUBLER_CHANNELS"),
    }),
    // Publer's delete without ids clears every unpublished post in the workspace: left to a person.
    manual: (made) => `delete the drafts (${idsOf(made)}) in Publer: ${linksOf(made)}`,
  },
  {
    id: "typefully",
    vars: [
      { name: "JS_SMOKE_TYPEFULLY_SOCIAL_SET_ID" },
      { name: "JS_SMOKE_TYPEFULLY_CHANNELS", json: true },
    ],
    settings: (read) => ({
      social_set_id: read("JS_SMOKE_TYPEFULLY_SOCIAL_SET_ID"),
      channels: read("JS_SMOKE_TYPEFULLY_CHANNELS"),
    }),
    async remove(made, io) {
      const set = encodeURIComponent(str(io.settings.social_set_id));
      const headers = { Authorization: `Bearer ${io.env("TYPEFULLY_API_KEY") ?? ""}` };
      const deleted: string[] = [];
      for (const [channel, id] of Object.entries(made.ids)) {
        await deleteDraft(
          io,
          `https://api.typefully.com/v2/social-sets/${set}/drafts/${encodeURIComponent(id)}`,
          headers,
          (body) => at(body, "status") === "draft",
        );
        deleted.push(`${channel} ${id}`);
      }
      return `deleted drafts ${deleted.join(", ") || "(none made)"}`;
    },
    manual: (made) => `delete the drafts (${idsOf(made)}) in Typefully: ${linksOf(made)}`,
  },
];
