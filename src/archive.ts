import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createZstdDecompress } from "node:zlib";
import { randomUUID } from "node:crypto";
import { x } from "tar";
import { XzReadableStream } from "xz-decompress";
import { unzipSync } from "fflate";

export async function unpack(path: string, directory: string, strip = 0) {
  if (path.endsWith(".conda")) {
    const [payload] = Object.values(
      unzipSync(await readFile(path), {
        filter: (entry) => /^pkg-[\w.-]+\.tar\.zst$/.test(entry.name),
      }),
    );
    if (!payload) throw Error("Missing sysroot payload in " + basename(path));
    const stream = Readable.from([payload]).pipe(createZstdDecompress());
    if (basename(path).startsWith("libgcc-devel_")) {
      await x({
        input: stream,
        cwd: directory,
        strict: true,
        filter(name, entry) {
          if (
            entry.type !== "File" ||
            !/^lib\/gcc\/aarch64-conda-linux-gnu\/[\d.]+\/(crt(?:begin|end)[ST]?\.o|libgcc(?:_eh)?\.a)$/.test(
              name,
            )
          )
            return false;
          entry.path = "bin/" + basename(name);
          return true;
        },
      });
      return;
    }
    if (basename(path).startsWith("libgcc-")) {
      await x({
        input: stream,
        cwd: directory,
        strict: true,
        filter(name, entry) {
          if (name !== "lib/libgcc_s.so.1" || entry.type !== "File")
            return false;
          entry.path = "bin/libgcc_s.so";
          return true;
        },
      });
      return;
    }
    const prefix = "aarch64-conda-linux-gnu/sysroot/";
    const sysroot = resolve(directory, prefix);
    const links: [string, string][] = [];
    await x({
      input: stream,
      cwd: directory,
      strict: true,
      filter(name, entry) {
        if (!name.startsWith(prefix) || name.split("/").includes(".."))
          return false;
        if (
          !/^(?:usr\/(?:include|lib(?:64)?)|lib(?:64)?)(?:\/|$)/.test(
            name.slice(prefix.length),
          )
        )
          return false;
        if (entry.type !== "SymbolicLink") return true;
        const path = resolve(directory, name);
        if (!entry.linkpath) throw Error("Empty sysroot link " + name);
        const target = entry.linkpath.startsWith("/")
          ? resolve(sysroot, "." + entry.linkpath)
          : resolve(dirname(path), entry.linkpath);
        if (!target.startsWith(sysroot + "/"))
          throw Error("Invalid sysroot symlink " + name);
        links.push([path, relative(dirname(path), target)]);
        return false;
      },
    });
    // Materialize links after files so chains of library SONAME links can resolve.
    for (const [path, target] of links.sort(
      ([a], [b]) => b.length - a.length,
    )) {
      await mkdir(dirname(path), { recursive: true });
      await symlink(target, path);
    }
    return;
  }
  if (!path.endsWith(".xz")) {
    await x({ file: path, cwd: directory, strip, strict: true });
    return;
  }
  const tar = join(directory, randomUUID() + ".tar");
  try {
    const input = Readable.toWeb(
      createReadStream(path),
    ) as ReadableStream<Uint8Array>;
    const decoded = new XzReadableStream(input);
    await pipeline(
      Readable.fromWeb(
        decoded as unknown as import("node:stream/web").ReadableStream<Uint8Array>,
      ),
      createWriteStream(tar, { flags: "wx" }),
    );
    await x({ file: tar, cwd: directory, strip, strict: true });
  } finally {
    await rm(tar, { force: true });
  }
}

// Only the requested binary is written and its destination is chosen by the caller.
export async function unpackTools(
  path: string,
  directory: string,
  binaries: string[],
) {
  const wanted = new Set(binaries);
  const selected = new Set<string>();
  if (path.endsWith(".zip")) {
    const files = unzipSync(await readFile(path), {
      filter: (entry) => wanted.has(basename(entry.name)),
    });
    for (const [name, bytes] of Object.entries(files)) {
      const binary = basename(name);
      await writeFile(join(directory, binary), bytes, {
        mode: 0o755,
        flag: "wx",
      });
      selected.add(binary);
    }
  } else {
    await x({
      file: path,
      cwd: directory,
      strict: true,
      filter(name, entry) {
        const binary = basename(name);
        if (
          entry.type !== "File" ||
          !wanted.has(binary) ||
          selected.has(binary)
        )
          return false;
        entry.path = binary;
        entry.mode = 0o755;
        selected.add(binary);
        return true;
      },
    });
  }
  if (!selected.has(binaries[0]))
    throw Error("Missing " + binaries[0] + " in " + basename(path));
}

export async function unpackZip(path: string, directory: string) {
  const files = unzipSync(await readFile(path));
  for (const [name, bytes] of Object.entries(files)) {
    if (name.endsWith("/")) continue;
    const parts = name.split("/").slice(1);
    if (
      !parts.length ||
      parts.some(
        (part) => !part || part === "." || part === ".." || /[:\\]/.test(part),
      )
    )
      throw Error("Invalid ZIP path " + name);
    const dest = join(directory, ...parts);
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, bytes, { flag: "wx" });
  }
}
