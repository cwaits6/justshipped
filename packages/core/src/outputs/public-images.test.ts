// SPDX-License-Identifier: Apache-2.0
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Config, type PublicImages, type ReleaseBundle } from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  hasSiteImages,
  ImageBaseUrl,
  imageAddressGaps,
  imageAssetName,
  imageAssets,
  isPublicImagePath,
  joinImageUrl,
  MAX_PUBLIC_IMAGES,
  needsPublicImages,
  publicImagePaths,
  readReleaseImages,
  resolvePublicImage,
  safeImageUrls,
  safePublicAddress,
  siteImagePath,
  siteImageUrls,
  unavailableSentence,
} from "./public-images";

type Outputs = ReleaseBundle["outputs"];

function bundleWith(outputs: Partial<Outputs>, translations?: ReleaseBundle["translations"]) {
  return {
    outputs: { changelog: { path: "changelog.md" }, social: [], images: [], ...outputs },
    translations,
  } as Pick<ReleaseBundle, "outputs" | "translations">;
}

const pebble = bundleWith({
  social: [
    { channel: "x", path: "social/x.md", images: ["images/social-x.png"] },
    { channel: "linkedin", path: "social/linkedin.md", images: ["images/social-linkedin.png"] },
  ],
  post: { path: "post.md", images: ["images/post.png"] },
  email: { path: "email.md", images: ["images/email-header.png"] },
});

describe("publicImagePaths", () => {
  it("lists the social, blog and newsletter images of every language, each once, sorted", () => {
    const translated = bundleWith(pebble.outputs, {
      de: {
        outputs: {
          changelog: { path: "de/changelog.md" },
          social: [{ channel: "x", path: "de/social/x.md", images: ["de/images/social-x.png"] }],
          images: [],
          email: { path: "de/email.md", images: ["images/email-header.png"] },
        },
      },
    } as unknown as ReleaseBundle["translations"]);
    expect(publicImagePaths(translated)).toEqual([
      "de/images/social-x.png",
      "images/email-header.png",
      "images/post.png",
      "images/social-linkedin.png",
      "images/social-x.png",
    ]);
  });

  it("leaves out what is not a plain picture path inside the bundle", () => {
    const odd = bundleWith({
      social: [
        {
          channel: "x",
          path: "social/x.md",
          images: [
            "../outside.png",
            "/etc/pebble.png",
            "internal/support.png",
            "images\\x.png",
            "images//x.png",
            "images/./x.png",
            "images/notes.md",
            "images/logo.svg",
            "images/ok.PNG",
          ],
        },
      ],
      // A screenshot no piece names does not travel.
      images: [{ path: "images/screenshot-1.png", kind: "screenshot" }],
    });
    expect(publicImagePaths(odd)).toEqual(["images/ok.PNG"]);
    expect(isPublicImagePath("images/a\0.png")).toBe(false);
  });
});

describe("imageAssetName and imageAssets", () => {
  it("flattens a path to characters every forge stores unchanged", () => {
    expect(imageAssetName("images/social-x.png")).toBe("images-social-x.png");
    expect(imageAssetName("de/images/social x (1).png")).toBe("de-images-social-x-1-.png");
    expect(imageAssetName("images/a..b.png")).toBe("images-a.b.png");
    expect(imageAssetName(".hidden/x.png")).toBe("hidden-x.png");
    expect(imageAssetName("images/é.png")).toMatch(/^[A-Za-z0-9._-]+$/);
  });

  it("gives one name to one path, the same one on every run", () => {
    const paths = ["images/a b.png", "images/a-b.png", "images/A-B.png", "images/c.png"];
    const first = imageAssets(paths);
    expect(first.assets).toEqual([
      { path: "images/A-B.png", name: "images-A-B.png" },
      { path: "images/c.png", name: "images-c.png" },
    ]);
    expect(first.dropped).toEqual(["images/a b.png", "images/a-b.png"]);
    expect(imageAssets([...paths].reverse())).toEqual(first);
  });
});

