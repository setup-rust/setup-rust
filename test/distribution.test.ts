import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkRelease, preferGzip } from "../src/distribution.ts";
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

test("prefer gzip only for available verified host archives and preserve other formats", async () => {
  const host = "x86_64-unknown-linux-gnu";
  const hash = "a".repeat(64);
  const target = (name: string) => ({
    available: true,
    url: "https://static.rust-lang.org/dist/" + name + ".tar.gz",
    hash,
    xz_url: "https://static.rust-lang.org/dist/" + name + ".tar.xz",
    xz_hash: hash,
  });
  const cargo = target("cargo"),
    rustc = target("rustc"),
    other = target("other");
  const std = {
    ...target("std"),
    zst_url: "https://static.rust-lang.org/dist/std.tar.zst",
  };
  const manifest = {
    date: "",
    pkg: {
      cargo: { version: "", target: { [host]: cargo, other } },
      rustc: { version: "", target: { [host]: rustc } },
      "rust-std": { version: "", target: { [host]: std } },
    },
  };
  const seen: string[] = [];
  assert.equal(
    await preferGzip(manifest, host, async (path, expected) => {
      assert.equal(expected, hash);
      seen.push(path);
      return path.includes("rustc");
    }),
    true,
  );
  assert.deepEqual(seen.sort(), ["/dist/cargo.tar.gz", "/dist/rustc.tar.gz"]);
  assert.equal(rustc.xz_url, undefined);
  assert.equal(rustc.hash, hash);
  assert.ok(cargo.xz_url && other.xz_url && std.zst_url);
  await assert.rejects(
    preferGzip(manifest, host, async () => {
      throw new IntegrityError("checksum");
    }),
    IntegrityError,
  );
});
