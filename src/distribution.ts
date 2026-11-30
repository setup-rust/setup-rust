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
import { parse, stringify } from "smol-toml";
import { cacheInfo, restore, saveLater } from "./cache.ts";
import {
  download,
  digest,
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
  scratch,
  storeRoot,
  windows,
} from "./runtime.ts";
import boots from "./bootstrap.json" with { type: "json" };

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
  for (const [name, url] of sources) {
    try {
      const value = await fn(url);
      used?.(name);
      return value;
    } catch (e) {
      if (e instanceof IntegrityError) throw e;
      errors.push(String(e));
    }
  }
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
    throw new IntegrityError(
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
type PackageTarget = {
  available: boolean;
  url?: string;
  hash?: string;
  xz_url?: string;
  xz_hash?: string;
  zst_url?: string;
  zst_hash?: string;
};
type Manifest = {
  date: string;
  pkg: Record<
    string,
    { version: string; target: Record<string, PackageTarget> }
  >;
};
/** Offer rustup the verified gzip variant only for components already available locally. */
export async function preferGzip(
  manifest: Manifest,
  host: string,
  prepare: (path: string, hash: string) => Promise<boolean>,
) {
  const choices = await Promise.allSettled(
    ["rustc", "rust-std", "cargo"].map(async (pkg) => {
      const target = manifest.pkg[pkg]?.target[host];
      if (
        !target?.available ||
        target.zst_url ||
        !target.xz_url ||
        !target.url?.startsWith(upstream + "/dist/") ||
        !target.url.endsWith(".tar.gz") ||
        !target.hash ||
        !/^[0-9a-f]{64}$/.test(target.hash)
      )
        return false;
      if (!(await prepare(new URL(target.url).pathname, target.hash)))
        return false;
      delete target.xz_url;
      delete target.xz_hash;
      return true;
    }),
  );
  for (const choice of choices)
    if (choice.status === "rejected") throw choice.reason;
  return choices.some(
    (choice) => choice.status === "fulfilled" && choice.value,
  );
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
  let fetched = false,
    cacheUsed = false;
  let origin = "upstream";
  const fetchFrom = <T>(fn: (url: ResolveUrl) => Promise<T>) =>
    fromSources(selector, fn, (name) => {
      if (name !== "upstream") origin = name;
    });
  const pending = new Map<string, Promise<string>>();
  async function cachedArchive(dest: string, hash: string) {
    if (immutable && !existsSync(dest)) await restore(key.key, dest, 1024 ** 3);
    if (!existsSync(dest) || (await digest(dest)) !== hash) return false;
    cacheUsed = true;
    return true;
  }
  async function archive(p: string, hash: string) {
    const dest = join(dir, basename(p));
    if (!(await cachedArchive(dest, hash))) {
      await fetchFrom((url) => download(url(p), dest, hash));
      fetched = true;
    }
    return dest;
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
    const [raw, sig] = cachedPair
      ? await Promise.all([readFile(cached), readFile(signature)])
      : await fetchFrom((url) =>
          Promise.all([small(url(pathname)), small(url(pathname + ".asc"))]),
        );
    const tmp = await mkdtemp(join(dir, "metadata-"));
    try {
      const manifest = join(tmp, "manifest");
      await Promise.all([
        writeFile(manifest, raw),
        writeFile(manifest + ".asc", sig),
      ]);
      await verify(manifest + ".asc", manifest);
      if (immutable && !cachedPair) {
        await rename(manifest, cached);
        await rename(manifest + ".asc", signature);
      }
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
    const document = parse(raw.toString()) as unknown as Manifest;
    const release = document.pkg.rustc.version.split(" ")[0];
    checkRelease(selector, release, document.date);
    if (
      !document.pkg.rustc.target[host]?.available ||
      !document.pkg.cargo.target[host]?.available
    )
      throw Error(
        "Rust " + selector + " has no native compiler and Cargo for " + host,
      );
    const commit = /\(([0-9a-f]{7,40}) /.exec(document.pkg.rustc.version)?.[1];
    if (commit && reuse && (await reuse(release, commit)))
      return "preinstalled";
    for (const pkg of Object.values(document.pkg))
      for (const target of Object.values(pkg.target)) {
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
    let served = raw;
    if (
      selector === release &&
      process.env.RUNNER_ENVIRONMENT === "github-hosted" &&
      host === nativeHost() &&
      options.length === 2 &&
      options[1] === "minimal" &&
      origin === "upstream" &&
      input("distribution") !== "github" &&
      !input("mirror") &&
      !process.env.SETUP_RUST_MIRROR
    ) {
      const changed = await preferGzip(document, host, async (path, hash) => {
        const dest = join(dir, basename(path));
        if (!(await cachedArchive(dest, hash))) {
          if (cachedPair) return false;
          try {
            await download(upstream + path, dest, hash, 15000);
            fetched = true;
          } catch (error) {
            if (error instanceof IntegrityError) throw error;
            return false;
          }
        }
        pending.set(path, Promise.resolve(dest));
        return true;
      });
      if (changed) served = Buffer.from(stringify(document));
    }
    metadata.set(pathname, served);
    metadata.set(
      pathname + ".sha256",
      Buffer.from(sha(served) + "  " + basename(pathname) + "\n"),
    );
  }
  const token = "/" + randomUUID();
  const server = createServer(async (req, res) => {
    try {
      const path = req.url || "";
      if (!path.startsWith(token + "/") || req.method !== "GET") {
        res.writeHead(404).end();
        return;
      }
      const p = path.slice(token.length),
        data = metadata.get(p);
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
    await work("http://127.0.0.1:" + address.port + token);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  }
  if (immutable && fetched) saveLater(key.key, dir);
  return cacheUsed && !fetched ? "cache" : origin;
}
