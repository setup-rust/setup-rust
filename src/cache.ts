import { createHash } from "node:crypto";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { actionRoot, fileCommand, input, storeRoot, warn } from "./runtime.ts";
export function cacheInfo(id: string) {
  const suffix = createHash("sha256").update(id).digest("hex");
  return {
    key:
      "setup-rust-dist-v1-" +
      process.platform +
      "-" +
      process.arch +
      "-" +
      suffix,
    path: join(storeRoot, "dist", suffix),
  };
}
export function enabled() {
  return (
    input("cache") !== "false" &&
    !!process.env.ACTIONS_RESULTS_URL &&
    !!process.env.ACTIONS_RUNTIME_TOKEN
  );
}
export async function restore(key: string, path: string): Promise<boolean> {
  if (!enabled()) return false;
  return new Promise((res) => {
    const child = spawn(
      process.execPath,
      [join(actionRoot, "dist", "remote.cjs"), "restore", key, path],
      { stdio: ["ignore", "ignore", "ignore"], windowsHide: true },
    );
    const timer = setTimeout(() => {
      child.kill();
    }, 12000);
    child.on("error", () => {
      clearTimeout(timer);
      res(false);
    });
    child.on("close", (c) => {
      clearTimeout(timer);
      res(c === 0);
    });
  });
}
export function saveLater(key: string, path: string) {
  if (
    !enabled() ||
    !existsSync(path) ||
    process.env.ACTIONS_CACHE_MODE === "read" ||
    ["pull_request", "pull_request_target"].includes(
      process.env.GITHUB_EVENT_NAME || "",
    )
  )
    return;
  fileCommand("cache_key", key, "GITHUB_STATE");
  fileCommand("cache_path", path, "GITHUB_STATE");
  fileCommand("SETUP_RUST_SAVE_CACHE", "true");
}
