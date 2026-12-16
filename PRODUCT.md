# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
- **Developers and maintainers** (indie and solo developers first, then open source maintainers) who release software and want public release notes without writing them. They run Just Shipped from a terminal or CI and open the studio on a laptop before a release to review the bundle.
- **A marketing or content teammate** on a small team, equally a studio user: someone non-technical who polishes the changelog, social posts and images and decides what goes public. The studio must read as a content tool to them, not a developer console.

## Product Purpose
Just Shipped turns a release's commits, pull requests and tickets into plain-language public material: a changelog, a longer post, social posts per channel, store text, a feed, an email snippet and branded images. Everything lands in a release bundle, a folder of plain files a person reviews before anything goes public. The studio is the local web app for that review. It opens on a launch kit for the release the developer just cut: every medium (LinkedIn, Instagram, Product Hunt, blog, newsletter, changelog, app stores) previewed as it will look, with AI-designed, on-brand image variations to pick from and edit, then shared as drafts or downloaded. Reviewing what the release includes is a side door, in plain words. Success is a person shipping notes they are happy with in minutes, with every AI decision visible and overridable.

## Positioning
Open source, local-first and bring-your-own-key: no hosted service, accounts or billing. Rules run before the AI, and every AI decision carries a reason. It only ever drafts: social posts go to schedulers as drafts and nothing is posted live. Human edits survive regeneration.

## Operating Context
- Started with `justshipped studio` from the CLI; served on 127.0.0.1 (password required off loopback). Works from the single-file executable.
- Used around a release: a release PR has a preview; the person refines the bundle, then pushes edits back to the bundle branch or exports.
- Screens today: a rail listing releases and roundups, with **New release** to start one; per release, the launch kit (every piece, readiness, the launch checklist, share or download, and engagement once shipped), **Refine** for one piece (platform preview, text, image variations and on-image editing, sentences to check, review), and **What's in this release** to decide what each change becomes; **Image templates** with a template editor; **Settings** (what to make, review, app, voice, brand, image templates, rules, model, sources and places to share).
- The studio speaks plain words: changes are sorted as highlights, also new, small fixes, or not mentioned. The board's terms (public, folded, internal, excluded), which the owner did not understand, are no longer shown.

## Capabilities and Constraints
- React + Vite in `packages/studio-ui`, plain CSS; no external requests at runtime (fonts are committed; a test fails on outside URLs).
- Keyboard and drag sorting, light and dark themes.
- Secrets are never shown: env var names and set/unset only.
- Collected text is untrusted: rendered as text or sanitized Markdown.
- Security and embargoed changes are locked and cannot be moved.

## Brand Commitments
- Name: **Just Shipped** in prose, `justshipped` for the command and package. The logo is the terminal prompt `> justshipped_`.
- `brand/BRAND.md` is the current brand guide (Terminal palette, JetBrains Mono and Inter, dark default). The owner has opened it to evolution for the studio redesign (2026-12-03); if the redesign changes palette or type, update BRAND.md to match.
- Voice: short and plain, no hype.
- The user's own brand comes first in what the tool makes; the Just Shipped brand is for the tool itself.

## Evidence on Hand
- The bundle to design against is the invented example app Pebble: `examples/pebble/releases/2.0.0/` (text, images and `release.json`).
- No testimonials, customers, usage numbers or press exist. Do not fabricate them.

## Product Principles
1. A person decides; the tool drafts. Every decision is visible, explained and reversible.
2. Plain language for non-technical teammates; developer detail available but secondary.
3. Local and private: nothing leaves the machine without an explicit action.
4. The user's content is the hero, not the tool's chrome.

## Accessibility & Inclusion
Keyboard operation for every action (including sorting without drag), visible focus, WCAG AA contrast in both themes.
