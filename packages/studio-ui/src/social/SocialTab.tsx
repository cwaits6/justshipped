// SPDX-License-Identifier: Apache-2.0
import type { ReleaseBundle } from "@justshipped/sdk";
import { useState } from "react";
import { fileUrl, putFile, render } from "../api.js";
import { type Announce, errorMessage } from "../util.js";
import { channelLimit, countCharacters } from "./channels.js";

type SocialOutput = ReleaseBundle["outputs"]["social"][number];

interface TabProps {
  version: string;
  release: ReleaseBundle;
  files: Record<string, string>;
  onChanged: () => Promise<void> | void;
  announce: Announce;
}

export function SocialTab({ version, release, files, onChanged, announce }: TabProps) {
  const [busy, setBusy] = useState(false);
  const posts = release.outputs.social;

  async function rerender() {
    setBusy(true);
    try {
      await render(version);
      await onChanged();
      announce("Re-rendered the images.");
    } catch (error) {
      announce(`Could not re-render: ${errorMessage(error)}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="social-title">
      <div className="toolbar">
        <h2 id="social-title">Social</h2>
        <button type="button" disabled={busy} onClick={() => void rerender()}>
          Re-render images
        </button>
      </div>
      {posts.length === 0 && <p className="empty">This bundle has no social posts.</p>}
      <div className="social-cards">
        {posts.map((post) => (
          <SocialCard
            // Remount a card when the server's text for it changes, and only that card, so
            // saving one post never drops unsaved edits in another.
            key={`${post.channel}\u0000${files[post.path] ?? ""}`}
            version={version}
            post={post}
            initial={files[post.path] ?? ""}
            onChanged={onChanged}
            announce={announce}
          />
        ))}
      </div>
    </section>
  );
}

interface CardProps {
  version: string;
  post: SocialOutput;
  initial: string;
  onChanged: () => Promise<void> | void;
  announce: Announce;
}

function SocialCard({ version, post, initial, onChanged, announce }: CardProps) {
  const [text, setText] = useState(initial);
  const [saving, setSaving] = useState(false);
  const limit = channelLimit(post.channel);
  const count = countCharacters(text);
  const over = limit !== undefined && count > limit;
  const countId = `count-${post.channel}`;

  async function save() {
    setSaving(true);
    try {
      await putFile(version, post.path, text);
      announce(`Saved the ${post.channel} post.`);
      // Reloading may remount this card with the saved text, so it comes last.
      await onChanged();
    } catch (error) {
      announce(`Could not save: ${errorMessage(error)}`);
    } finally {
      setSaving(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      announce(`Copied the ${post.channel} post.`);
    } catch (error) {
      announce(`Could not copy: ${errorMessage(error)}`);
    }
  }

  return (
    <article className="card social-card" aria-label={`${post.channel} post`}>
      <h3>{post.channel}</h3>
      <label className="field">
        Post text
        <textarea
          value={text}
          rows={6}
          aria-invalid={over}
          aria-describedby={countId}
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      <p id={countId} className={`char-count${over ? " over" : ""}`} data-over={over}>
        {limit === undefined
          ? `${count} characters`
          : `${count} / ${limit}${over ? `, ${count - limit} over the limit` : ""}`}
      </p>
      {post.images.map((path) => (
        <figure key={path}>
          <img src={fileUrl(version, path)} alt={`For the ${post.channel} post`} />
          <figcaption>
            <a href={fileUrl(version, path)} download={path.split("/").pop()}>
              Download image
            </a>
          </figcaption>
        </figure>
      ))}
      <div className="actions">
        <button type="button" className="primary" disabled={saving} onClick={() => void save()}>
          Save
        </button>
        <button type="button" onClick={() => void copy()}>
          Copy text
        </button>
      </div>
    </article>
  );
}
