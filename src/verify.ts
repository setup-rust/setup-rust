import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { Readable } from "node:stream";
const { createMessage, readKey, readSignature, verify } =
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
  const stream = Readable.toWeb(
    createReadStream(path),
  ) as ReadableStream<Uint8Array>;
  const result = await verify({
    message: await createMessage({ binary: stream }),
    signature: signed,
    verificationKeys,
    expectSigned: true,
  });
  const checked = Promise.all(result.signatures.map((s) => s.verified));
  await Promise.all([checked, result.data.pipeTo(new WritableStream())]);
}
