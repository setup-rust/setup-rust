import { createReadStream, createWriteStream } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { randomUUID } from "node:crypto";
import { x } from "tar";
import { XzReadableStream } from "xz-decompress";
import { unzipSync } from "fflate";

export async function unpack(path: string, directory: string, strip = 0) {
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
