# Postiz fixtures

None of these is a live recording: there is no Postiz key in this repository, and tests never touch
the network. Each is built from the shapes Postiz's open-source code and public API docs give.

Sources:

- [gitroomhq/postiz-app](https://github.com/gitroomhq/postiz-app) at commit
  `1a298a3f002df142afe0cf9cbc739c5e471dd88a` (main, 2026-12-16).
- [gitroomhq/postiz-docs](https://github.com/gitroomhq/postiz-docs) `public-api/openapi.json` at commit
  `ca99b8fe87`.

| File | What | Shape from |
| --- | --- | --- |
| `integrations.json` | `GET /integrations` | Postiz public API docs (older than the sources below) |
| `posts-list.json` | `GET /posts`: the opening posts in a date window, each with its `state` and `group` | `posts.repository.ts` `getPosts`: lists posts with `parentPostId: null` and `deletedAt: null`, and its `select` includes `id`, `content`, `publishDate`, `releaseURL`, `state`, `group`. The OpenAPI `Post` schema leaves `group` out; the source returns it. |
| `posts-thread-request.json` | The `posts[]` a first run sends for threads | OpenAPI `PostItem` and `PostContent` |
| `posts-thread-update-request.json` | The `posts[]` a re-run sends for a thread draft: the draft's `group`, the opening post's `id`, the later posts with no id | OpenAPI `PostItem.group` ("Group ID for related posts") and `PostContent.id` ("Post ID (for updates)") |

How Postiz treats a re-run's save (`libraries/nestjs-libraries/src/database/prisma/posts/posts.repository.ts`,
`createOrUpdatePost`): the public API's `POST /posts` (`apps/backend/src/public-api/routes/v1/public.integrations.controller.ts`)
calls `postsService.createPost` without `keepGroup`, so each `posts[]` item is saved under a fresh group;
each `value[]` item is upserted by its `id` (an item with no id is a new post); then, since `group` was
sent, every post still in that old group is soft-deleted. The opening post was just saved under the new
group, so what goes is exactly the old later posts. The create answer is `[{ postId, integration }]`
(`posts.service.ts` `createPost`), with no group, which is why the plugin reads the group from `GET /posts`
on each run instead of keeping it in `published.json`.