describe("readReleaseImages", () => {
  let parent: string;
  let dir: string;
  beforeEach(async () => {
    parent = await mkdtemp(join(tmpdir(), "justshipped-public-images-"));
    dir = join(parent, "bundle");
    await mkdir(join(dir, "images"), { recursive: true });
  });
  afterEach(async () => {
    await rm(parent, { recursive: true, force: true });
  });

  it("reads each image with its asset name and media type", async () => {
    await writeFile(join(dir, "images/social-x.png"), "x-png");
    await writeFile(join(dir, "images/post.jpg"), "post-jpg");
    const warnings: string[] = [];
    const images = await readReleaseImages(
      dir,
      bundleWith({
        social: [{ channel: "x", path: "social/x.md", images: ["images/social-x.png"] }],
        post: { path: "post.md", images: ["images/post.jpg"] },
      }),
      (message) => warnings.push(message),
    );
    expect(images.map(({ path, name, type }) => ({ path, name, type }))).toEqual([
      { path: "images/post.jpg", name: "images-post.jpg", type: "image/jpeg" },
      { path: "images/social-x.png", name: "images-social-x.png", type: "image/png" },
    ]);
    expect(new TextDecoder().decode(images[1]?.bytes)).toBe("x-png");
    expect(warnings).toEqual([]);
  });

  it("leaves out, and names, a linked image, a missing one and a name already taken", async () => {
    await writeFile(join(parent, "outside.png"), "secret");
    await symlink(join(parent, "outside.png"), join(dir, "images/linked.png"));
    await writeFile(join(dir, "images/a b.png"), "one");
    await writeFile(join(dir, "images/a-b.png"), "two");
    const warnings: string[] = [];
    const images = await readReleaseImages(
      dir,
      bundleWith({
        social: [
          {
            channel: "x",
            path: "social/x.md",
            images: ["images/linked.png", "images/gone.png", "images/a b.png", "images/a-b.png"],
          },
        ],
      }),
      (message) => warnings.push(message),
    );
    expect(images.map((image) => image.path)).toEqual(["images/a b.png"]);
    expect(warnings).toHaveLength(3);
    expect(warnings[0]).toContain("images/a-b.png");
    expect(warnings.join("\n")).toContain("images/linked.png is not uploaded");
    expect(warnings.join("\n")).toContain("images/gone.png is not uploaded");
  });

  it("says so when there are more images than are uploaded", async () => {
    const paths = Array.from({ length: MAX_PUBLIC_IMAGES + 2 }, (_, n) => `images/n${n}.png`);
    for (const path of paths) await writeFile(join(dir, path), "png");
    const warnings: string[] = [];
    const images = await readReleaseImages(
      dir,
      bundleWith({ social: [{ channel: "x", path: "social/x.md", images: paths }] }),
      (message) => warnings.push(message),
    );
    expect(images).toHaveLength(MAX_PUBLIC_IMAGES);
    expect(warnings).toEqual([
      `Only the first ${MAX_PUBLIC_IMAGES} of ${MAX_PUBLIC_IMAGES + 2} images are uploaded as Release assets.`,
    ]);
  });
});

describe("safePublicAddress", () => {
  it("keeps a plain https address", () => {
    const url = "https://github.com/example/pebble/releases/download/v1.4.0/images-social-x.png";
    expect(safePublicAddress(url)).toBe(url);
  });

  it("drops an address that is not public, is signed, or holds a credential", () => {
    for (const value of [
      "http://pebble.example.com/images/x.png",
      "https://river:pw@pebble.example.com/images/x.png",
      "https://pebble.example.com/images/x.png?X-Amz-Signature=abc",
      "https://pebble.example.com/images/x.png?",
      "https://pebble.example.com/images/x.png#frag",
      "https://pebble.example.com/ghp_0123456789abcdefghijklmnopqrstuvwxyzAB/x.png",
      "ftp://pebble.example.com/x.png",
      "images/x.png",
      "",
      42,
      undefined,
      `https://pebble.example.com/${"a".repeat(2100)}.png`,
    ]) {
      expect(safePublicAddress(value), String(value).slice(0, 80)).toBeUndefined();
    }
  });

  it("keeps only safe entries of a record, by plain picture path", () => {
    expect(
      safeImageUrls({
        "images/x.png": "https://pebble.example.com/x.png",
        "images/y.png": "https://pebble.example.com/y.png?token=1",
        "../z.png": "https://pebble.example.com/z.png",
        "internal/a.png": "https://pebble.example.com/a.png",
      }),
    ).toEqual({ "images/x.png": "https://pebble.example.com/x.png" });
    expect(safeImageUrls(null)).toEqual({});
    expect(safeImageUrls(["https://pebble.example.com/x.png"])).toEqual({});
  });
});

