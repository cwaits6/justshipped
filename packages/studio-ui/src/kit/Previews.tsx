// SPDX-License-Identifier: Apache-2.0
// Each piece drawn as its platform shows it. The text is collected and written text, so it is
// rendered as text or through the sanitized Markdown tree, never as HTML.
import type { ReleaseBundle } from "@justshipped/sdk";
import type { CSSProperties } from "react";
import { fileUrl, type ImagePreview } from "../api.js";
import { renderMarkdown, titleAndLead } from "../markdown.js";
import { fieldLabel } from "../refine/imageDetails.js";
import { contrastRatio } from "../settings/contrast.js";
import { channelName, countCharacters } from "./channels.js";
import type { Piece } from "./pieces.js";
import { platformOf } from "./platforms.js";
import { NotDrawn, useUndrawn } from "./Undrawn.js";

/** What the previews know about the app: its name, site and brand colors. */
export interface AppInfo {
  name?: string;
  site?: string;
  ink?: string;
  accent?: string;
  /** The configured AI provider, when one is named. */
  provider?: string;
  /** Whether the config sets any brand value (logo, color or font). */
  brandSet?: boolean;
  /** Whether an image model makes pictures behind the words (`outputs.images.backdrop`). */
  pictures?: boolean;
}

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

export function shortDate(iso: string, year = false): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(year ? { year: "numeric" } : {}),
    timeZone: "UTC",
  });
}

export function siteHost(site: string | undefined): string | undefined {
  if (!site) return undefined;
  try {
    return new URL(site).host;
  } catch {
    return undefined;
  }
}

function Avatar({ app, info, round }: { app: string; info: AppInfo; round?: boolean }) {
  const ink = info.ink && HEX.test(info.ink) ? info.ink : "#1f2a30";
  const light = "#ffffff";
  const fg = (contrastRatio(light, ink) ?? 0) >= 4.5 ? light : "#101214";
  return (
    <span
      className={`pv-avatar${round ? " round" : ""}`}
      style={{ background: ink, color: fg }}
      aria-hidden="true"
    >
      {app.trim().charAt(0).toUpperCase() || "?"}
    </span>
  );
}

interface PreviewProps {
  piece: Piece;
  release: ReleaseBundle;
  version: string;
  /** The piece's text: the saved file, or the draft being edited. */
  text: string;
  info: AppInfo;
  /** The whole piece, as on the refine screen; the kit shows the start of it. */
  full?: boolean;
  /** Which of the piece's images to show. */
  imageIndex?: number;
  /** Changes when an image was drawn again, so the browser loads it anew. */
  imageStamp?: number;
  /** The shown image as it is being edited, drawn but not saved. */
  live?: ImagePreview | undefined;
  /** Clicking the words on the shown image asks to edit that field. */
  onField?: ((field: string) => void) | undefined;
}

/**
 * Buttons laid over the words drawn on an image, each opening its field. The regions are the
 * renderer's, in the image's pixels; the image is shown in its own shape, so they scale.
 */
export function Hotspots({
  live,
  onField,
}: {
  live: ImagePreview | undefined;
  onField: ((field: string) => void) | undefined;
}) {
  if (live === undefined || onField === undefined) return null;
  return (
    <>
      {live.regions.map((region) => (
        <button
          key={region.field}
          type="button"
          className="pv-hot"
          aria-label={`Edit the ${fieldLabel(region.field).toLowerCase()}`}
          title={`Edit the ${fieldLabel(region.field).toLowerCase()}`}
          style={{
            left: `${(region.x / live.width) * 100}%`,
            top: `${(region.y / live.height) * 100}%`,
            width: `${(region.width / live.width) * 100}%`,
            height: `${(region.height / live.height) * 100}%`,
          }}
          onClick={() => onField(region.field)}
        />
      ))}
    </>
  );
}

