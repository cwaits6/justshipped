// SPDX-License-Identifier: Apache-2.0
// The "What's new" widget: a custom element, `<justshipped-whats-new src="...whats-new.json">`,
// in one dependency-free script that `justshipped site` copies into the site. Beside it, the
// site's own search and filter script, which `justshipped site` writes as `assets/search.js`.
export { SITE_SEARCH_SCRIPT, WIDGET_SCRIPT } from "./script.generated";

/** The custom element's name. */
export const WIDGET_ELEMENT = "justshipped-whats-new";
