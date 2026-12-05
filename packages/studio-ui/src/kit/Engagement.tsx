// SPDX-License-Identifier: Apache-2.0
// How the shared posts did: numbers the schedulers counted, read on request and kept on this
// machine. Never anyone's words: only counts, the post's address and when it went out.
import { useEffect, useState } from "react";
import { type Engagement, getEngagement, type PostNumbers, refreshEngagement } from "../api.js";
import { type Announce, errorMessage } from "../util.js";
import { shortDate } from "./Previews.js";

const KEYS = ["impressions", "likes", "reposts", "replies", "clicks"] as const;
type Key = (typeof KEYS)[number];

/** Plain words for each number. */
const LABELS: Record<Key, [one: string, many: string]> = {
  impressions: ["view", "views"],
  likes: ["like", "likes"],
  reposts: ["share", "shares"],
  replies: ["reply", "replies"],
  clicks: ["click", "clicks"],
};

const format = new Intl.NumberFormat("en");

/** "1,520 views · 48 likes", for the numbers a post has. */
export function numbersText(post: Partial<Record<Key, number>>): string {
  return KEYS.flatMap((key) => {
    const value = post[key];
    if (value === undefined) return [];
    const [one, many] = LABELS[key];
    return [`${format.format(value)} ${value === 1 ? one : many}`];
  }).join(" · ");
}

/** Each channel's post with numbers, from the most recently read place when two made one. */
export function postsByChannel(engagement: Engagement | undefined): Map<string, PostNumbers> {
  const byChannel = new Map<string, PostNumbers & { readAt: string }>();
  for (const entry of Object.values(engagement?.engagement?.targets ?? {})) {
    for (const post of entry.posts) {
      const earlier = byChannel.get(post.channel);
      if (earlier === undefined || earlier.readAt < entry.readAt) {
        byChannel.set(post.channel, { ...post, readAt: entry.readAt });
      }
    }
  }
  return byChannel;
}

/** The release's numbers added up across its posts. */
export function totals(posts: Iterable<PostNumbers>): Partial<Record<Key, number>> {
  const sum: Partial<Record<Key, number>> = {};
  for (const post of posts) {
    for (const key of KEYS) {
      const value = post[key];
      if (value !== undefined) sum[key] = (sum[key] ?? 0) + value;
    }
  }
  return sum;
}

/** Loads the last numbers for a release, and refreshes them on request. */
export function useEngagement(version: string, announce: Announce) {
  const [engagement, setEngagement] = useState<Engagement>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let current = true;
    setEngagement(undefined);
    Promise.resolve()
      .then(() => getEngagement(version))
      .then((loaded: Engagement | undefined) => {
        if (current && loaded !== undefined) setEngagement(loaded);
      })
      .catch(() => {
        // Numbers are extra: without them the kit shows none.
      });
    return () => {
      current = false;
    };
  }, [version]);

  async function refresh() {
    if (busy) return;
    setBusy(true);
    try {
      const read = await refreshEngagement(version);
      setEngagement(read);
      const notes = read.notes ?? [];
      announce(
        notes.length > 0
          ? `Read the numbers, with a problem: ${notes.join(" ")}`
          : "Read the latest numbers.",
      );
    } catch (error) {
      announce(`Could not read the numbers: ${errorMessage(error)}`);
    } finally {
      setBusy(false);
    }
  }
  return { engagement, busy, refresh };
}

/** One quiet line under a card: how its post did, and a link to it. */
export function CardNumbers({ post, title }: { post: PostNumbers; title: string }) {
  const text = numbersText(post);
  return (
    <p className="numbers">
      <span>{text === "" ? "Posted, no numbers yet" : text}</span>
      {post.url !== undefined && (
        <a
          href={post.url}
          target="_blank"
          rel="noreferrer noopener"
          aria-label={`Open the post: ${title}`}
        >
          Open post
        </a>
      )}
    </p>
  );
}

/** The release's summary: its numbers added up, when they were read, and a button to read again. */
export function EngagementSummary({
  engagement,
  busy,
  onRefresh,
}: {
  engagement: Engagement;
  busy: boolean;
  onRefresh: () => void;
}) {
  const posts = [...postsByChannel(engagement).values()];
  const sum = numbersText(totals(posts));
  const readAt = engagement.engagement?.readAt;
  return (
    <section className="whats numbers-summary" aria-label="How your posts did">
      <p>
        {posts.length === 0 ? (
          "No numbers yet. They appear once a draft is posted and the place has counted it."
        ) : (
          <>
            How your posts did: <b>{sum === "" ? "no numbers yet" : sum}</b> across{" "}
            {posts.length === 1 ? "1 post" : `${posts.length} posts`}
          </>
        )}
        {readAt !== undefined && readAt !== "" && ` · read ${shortDate(readAt)}`}
      </p>
      {engagement.readers.length > 0 && (
        <button type="button" className="ghost sm" disabled={busy} onClick={onRefresh}>
          {busy ? "Reading…" : "Refresh numbers"}
        </button>
      )}
    </section>
  );
}
