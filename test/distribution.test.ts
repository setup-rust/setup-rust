import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { minimalArchives } from "../src/minimal.ts";
import {
  checkRelease,
  signedChannelPair,
  SignatureError,
} from "../src/distribution.ts";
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

test("only a moving channel retries a mismatched signed pair", async () => {
  const mismatch = new SignatureError("detached signature did not match");
  const reads: boolean[] = [];
  const pauses: number[] = [];
  const pause = async (ms: number) => {
    pauses.push(ms);
  };
  const result = await signedChannelPair(
    true,
    async (refresh) => {
      reads.push(refresh);
      if (!refresh) throw mismatch;
      return "verified";
    },
    pause,
  );
  assert.equal(result, "verified");
  assert.deepEqual(reads, [false, true]);
  assert.deepEqual(pauses, [2000]);
  for (const [moving, error, expected] of [
    [false, mismatch, 1],
    [true, new IntegrityError("wrong release"), 1],
    [true, mismatch, 5],
  ] as const) {
    let attempts = 0;
    await assert.rejects(
      signedChannelPair(
        moving,
        async () => {
          attempts++;
          throw error;
        },
        pause,
      ),
      error,
    );
    assert.equal(attempts, expected);
  }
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

test("parallel installation requires a fully described native minimal profile", () => {
  const host = "x86_64-unknown-linux-gnu";
  const names = ["rustc", "cargo", "rust-std"];
  const components = names.map((pkg) => ({ pkg, target: host }));
  const target = {
    available: true,
    xz_url: "https://static.rust-lang.org/dist/package.tar.xz",
    xz_hash: "a".repeat(64),
    components,
  };
  const manifest = {
    date: "",
    profiles: { minimal: [...names, "rust-mingw"] },
    pkg: Object.fromEntries(
      ["rust", ...names].map((pkg) => [
        pkg,
        { version: "", target: { [host]: target } },
      ]),
    ),
  };
  assert.equal(minimalArchives(manifest, host)?.length, 3);
  assert.equal(minimalArchives(manifest, "another-host"), undefined);
  components.push({ pkg: "rust-mingw", target: host });
  assert.equal(minimalArchives(manifest, host), undefined);
  components.pop();
  target.xz_url = "https://example.org/dist/package.tar.xz";
  assert.equal(minimalArchives(manifest, host), undefined);
});
