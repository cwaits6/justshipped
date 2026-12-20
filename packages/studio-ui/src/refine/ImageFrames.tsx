// SPDX-License-Identifier: Apache-2.0
// "See it on": the image inside the other places it shows up. Beside the post itself, the
// whole image uncropped; Instagram's profile grid, which crops to a square; and the link card a
// shared blog post unfurls into. Only the frame is drawn: the image is the person's.
import type { ReleaseBundle } from "@justshipped/sdk";
import type { ImagePreview } from "../api.js";
import { channelName } from "../kit/channels.js";
import { type AppInfo, Hotspots, imageSrc, siteHost } from "../kit/Previews.js";
import type { Piece } from "../kit/pieces.js";
import { NotDrawn, useUndrawn } from "../kit/Undrawn.js";
import { titleAndLead } from "../markdown.js";

export type FrameId = "post" | "whole" | "grid" | "link";

/** The frames an image of this piece is seen in, the piece's own first. */
export function framesOf(piece: Piece): { id: FrameId; label: string }[] {
  const own =
    piece.kind === "social"
      ? `${channelName(piece.channel ?? "")} post`
      : piece.kind === "post"
        ? "Blog post"
        : "Newsletter";
  const frames: { id: FrameId; label: string }[] = [{ id: "post", label: own }];
  if (piece.kind === "social" && (piece.channel ?? "").toLowerCase() === "instagram") {
    frames.push({ id: "grid", label: "Profile grid" });
  }
  if (piece.kind === "post") frames.push({ id: "link", label: "Shared link" });
  frames.push({ id: "whole", label: "Whole image" });
  return frames;
}

interface Props {
  frame: Exclude<FrameId, "post">;
  piece: Piece;
  release: ReleaseBundle;
  version: string;
  /** The saved post or article text, for the link card's title. */
  text: string;
  info: AppInfo;
  image: string;
  imageStamp: number;
  live: ImagePreview | undefined;
  onField: (field: string) => void;
}

export function ImageFrame({
  frame,
  piece,
  release,
  version,
  text,
  info,
  image,
  imageStamp,
  live,
  onField,
}: Props) {
  const undrawn = useUndrawn(image);
  if (undrawn && !live) return <NotDrawn image={image} />;
  const src = live?.src ?? imageSrc(version, image, imageStamp, release.fileHashes[image]);
  const shape = live ? `${live.width} / ${live.height}` : undefined;
  const app = info.name ?? release.app;
  if (frame === "whole") {
    return (
      <div className="pv-whole">
        <div className="pv-whole-img" style={shape ? { aspectRatio: shape } : undefined}>
          <img src={src} alt={`All of the graphic for the ${piece.title.toLowerCase()}`} />
          <Hotspots live={live} onField={onField} />
        </div>
      </div>
    );
  }
  if (frame === "grid") {
    const handle = app.toLowerCase().replace(/[^a-z0-9.]+/g, "");
    return (
      <div className="pv-grid">
        <div className="pv-grid-h">
          <b>{handle}</b>
          <span>Posts</span>
        </div>
        <div className="pv-grid-tiles">
          <img src={src} alt="The graphic as a square in the profile grid" />
          {Array.from({ length: 8 }, (_, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: empty tiles have no identity
            <span key={index} aria-hidden="true" />
          ))}
        </div>
      </div>
    );
  }
  const { title } = titleAndLead(text);
  return (
    <div className="pv-link">
      <img src={src} alt="The graphic as the card of a shared link" />
      <div className="pv-link-t">
        <small>{siteHost(info.site) ?? "your site"}</small>
        <b>{title ?? `${app} ${release.version}`}</b>
      </div>
    </div>
  );
}
