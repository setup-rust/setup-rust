import { createHash, randomUUID } from "node:crypto";
import { createWriteStream, openAsBlob } from "node:fs";
import { mkdir, readdir, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileCommand, input, storeRoot, warn } from "./runtime.ts";

export function cacheInfo(id: string) {
  const suffix = createHash("sha256").update(id).digest("hex");
  return {
    key: "setup-rust-v2-" + suffix,
    path: join(storeRoot(), "dist", suffix),
  };
}
function enabled() {
  return (
    input("cache") !== "false" &&
    process.env.ACTIONS_CACHE_MODE !== "none" &&
    !!process.env.ACTIONS_RESULTS_URL &&
    !!process.env.ACTIONS_RUNTIME_TOKEN
  );
}
const version = createHash("sha256")
  .update("setup-rust/raw-file/v1")
  .digest("hex");
type Entry = {
  ok?: boolean;
  matched_key?: string;
  signed_download_url?: string;
  signed_upload_url?: string;
};
async function call(
  method: string,
  key: string,
  size?: number,
): Promise<Entry> {
  const url = new URL(
    "/twirp/github.actions.results.api.v1.CacheService/" + method,
    process.env.ACTIONS_RESULTS_URL,
  );
  if (url.protocol !== "https:") throw Error("Cache service requires HTTPS");
  const response = await fetch(url, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(5000),
    headers: {
      "content-type": "application/json",
      authorization: "Bearer " + process.env.ACTIONS_RUNTIME_TOKEN,
    },
    body: JSON.stringify({
      key,
      version,
      ...(size === undefined ? {} : { size_bytes: String(size) }),
    }),
  });
  if (!response.ok)
    throw Error("Cache service returned HTTP " + response.status);
  return response.json() as Promise<Entry>;
}
function blobUrl(value?: string) {
  if (!value || new URL(value).protocol !== "https:")
    throw Error("Invalid cache blob URL");
  return value;
}

/** Restore one opaque file to a locally chosen path. The caller verifies its signature or digest. */
export async function restore(
  key: string,
  path: string,
  limit: number,
): Promise<boolean> {
  if (!enabled()) return false;
  const name = key + "-" + basename(path);
  const temp = path + "." + randomUUID() + ".part";
  try {
    const entry = await call("GetCacheEntryDownloadURL", name);
    if (!entry.ok || entry.matched_key !== name) return false;
    const response = await fetch(blobUrl(entry.signed_download_url), {
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok || !response.body) return false;
    let bytes = 0;
    await mkdir(dirname(path), { recursive: true });
    await pipeline(
      Readable.fromWeb(response.body as any),
      new Transform({
        transform(block, _, done) {
          bytes += block.length;
          done(
            bytes > limit ? Error("Cache file exceeds size limit") : null,
            block,
          );
        },
      }),
      createWriteStream(temp, { flags: "wx", mode: 0o600 }),
    );
    await rename(temp, path);
    return true;
  } catch {
    return false;
  } finally {
    await rm(temp, { force: true });
  }
}

export function saveLater(key: string, path: string) {
  if (
    !enabled() ||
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

export async function saveFiles(key: string, directory: string) {
  const files = (await readdir(directory, { withFileTypes: true })).filter(
    (item) =>
      item.isFile() &&
      /^(?:manifest(?:\.asc)?|[\w.-]+\.tar\.(?:xz|gz|zst)(?:\.asc)?)$/.test(
        item.name,
      ),
  );
  const todo = files.values();
  async function save() {
    for (const file of todo) {
      try {
        const name = key + "-" + file.name;
        const entry = await call("CreateCacheEntry", name);
        if (!entry.ok) continue;
        const blob = await openAsBlob(join(directory, file.name));
        const uploaded = await fetch(blobUrl(entry.signed_upload_url), {
          method: "PUT",
          redirect: "error",
          headers: {
            "x-ms-blob-type": "BlockBlob",
            "x-ms-version": "2021-12-02",
          },
          body: blob,
          signal: AbortSignal.timeout(60000),
        });
        if (!uploaded.ok)
          throw Error("Cache upload returned HTTP " + uploaded.status);
        const result = await call("FinalizeCacheEntryUpload", name, blob.size);
        if (!result.ok)
          throw Error("Cache service did not finalize the upload");
      } catch (e) {
        warn("Could not cache " + file.name + ": " + (e as Error).message);
      }
    }
  }
  await Promise.all(Array.from({ length: 4 }, save));
}
