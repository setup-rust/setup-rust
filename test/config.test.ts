import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { config, msrv, selectors } from "../src/config.ts";
import { mirrors } from "../src/network.ts";
test("workspace MSRV uses the first supported patch", () => {
  const dir = mkdtempSync(join(tmpdir(), "rust-workspace-")),
    member = join(dir, "crate");
  try {
    mkdirSync(member);
    writeFileSync(
      join(dir, "Cargo.toml"),
      '[workspace.package]\nrust-version="1.70"\n',
    );
    writeFileSync(
      join(member, "Cargo.toml"),
      "[package]\nrust-version.workspace=true\n",
    );
    assert.equal(msrv(member), "1.70.0");
    writeFileSync(
      join(member, "Cargo.toml"),
      '[package]\nrust-version="1.85.1"\n',
    );
    assert.equal(msrv(member), "1.85.1");
    writeFileSync(join(member, "Cargo.toml"), '[package]\nname="example"\n');
    assert.throws(() => msrv(member), /rust-version/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("toolchain file components survive a version override", () => {
  const dir = mkdtempSync(join(tmpdir(), "rust-config-"));
  const keys = ["INPUT_WORKING-DIRECTORY", "INPUT_RUST-VERSION"],
    old = keys.map((k) => process.env[k]);
  try {
    writeFileSync(
      join(dir, "rust-toolchain.toml"),
      '[toolchain]\nchannel="stable"\ncomponents=["clippy"]\ntargets=["wasm32-unknown-unknown"]',
    );
    process.env[keys[0]] = dir;
    process.env[keys[1]] = "1.85.1";
    const c = config();
    assert.equal(c.version, "1.85.1");
    assert.deepEqual(c.components, ["clippy"]);
    assert.deepEqual(c.targets, ["wasm32-unknown-unknown"]);
    process.env[keys[1]] = "nightly-2025-03-15-x86_64-pc-windows-gnu";
    assert.equal(config().host, "x86_64-pc-windows-gnu");
    assert.equal(config().version, "nightly-2025-03-15");
  } finally {
    keys.forEach((k, i) => {
      if (old[i] === undefined) delete process.env[k];
      else process.env[k] = old[i];
    });
    rmSync(dir, { recursive: true, force: true });
  }
});
test("validates toolchain targets and mirror addresses", () => {
  assert.throws(() => selectors(["--help"], /^[a-z0-9][a-z0-9-]*$/, "target"));
  assert.throws(() => mirrors("https://token@example.org"));
  assert.throws(() => mirrors("http://example.org"));
});
