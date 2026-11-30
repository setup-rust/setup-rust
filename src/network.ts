import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { rename, rm, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { Transform, Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";

export const upstream = "https://static.rust-lang.org";
export function mirrors(mirror: string): string[] {
  if (!mirror) return [upstream, "https://cloudfront-static.rust-lang.org"];
  const u = new URL(mirror);
  if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash)
    throw Error("mirror must be an HTTPS distribution root");
  return [
    ...new Set([
      upstream,
      mirror.replace(/\/+$/, ""),
      "https://cloudfront-static.rust-lang.org",
    ]),
  ];
}
export function releaseAsset(selector: string, path: string): string {
  const root = "https://github.com/setup-rust/builds/releases/";
  const name = path.split("/").pop()!;
  if (selector === "rustup") {
    const [, , , version, host] = path.split("/");
    return root + "download/rustup-" + version + "/" + host + "-" + name;
  }
  const tag =
    selector === "stable"
      ? "latest/download/"
      : "download/rust-" + selector + "/";
  return root + tag + name;
}
export class HttpError extends Error {
  readonly status: number;
  readonly wait: number;
  constructor(status: number, url: URL, wait: number) {
    super("HTTP " + status + " from " + url.host + url.pathname);
    this.status = status;
    this.wait = wait;
  }
}
export async function response(
  url: string,
  signal: AbortSignal,
  headers?: Record<string, string>,
): Promise<Response> {
  const dest = new URL(url);
  const r = await fetch(dest, { signal, headers });
  if (new URL(r.url).protocol !== "https:")
    throw Error("Insecure download redirect");
  if (r.ok && r.body) return r;
  await r.body?.cancel();
  const retry = r.headers.get("retry-after");
  const reset =
    r.headers.get("x-ratelimit-remaining") === "0" &&
    r.headers.get("x-ratelimit-reset");
  const wait = retry
    ? /^\d+$/.test(retry)
      ? Number(retry) * 1000
      : Date.parse(retry) - Date.now()
    : reset
      ? Number(reset) * 1000 - Date.now()
      : 0;
  throw new HttpError(r.status, dest, Math.max(0, wait || 0));
}
export async function retry<T>(
  op: (signal: AbortSignal) => Promise<T>,
  budget = 90000,
): Promise<T> {
  const deadline = Date.now() + budget;
  for (let i = 0; ; i++) {
    try {
      return await op(AbortSignal.timeout(Math.max(1, deadline - Date.now())));
    } catch (e) {
      if (
        e instanceof IntegrityError ||
        i === 2 ||
        (e instanceof HttpError &&
          !(
            e.status === 429 ||
            e.status === 408 ||
            e.status >= 500 ||
            (e.status === 403 && e.wait)
          ))
      )
        throw e;
      const wait = Math.max(
        e instanceof HttpError ? e.wait : 0,
        300 * 2 ** i + Math.random() * 200,
      );
      if (Date.now() + wait + 500 >= deadline) throw e;
      await delay(wait);
    }
  }
}
export async function small(
  url: string,
  headers?: Record<string, string>,
): Promise<Buffer> {
  return retry(async (signal) => {
    const r = await response(url, signal, headers);
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const block of Readable.fromWeb(r.body as any)) {
      size += block.length;
      if (size > 8 * 1024 * 1024) throw Error("Metadata exceeds size limit");
      chunks.push(block);
    }
    return Buffer.concat(chunks);
  }, 18000);
}
export async function digest(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const block of createReadStream(path)) hash.update(block);
  return hash.digest("hex");
}
export async function download(
  url: string,
  path: string,
  expected: string,
  budget = 90000,
): Promise<void> {
  if (!/^[0-9a-f]{64}$/.test(expected)) throw Error("Invalid release digest");
  await mkdir(dirname(path), { recursive: true });
  const temp = path + "." + randomUUID() + ".part";
  try {
    await retry(async (signal) => {
      const r = await response(url, signal),
        hash = createHash("sha256");
      await pipeline(
        Readable.fromWeb(r.body as any),
        new Transform({
          transform(b, _, done) {
            hash.update(b);
            done(null, b);
          },
        }),
        createWriteStream(temp, { mode: 0o600 }),
        { signal },
      );
      if (hash.digest("hex") !== expected)
        throw new IntegrityError(
          "SHA-256 mismatch for " + new URL(url).pathname,
        );
    }, budget);
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}
export class IntegrityError extends Error {}
