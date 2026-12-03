#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""An exec target plugin: writes the bundle's changelog to a file.

Reads one request (JSON) from stdin and prints one response (JSON) to stdout.
Anything printed to stderr shows up in the Just Shipped log. Standard library only.

Settings: {"path": "<file to write>"}
"""

import json
import os
import sys


def fail(message, code=None):
    error = {"message": message}
    if code:
        error["code"] = code
    return {"ok": False, "error": error}


def changelog_path(bundle_dir):
    with open(os.path.join(bundle_dir, "release.json"), encoding="utf-8") as handle:
        release = json.load(handle)
    rel = release["outputs"]["changelog"]["path"]
    # The path comes from a file; keep it inside the bundle, symlinks resolved.
    root = os.path.realpath(bundle_dir)
    source = os.path.realpath(os.path.join(root, rel))
    if source == root or os.path.commonpath([root, source]) != root:
        raise ValueError("the changelog path leaves the bundle")
    return release, source


def handle(request):
    if request.get("protocol") != 1:
        return fail("unsupported protocol", "protocol")
    if request.get("kind") != "target":
        return fail("this plugin is a target", "kind")

    settings = request.get("settings") or {}
    out = settings.get("path")
    if not isinstance(out, str) or not out:
        return fail("settings.path is required", "settings")
    bundle_dir = request["payload"]["bundle"]["dir"]
    method = request.get("method")

    if method == "plan":
        return {
            "ok": True,
            "result": {
                "summary": "Write the changelog to " + out,
                "actions": ["write " + out],
            },
        }

    if method == "publish":
        release, source = changelog_path(bundle_dir)
        with open(source, encoding="utf-8") as handle_in:
            text = handle_in.read()
        parent = os.path.dirname(os.path.abspath(out))
        os.makedirs(parent, exist_ok=True)
        with open(out, "w", encoding="utf-8") as handle_out:
            handle_out.write(text)
        print(
            "wrote the changelog for {} {}".format(release["app"], release["version"]),
            file=sys.stderr,
        )
        return {"ok": True, "result": {"links": [], "ids": {"path": os.path.abspath(out)}}}

    return fail("unknown method: {}".format(method), "method")


def main():
    try:
        response = handle(json.loads(sys.stdin.read()))
    except Exception as error:  # every failure becomes one ok: false response
        response = fail("{}: {}".format(type(error).__name__, error))
    json.dump(response, sys.stdout)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