describe("the base address", () => {
  it("is an https address with no query, fragment or credentials", () => {
    expect(ImageBaseUrl.safeParse("https://pebble.example.com/releases/1.4.0").success).toBe(true);
    for (const value of [
      "http://pebble.example.com",
      "https://pebble.example.com/?a=1",
      "https://pebble.example.com/#top",
      "https://river:pw@pebble.example.com",
      "not an address",
    ]) {
      expect(ImageBaseUrl.safeParse(value).success, value).toBe(false);
    }
  });

  it("joins a bundle path, each part encoded, with or without a closing slash", () => {
    expect(joinImageUrl("https://pebble.example.com/releases/", "images/a b.png")).toBe(
      "https://pebble.example.com/releases/images/a%20b.png",
    );
    expect(joinImageUrl("https://pebble.example.com/releases", "images/x.png")).toBe(
      "https://pebble.example.com/releases/images/x.png",
    );
    expect(joinImageUrl("https://pebble.example.com", "images/x.png")).toBe(
      "https://pebble.example.com/images/x.png",
    );
  });
});

describe("siteImageUrls", () => {
  it("is the site's address plus the release's folder and the bundle path", () => {
    expect(siteImagePath("1.4.0", "images/social-x.png")).toBe(
      "releases/1.4.0/images/social-x.png",
    );
    expect(
      siteImageUrls("https://pebble.example.com/changelog", "1.4.0", [
        "images/social-x.png",
        "de/images/social x.png",
        "../outside.png",
      ]),
    ).toEqual({
      "images/social-x.png":
        "https://pebble.example.com/changelog/releases/1.4.0/images/social-x.png",
      "de/images/social x.png":
        "https://pebble.example.com/changelog/releases/1.4.0/de/images/social%20x.png",
    });
  });

  it("uses the version's folder name, and drops a query on the site's address", () => {
    expect(
      siteImageUrls("https://pebble.example.com/?preview=1", "web@2.0.0 beta", ["images/x.png"]),
    ).toEqual({
      "images/x.png": "https://pebble.example.com/releases/web%402.0.0-beta/images/x.png",
    });
  });

  it("is nothing when the site has no https address", () => {
    expect(siteImageUrls(undefined, "1.4.0", ["images/x.png"])).toBeUndefined();
    expect(siteImageUrls("http://pebble.example.com", "1.4.0", ["images/x.png"])).toBeUndefined();
    expect(siteImageUrls("not an address", "1.4.0", ["images/x.png"])).toBeUndefined();
  });
});

describe("hasSiteImages", () => {
  const config = (images: unknown, site?: unknown) =>
    Config.parse({
      app: { name: "Pebble" },
      outputs: { images, ...(site === undefined ? {} : { site }) },
    });
  const site = { url: "https://pebble.example.com" };
  const bundle = { version: "1.2.0", paths: ["images/social-x.png"] };

  it("is true only for site with an https address and an image to link", () => {
    expect(hasSiteImages(config({ public: "site" }, site), bundle)).toBe(true);
    expect(hasSiteImages(config({ public: "site" }), bundle)).toBe(false);
    expect(hasSiteImages(config({ public: "site" }, site), { ...bundle, paths: [] })).toBe(false);
    expect(hasSiteImages(config({ public: "site" }, site), undefined)).toBe(false);
    expect(hasSiteImages(config({ public: "release" }, site), bundle)).toBe(false);
  });
});

