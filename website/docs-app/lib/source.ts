// SPDX-License-Identifier: Apache-2.0
import { llms, loader } from "fumadocs-core/source";
import { metaSchema, pageSchema } from "fumadocs-core/source/schema";
import { defineDocs } from "fumadocs-mdx/macro";

// content/docs is generated from the repository's docs/ by scripts/sync-docs.mjs.
const docs = defineDocs({
  dir: "content/docs",
  docs: {
    schema: pageSchema,
    postprocess: { includeProcessedMarkdown: true },
  },
  meta: { schema: metaSchema },
});

// Routes are relative to the /docs base path that Next adds.
export const source = loader({
  baseUrl: "/",
  source: docs.toFumadocsSource(),
});

export const docsLlms = llms(source, {
  renderPage: async (page) =>
    `# ${page.data.title} (/docs${page.url})\n\n${await page.data.getText("processed")}`,
});