export function PiecePreview(props: PreviewProps) {
  switch (props.piece.kind) {
    case "social":
      return <SocialPreview {...props} />;
    case "post":
      return <BlogPreview {...props} />;
    case "email":
      return <EmailPreview {...props} />;
    case "store":
      return <StorePreview {...props} />;
    case "chat":
      return <ChatPreview {...props} />;
    case "launch":
      return <LaunchPreview {...props} />;
    case "feed":
      return <FeedPreview {...props} />;
    case "video":
      return <VideoPreview {...props} />;
    default:
      return <ChangelogPreview {...props} />;
  }
}

/**
 * An image's address. The file's hash from `release.json` and the stamp change when it is drawn
 * again, so the browser loads the new one instead of the one it has.
 */
export function imageSrc(version: string, path: string, stamp = 0, hash?: string): string {
  const query = [
    ...(hash === undefined ? [] : [`h=${hash.slice(0, 16)}`]),
    ...(stamp === 0 ? [] : [`v=${stamp}`]),
  ];
  return query.length === 0
    ? fileUrl(version, path)
    : `${fileUrl(version, path)}?${query.join("&")}`;
}

function SocialPreview({
  piece,
  release,
  version,
  text,
  info,
  full,
  imageIndex = 0,
  imageStamp,
  live,
  onField,
}: PreviewProps) {
  const app = info.name ?? release.app;
  const channel = (piece.channel ?? "").toLowerCase();
  const name = channelName(channel);
  const platform = platformOf(channel);
  const host = siteHost(info.site)?.replace(/^www\./, "");
  const image = piece.images[imageIndex];
  const undrawn = useUndrawn(image);
  // The image's own shape when its sidecar says it, so one drawn at an older size is not cut.
  const crop = piece.aspects?.[imageIndex] ?? platform.crop;
  const caption = <p className={`pv-post-t${full ? "" : " clamp-3"}`}>{text}</p>;
  const igName = app.toLowerCase().replace(/[^a-z0-9.]+/g, "");
  return (
    <div className={`pv-post${full ? " full" : ""}`} data-channel={channel}>
      <div className="pv-post-h">
        <Avatar app={app} info={info} round={platform.avatar === "round"} />
        <div>
          <b>{platform.captionBelow ? igName : app}</b>
          <small>{platform.handle(app, host)}</small>
        </div>
        <span className="pv-net">{name}</span>
      </div>
      {!platform.captionBelow && caption}
      {image && (
        <div className="pv-post-img">
          {piece.images.length > 1 && (
            <span className="pv-badge">
              {imageIndex + 1}/{piece.images.length}
            </span>
          )}
          {undrawn && !live ? (
            <NotDrawn image={image} />
          ) : (
            <img
              src={live?.src ?? imageSrc(version, image, imageStamp, release.fileHashes[image])}
              alt={piece.alts?.[imageIndex] || `Graphic for the ${name} post`}
              loading="lazy"
              style={
                live
                  ? { aspectRatio: `${live.width} / ${live.height}` }
                  : crop
                    ? { aspectRatio: crop, objectFit: "cover" }
                    : undefined
              }
            />
          )}
          <Hotspots live={live} onField={onField} />
        </div>
      )}
      <div className="pv-post-f" aria-hidden="true">
        {platform.actions.map((action) => (
          <span key={action}>{action}</span>
        ))}
        <span className="grow" />
        {full && <span>Draft</span>}
      </div>
      {platform.captionBelow && (
        <p className={`pv-post-t pv-ig-cap${full ? "" : " clamp-3"}`}>
          <b>{igName}</b> {text}
        </p>
      )}
      {full && piece.threadPosts !== undefined && piece.threadPosts.length > 1 && (
        // Every scheduler opens the thread with the single post, so the preview does too.
        <ThreadPosts
          posts={[text, ...piece.threadPosts.slice(1)]}
          limit={piece.limit}
          name={name}
        />
      )}
    </div>
  );
}

/**
 * The thread version of a post: each post numbered, each held to the channel's limit. A
 * scheduler that takes no thread sends the single post above instead.
 */
