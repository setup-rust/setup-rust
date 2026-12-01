import { constants, existsSync, accessSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import {
  readFile,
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
    const path = join(dir, name);
    if (!existsSync(path)) return false;
    if (windows) return true;
    try {
      accessSync(path, constants.X_OK);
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
  await download(url, file, sha, 600000);
  const archive = require("./archive.cjs") as typeof import("./archive.ts");
  if (windows && file.endsWith(".zip")) {
    const tar = join(
      process.env.SystemRoot || "C:\\Windows",
      "System32",
      "tar.exe",
    );
    if (existsSync(tar))
      await run(
        tar,
        ["-xf", file, "-C", stage, "--strip-components=1"],
        process.env,
        false,
        180000,
      );
    else await archive.unpackZip(file, stage);
  } else await archive.unpack(file, stage, strip);
  await rm(file);
}
async function linkProgram(compiler: string, required = false) {
  const dir = await mkdtemp(join(scratch || tmpdir(), "rust-link-"));
  try {
    const file = join(dir, "probe.rs");
    await writeFile(file, "fn main() {}");
    await run(
      compiler,
      [file, "-o", join(dir, "probe.exe")],
      process.env,
      false,
      required ? 60000 : 10000,
    );
    return true;
  } catch (error) {
    if (required) throw error;
    return false;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
async function alpineLinker(host: string) {
  const version = (await readFile("/etc/alpine-release", "utf8")).trim();
  if (!/^\d+\.\d+(?:\.\d+)?$/.test(version))
    throw Error("Invalid Alpine release");
  const dir = join(root, "alpine-" + version + "-" + host.split("-")[0]);
  await install(dir, async (stage) => {
    const apk = "/sbin/apk";
    const modern = (await run(apk, ["--version"])).includes("apk-tools 3.");
    await run(
      apk,
      [
        ...(modern && process.getuid?.() !== 0 ? ["--usermode"] : []),
        "--root",
        stage,
        "--initdb",
        "--keys-dir",
        "/etc/apk/keys",
        "--repositories-file",
        "/etc/apk/repositories",
        "--no-cache",
        "--no-scripts",
        "add",
        "gcc",
        "g++",
        "musl-dev",
        "binutils",
      ],
      process.env,
      true,
    );
    const bin = join(stage, "wrappers");
    await mkdir(bin);
    for (const name of ["cc", "gcc", "c++", "g++", "ar", "ranlib", "ld"]) {
      const driver = ["cc", "gcc", "c++", "g++"].includes(name);
      const flags = driver ? ' --sysroot="$root" -B"$root/usr/bin/"' : "";
      await writeFile(
        join(bin, name),
        '#!/bin/sh\nroot="${0%/*}/.."\nexport LD_LIBRARY_PATH="$root/usr/lib:$root/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"\nexec "$root/usr/bin/' +
          name +
          '"' +
          flags +
          ' "$@"\n',
        { mode: 0o755 },
      );
    }
  });
  addPath(join(dir, "wrappers"));
  ok("Linker", "Alpine GCC · " + host);
}

async function darwinSysroot(compiler: string, host: string) {
  const active = dirname(dirname(compiler));
  if (existsSync(join(active, "lib", "rustlib", host, "bin", "rust-lld")))
    return active;
  const asset = (
    assets.rustc as Record<string, { url: string; sha256: string }>
  )[host];
  const dir = join(root, "lld-1.85.1-" + host);
  await install(dir, (stage) => unpack(asset.url, asset.sha256, stage, 1));
  return join(dir, "rustc");
}
async function unixLinker(compiler: string, host: string) {
  const arch = host.split("-")[0];
  const linux = process.platform === "linux";
  const key = arch + (linux ? "-linux" : "-macos");
  const asset = (assets.zig as Record<string, { url: string; sha256: string }>)[
    key
  ];
  if (!asset) throw Error("No portable linker for " + host);
  const darwin = process.platform === "darwin";
  if (darwin)
    fileCommand(
      "SETUP_RUST_DARWIN_SYSROOT",
      await darwinSysroot(compiler, host),
    );
  const dir = join(root, (darwin ? "zig-clang-0.15.2-" : "zig-0.15.2-") + host);
  const bin = join(dir, "bin");
  await install(dir, async (stage) => {
    await unpack(asset.url, asset.sha256, stage, 1);
    const tools = join(stage, "bin");
    await mkdir(tools);
    const target =
      arch +
      (linux
        ? host.endsWith("-musl")
          ? "-linux-musl"
          : "-linux-gnu.2.17"
        : "-macos");
    // The Rust GNU targets link against the system unwind runtime.
    const armGnu = host === "aarch64-unknown-linux-gnu";
    if (armGnu) {
      // Use the Clang driver and LLD so rustc's Cortex-A53 linker options reach LLD.
      await Promise.all(
        assets.armSysroot.map(async (asset) => {
          await download(
            asset.url,
            join(stage, basename(asset.url)),
            asset.sha256,
          );
        }),
      );
      const archive = require("./archive.cjs") as typeof import("./archive.ts");
      for (const asset of assets.armSysroot) {
        const file = join(stage, basename(asset.url));
        await archive.unpack(file, stage);
        await rm(file);
      }
      await writeFile(
        join(tools, "ld.lld"),
        '#!/bin/sh\nexec "${0%/*}/../zig" ld.lld "$@"\n',
        { mode: 0o755 },
      );
    } else if (darwin) {
      for (const name of ["c", "m", "pthread", "dl"])
        await symlink(
          "../lib/libc/darwin/libSystem.tbd",
          join(tools, "lib" + name + ".tbd"),
        );
      await writeFile(
        join(tools, "ld64.lld"),
        '#!/bin/sh\nexport DYLD_FALLBACK_LIBRARY_PATH="$SETUP_RUST_DARWIN_SYSROOT/lib${DYLD_FALLBACK_LIBRARY_PATH:+:$DYLD_FALLBACK_LIBRARY_PATH}"\nexec "$SETUP_RUST_DARWIN_SYSROOT/lib/rustlib/' +
          host +
          '/bin/rust-lld" -flavor darwin "$@"\n',
        { mode: 0o755 },
      );
    } else if (linux) {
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
      if (darwin && cmd === "cc") {
        const triple =
          arch === "x86_64"
            ? "x86_64-apple-macosx10.12"
            : "arm64-apple-macosx11.0";
        await writeFile(
          join(tools, name),
          '#!/bin/sh\nexec "${0%/*}/../zig" clang --target=' +
            triple +
            ' -mlinker-version=1000 --ld-path="${0%/*}/ld64.lld" -resource-dir "${0%/*}/../lib" -L"${0%/*}" -L"${0%/*}/../lib/libc/darwin" "$@"\n',
          { mode: 0o755 },
        );
        continue;
      }
      if (armGnu && cmd === "cc") {
        await writeFile(
          join(tools, name),
          '#!/bin/sh\nexec "${0%/*}/../zig" clang --target=aarch64-unknown-linux-gnu --sysroot="${0%/*}/../aarch64-conda-linux-gnu/sysroot" --ld-path="${0%/*}/ld.lld" -resource-dir "${0%/*}/../lib" -B"${0%/*}" -L"${0%/*}" "$@"\n',
          { mode: 0o755 },
        );
        continue;
      }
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
    if (host === "x86_64-pc-windows-gnu") {
      const dir = join(root, "llvm-mingw-20261117-x64");
      await install(dir, async (stage) => {
        await unpack(assets.mingw.url, assets.mingw.sha256, stage, 1);
        // Rust's GNU target requests the GCC unwind and builtins libraries by name.
        const runtime = join(stage, "rust-mingw");
        await mkdir(runtime);
        await unpack(
          assets.mingwRuntime.url,
          assets.mingwRuntime.sha256,
          runtime,
          1,
        );
        const libs = join(
          runtime,
          "rust-mingw",
          "lib",
          "rustlib",
          host,
          "lib",
          "self-contained",
        );
        for (const name of ["libgcc.a", "libgcc_eh.a"])
          await copyFile(
            join(libs, name),
            join(stage, "x86_64-w64-mingw32", "lib", name),
          );
        await rm(runtime, { recursive: true, force: true });
      });
      addPath(join(dir, "bin"));
      ok("Linker", "LLVM-MinGW · " + host);
      return;
    }
    if (!host.endsWith("-msvc"))
      throw Error("No portable Windows linker for " + host);
    await msvcLinker(compiler, host);
  } else if (
    host.endsWith("-linux-musl") &&
    existsSync("/sbin/apk") &&
    existsSync("/etc/alpine-release")
  )
    await alpineLinker(host);
  else await unixLinker(compiler, host);
}

function children(dir: string) {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => join(dir, e.name));
  } catch {
    return [];
  }
}
function hasMsvc(host: string) {
  const arch = host.startsWith("aarch64-") ? "arm64" : "x64";
  const roots = [
    ...new Set(
      [process.env.ProgramFiles, process.env["ProgramFiles(x86)"]].filter(
        (p): p is string => !!p,
      ),
    ),
  ];
  const libs = (process.env.LIB || "").split(";").filter(Boolean);
  if (
    ["libcmt.lib", "kernel32.lib", "ucrt.lib"].every((name) =>
      libs.some((p) => existsSync(join(p, name))),
    ) &&
    onPath("link.exe")
  )
    return true;
  if (
    !roots.some((p) =>
      children(join(p, "Windows Kits", "10", "Lib")).some(
        (v) =>
          existsSync(join(v, "um", arch, "kernel32.lib")) &&
          existsSync(join(v, "ucrt", arch, "ucrt.lib")),
      ),
    )
  )
    return false;
  return roots.some((p) =>
    children(join(p, "Microsoft Visual Studio")).some((year) =>
      children(year).some((edition) =>
        children(join(edition, "VC", "Tools", "MSVC")).some(
          (v) =>
            existsSync(join(v, "lib", arch, "libcmt.lib")) &&
            ["Host" + arch, "Hostx64", "Hostx86"].some((h) =>
              existsSync(join(v, "bin", h, arch, "link.exe")),
            ),
        ),
      ),
    ),
  );
}
export async function ensureLinker(
  compiler: string,
  host: string,
  commit: string,
) {
  if (windows && host.endsWith("-msvc") && hasMsvc(host)) return;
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
    (existsSync("/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk") ||
      existsSync(
        join(
          process.env.DEVELOPER_DIR || "/var/db/xcode_select_link",
          "Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk",
        ),
      ))
  )
    return;
  const key = createHash("sha256")
    .update(JSON.stringify([host, commit, assets]))
    .digest("hex");
  const receipt = join(root, "verified", key);
  const verified = existsSync(receipt);
  const reselectDarwin =
    process.platform === "darwin" && !!process.env.SETUP_RUST_DARWIN_SYSROOT;
  if (!verified && !reselectDarwin && (await linkProgram(compiler))) return;
  await installPortableLinker(compiler, host);
  if (!verified) {
    await linkProgram(compiler, true);
    await mkdir(dirname(receipt), { recursive: true });
    await writeFile(receipt, "");
  }
  if (process.platform === "linux") {
    fileCommand("SETUP_RUST_LINKER_HOST", host);
    fileCommand(
      "SETUP_RUST_LINKER_BIN",
      (process.env.PATH || "").split(delimiter)[0],
    );
  }
}
