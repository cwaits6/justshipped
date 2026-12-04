// SPDX-License-Identifier: Apache-2.0

export interface ImageSize {
  width: number;
  height: number;
}

/**
 * The one table of image sizes: one image per social post, drawn at the size its platform
 * shows best, plus the blog post's share image and the newsletter's header. A platform's own
 * page is cited where it states a size; elsewhere the size is the one widely published by
 * scheduling tools, and the comment says it was not confirmed on the platform's own page.
 */
export const IMAGE_SIZES = {
  // 16:9, the in-feed crop. Widely published; not confirmed on X's own pages.
  x: { width: 1600, height: 900 },
  // 16:9. Bluesky publishes no recommended size; widely published, not confirmed by Bluesky.
  bluesky: { width: 1200, height: 675 },
  // 16:9, the crop Mastodon's web interface shows. Widely published, not confirmed in
  // https://docs.joinmastodon.org/.
  mastodon: { width: 1200, height: 675 },
  // 4:5 portrait. Widely published; not confirmed on Threads' own pages.
  threads: { width: 1080, height: 1350 },
  // 1.91:1, "1200 x 627 pixels": https://www.linkedin.com/help/linkedin/answer/46687
  linkedin: { width: 1200, height: 627 },
  // 4:5 portrait, the tallest feed image Instagram shows. Widely published; not confirmed on
  // Instagram's own pages.
  instagram: { width: 1080, height: 1350 },
  // 1.91:1 link and shared image. Widely published; not confirmed on Facebook's own pages.
  facebook: { width: 1200, height: 630 },
  // Gallery image. Product Hunt's submission form recommends 1270 x 760; its help pages were
  // not checked.
  producthunt: { width: 1270, height: 760 },
} as const satisfies Record<string, ImageSize>;

/** The blog post's share image: the 1.91:1 Open Graph size most sites and networks crop to. */
export const POST_IMAGE_SIZE: ImageSize = { width: 1200, height: 630 };
/** The newsletter's header: 600 px wide email bodies, drawn at twice that for sharp screens. */
export const EMAIL_IMAGE_SIZE: ImageSize = { width: 1200, height: 600 };

/** The image size of a social channel, or `undefined` for one this table doesn't know. */
export function imageSizeFor(channel: string): ImageSize | undefined {
  // `Object.hasOwn` so that inherited names such as `toString` are unknown channels.
  if (!Object.hasOwn(IMAGE_SIZES, channel)) return undefined;
  const { width, height } = IMAGE_SIZES[channel as keyof typeof IMAGE_SIZES];
  return { width, height };
}