function ThreadPosts({
  posts,
  limit,
  name,
}: {
  posts: string[];
  limit: number | undefined;
  name: string;
}) {
  return (
    <section className="pv-thread" aria-label={`${name} thread, ${posts.length} posts`}>
      <p className="muted small">
        Also written as a thread of {posts.length} posts, sent as one draft where the scheduler
        takes a thread.
      </p>
      <ol>
        {posts.map((post, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: posts are identified by their position
          <li key={index}>
            <p className="pv-post-t">{post}</p>
            {limit !== undefined && <LimitBar count={countCharacters(post)} limit={limit} />}
          </li>
        ))}
      </ol>
    </section>
  );
}

function minutes(text: string): number {
  return Math.max(1, Math.round(text.split(/\s+/).filter(Boolean).length / 200));
}

/** A blog post's share image or a newsletter's header, shown whole above the text. */
function HeaderImage({
  piece,
  release,
  version,
  imageIndex = 0,
  imageStamp,
  live,
  onField,
  alt,
}: PreviewProps & { alt: string }) {
  const image = piece.images[imageIndex];
  const undrawn = useUndrawn(image);
  if (image === undefined) return null;
  return (
    <div className="pv-head-img">
      {undrawn && !live ? (
        <NotDrawn image={image} />
      ) : (
        <img
          src={live?.src ?? imageSrc(version, image, imageStamp, release.fileHashes[image])}
          alt={alt}
          loading="lazy"
        />
      )}
      <Hotspots live={live} onField={onField} />
    </div>
  );
}

function BlogPreview(props: PreviewProps) {
  const { release, text, info, full } = props;
  const { title, lead } = titleAndLead(text);
  const host = siteHost(info.site) ?? "Your site";
  return (
    <article className={`pv-blog${full ? " full" : ""}`}>
      <HeaderImage {...props} alt="Share image for the blog post" />
      <small>
        {host} · {minutes(text)} min read
      </small>
      {full ? (
        <div className="pv-md">{renderMarkdown(text)}</div>
      ) : (
        <>
          <b>{title ?? `${release.app} ${release.version}`}</b>
          {lead && <p className="clamp-3">{lead}</p>}
        </>
      )}
    </article>
  );
}

function EmailPreview(props: PreviewProps) {
  const { release, text, info, full } = props;
  const app = info.name ?? release.app;
  const { title } = titleAndLead(text);
  return (
    <div className={`pv-mail${full ? " full" : ""}`}>
      <div className="pv-mail-env">
        <b>{title ?? `${app} ${release.version}`}</b>
        <span>From {app} · to your subscribers</span>
      </div>
      <HeaderImage {...props} alt="Header image for the newsletter" />
      <div className={`pv-md pv-mail-body${full ? "" : " cut"}`}>{renderMarkdown(text)}</div>
    </div>
  );
}

function ChangelogPreview({ release, text, full }: PreviewProps) {
  return (
    <div className={`pv-doc${full ? " full" : ""}`}>
      <div className="pv-doc-h">
        <b className="mono">{release.version}</b>
        <span>{shortDate(release.generatedAt, true)}</span>
      </div>
      <div className={`pv-md${full ? "" : " cut"}`}>{renderMarkdown(text)}</div>
    </div>
  );
}

export function LimitBar({ count, limit, id }: { count: number; limit: number; id?: string }) {
  const share = Math.min(1, count / limit);
  const over = count > limit;
  return (
    <div className={`limit${over ? " over" : ""}`} id={id}>
      <span className="limit-bar" aria-hidden="true">
        <i style={{ "--fill": `${Math.max(share * 100, count > 0 ? 2 : 0)}%` } as CSSProperties} />
      </span>
      <span>
        {count.toLocaleString("en")} of {limit.toLocaleString("en")}
        {over ? `, ${(count - limit).toLocaleString("en")} over` : ""}
      </span>
    </div>
  );
}

function StorePreview({ piece, release, text, full }: PreviewProps) {
  const apple = piece.id === "app-store";
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== "");
  return (
    <div className={`pv-store${full ? " full" : ""}`}>
      <div className="pv-store-h">
        <b>{apple ? "What's New" : "What's new"}</b>
        <span>
          {apple ? "App Store · Version " : "Google Play · "}
          <span className="mono">{release.version}</span>
        </span>
      </div>
      <div className={full ? undefined : "cut"}>
        {lines.map((line, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: lines are identified by their position
          <p key={index}>{line}</p>
        ))}
      </div>
      {piece.limit !== undefined && <LimitBar count={countCharacters(text)} limit={piece.limit} />}
    </div>
  );
}

