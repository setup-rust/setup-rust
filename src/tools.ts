import { createWriteStream, existsSync } from "node:fs";
import { chmod, mkdtemp, rename, rm } from "node:fs/promises";
import { join, basename } from "node:path";
import { spawn } from "node:child_process";
import { pipeline } from "node:stream/promises";
import catalog from "./catalog.json" with { type: "json" };
import { digest, download, HttpError, small } from "./network.ts";
import {
  addPath,
  ensureDir,
  exe,
  input,
  nativeHost,
  ok,
  run,
  rustHome,
  storeRoot,
  windows,
} from "./runtime.ts";

type Asset = { name: string; sha256: string };
type Tool = {
  repo: string;
  tag: string;
  version: string;
  assets: Record<string, Asset>;
};
const names: Record<string, string[]> = {
  "wasm-bindgen-cli": [
    "wasm-bindgen",
    "wasm-bindgen-test-runner",
    "wasm2es6js",
  ],
};
async function extract(
  archive: string,
  member: string,
  target: string,
  zip: boolean,
) {
  const cmd = zip ? "unzip" : "tar";
  const args = zip ? ["-p", archive, member] : ["-xOf", archive, "--", member];
  const p = spawn(cmd, args, {
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let error = "";
  p.stderr.on("data", (x) => (error = (error + x).slice(-4000)));
  const result = new Promise<void>((yes, no) => {
    p.on("error", no);
    p.on("close", (c) =>
      c === 0 ? yes() : no(Error("Extraction failed " + error)),
    );
  });
  await Promise.all([
    pipeline(p.stdout, createWriteStream(target, { flags: "wx", mode: 0o755 })),
    result,
  ]);
  await chmod(target, 0o755);
}
async function assetFor(
  tool: Tool,
  version: string,
  host: string,
): Promise<{ asset?: Asset; tag: string }> {
  if (version === tool.version)
    return { asset: tool.assets[host], tag: tool.tag };
  const tag = tool.tag.replace(tool.version, version);
  const headers: Record<string, string> = {
    accept: "application/vnd.github+json",
    "user-agent": "setup-rust",
  };
  if (input("github-token"))
    headers.authorization = "Bearer " + input("github-token");
  let release: { assets: { name: string; digest?: string }[] };
  try {
    const url =
      "https://api.github.com/repos/" +
      tool.repo +
      "/releases/tags/" +
      encodeURIComponent(tag);
    release = JSON.parse((await small(url, headers)).toString());
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) return { tag };
    throw e;
  }
  const candidates = [host];
  if (host.endsWith("-gnu")) candidates.push(host.replace(/-gnu$/, "-musl"));
  if (host.endsWith("darwin")) candidates.push("universal-apple-darwin");
  for (const triple of candidates) {
    const found = release.assets.find(
      (a) =>
        a.name.includes(triple) &&
        /\.(?:zip|tgz|tar\.gz)$/.test(a.name) &&
        !a.name.includes(".full.") &&
        !a.name.startsWith("sccache-dist-") &&
        /^sha256:[a-f0-9]{64}$/.test(a.digest || ""),
    );
    if (found)
      return {
        tag,
        asset: { name: found.name, sha256: found.digest!.slice(7) },
      };
  }
  return { tag };
}
export async function installTools(specs: string[]) {
  const host = nativeHost();
  for (const spec of specs) {
    const [name, requested] = spec.split("@");
    const tool = (catalog as Record<string, Tool>)[name];
    if (!tool)
      throw Error(
        "Unknown tool " +
          name +
          ". Supported tools: " +
          Object.keys(catalog).join(", "),
      );
    const version = requested || tool.version;
    const { tag, asset } = await assetFor(tool, version, host);
    const base = ensureDir(join(storeRoot, "tools", host, name, version));
    if (!asset) {
      if (input("tool-source") !== "allow")
        throw Error(
          "No verified binary for " +
            spec +
            " on " +
            host +
            "; set tool-source to allow for a crates.io build.",
        );
      await run(
        "cargo" + exe,
        [
          ...(existsSync(
            join(
              rustHome,
              "toolchains",
              "stable-" + host,
              "bin",
              "cargo" + exe,
            ),
          )
            ? ["+stable-" + host]
            : []),
          "install",
          "--locked",
          "--version",
          "=" + version,
          "--root",
          base,
          name,
        ],
        process.env,
        true,
      );
      addPath(join(base, "bin"));
      ok(name, version + " · built from crates.io");
      continue;
    }
    const binDir = join(base, asset.sha256, "bin"),
      executables = names[name] || [name];
    if (existsSync(join(binDir, executables[0] + exe))) {
      addPath(binDir);
      ok(name, version + " · cached");
      continue;
    }
    const archive = join(base, asset.name);
    if (!existsSync(archive) || (await digest(archive)) !== asset.sha256)
      await download(
        "https://github.com/" +
          tool.repo +
          "/releases/download/" +
          tag +
          "/" +
          asset.name,
        archive,
        asset.sha256,
      );
    const zip = !windows && asset.name.endsWith(".zip");
    const entries = (
      await run(
        zip ? "unzip" : "tar",
        zip ? ["-Z", "-1", archive] : ["-tf", archive],
      )
    ).split(/\r?\n/);
    const parent = ensureDir(join(base, asset.sha256)),
      stage = await mkdtemp(join(parent, "bin-"));
    try {
      for (const binary of executables) {
        const member = entries.find(
          (x) =>
            basename(x) === binary + exe &&
            !x.startsWith("-") &&
            !/[\r\n\0]/.test(x),
        );
        if (!member) {
          if (binary === executables[0])
            throw Error("Missing " + binary + " in " + asset.name);
          continue;
        }
        await extract(archive, member, join(stage, binary + exe), zip);
      }
      try {
        await rename(stage, binDir);
      } catch (e) {
        if (!existsSync(join(binDir, executables[0] + exe))) throw e;
      }
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
    addPath(binDir);
    ok(name, version + " · upstream release");
  }
}
