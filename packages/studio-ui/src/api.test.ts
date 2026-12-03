// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, test, vi } from "vitest";
import {
  ApiError,
  fileUrl,
  getEnvStatus,
  getPlan,
  listBundles,
  patchConfig,
  patchOverrides,
  putFile,
  regenerate,
} from "./api.js";

function stubFetch(response: Response) {
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(response);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

test("every request stays on the page's own origin, with a relative path", async () => {
  const fetchMock = stubFetch(Response.json({}));
  await patchOverrides("1.4.0", { add: [{ kind: "exclude", changeId: "commit:a1" }] });
  expect(fetchMock).toHaveBeenLastCalledWith("api/bundles/1.4.0/overrides", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ add: [{ kind: "exclude", changeId: "commit:a1" }] }),
  });

  await regenerate("1.4.0", { target: "changelog#1", instruction: "shorter" });
  expect(fetchMock.mock.lastCall?.[0]).toBe("api/bundles/1.4.0/regenerate");
  expect(fetchMock.mock.lastCall?.[1]?.body).toBe(
    JSON.stringify({ target: "changelog#1", instruction: "shorter" }),
  );

  await putFile("1.4.0", "en/changelog.md", "# Pebble");
  expect(fetchMock.mock.lastCall?.[0]).toBe("api/bundles/1.4.0/files/en/changelog.md");
  expect(fetchMock.mock.lastCall?.[1]?.body).toBe("# Pebble");

  await getPlan("web@1.4.0", "site/hook");
  expect(fetchMock.mock.lastCall?.[0]).toBe("api/bundles/web%401.4.0/targets/site%2Fhook/plan");
});

test("path segments are encoded so a file name cannot change the route", () => {
  expect(fileUrl("1.4.0", "en/images/a b?.png")).toBe(
    "api/bundles/1.4.0/files/en/images/a%20b%3F.png",
  );
});

test("a failed request becomes an ApiError with the server's message", async () => {
  stubFetch(Response.json({ error: "No bundle 9.9.9" }, { status: 404 }));
  const failure = await listBundles().catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(ApiError);
  expect((failure as ApiError).status).toBe(404);
  expect((failure as ApiError).message).toBe("No bundle 9.9.9");
});

test("a refused config change carries the server's per-setting problems", async () => {
  const fetchMock = stubFetch(
    Response.json(
      {
        error: "The config would not be valid",
        issues: [{ path: "app.site", message: "Invalid URL" }, 7],
      },
      { status: 400 },
    ),
  );
  const failure = await patchConfig({ app: { site: "nope" } }).catch((error: unknown) => error);
  expect(fetchMock).toHaveBeenCalledWith(
    "api/config",
    expect.objectContaining({ method: "PATCH", body: '{"app":{"site":"nope"}}' }),
  );
  expect((failure as ApiError).issues).toEqual([{ path: "app.site", message: "Invalid URL" }]);
});

test("env status is read from its own route", async () => {
  const fetchMock = stubFetch(Response.json({ PEBBLE_AI_KEY: true }));
  expect(await getEnvStatus()).toEqual({ PEBBLE_AI_KEY: true });
  expect(fetchMock).toHaveBeenCalledWith("api/env-status", undefined);
});
