import { existsSync } from "node:fs";
import { cp, mkdtemp, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { config, type Config } from "./config.ts";
import {
  addPath,
  cargoHome,
  ensureDir,
  exe,
  fileCommand,
  nativeHost,
  ok,
  run,
  rustHome,
  rustupPath,
  scratch,
  step,
  windows,
} from "./runtime.ts";
import { bootstrap, withDistribution } from "./distribution.ts";
import { installTools } from "./tools.ts";
type Version = { release: string; host: string; commit: string };
async function versionOf(path: string): Promise<Version> {
  const text = await run(path, ["-vV"]);
  function get(field: string) {
    const v = new RegExp("^" + field + ": (.+)$", "m").exec(text)?.[1]?.trim();
    if (!v) throw Error("rustc did not report " + field);
    return v;
  }
  return {
    release: get("release"),
    host: get("host"),
    commit: get("commit-hash"),
  };
}
const compiler = (dir: string) => join(dir, "bin", "rustc" + exe);
async function cloneExact(source: string, target: string, expected: Version) {
  const stage = await mkdtemp(join(rustHome, "setup-rust-copy-"));
  const tree = join(stage, "toolchain");
  try {
    if (process.platform === "linux")
      await run("cp", ["-a", "--reflink=auto", source, tree]);
    else if (process.platform === "darwin")
      await run("cp", ["-cRp", source, tree]);
    else await cp(source, tree, { recursive: true, verbatimSymlinks: true });
    const copy = await versionOf(compiler(tree));
    if (
      copy.release !== expected.release ||
      copy.commit !== expected.commit ||
      copy.host !== expected.host
    )
      throw Error("Compiler changed while copying the toolchain");
    try {
      await rename(tree, target);
    } catch (e) {
      if (!existsSync(compiler(target))) throw e;
    }
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
function toolchainOptions(c: Config) {
  return [
    "--profile",
    c.profile,
    ...c.components.flatMap((s) => ["--component", s]),
    ...c.targets.flatMap((s) => ["--target", s]),
  ];
}
async function missing(c: Config, dir: string): Promise<boolean> {
  if (!c.components.length && !c.targets.length && c.profile === "minimal")
    return false;
  let lines: string[];
  try {
    lines = (await readFile(join(dir, "lib", "rustlib", "components"), "utf8"))
      .trim()
      .split(/\r?\n/);
  } catch {
    return true;
  }
  const has = (v: string) =>
    lines.some(
      (x) =>
        x === v ||
        x === v + "-" + c.host ||
        x === v + "-preview-" + c.host ||
        x === v + "-preview",
    );
  if (c.profile !== "minimal") return true;
  return (
    c.components.some((x) => !has(x)) ||
    c.targets.some((x) => !lines.includes("rust-std-" + x))
  );
}
async function main() {
  const c = config();
  if (
    c.tools.some((x) => x.split("@")[0] === "cargo-llvm-cov") &&
    !c.components.includes("llvm-tools-preview")
  )
    c.components.push("llvm-tools-preview");
  const selector = c.version === "latest" ? "stable" : c.version;
  const name = selector + "-" + c.host;
  let active = name;
  const dir = join(rustHome, "toolchains", name),
    binary = compiler(dir);
  let source = "preinstalled",
    version: Version | undefined;
  step("Setup Rust");
  if (
    existsSync(binary) &&
    !["latest", "beta", "nightly"].includes(c.version) &&
    !/^1\.\d+$/.test(selector)
  )
    version = await versionOf(binary);
  else if (
    !existsSync(binary) &&
    /^1\.\d+\.\d+$/.test(selector) &&
    process.env.RUNNER_ENVIRONMENT === "github-hosted"
  ) {
    const stable = join(rustHome, "toolchains", "stable-" + c.host);
    if (existsSync(compiler(stable))) {
      const current = await versionOf(compiler(stable));
      if (
        current.release === selector &&
        current.host === c.host &&
        existsSync(
          join(stable, "lib", "rustlib", "multirust-channel-manifest.toml"),
        )
      ) {
        await cloneExact(stable, dir, current);
        version = await versionOf(binary);
        source = "runner copy";
      }
    }
  }
  let rustup = rustupPath();
  if (!version || (await missing(c, dir))) {
    try {
      await run(rustup, ["--version"]);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      await bootstrap();
      rustup = rustupPath();
    }
    const options = toolchainOptions(c);
    // Adding components to an installed stable must use that compiler's release.
    const additionsOnly = !!version && c.profile === "minimal";
    let distSelector = selector;
    if (additionsOnly && selector === "stable") distSelector = version!.release;
    source = await withDistribution(
      distSelector,
      c.host,
      options,
      async (root) => {
        const env = {
          ...process.env,
          RUSTUP_DIST_SERVER: root,
          RUSTUP_PERMIT_COPY_RENAME: "1",
        };
        if (additionsOnly) {
          if (c.components.length)
            await run(
              rustup,
              ["component", "add", "--toolchain", name, ...c.components],
              env,
              true,
            );
          if (c.targets.length)
            await run(
              rustup,
              ["target", "add", "--toolchain", name, ...c.targets],
              env,
              true,
            );
        } else
          await run(
            rustup,
            ["toolchain", "install", name, "--no-self-update", ...options],
            env,
            true,
          );
      },
    );
    version = await versionOf(binary);
  }
  if (
    version.host !== c.host ||
    (/^1\.\d+\.\d+$/.test(selector) && version.release !== selector)
  )
    throw Error("Installed Rust does not match " + name);
  const shims = join(cargoHome, "bin");
  if (existsSync(join(shims, "cargo" + exe))) addPath(shims);
  fileCommand("RUSTUP_TOOLCHAIN", active);
  ok("Rust", version.release + " · " + version.host + " · " + source);
  for (const [key, value] of Object.entries({
    "rust-version": version.release,
    host: version.host,
    commit: version.commit,
    toolchain: active,
    source,
  }))
    fileCommand(key, value, "GITHUB_OUTPUT");
  for (const v of c.components) ok("Component", v);
  for (const v of c.targets) ok("Target", v);
  if (c.tools.length) {
    step("Setup tools");
    await installTools(c.tools);
  }
}
main().catch((e) => {
  console.error("✗ " + e.message);
  process.exitCode = 1;
});
