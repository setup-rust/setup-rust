import { parse } from "smol-toml";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { snapshot } from "./snapshot.ts";
import { config, type Config } from "./config.ts";
import {
  addPath,
  cargoHome,
  exe,
  fileCommand,
  setOutputs,
  nativeHost,
  linuxContainer,
  standardLinuxLinker,
  ok,
  run,
  rustHome,
  rustupPath,
  step,
  warn,
} from "./runtime.ts";
type Version = { release: string; host: string; commit: string };
async function versionOf(path: string): Promise<Version> {
  const lib = join(dirname(dirname(path)), "lib");
  const variable =
    process.platform === "darwin"
      ? "DYLD_FALLBACK_LIBRARY_PATH"
      : "LD_LIBRARY_PATH";
  const text = await run(path, ["-vV"], {
    ...process.env,
    [variable]: [lib, process.env[variable]].filter(Boolean).join(":"),
  });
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
  if (c.profile !== "minimal") {
    const path = join(dir, "lib", "rustlib", "multirust-channel-manifest.toml");
    if (!existsSync(path))
      throw Error("This Rust release does not provide rustup profiles");
    const manifest = parse(await readFile(path, "utf8")) as unknown as {
      profiles?: Record<string, string[]>;
      pkg: Record<string, { target: Record<string, { available: boolean }> }>;
    };
    const profile = manifest.profiles?.[c.profile];
    if (!profile)
      throw Error("Profile unavailable for this Rust release: " + c.profile);
    for (const name of profile) {
      const targets = manifest.pkg[name]?.target;
      if (
        (targets?.[c.host]?.available || targets?.["*"]?.available) &&
        !has(name) &&
        !c.components.includes(name)
      )
        c.components.push(name);
    }
  }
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
  const active = name;
  const dir = join(rustHome, "toolchains", name),
    binary = compiler(dir);
  const moving =
    ["latest", "beta", "nightly"].includes(c.version) ||
    /^1\.\d+$/.test(selector);
  let candidate: Version | undefined;
  let source = "preinstalled",
    version: Version | undefined;
  step("Setup Rust");
  if (existsSync(binary)) {
    const installed = await versionOf(binary);
    if (moving) candidate = installed;
    else version = installed;
  } else if (
    !existsSync(binary) &&
    /^1\.\d+\.\d+$/.test(selector) &&
    process.env.RUNNER_ENVIRONMENT === "github-hosted"
  ) {
    const stable = join(rustHome, "toolchains", "stable-" + c.host);
    const metadata = join(
      stable,
      "lib",
      "rustlib",
      "multirust-channel-manifest.toml",
    );
    const manifest = existsSync(metadata)
      ? await readFile(metadata, "utf8").catch(() => "")
      : "";
    const recorded = /^\[pkg\.rustc\]\r?\nversion = "(1\.\d+\.\d+) /m.exec(
      manifest,
    )?.[1];
    if ((!recorded || recorded === selector) && existsSync(compiler(stable))) {
      const current = await versionOf(compiler(stable));
      if (
        current.release === selector &&
        current.host === c.host &&
        existsSync(
          join(stable, "lib", "rustlib", "multirust-channel-manifest.toml"),
        )
      ) {
        try {
          await snapshot(stable, dir, c.host);
          version = await versionOf(binary);
          if (version.commit !== current.commit)
            throw Error("Runner compiler changed during setup");
          source = "runner copy";
        } catch (error) {
          version = undefined;
          warn("Could not reuse the runner compiler: " + error);
        }
      }
    }
  }
  if (!version || (await missing(c, dir))) {
    const { bootstrap, withDistribution, IntegrityError } =
      require("./distribution.cjs") as typeof import("./distribution.ts");
    let rustup = rustupPath();
    if (!isAbsolute(rustup)) {
      try {
        await run(rustup, ["--version"]);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
        await bootstrap();
        rustup = rustupPath();
      }
    }
    const options = toolchainOptions(c);
    // Adding components to an installed stable must use that compiler's release.
    const additionsOnly = !!version;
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
            [
              "toolchain",
              "install",
              name,
              "--no-self-update",
              ...(selector === "nightly" &&
              (c.components.length || c.targets.length)
                ? ["--allow-downgrade"]
                : []),
              ...(c.host === nativeHost() ? [] : ["--force-non-host"]),
              ...options,
            ],
            env,
            true,
          );
      },
      async (binary, release, commit) => {
        const installed = await versionOf(binary);
        if (
          installed.host !== c.host ||
          installed.release !== release ||
          (commit && !installed.commit.startsWith(commit))
        )
          throw new IntegrityError(
            "Staged compiler does not match its signed release",
          );
      },
      candidate
        ? async (release, commit) => {
            if (
              c.version === "latest" &&
              release.localeCompare(candidate.release, "en", {
                numeric: true,
              }) < 0
            )
              throw Error(
                "Available stable manifest is older than the installed compiler " +
                  candidate.release,
              );
            return (
              candidate.host === c.host &&
              candidate.release === release &&
              candidate.commit.startsWith(commit) &&
              !(await missing(c, dir))
            );
          }
        : undefined,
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
  setOutputs({
    "rust-version": version.release,
    host: version.host,
    commit: version.commit,
    toolchain: active,
    source,
  });
  if (
    (process.env.RUNNER_ENVIRONMENT === "self-hosted" || linuxContainer) &&
    !standardLinuxLinker(c.host)
  ) {
    const portable =
      require("./portable.cjs") as typeof import("./portable.ts");
    await portable.ensureLinker(binary, c.host, version.commit);
  }
  for (const v of c.components) ok("Component", v);
  for (const v of c.targets) ok("Target", v);
  if (c.tools.length) {
    step("Setup tools");
    const { installTools } = await import("./tools.ts");
    await installTools(c.tools);
  }
}
main().catch((e) => {
  console.error("✗ " + e.message);
  process.exitCode = 1;
});
