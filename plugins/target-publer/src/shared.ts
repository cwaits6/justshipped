// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";

/** An id that goes into a URL path or header: no `.`, `/`, or anything else that could change it. */
export const PathId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, "must be a plain id");

/** The key is sent here, so only https, and no credentials, query, or fragment. */
export const HttpsUrl = z.url().refine((value) => {
  const url = new URL(value);
  return url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash;
}, "must be an https URL without credentials, query, or fragment");
