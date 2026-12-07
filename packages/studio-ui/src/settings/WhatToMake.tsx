// SPDX-License-Identifier: Apache-2.0
// "What to make": the platforms a person posts to and the other pieces of the kit, each on or
// off. It edits the same settings the command line reads (`outputs.social.channels`,
// `outputs.post`, `outputs.email`, `outputs.chat`, `outputs.launch`, `outputs.store`, `outputs.feed`,
// `outputs.images`), so a piece that is off here is not made anywhere.
import type { Config } from "@justshipped/sdk";
import { channelName } from "../kit/channels.js";
import { isPlain, type Plain } from "./schema.js";

/** Every platform the studio knows, in the order it lists them. */
export const PLATFORMS = [
  "linkedin",
  "instagram",
  "x",
  "bluesky",
  "mastodon",
  "threads",
  "facebook",
  "producthunt",
] as const;

/** The launch sites the kit can write copy for (`outputs.launch.channels`). */
const LAUNCH_CHOICES = [
  { site: "product-hunt", label: "Product Hunt launch" },
  { site: "hacker-news", label: "Show HN post" },
  { site: "reddit", label: "Reddit post" },
] as const;

/** The part of `outputs` this section edits, as the draft holds it. */
export function outputsDraft(config: Config): Plain {
  const outputs = (config.outputs ?? {}) as Partial<Config["outputs"]>;
  return {
    social: { channels: [...(outputs.social?.channels ?? [])] },
    post: { enabled: outputs.post?.enabled ?? true },
    email: outputs.email ?? false,
    chat: {
      slack: outputs.chat?.slack ?? false,
      discord: outputs.chat?.discord ?? false,
    },
    launch: { channels: [...(outputs.launch?.channels ?? [])] },
    store: {
      app_store: outputs.store?.app_store ?? false,
      play: outputs.store?.play ?? false,
    },
    feed: { json: outputs.feed?.json ?? false, rss: outputs.feed?.rss ?? false },
    images: { enabled: outputs.images?.enabled ?? true },
  };
}

/** Channels typed into the config that the list above does not have. */
export function ownChannels(config: Config): string[] {
  const known = new Set<string>(PLATFORMS);
  return [...new Set(config.outputs?.social?.channels ?? [])].filter(
    (channel) => !known.has(channel),
  );
}

const plain = (value: unknown): Plain => (isPlain(value) ? value : {});

function Check({
  id,
  label,
  hint,
  checked,
  onChange,
}: {
  id: string;
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <div className="make-check">
      <input
        id={id}
        type="checkbox"
        checked={checked}
        aria-describedby={hint ? `${id}-hint` : undefined}
        onChange={(event) => onChange(event.target.checked)}
      />
      <label htmlFor={id}>{label}</label>
      {hint && (
        <p id={`${id}-hint`} className="hint">
          {hint}
        </p>
      )}
    </div>
  );
}

interface Props {
  value: Plain;
  /** Channels of the person's own, shown after the known platforms so they stay selectable. */
  own: readonly string[];
  onChange: (next: Plain) => void;
}

export function WhatToMake({ value, own, onChange }: Props) {
  const channels = (plain(value.social).channels as string[] | undefined) ?? [];
  const on = new Set(channels);
  const store = plain(value.store);
  const feed = plain(value.feed);
  const chat = plain(value.chat);
  const launch = (plain(value.launch).channels as string[] | undefined) ?? [];
  function toggleLaunch(site: string, checked: boolean) {
    const next = checked
      ? [...launch.filter((name) => name !== site), site]
      : launch.filter((name) => name !== site);
    set("launch", { ...plain(value.launch), channels: next });
  }
  const set = (key: string, next: unknown) => onChange({ ...value, [key]: next });

  function toggleChannel(channel: string, checked: boolean) {
    // Kept in the order they were listed; a newly chosen one goes last.
    const next = checked
      ? [...channels.filter((other) => other !== channel), channel]
      : channels.filter((other) => other !== channel);
    set("social", { ...plain(value.social), channels: next });
  }

  return (
    <>
      <p className="hint">
        Only what is on here is made, in the studio, on the command line and in CI.
      </p>
      <fieldset>
        <legend>Where you post</legend>
        <div className="make-grid">
          {[...PLATFORMS, ...own].map((channel) => (
            <Check
              key={channel}
              // Namespaced: a channel of your own may be named like a fixed choice (`post`).
              id={`make-channel-${channel}`}
              label={`${channelName(channel)}${own.includes(channel) ? " (your own)" : ""}`}
              checked={on.has(channel)}
              onChange={(checked) => toggleChannel(channel, checked)}
            />
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend>More for each release</legend>
        <div className="make-grid">
          <Check
            id="make-post"
            label="Blog post"
            hint="Only when a release has a highlight."
            checked={plain(value.post).enabled !== false}
            onChange={(checked) => set("post", { ...plain(value.post), enabled: checked })}
          />
          <Check
            id="make-email"
            label="Newsletter"
            checked={value.email === true}
            onChange={(checked) => set("email", checked)}
          />
          <Check
            id="make-app-store"
            label="App Store text"
            checked={store.app_store === true}
            onChange={(checked) => set("store", { ...store, app_store: checked })}
          />
          <Check
            id="make-play"
            label="Google Play text"
            checked={store.play === true}
            onChange={(checked) => set("store", { ...store, play: checked })}
          />
          <Check
            id="make-slack"
            label="Slack message"
            hint="Text to paste. Never posted for you."
            checked={chat.slack === true}
            onChange={(checked) => set("chat", { ...chat, slack: checked })}
          />
          <Check
            id="make-discord"
            label="Discord message"
            hint="Text to paste. Never posted for you."
            checked={chat.discord === true}
            onChange={(checked) => set("chat", { ...chat, discord: checked })}
          />
          {LAUNCH_CHOICES.map(({ site, label }) => (
            <Check
              key={site}
              id={`make-launch-${site}`}
              label={label}
              hint="Launch copy to paste, for big releases. Never posted for you."
              checked={launch.includes(site)}
              onChange={(checked) => toggleLaunch(site, checked)}
            />
          ))}
          <Check
            id="make-feed"
            label="Site feed"
            hint="RSS and JSON, for your site."
            checked={feed.json === true || feed.rss === true}
            onChange={(checked) => set("feed", { json: checked, rss: checked })}
          />
        </div>
      </fieldset>
      <fieldset>
        <legend>Images</legend>
        <Check
          id="make-images"
          label="Make images"
          hint="One for each post, sized for its platform, and a header for the blog post and newsletter."
          checked={plain(value.images).enabled !== false}
          onChange={(checked) => set("images", { ...plain(value.images), enabled: checked })}
        />
      </fieldset>
    </>
  );
}
