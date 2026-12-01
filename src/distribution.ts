import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { createReadStream, existsSync } from "node:fs";
import {
  chmod,
  mkdtemp,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parse } from "smol-toml";
import { installMinimal, type Manifest } from "./minimal.ts";
import { cacheInfo, restore, saveLater } from "./cache.ts";
import {
  download,
  digest,
  HttpError,
  IntegrityError,
  mirrors,
  releaseAsset,
  small,
  upstream,
} from "./network.ts";
import {
  actionRoot,
  addPath,
  cargoHome,
  ensureDir,
  exe,
  input,
  nativeHost,
  run,
  rustHome,
  scratch,
  windows,
  warn,
} from "./runtime.ts";
import boots from "./bootstrap.json" with { type: "json" };
export { IntegrityError };
export class SignatureError extends IntegrityError {}

type ResolveUrl = (path: string) => string;
async function fromSources<T>(
  selector: string,
  fn: (url: ResolveUrl) => Promise<T>,
  used?: (name: string) => void,
): Promise<T> {
  const mode = input("distribution") || "auto";
  if (!["auto", "github"].includes(mode))
    throw Error("distribution must be auto or github");
  const sources: [string, ResolveUrl][] =
    mode === "github"
      ? []
      : mirrors(input("mirror") || process.env.SETUP_RUST_MIRROR || "").map(
          (root) => [
            root === upstream ? "upstream" : "mirror",
            (path) => root + path,
          ],
        );
  if (
    selector === "stable" ||
    selector === "rustup" ||
    /^1\.\d+\.\d+$/.test(selector)
  )
    sources.push(["github", (path) => releaseAsset(selector, path)]);
  const errors: string[] = [];
  let missing = true;
  let lastError: unknown;
  for (const [name, url] of sources) {
    try {
      const value = await fn(url);
      used?.(name);
      return value;
    } catch (e) {
      if (e instanceof IntegrityError) throw e;
      missing &&= e instanceof HttpError && e.status === 404;
      lastError = e;
      errors.push(String(e));
    }
  }
  if (missing && lastError) throw lastError;
  throw Error(errors.join(" / ") || "No mirrored release for " + selector);
}
async function verify(signature: string, file: string) {
  const verifyHome = ensureDir(join(scratch, "setup-rust-keyring"));
  if (!windows) await chmod(verifyHome, 0o700);
  let gpg = "gpgv" + exe;
  if (windows) {
    const roots = [
      process.env.ProgramFiles,
      process.env["ProgramFiles(x86)"],
    ].filter(Boolean) as string[];
    gpg =
      roots
        .flatMap((p) => [
          join(p, "Git", "usr", "bin", "gpgv.exe"),
          join(p, "GnuPG", "bin", "gpgv.exe"),
        ])
        .find(existsSync) || gpg;
  }
  try {
    const msys = windows && /[\\/]Git[\\/]usr[\\/]/i.test(gpg);
    const gpgPath = (path: string) =>
      msys
        ? path
            .replace(/\\/g, "/")
            .replace(
              /^([A-Za-z]):/,
              (_, drive: string) => "/" + drive.toLowerCase(),
            )
        : path;
    await run(gpg, [
      "--homedir",
      gpgPath(verifyHome),
      "--keyring",
      gpgPath(join(actionRoot, "keys", "rust-release.gpg")),
      gpgPath(signature),
      gpgPath(file),
    ]);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") {
      const { verifyRelease } =
        require("./verify.cjs") as typeof import("./verify.ts");
      try {
        await verifyRelease(
          join(actionRoot, "keys", "rust-release.gpg"),
          signature,
          file,
        );
        return;
      } catch (error) {
        throw new SignatureError(
          "Rust release signature verification failed: " + String(error),
        );
      }
    }
    throw new SignatureError(
      "Rust release signature verification failed: " + String(e),
    );
  }
}
export async function bootstrap() {
  const host = nativeHost(),
    desc = (boots as Record<string, { path: string; sha256: string }>)[host];
  if (!desc) throw Error("No rustup bootstrap for " + host);
  const dir = await mkdtemp(join(scratch, "rustup-init-"));
  try {
    const path = join(dir, "rustup-init" + exe);
    await fromSources("rustup", (url) =>
      download(url(desc.path), path, desc.sha256),
    );
    await chmod(path, 0o755);
    await run(
      path,
      [
        "-y",
        "--no-modify-path",
        "--default-host",
        host,
        "--default-toolchain",
        "none",
      ],
      process.env,
      true,
    );
    addPath(join(cargoHome, "bin"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
// A moving manifest and its detached signature can reach a CDN edge separately.
export async function signedChannelPair<T>(
  moving: boolean,
  read: (refresh: boolean) => Promise<T>,
  pause: (ms: number) => Promise<unknown> = delay,
): Promise<T> {
  const waits = [2000, 8000, 30000, 60000];
  for (let attempt = 0; ; attempt++) {
    try {
      return await read(attempt > 0);
    } catch (error) {
      if (
        !moving ||
        !(error instanceof SignatureError) ||
        attempt >= waits.length
      )
        throw error;
      warn(
        "Rust channel signature did not match. Refreshing release metadata in " +
          waits[attempt] / 1000 +
          "s.",
      );
      await pause(waits[attempt]);
    }
  }
}
const sha = (b: Buffer | string) =>
  createHash("sha256").update(b).digest("hex");
export function manifestPath(selector: string) {
  const dated = /^nightly-(\d{4}-\d{2}-\d{2})$/.exec(selector);
  return dated
    ? "/dist/" + dated[1] + "/channel-rust-nightly.toml"
    : "/dist/channel-rust-" + selector + ".toml";
}
export function checkRelease(selector: string, release: string, date: string) {
  const numeric = /^1\.\d+\.\d+$/;
  const matches =
    selector === "stable"
      ? numeric.test(release)
      : selector === "beta"
        ? /^1\.\d+\.\d+-beta(?:\.\d+)?$/.test(release)
        : selector.startsWith("nightly")
          ? /^1\.\d+\.\d+-nightly$/.test(release) &&
            (selector === "nightly" || selector === "nightly-" + date)
          : numeric.test(release) &&
            (selector === release || release.startsWith(selector + "."));
  if (!matches)
    throw new IntegrityError(
      "Signed manifest for " + release + " does not match " + selector,
    );
}
export async function withDistribution(
  selector: string,
  host: string,
  options: string[],
  work: (root: string) => Promise<void>,
  verifyCompiler: (
    binary: string,
    release: string,
    commit?: string,
  ) => Promise<void>,
  reuse?: (release: string, commit: string) => Promise<boolean>,
) {
  const immutable = /^(1\.\d+\.\d+|nightly-\d{4}-\d\d-\d\d)$/.test(selector);
  const key = cacheInfo(JSON.stringify([selector, host, options]));
  const dir = ensureDir(key.path),
    cached = join(dir, "manifest"),
    signature = cached + ".asc";
  const legacy = /^1\.[0-7]\.\d+$/.test(selector);
  const pathname = manifestPath(selector),
    artifacts = new Map<string, string>();
  const metadata = new Map<string, Buffer>();
  let rollingDate: number | undefined;
  let fetched = false,
    cacheUsed = false;
  let origin = "upstream";
  const fetchFrom = <T>(fn: (url: ResolveUrl) => Promise<T>) =>
    fromSources(selector, fn, (name) => {
      if (name !== "upstream") origin = name;
    });
  async function signedManifest(path: string, local: boolean, moving: boolean) {
    const tmp = await mkdtemp(join(dir, "metadata-"));
    const file = join(tmp, "manifest");
    try {
      return await signedChannelPair(moving, async (refresh) => {
        const headers = refresh ? { "cache-control": "no-cache" } : undefined;
        const [raw, sig] = local
          ? await Promise.all([readFile(cached), readFile(signature)])
          : await fetchFrom(async (url) => {
              const [manifest, signature] = await Promise.allSettled([
                small(url(path), headers),
                small(url(path + ".asc"), headers),
              ]);
              if (manifest.status === "rejected") throw manifest.reason;
              if (signature.status === "rejected") {
                if (
                  signature.reason instanceof HttpError &&
                  signature.reason.status === 404
                )
                  throw new SignatureError(
                    "Missing detached signature for " + path,
                  );
                throw signature.reason;
              }
              return [manifest.value, signature.value];
            });
        await Promise.all([
          writeFile(file, raw),
          writeFile(file + ".asc", sig),
        ]);
        await verify(file + ".asc", file);
        const document = parse(raw.toString()) as unknown as Manifest;
        const dated = /^\/dist\/(\d{4}-\d\d-\d\d)\//.exec(path)?.[1];
        const release = document.pkg.rustc.version.split(" ")[0];
        checkRelease(
          dated ? "nightly-" + dated : selector,
          release,
          document.date,
        );
        if (immutable && !local) {
          await rename(file, cached);
          await rename(file + ".asc", signature);
        }
        return { raw, document, release };
      });
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  }
  function register(path: string, raw: Buffer, document: Manifest) {
    metadata.set(path, raw);
    metadata.set(
      path + ".sha256",
      Buffer.from(sha(raw) + "  " + basename(path) + "\n"),
    );
    for (const pkg of Object.values(document.pkg))
      for (const target of Object.values(pkg.target))
        for (const [url, hash] of [
          [target.xz_url, target.xz_hash],
          [target.url, target.hash],
          [target.zst_url, target.zst_hash],
        ]) {
          if (
            url &&
            hash &&
            (url.startsWith(upstream + "/dist/") ||
              url.startsWith(upstream + "/cargo-dist/"))
          )
            artifacts.set(new URL(url).pathname, hash);
        }
  }
  if (legacy) {
    const p = "/dist/rust-" + selector + "-" + host + ".tar.gz",
      dest = join(dir, basename(p));
    if (!existsSync(dest))
      await Promise.all([
        restore(key.key, dest, 1024 ** 3),
        restore(key.key, dest + ".asc", 65536),
      ]);
    if (!existsSync(dest) || !existsSync(dest + ".asc")) {
      const sum = (await fetchFrom((url) => small(url(p + ".sha256"))))
        .toString()
        .split(/\s+/)[0];
      await Promise.all([
        fetchFrom((url) => download(url(p), dest, sum)),
        fetchFrom((url) => small(url(p + ".asc"))).then((b) =>
          writeFile(dest + ".asc", b),
        ),
      ]);
      fetched = true;
    }
    await verify(dest + ".asc", dest);
    artifacts.set(p, await digest(dest));
  } else {
    if (immutable && (!existsSync(cached) || !existsSync(signature))) {
      await Promise.all([
        restore(key.key, cached, 8 * 1024 ** 2),
        restore(key.key, signature, 65536),
      ]);
    }
    const cachedPair = immutable && existsSync(cached) && existsSync(signature);
    const { raw, document, release } = await signedManifest(
      pathname,
      cachedPair,
      !immutable,
    );
    if (selector === "nightly")
      rollingDate = Date.parse(document.date + "T00:00:00Z");
    if (
      selector !== "nightly" &&
      (!document.pkg.rustc.target[host]?.available ||
        !document.pkg.cargo.target[host]?.available)
    )
      throw Error(
        "Rust " + selector + " has no native compiler and Cargo for " + host,
      );
    const commit = /\(([0-9a-f]{7,40}) /.exec(document.pkg.rustc.version)?.[1];
    if (commit && reuse && (await reuse(release, commit)))
      return "preinstalled";
    if (
      selector === release &&
      process.env.RUNNER_ENVIRONMENT === "github-hosted" &&
      host === nativeHost() &&
      options.length === 2 &&
      options[1] === "minimal" &&
      (await installMinimal(document, raw, release, host, archive, (binary) =>
        verifyCompiler(binary, release, commit),
      ))
    ) {
      if (fetched) saveLater(key.key, dir);
      return cacheUsed && !fetched ? "cache" : origin;
    }
    register(pathname, raw, document);
    if (
      selector === "stable" &&
      reuse &&
      process.env.RUNNER_ENVIRONMENT === "github-hosted"
    ) {
      // Rustup rechecks these content-addressed downloads and retains ownership of the upgrade.
      const configFile = join(
        rustHome,
        "toolchains",
        "stable-" + host,
        "lib",
        "rustlib",
        "multirust-config.toml",
      );
      const config = await readFile(configFile, "utf8").catch(() => "");
      const installed = parse(config).components;
      if (Array.isArray(installed)) {
        const files = new Map<string, string>();
        for (const c of installed) {
          if (
            !c ||
            typeof c !== "object" ||
            !("pkg" in c) ||
            typeof c.pkg !== "string"
          )
            continue;
          const target =
            document.pkg[c.pkg]?.target[
              String(("target" in c && c.target) || "*")
            ];
          if (!target?.available) continue;
          const url = target.zst_url || target.xz_url || target.url;
          const path = url && new URL(url).pathname;
          const hash = path && artifacts.get(path);
          if (hash && /^[a-f0-9]{64}$/.test(hash)) files.set(hash, path!);
        }
        const entries = files.entries();
        async function prefetch() {
          for (const [hash, path] of entries) {
            const dest = join(rustHome, "downloads", hash);
            if (!existsSync(dest))
              await fetchFrom((url) => download(url(path), dest, hash));
          }
        }
        const concurrency =
          Number(process.env.RUSTUP_CONCURRENT_DOWNLOADS) || 4;
        const workers = await Promise.allSettled(
          Array.from(
            { length: Math.min(files.size, Math.max(1, concurrency), 6) },
            prefetch,
          ),
        );
        for (const worker of workers)
          if (worker.status === "rejected") throw worker.reason;
      }
    }
  }
  const pending = new Map<string, Promise<string>>();
  async function archive(p: string, hash: string) {
    const dest = join(dir, basename(p));
    if (immutable && !existsSync(dest)) await restore(key.key, dest, 1024 ** 3);
    if (existsSync(dest) && (await digest(dest)) === hash) {
      cacheUsed = true;
      return dest;
    }
    await fetchFrom((url) => download(url(p), dest, hash));
    fetched = true;
    return dest;
  }
  const token = "/" + randomUUID();
  const history = new Map<string, Promise<void>>();
  let historicalError: unknown;
  async function loadNightly(date: string) {
    const days = (rollingDate! - Date.parse(date + "T00:00:00Z")) / 86400000;
    if (!(days >= 1 && days <= 21))
      throw Error(
        "No compatible nightly found within 21 days of the current nightly",
      );
    const name = "nightly-" + date;
    const path = manifestPath(name);
    try {
      const { raw, document } = await signedManifest(path, false, false);
      register(path, raw, document);
    } catch (error) {
      if (!(error instanceof HttpError && error.status === 404)) throw error;
    }
  }
  const server = createServer(async (req, res) => {
    try {
      const path = req.url || "";
      if (!path.startsWith(token + "/") || req.method !== "GET") {
        res.writeHead(404).end();
        return;
      }
      const p = path.slice(token.length);
      const date =
        rollingDate &&
        /^\/dist\/(\d{4}-\d\d-\d\d)\/channel-rust-nightly\.toml(?:\.sha256)?$/.exec(
          p,
        )?.[1];
      if (date) {
        if (!history.has(date)) history.set(date, loadNightly(date));
        try {
          await history.get(date);
        } catch (error) {
          historicalError = error;
          throw error;
        }
      }
      const data = metadata.get(p);
      if (data) {
        res.writeHead(200, { "Content-Length": data.length }).end(data);
        return;
      }
      if (p.endsWith(".sha256") && artifacts.has(p.slice(0, -7))) {
        res.end(
          artifacts.get(p.slice(0, -7)) +
            "  " +
            basename(p.slice(0, -7)) +
            "\n",
        );
        return;
      }
      const hash = artifacts.get(p);
      if (!hash) {
        res.writeHead(404).end();
        return;
      }
      if (!pending.has(p)) pending.set(p, archive(p, hash));
      const file = await pending.get(p)!;
      res.writeHead(200, { "Content-Length": (await stat(file)).size });
      createReadStream(file)
        .on("error", () => res.destroy())
        .pipe(res);
    } catch (e) {
      console.error("Archive download: " + String(e));
      res.writeHead(502).end();
    }
  });
  await new Promise<void>((yes, no) =>
    server.once("error", no).listen(0, "127.0.0.1", yes),
  );
  try {
    const address = server.address();
    if (!address || typeof address === "string")
      throw Error("Local archive server did not start");
    try {
      await work("http://127.0.0.1:" + address.port + token);
    } finally {
      if (historicalError) throw historicalError;
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  }
  if (immutable && fetched) saveLater(key.key, dir);
  return cacheUsed && !fetched ? "cache" : origin;
}