describe("resolvePublicImage", () => {
  const release: PublicImages = {
    from: "release",
    urls: {
      "images/social-x.png":
        "https://github.com/example/pebble/releases/download/v1.4.0/images-social-x.png",
    },
  };
  const site: PublicImages = {
    from: "site",
    pending: true,
    urls: {
      "images/social-x.png": "https://pebble.example.com/releases/1.4.0/images/social-x.png",
    },
  };

  it("an explicit base address always wins", () => {
    for (const images of [undefined, release, site]) {
      expect(
        resolvePublicImage({
          explicitBase: "https://cdn.pebble.example.com/1.4.0",
          images,
          path: "images/social-x.png",
        }),
      ).toEqual({
        url: "https://cdn.pebble.example.com/1.4.0/images/social-x.png",
        from: "setting",
        pending: false,
      });
    }
  });

  it("else the address the setting gave the image", () => {
    expect(resolvePublicImage({ images: release, path: "images/social-x.png" })).toEqual({
      url: release.urls["images/social-x.png"],
      from: "release",
      pending: false,
    });
    expect(resolvePublicImage({ images: site, path: "images/social-x.png" })).toEqual({
      url: site.urls["images/social-x.png"],
      from: "site",
      pending: true,
    });
  });

  it("with the setting on none, says which settings give an address", () => {
    const found = resolvePublicImage({ path: "images/social-x.png", setting: "main_image" });
    expect(found).toEqual({
      missing:
        "No public address for images/social-x.png: set outputs.images.public to release or site, or main_image on this target.",
      planned: false,
    });
  });

  it("passes on why there are no addresses, and tells a plan from a problem", () => {
    const why = unavailableSentence("draft");
    expect(
      resolvePublicImage({
        images: { from: "release", urls: {}, missing: why },
        path: "images/social-x.png",
      }),
    ).toEqual({ missing: why, planned: false });
    expect(
      resolvePublicImage({
        images: { from: "release", urls: {}, planned: true },
        path: "images/social-x.png",
      }),
    ).toMatchObject({ planned: true });
  });

  it("says so for an image that is not among those given an address", () => {
    expect(resolvePublicImage({ images: release, path: "images/screenshot-1.png" })).toMatchObject({
      missing: expect.stringContaining("not among the image assets of the Release"),
    });
    expect(resolvePublicImage({ images: site, path: "images/screenshot-1.png" })).toMatchObject({
      missing: expect.stringContaining("not among the images copied to the site"),
    });
  });

  it("never hands on an address that is not a plain https one, or a path outside the bundle", () => {
    expect(
      resolvePublicImage({
        images: {
          from: "release",
          urls: { "images/social-x.png": "https://pebble.example.com/x.png?sig=abc" },
        },
        path: "images/social-x.png",
      }),
    ).toHaveProperty("missing");
    expect(
      resolvePublicImage({
        explicitBase: "https://cdn.pebble.example.com",
        path: "../release.json",
      }),
    ).toEqual({ missing: "../release.json is not a picture inside the bundle.", planned: false });
  });

  it("names the setting to change in each reason a Release's assets cannot be linked", () => {
    expect(unavailableSentence("draft")).toContain("publish the Release");
    for (const reason of ["private", "unknown"] as const) {
      expect(unavailableSentence(reason)).toContain("outputs.images.public to site");
      expect(unavailableSentence(reason)).toContain("image_base_url");
    }
    // GitLab keeps the files in the package registry, which can be closed on a public project.
    expect(unavailableSentence("private")).toContain("package registry");
  });
});

