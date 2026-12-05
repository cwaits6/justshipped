// SPDX-License-Identifier: Apache-2.0
import { createFromSource } from "fumadocs-core/search/server";
import { source } from "@/lib/source";

export const revalidate = false;

// A prebuilt index the browser searches locally: no search service.
export const { staticGET: GET } = createFromSource(source, { language: "english" });
