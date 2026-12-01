import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { release as osRelease } from "node:os";
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { parse, stringify } from "smol-toml";
import { exe, run, rustHome, warn, windows } from "./runtime.ts";
import { IntegrityError, upstream } from "./network.ts";

type Target = {
  available: boolean;
  url?: string;
  hash?: string;
  xz_url?: string;
  xz_hash?: string;
  zst_url?: string;
  zst_hash?: string;
  components?: { pkg: string; target: string }[];
};
export type Manifest = {
  date: string;
  profiles?: { minimal?: string[] };
  pkg: Record<string, { version: string; target: Record<string, Target> }>;
};

export function minimalArchives(manifest: Manifest, host: string) {
  const profile = manifest.profiles?.minimal;
  const required = manifest.pkg.rust?.target[host]?.components;
  if (!profile || !required) return;
  const packages = ["cargo", "rust-std", "rustc"];
  if (profile.some((pkg) => !packages.includes(pkg) && pkg !== "rust-mingw"))
    return;
  const components = required.filter((c) => profile.includes(c.pkg));
  if (
    components.length !== packages.length ||
    !packages.every((pkg) =>
      components.some((c) => c.pkg === pkg && c.target === host),
    )
  )
    return;
  const archives = [];
  for (const pkg of packages) {
    const target = manifest.pkg[pkg]?.target[host];
    if (!target?.available) return;
    const url = target.zst_url || target.xz_url || target.url;
    const hash = target.zst_url
      ? target.zst_hash
      : target.xz_url
        ? target.xz_hash
        : target.hash;
    if (
      !url?.startsWith(upstream + "/dist/") ||
      !hash ||
      !/^[0-9a-f]{64}$/.test(hash)
    )
      return;
    const path = new URL(url).pathname;
    const name = basename(path);
    if (!/^[\w.+-]+\.tar\.(xz|gz|zst)$/.test(name)) return;
    archives.push({
      pkg,
      path,
      hash,
      root: name.replace(/\.tar\.(xz|gz|zst)$/, ""),
    });
  }
  return archives;
}

export async function installMinimal(
  manifest: Manifest,
  raw: Buffer,
  release: string,
  host: string,
  archive: (path: string, hash: string) => Promise<string>,
  verifyCompiler: (binary: string) => Promise<void>,
) {
  // Older Windows builds ship a tar.exe that can hang while extracting XZ archives.
  if (windows && Number(osRelease().split(".")[2]) < 26100) return false;
  const destination = join(rustHome, "toolchains", release + "-" + host);
  if (existsSync(destination)) return false;
  const packages = minimalArchives(manifest, host);
  if (!packages) return false;
  // Rustup owns first-time initialization, including selection of its default toolchain.
  try {
    if (
      !parse(await readFile(join(rustHome, "settings.toml"), "utf8"))
        .default_toolchain
    )
      return false;
  } catch {
    return false;
  }
  await mkdir(dirname(destination), { recursive: true });
  const stage = await mkdtemp(join(rustHome, "setup-rust-install-"));
  const prefix = join(stage, "toolchain"),
    metadata = join(prefix, "lib", "rustlib");
  const tar = windows
    ? join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe")
    : "/usr/bin/tar";
  try {
    await mkdir(metadata, { recursive: true });
    const unpacked = await Promise.allSettled(
      packages.map(async ({ pkg, root, path, hash }) => {
        const file = await archive(path, hash);
        const directory = join(stage, pkg);
        await mkdir(directory);
        await run(
          tar,
          ["-xf", file, "-C", directory],
          process.env,
          false,
          90000,
        );
        const installer = join(directory, root);
        const [format, components] = await Promise.all(
          ["rust-installer-version", "components"].map((name) =>
            readFile(join(installer, name), "utf8"),
          ),
        );
        const name = pkg + "-" + host,
          component = components.trim();
        if (format.trim() !== "3" || (component !== pkg && component !== name))
          throw Error("Unsupported " + pkg + " installer");
        const source = join(installer, component);
        const inventory = await readFile(join(source, "manifest.in"), "utf8");
        await writeFile(join(metadata, "manifest-" + name), inventory);
        return { source, inventory };
      }),
    );
    for (const result of unpacked) {
      if (
        result.status === "rejected" &&
        result.reason instanceof IntegrityError
      )
        throw result.reason;
    }
    const entries = new Map<string, string>();
    for (const result of unpacked) {
      if (result.status === "rejected") throw result.reason;
      const { inventory, source } = result.value;
      for (const line of inventory.trim().split(/\r?\n/)) {
        const path = /^(?:dir|file):(.+)$/.exec(line)?.[1];
        if (
          !path ||
          path.split("/").some((s) => !s || s === "." || s === "..") ||
          /[\\:]/.test(path) ||
          entries.has(path)
        )
          throw Error("Unsupported Rust component inventory");
        entries.set(path, join(source, path));
      }
    }
    const destinations = [
      ...new Set(
        [...entries.keys()].map((path) => dirname(join(prefix, path))),
      ),
    ];
    await Promise.all(
      destinations.map((dir) => mkdir(dir, { recursive: true })),
    );
    const files = entries.entries();
    async function move() {
      for (const [path, source] of files)
        await rename(source, join(prefix, path));
    }
    const moved = await Promise.allSettled(Array.from({ length: 8 }, move));
    for (const result of moved)
      if (result.status === "rejected") throw result.reason;
    const components = packages.map(({ pkg }) => ({
      pkg,
      target: host,
      is_extension: false,
    }));
    await Promise.all([
      writeFile(
        join(metadata, "components"),
        packages.map(({ pkg }) => pkg + "-" + host).join("\n") + "\n",
      ),
      writeFile(join(metadata, "rust-installer-version"), "3"),
      writeFile(join(metadata, "multirust-channel-manifest.toml"), raw),
      writeFile(
        join(metadata, "multirust-config.toml"),
        stringify({ config_version: "1", components }),
      ),
    ]);
    if (!existsSync(join(prefix, "bin", "cargo" + exe)))
      throw Error("Missing Cargo executable");
    await verifyCompiler(join(prefix, "bin", "rustc" + exe));
    const receipt = join(stage, "update-hash");
    const receipts = join(rustHome, "update-hashes");
    await mkdir(receipts, { recursive: true });
    await writeFile(
      receipt,
      createHash("sha256").update(raw).digest("hex").slice(0, 20),
    );
    await rename(prefix, destination);
    await rename(receipt, join(receipts, basename(destination)));
    return true;
  } catch (e) {
    if (e instanceof IntegrityError) throw e;
    warn("Using rustup to finish the installation: " + (e as Error).message);
    return false;
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