describe("imageAddressGaps", () => {
  const config = (images: unknown, targets: unknown[], site?: unknown) =>
    Config.parse({
      app: { name: "Pebble" },
      outputs: { images, ...(site === undefined ? {} : { site }) },
      targets,
    });
  const buffer = { plugin: "buffer", channels: { x: "c1" } };

  it("none: every target that takes images by address only is named, with the setting", () => {
    const gaps = imageAddressGaps(
      config({}, [
        buffer,
        { plugin: "resend", from: "Pebble <news@pebble.example.com>", segment_id: "s1" },
        { plugin: "devto" },
        { plugin: "hashnode", publication_id: "p1" },
        { plugin: "webhook", url: "https://pebble.example.com/hook", images: "url" },
        { plugin: "webhook", id: "plain", url: "https://pebble.example.com/hook" },
        { plugin: "typefully", social_set_id: "s1" },
        { plugin: "loops" },
      ]),
    );
    expect(gaps.map((gap) => [gap.target, gap.where])).toEqual([
      ["buffer", "targets[0]"],
      ["resend", "targets[1]"],
      ["devto", "targets[2]"],
      ["hashnode", "targets[3]"],
      ["webhook", "targets[4]"],
    ]);
    expect(gaps[0]?.message).toBe(
      "buffer takes images by public address only, and nothing gives this release's images one (outputs.images.public is none), so its drafts carry no image: set outputs.images.public to release or site, or image_base_url on the target.",
    );
    expect(gaps[2]?.message).toContain("main_image on the target");
    expect(gaps[3]?.message).toContain("cover_image on the target");
  });

  it("a target with its own address is never named", () => {
    expect(
      imageAddressGaps(
        config({}, [
          { ...buffer, image_base_url: "https://cdn.pebble.example.com/1.4.0" },
          { plugin: "devto", main_image: "https://cdn.pebble.example.com/cover.png" },
        ]),
      ),
    ).toEqual([]);
  });

  it("release: quiet with a forge Release target, named without one", () => {
    expect(
      imageAddressGaps(
        config({ public: "release" }, [
          { plugin: "github-release", repo: "example/pebble" },
          buffer,
        ]),
      ),
    ).toEqual([]);
    const [gap] = imageAddressGaps(config({ public: "release" }, [buffer]));
    expect(gap?.message).toContain("no forge Release target");
    expect(gap?.message).toContain("outputs.images.public");
  });

  it("release: a Release target with image_assets: false uploads none, so it gives no address", () => {
    const off = { plugin: "gitlab-release", project: "example/pebble", image_assets: false };
    const [gap] = imageAddressGaps(config({ public: "release" }, [off, buffer]));
    expect(gap?.target).toBe("buffer");
    expect(gap?.message).toContain("every forge Release target has image_assets: false");
    expect(gap?.message).toContain("remove image_assets: false from one");
    // One that still uploads is enough.
    expect(
      imageAddressGaps(
        config({ public: "release" }, [
          off,
          { plugin: "github-release", repo: "example/pebble", image_assets: true },
          buffer,
        ]),
      ),
    ).toEqual([]);
  });

  it("site: quiet with an https outputs.site.url, named without one", () => {
    expect(
      imageAddressGaps(
        config({ public: "site" }, [buffer], { url: "https://pebble.example.com/changelog" }),
      ),
    ).toEqual([]);
    const [gap] = imageAddressGaps(config({ public: "site" }, [buffer]));
    expect(gap?.message).toContain("outputs.site.url is not set to an https address");
  });

  it("says nothing when no images are made", () => {
    expect(imageAddressGaps(config({ enabled: false }, [buffer]))).toEqual([]);
  });

  it("counts another plugin only when it takes images by address", () => {
    const entry = { plugin: "pebble-poster" } as Config["targets"][number];
    const plugin = (media: "url" | "upload") => ({
      id: "pebble-poster",
      kind: "target" as const,
      capabilities: { drafts: true, approval: false, media, channels: [] },
    });
    expect(needsPublicImages(entry)).toBeUndefined();
    expect(needsPublicImages(entry, [plugin("upload")])).toBeUndefined();
    expect(needsPublicImages(entry, [plugin("url")])).toBe("image_base_url");
  });
});
