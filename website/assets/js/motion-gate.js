// SPDX-License-Identifier: Apache-2.0
// Runs before first paint. Only with script running do animated pieces start hidden, so the page reads fine without it.
document.documentElement.classList.add("js-motion");
