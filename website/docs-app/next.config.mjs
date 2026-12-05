// SPDX-License-Identifier: Apache-2.0
import { createMDX } from "fumadocs-mdx/next";

const withMDX = createMDX();

/** @type {import('next').NextConfig} */
const config = {
  // Static files for GitHub Pages, served under /docs beside the landing page.
  output: "export",
  basePath: "/docs",
  trailingSlash: true,
  reactStrictMode: true,
  images: { unoptimized: true },
};

export default withMDX(config);
