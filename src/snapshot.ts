import { constants } from "node:fs";
import {
  copyFile,
  cp,
  link,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { parse, stringify } from "smol-toml";
import { rustHome } from "./runtime.ts";

type Component = { pkg: string; target?: string };

/** Keep the exact pin independent of future updates to the runner's stable channel. */
export async function snapshot(
  source: string,
  destination: string,
  host: string,
) {
  const relative = join("lib", "rustlib");
  const metadata = join(source, relative);
  const state = parse(
    await readFile(join(metadata, "multirust-config.toml"), "utf8"),
  );
  const components = (state.components as Component[]).filter(
    (c) =>
      ["cargo", "rustc", "rust-std", "rust-mingw"].includes(c.pkg) &&
      c.target === host,
  );
  if (
    !["cargo", "rustc", "rust-std"].every((pkg) =>
      components.some((c) => c.pkg === pkg),
    )
  )
    throw Error("Missing minimal profile in runner manifest");
  state.components = components;
  const stage = await mkdtemp(join(rustHome, "setup-rust-pin-"));
  const tree = join(stage, "toolchain");
  const output = join(tree, relative);
  try {
    await mkdir(output, { recursive: true });
    const names = components.map((c) => c.pkg + "-" + host);
    const entries = new Map<string, string>();
    for (const name of names) {
      const manifest = "manifest-" + name;
      const inventory = await readFile(join(metadata, manifest), "utf8");
      await writeFile(join(output, manifest), inventory);
      for (const line of inventory.trim().split(/\r?\n/)) {
        const match = /^(dir|file):(.+)$/.exec(line);
        if (!match || /(?:^|\/)\.\.(?:\/|$)|^\/|[\\:]/.test(match[2]))
          throw Error("Invalid runner component inventory");
        entries.set(match[2], match[1]);
      }
    }
    await Promise.all([
      writeFile(join(output, "components"), names.join("\n") + "\n"),
      writeFile(join(output, "multirust-config.toml"), stringify(state)),
      ...["multirust-channel-manifest.toml", "rust-installer-version"].map(
        (name) => copyFile(join(metadata, name), join(output, name)),
      ),
    ]);
    const pending = entries.entries();
    async function copy() {
      for (const [path, kind] of pending) {
        const target = join(tree, path);
        await mkdir(dirname(target), { recursive: true });
        if (kind === "dir")
          await cp(join(source, path), target, {
            recursive: true,
            mode: constants.COPYFILE_FICLONE,
          });
        else {
          const original = join(source, path);
          if (process.platform !== "darwin") {
            // Rustup replaces component payloads. Only manifests and installation state need private writable files.
            try {
              await link(original, target);
              continue;
            } catch (e) {
              if (
                !["EXDEV", "ENOTSUP", "EACCES", "EPERM", "EMLINK"].includes(
                  (e as NodeJS.ErrnoException).code || "",
                )
              )
                throw e;
            }
          }
          await copyFile(original, target, constants.COPYFILE_FICLONE);
        }
      }
    }
    const copies = await Promise.allSettled(Array.from({ length: 8 }, copy));
    for (const result of copies)
      if (result.status === "rejected") throw result.reason;
    try {
      await rename(tree, destination);
    } catch (e) {
      if (
        !["EEXIST", "ENOTEMPTY"].includes(
          (e as NodeJS.ErrnoException).code || "",
        )
      )
        throw e;
    }
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
