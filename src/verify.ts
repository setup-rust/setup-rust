import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { digest } from "./network.ts";
import historical from "./historical-hashes.json" with { type: "json" };
const { config, createMessage, enums, readKey, readSignature, verify } =
  require("openpgp") as typeof import("openpgp");

export async function verifyRelease(
  keyring: string,
  signature: string,
  path: string,
) {
  const verificationKeys = await readKey({
    binaryKey: await readFile(keyring),
  });
  const signed = await readSignature({
    armoredSignature: await readFile(signature, "utf8"),
  });
  // Some early releases used SHA-1. Accept those only with an independently pinned SHA-256.
  const allowed = new Set(config.rejectMessageHashAlgorithms);
  if (
    signed.packets.some((packet) => packet.hashAlgorithm === enums.hash.sha1)
  ) {
    if (!Object.values(historical).includes(await digest(path)))
      throw Error("Historical Rust payload has no matching SHA-256 pin");
    allowed.delete(enums.hash.sha1);
  }
  const stream = Readable.toWeb(
    createReadStream(path),
  ) as ReadableStream<Uint8Array>;
  const result = await verify({
    message: await createMessage({ binary: stream }),
    signature: signed,
    verificationKeys,
    config: { rejectMessageHashAlgorithms: allowed },
    expectSigned: true,
  });
  const checked = Promise.all(result.signatures.map((s) => s.verified));
  await Promise.all([checked, result.data.pipeTo(new WritableStream())]);
}
