import { constants, existsSync, accessSync } from "node:fs";
import {
  copyFile,
  mkdir,
  mkdtemp,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { basename, delimiter, dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { download } from "./network.ts";
import {
  addPath,
  cargoHome,
  fileCommand,
  ok,
  run,
  scratch,
  windows,
} from "./runtime.ts";
import assets from "./linkers.json" with { type: "json" };

const root = join(cargoHome, "setup-rust", "linkers");
function onPath(name: string) {
  return (process.env.PATH || "").split(delimiter).some((dir) => {
    if (!dir) return false;
    try {
      accessSync(join(dir, name), constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}
async function install(
  directory: string,
  setup: (stage: string) => Promise<void>,
) {
  if (existsSync(directory)) return;
  await mkdir(dirname(directory), { recursive: true });
  const stage = await mkdtemp(directory + "-");
  try {
    await setup(stage);
    try {
      await rename(stage, directory);
    } catch (e) {
      if (!existsSync(directory)) throw e;
    }
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
async function unpack(url: string, sha: string, stage: string, strip = 0) {
  const file = join(stage, basename(url));
  await download(url, file, sha);
  const archive = require("./archive.cjs") as typeof import("./archive.ts");
  await archive.unpack(file, stage, strip);
  await rm(file);
}
async function linkProgram(compiler: string, required = false) {
  const dir = await mkdtemp(join(scratch || tmpdir(), "rust-link-"));
  try {
    const file = join(dir, "probe.rs");
    await writeFile(file, "fn main() {}");
    await run(compiler, [file, "-o", join(dir, "probe.exe")]);
    return true;
  } catch (error) {
    if (required) throw error;
    return false;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
async function armGnuLinker() {
  const dir = join(root, "arm-gnu-14.3.rel1");
  await install(dir, async (stage) => {
    await unpack(assets.armGnu.url, assets.armGnu.sha256, stage, 1);
    for (const asset of assets.armSysroot)
      await unpack(asset.url, asset.sha256, stage);
    const bin = join(stage, "bin");
    for (const [name, command] of Object.entries({
      cc: "gcc",
      gcc: "gcc",
      "c++": "g++",
      "g++": "g++",
      ar: "ar",
      ranlib: "ranlib",
      ld: "ld",
    })) {
      const executable = "aarch64-none-linux-gnu-" + command;
      if (command === "gcc" || command === "g++") {
        await writeFile(
          join(bin, name),
          '#!/bin/sh\nexec "${0%/*}/' +
            executable +
            '" --sysroot="${0%/*}/../aarch64-conda-linux-gnu/sysroot" -L"${0%/*}" "$@"\n',
          { mode: 0o755 },
        );
      } else await symlink(executable, join(bin, name));
    }
  });
  addPath(join(dir, "bin"));
  ok("Linker", "Arm GNU Toolchain 14.3 · aarch64-unknown-linux-gnu");
}

async function unixLinker(host: string) {
  if (host === "aarch64-unknown-linux-gnu") return armGnuLinker();
  const arch = host.split("-")[0];
  const linux = process.platform === "linux";
  const key = arch + (linux ? "-linux" : "-macos");
  const asset = (assets.zig as Record<string, { url: string; sha256: string }>)[
    key
  ];
  if (!asset) throw Error("No portable linker for " + host);
  const dir = join(root, "zig-0.15.2-" + key);
  const bin = join(dir, "bin");
  await install(dir, async (stage) => {
    await unpack(asset.url, asset.sha256, stage, 1);
    const tools = join(stage, "bin");
    await mkdir(tools);
    const target = arch + (linux ? "-linux-gnu.2.17" : "-macos");
    // The Rust GNU targets link against the system unwind runtime.
    if (linux) {
      const multiarch = arch + "-linux-gnu";
      const locations = [
        "/lib/" + multiarch,
        "/usr/lib/" + multiarch,
        "/lib64",
        "/usr/lib64",
        "/usr/lib",
        "/lib",
      ];
      const lib = locations
        .map((p) => join(p, "libgcc_s.so.1"))
        .find(existsSync);
      if (lib) await symlink(lib, join(tools, "libgcc_s.so"));
    }
    for (const [name, cmd] of Object.entries({
      cc: "cc",
      gcc: "cc",
      "c++": "c++",
      "g++": "c++",
      ar: "ar",
      ranlib: "ranlib",
    })) {
      const flags =
        cmd === "ar" || cmd === "ranlib"
          ? ""
          : " -target " + target + ' -L"${0%/*}"';
      await writeFile(
        join(tools, name),
        '#!/bin/sh\nexec "${0%/*}/../zig" ' + cmd + flags + ' "$@"\n',
        { mode: 0o755 },
      );
    }
  });
  addPath(bin);
  ok("Linker", "Zig 0.15.2 · " + host);
}
async function msvcLinker(compiler: string, host: string) {
  const arch = host.split("-")[0];
  const dir = join(root, "msvc-0.10.0-" + arch);
  const bin = join(dir, "bin");
  await install(dir, async (stage) => {
    const data = join(stage, "download");
    await mkdir(data);
    await unpack(assets.xwin.url, assets.xwin.sha256, data, 1);
    const payload = join(stage, "sdk-root");
    await run(join(data, "xwin.exe"), [
      "--accept-license",
      "--arch",
      arch,
      "--cache-dir",
      join(data, "cache"),
      "splat",
      "--disable-symlinks",
      "--output",
      payload,
    ]);
    const tools = join(stage, "bin");
    await mkdir(tools);
    const sysroot = dirname(dirname(compiler));
    let linker = join(sysroot, "lib", "rustlib", host, "bin", "rust-lld.exe");
    if (!existsSync(linker)) {
      const asset = (
        assets.rustc as Record<string, { url: string; sha256: string }>
      )[host];
      await unpack(asset.url, asset.sha256, data, 1);
      linker = join(
        data,
        "rustc",
        "lib",
        "rustlib",
        host,
        "bin",
        "rust-lld.exe",
      );
    }
    await copyFile(linker, join(tools, "link.exe"));
    await rm(data, { recursive: true, force: true });
  });
  const sdk = join(dir, "sdk-root");
  const lib = [
    join(sdk, "crt", "lib", arch),
    join(sdk, "sdk", "lib", "um", arch),
    join(sdk, "sdk", "lib", "ucrt", arch),
  ];
  fileCommand("LIB", [...lib, process.env.LIB].filter(Boolean).join(";"));
  const include = [
    join(sdk, "crt", "include"),
    ...["ucrt", "shared", "um", "winrt"].map((p) =>
      join(sdk, "sdk", "include", p),
    ),
  ];
  fileCommand(
    "INCLUDE",
    [...include, process.env.INCLUDE].filter(Boolean).join(";"),
  );
  addPath(bin);
  ok("Linker", "MSVC runtime and Windows SDK · " + host);
}
export async function installPortableLinker(compiler: string, host: string) {
  if (windows) {
    if (!host.endsWith("-msvc"))
      throw Error("No portable Windows linker for " + host);
    await msvcLinker(compiler, host);
  } else await unixLinker(host);
}

export async function ensureLinker(compiler: string, host: string) {
  if (process.platform === "linux" && onPath("cc")) {
    const arch = host.split("-")[0];
    const roots = ["/usr/lib/" + arch + "-linux-gnu", "/usr/lib64", "/usr/lib"];
    if (
      onPath("ld") &&
      roots.some(
        (dir) =>
          existsSync(join(dir, "Scrt1.o")) && existsSync(join(dir, "libc.so")),
      )
    )
      return;
  }
  if (
    process.platform === "darwin" &&
    onPath("cc") &&
    existsSync("/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk")
  )
    return;
  if (await linkProgram(compiler)) return;
  await installPortableLinker(compiler, host);
  await linkProgram(compiler, true);
}
