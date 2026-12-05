// SPDX-License-Identifier: Apache-2.0
import type { BaseLayoutProps } from "fumadocs-ui/layouts/shared";
import { repoUrl } from "./shared";

export function baseOptions(): BaseLayoutProps {
  return {
    nav: {
      title: (
        <span className="js-logo">
          <b>&gt;</b> justshipped<b>_</b>
        </span>
      ),
      url: "/",
    },
    githubUrl: repoUrl,
    links: [{ text: "Home", url: "https://justshipped.codywaits.com/", external: true }],
  };
}
