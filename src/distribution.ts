import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { createReadStream, existsSync } from "node:fs";
import {
  chmod,
  copyFile,
  mkdtemp,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, join } from "node:path";
import { parse } from "smol-toml";
import { cacheInfo, restore, saveLater } from "./cache.ts";
import {
  download,
  digest,
  IntegrityError,
  mirrors,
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

async function fromSources<T>(fn: (root: string) => Promise<T>): Promise<T> {
  const errors: string[] = [];
  for (const root of mirrors(
    input("mirror") || process.env.SETUP_RUST_MIRROR || "",
  )) {
    try {
      return await fn(root);
    } catch (e) {
      if (e instanceof IntegrityError) throw e;
      errors.push(String(e));
    }
  }
  throw Error(errors.join(" / "));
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
    await run(gpg, [
      "--homedir",
      verifyHome,
      "--keyring",
      join(actionRoot, "keys", "rust-release.gpg"),
      signature,
      file,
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
    await fromSources((root) => download(root + desc.path, path, desc.sha256));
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
const sha = (b: Buffer | string) =>
  createHash("sha256").update(b).digest("hex");
export function manifestPath(selector: string) {
  const dated = /^nightly-(\d{4}-\d{2}-\d{2})$/.exec(selector);
  return dated
    ? "/dist/" + dated[1] + "/channel-rust-nightly.toml"
    : "/dist/channel-rust-" + selector + ".toml";
}
export async function withDistribution(
  selector: string,
  host: string,
  options: string[],
  work: (root: string) => Promise<void>,
) {
  const immutable = /^(1\.\d+\.\d+|nightly-\d{4}-\d\d-\d\d)$/.test(selector);
  const key = cacheInfo(JSON.stringify([selector, host, options]));
  const hit =
    immutable &&
    !existsSync(join(key.path, "manifest")) &&
    (await restore(key.key, key.path));
  const dir = ensureDir(key.path),
    cached = join(dir, "manifest"),
    signature = cached + ".asc";
  const legacy = /^1\.[0-7]\.\d+$/.test(selector);
  const pathname = manifestPath(selector),
    artifacts = new Map<string, string>();
  const metadata = new Map<string, Buffer>();
  let fetched = false,
    cacheUsed = false;
  if (legacy) {
    const p = "/dist/rust-" + selector + "-" + host + ".tar.gz",
      dest = join(dir, basename(p));
    if (!existsSync(dest) || !existsSync(dest + ".asc")) {
      const sum = (await fromSources((root) => small(root + p + ".sha256")))
        .toString()
        .split(/\s+/)[0];
      await Promise.all([
        fromSources((root) => download(root + p, dest, sum)),
        fromSources((root) => small(root + p + ".asc")).then((b) =>
          writeFile(dest + ".asc", b),
        ),
      ]);
      fetched = true;
    }
    await verify(dest + ".asc", dest);
    artifacts.set(p, await digest(dest));
  } else {
    if (!immutable || !existsSync(cached) || !existsSync(signature)) {
      const [raw, sig] = await fromSources((root) =>
        Promise.all([small(root + pathname), small(root + pathname + ".asc")]),
      );
      const tmp = await mkdtemp(join(dir, "metadata-"));
      try {
        await Promise.all([
          writeFile(join(tmp, "manifest"), raw),
          writeFile(join(tmp, "manifest.asc"), sig),
        ]);
        await verify(join(tmp, "manifest.asc"), join(tmp, "manifest"));
        await copyFile(join(tmp, "manifest"), cached);
        await copyFile(join(tmp, "manifest.asc"), signature);
      } finally {
        await rm(tmp, { recursive: true, force: true });
      }
    } else await verify(signature, cached);
    const raw = await readFile(cached),
      document = parse(raw.toString()) as unknown as Manifest;
    const release = document.pkg.rustc.version.split(" ")[0];
    if (
      /^1\./.test(selector) &&
      !(release === selector || release.startsWith(selector + "."))
    )
      throw Error("Manifest release does not match " + selector);
    if (selector.startsWith("nightly-") && selector.slice(8) !== document.date)
      throw Error("Manifest date does not match " + selector);
    if (
      !document.pkg.rustc.target[host]?.available ||
      !document.pkg.cargo.target[host]?.available
    )
      throw Error(
        "Rust " + selector + " has no native compiler and Cargo for " + host,
      );
    metadata.set(pathname, raw);
    metadata.set(
      pathname + ".sha256",
      Buffer.from(sha(raw) + "  " + basename(pathname) + "\n"),
    );
    for (const pkg of Object.values(document.pkg))
      for (const target of Object.values(pkg.target)) {
        for (const [url, hash] of [
          [target.xz_url, target.xz_hash],
          [target.url, target.hash],
          [target.zst_url, target.zst_hash],
        ]) {
          if (url && hash && url.startsWith(upstream + "/dist/"))
            artifacts.set(new URL(url).pathname, hash);
        }
      }
  }
  const pending = new Map<string, Promise<string>>();
  async function archive(p: string, hash: string) {
    const dest = join(dir, basename(p));
    if (existsSync(dest) && (await digest(dest)) === hash) {
      cacheUsed = true;
      return dest;
    }
    await fromSources((root) => download(root + p, dest, hash));
    fetched = true;
    return dest;
  }
  const token = "/" + randomUUID();
  const server = createServer(async (req, res) => {
    try {
      const path = req.url || "";
      if (!path.startsWith(token + "/dist/") || req.method !== "GET") {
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
  if (immutable && !hit && fetched) saveLater(key.key, dir);
  return cacheUsed && !fetched ? "cache" : "upstream";
}
