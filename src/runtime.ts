import { spawn } from "node:child_process";
import {
  accessSync,
  appendFileSync,
  constants,
  existsSync,
  mkdirSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve, delimiter } from "node:path";

export const windows = process.platform === "win32";
export const exe = windows ? ".exe" : "";
export const cargoHome = process.env.CARGO_HOME || join(homedir(), ".cargo");
export const rustHome = process.env.RUSTUP_HOME || join(homedir(), ".rustup");
export const scratch = process.env.RUNNER_TEMP || tmpdir();
export const actionRoot =
  typeof __dirname === "string" ? resolve(__dirname, "..") : process.cwd();
let writableStore: string | undefined;
export function storeRoot(): string {
  if (writableStore) return writableStore;
  for (const base of [
    process.env.RUNNER_TOOL_CACHE,
    join(cargoHome, "setup-rust"),
    scratch,
  ]) {
    if (!base) continue;
    const dir = join(base, "setup-rust-v1");
    try {
      mkdirSync(dir, { recursive: true });
      accessSync(dir, constants.W_OK);
      writableStore = dir;
      return dir;
    } catch (error) {
      if (
        !["EROFS", "EACCES", "EPERM", "ENOTDIR"].includes(
          (error as NodeJS.ErrnoException).code || "",
        )
      )
        throw error;
    }
  }
  throw Error("Could not create a writable Rust download cache");
}
export const input = (name: string) =>
  (process.env["INPUT_" + name.toUpperCase()] || "").trim();
export function step(name: string) {
  console.log("\n\x1b[90;1m==> \x1b[37;1m" + name + "\x1b[0m");
}
export function ok(subject: string, detail: string) {
  console.log(
    "\x1b[32;1m✓ \x1b[34;1m" + subject + " \x1b[90;1m" + detail + "\x1b[0m",
  );
}
export function warn(message: string) {
  console.warn("! " + message);
}
export function fileCommand(
  key: string,
  value: string,
  destination = "GITHUB_ENV",
) {
  if (/[\r\n]/.test(value)) throw Error("Unexpected newline in " + key);
  const file = process.env[destination];
  if (file) appendFileSync(file, key + "=" + value + "\n");
  if (destination === "GITHUB_ENV") process.env[key] = value;
}
export function setOutputs(values: Record<string, string>) {
  const lines = Object.entries(values).map(([key, value]) => {
    if (/[\r\n]/.test(value)) throw Error("Unexpected newline in " + key);
    return key + "=" + value + "\n";
  });
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(process.env.GITHUB_OUTPUT, lines.join(""));
}
export const linuxContainer =
  process.platform === "linux" && existsSync("/.dockerenv");
let wroteContainerPath = false;
export function addPath(dir: string) {
  if (/[\r\n]/.test(dir)) throw Error("Invalid tool directory");
  // The runner can miss the base PATH of a container image without ENV PATH.
  if (linuxContainer && !wroteContainerPath && process.env.GITHUB_PATH) {
    const paths = (process.env.PATH || "")
      .split(":")
      .filter((path) => path.startsWith("/") && !/[\r\n]/.test(path));
    if (paths.length)
      appendFileSync(
        process.env.GITHUB_PATH,
        paths.reverse().join("\n") + "\n",
      );
    wroteContainerPath = true;
  }
  process.env.PATH = dir + delimiter + (process.env.PATH || "");
  if (process.env.GITHUB_PATH)
    appendFileSync(process.env.GITHUB_PATH, dir + "\n");
}
export function run(
  program: string,
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
  live = false,
  timeout = 0,
): Promise<string> {
  return new Promise((res, rej) => {
    const p = spawn(program, args, {
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      timeout,
    });
    let stdout = "",
      stderr = "";
    p.stdout.on("data", (b) => {
      stdout = (stdout + b).slice(-4_000_000);
      if (live) process.stdout.write(b);
    });
    p.stderr.on("data", (b) => {
      stderr = (stderr + b).slice(-16000);
      if (live) process.stderr.write(b);
    });
    p.on("error", rej);
    p.on("close", (c) =>
      c === 0
        ? res(stdout.trim())
        : rej(
            Error(program + " exited " + c + ": " + (stderr || stdout).trim()),
          ),
    );
  });
}
export function nativeHost(): string {
  const runnerArch = process.env.RUNNER_ARCH?.toLowerCase() || process.arch;
  const arch = { x64: "x86_64", arm64: "aarch64" }[
    runnerArch as "x64" | "arm64"
  ];
  const suffix = {
    win32: "pc-windows-msvc",
    darwin: "apple-darwin",
    linux: "unknown-linux-gnu",
  }[process.platform as "win32" | "darwin" | "linux"];
  if (!arch || !suffix)
    throw Error("Unsupported runner " + process.platform + "/" + process.arch);
  if (
    process.platform === "linux" &&
    existsSync("/lib/ld-musl-" + arch + ".so.1") &&
    (existsSync("/etc/alpine-release") ||
      !existsSync(
        arch === "aarch64"
          ? "/lib/ld-linux-aarch64.so.1"
          : "/lib64/ld-linux-x86-64.so.2",
      ))
  )
    return arch + "-unknown-linux-musl";
  return arch + "-" + suffix;
}
export function rustupPath() {
  const native = join(cargoHome, "bin", "rustup" + exe);
  return existsSync(native) ? native : "rustup" + exe;
}
export function ensureDir(path: string) {
  mkdirSync(path, { recursive: true });
  return path;
}
export function standardLinuxLinker(host: string) {
  if (process.platform !== "linux") return false;
  const path = (process.env.PATH || "").split(":");
  const managed = process.env.SETUP_RUST_LINKER_BIN;
  if (
    managed &&
    process.env.SETUP_RUST_LINKER_HOST === host &&
    path.includes(managed) &&
    existsSync(join(managed, "cc"))
  )
    return true;
  const lib = join("/usr/lib", host.split("-")[0] + "-linux-gnu");
  return (
    host.endsWith("-linux-gnu") &&
    path.includes("/usr/bin") &&
    existsSync("/usr/bin/cc") &&
    existsSync("/usr/bin/ld") &&
    existsSync(join(lib, "Scrt1.o")) &&
    existsSync(join(lib, "libc.so"))
  );
}
