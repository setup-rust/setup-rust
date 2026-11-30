import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkRelease } from "../src/distribution.ts";
import { download, IntegrityError, releaseAsset } from "../src/network.ts";

test("signed manifest identifies the requested release and channel", () => {
  const date = "2025-03-15";
  checkRelease("1.85", "1.85.1", date);
  checkRelease("nightly-" + date, "1.87.0-nightly", date);
  for (const [selector, release] of [
    ["1.85.1", "1.85.10"],
    ["1.85", "1.850.0"],
    ["stable", "1.87.0-beta.1"],
    ["beta", "1.87.0"],
    ["nightly-2025-03-14", "1.87.0-nightly"],
  ]) {
    assert.throws(() => checkRelease(selector, release, date), IntegrityError);
  }
});

test("mirror uses distinct native bootstrap assets and immutable pins", () => {
  assert.match(
    releaseAsset(
      "rustup",
      "/rustup/archive/1.29.3/aarch64-pc-windows-msvc/rustup-init.exe",
    ),
    /download\/rustup-1\.29\.3\/aarch64-pc-windows-msvc-rustup-init\.exe$/,
  );
  assert.match(
    releaseAsset("1.85.1", "/dist/channel-rust-1.85.1.toml.asc"),
    /download\/rust-1\.85\.1\/channel-rust-1\.85\.1\.toml\.asc$/,
  );
});

test("a digest mismatch leaves no archive and is never retried", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "setup-rust-integrity-"));
  const url = "https://example.org/archive";
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    const reply = new Response("unexpected bytes");
    Object.defineProperty(reply, "url", { value: url });
    return reply;
  });
  try {
    await assert.rejects(
      download(url, join(dir, "archive"), "0".repeat(64)),
      IntegrityError,
    );
    assert.equal(fetch.mock.callCount(), 1);
    assert.deepEqual(await readdir(dir), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