/**
 * The message as one plain chat bubble, its text exactly as it will be pasted, with the count
 * against the app's limit.
 */
function ChatPreview({ piece, release, text, info, full }: PreviewProps) {
  const app = info.name ?? release.app;
  const discord = piece.channel === "discord";
  return (
    <div className={`pv-chat${full ? " full" : ""}`} data-platform={piece.channel}>
      <div className="pv-chat-msg">
        <Avatar app={app} info={info} round={discord} />
        <div className="pv-chat-body">
          <div className="pv-chat-h">
            <b>{app}</b>
            <span className="pv-net">{discord ? "Discord" : "Slack"}</span>
          </div>
          <p className={`pv-chat-t${full ? "" : " cut"}`}>{text}</p>
        </div>
      </div>
      {piece.limit !== undefined && <LimitBar count={countCharacters(text)} limit={piece.limit} />}
    </div>
  );
}

/**
 * One part of the launch copy as plain text, exactly as it will be pasted, with the count
 * against the site's limit and the site's own rules when it has a reminder.
 */
function LaunchPreview({ piece, text, full }: PreviewProps) {
  return (
    <div className={`pv-store pv-launch${full ? " full" : ""}`}>
      <div className="pv-store-h">
        <b>{piece.title}</b>
        <span>Copy only</span>
      </div>
      <p className={`pv-launch-t${full ? "" : " cut"}`}>{text}</p>
      {piece.limit !== undefined && <LimitBar count={countCharacters(text)} limit={piece.limit} />}
      {piece.hint !== undefined && <p className="pv-launch-hint">{piece.hint}</p>}
    </div>
  );
}

function FeedPreview({ release, info }: PreviewProps) {
  const app = info.name ?? release.app;
  const items = release.items.filter((item) => item.audience === "public" && item.title !== "");
  return (
    <div className="pv-feed">
      <div className="pv-feed-h">
        <b>
          {app} <span className="mono">{release.version}</span>
        </b>
        <span>{shortDate(release.generatedAt, true)}</span>
      </div>
      <ul>
        {items.slice(0, 4).map((item) => (
          <li key={item.id}>
            <b>{item.title}</b> <span>{item.summary}</span>
          </li>
        ))}
      </ul>
      {items.length === 0 && <p>One entry for this release.</p>}
    </div>
  );
}

/**
 * Each clip that was made, playable in place (the studio serves the files as MP4), and each
 * recorded demo the clips show (as WebM).
 */
function VideoPreview({ piece, release, version }: PreviewProps) {
  const videos = piece.videos ?? [];
  const demos = piece.demos ?? [];
  // Recordings need no ffmpeg, so they show even when no clip was made.
  const recorded = demos.length > 0 && (
    <ul className="pv-demos">
      {demos.map((demo) => (
        <li key={demo.path}>
          <video
            className="pv-demo"
            src={imageSrc(version, demo.path, 0, release.fileHashes[demo.path])}
            aria-label={`Recorded demo: ${demo.title}`}
            controls
            muted
            playsInline
            preload="metadata"
          />
          <span>Recorded demo: {demo.title}</span>
        </li>
      ))}
    </ul>
  );
  if (videos.length === 0) {
    return (
      <>
        <div className="pv-video-none">
          <p>
            The clips' frames are ready. Install ffmpeg and run <code>justshipped render</code> to
            make the videos.
          </p>
        </div>
        {recorded}
      </>
    );
  }
  return (
    <>
      <div className="pv-video">
        {videos.map((clip) => (
          <video
            key={clip.path}
            className={`pv-clip ${clip.shape}`}
            src={imageSrc(version, clip.path, 0, release.fileHashes[clip.path])}
            aria-label={`${clip.shape === "vertical" ? "Vertical" : "Square"} video`}
            controls
            muted
            playsInline
            preload="metadata"
          />
        ))}
      </div>
      {recorded}
    </>
  );
}
