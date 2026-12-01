import { build } from "esbuild";
import { writeFile } from "node:fs/promises";
import { notices } from "./notices.mjs";
await build({
  entryPoints: {
    index: "src/index.ts",
    distribution: "src/distribution.ts",
    post: "src/post.ts",
    portable: "src/portable.ts",
    verify: "src/verify.ts",
    archive: "src/archive.ts",
  },
  outdir: "dist",
  outExtension: { ".js": ".cjs" },
  bundle: true,
  external: [
    "./distribution.cjs",
    "./portable.cjs",
    "./verify.cjs",
    "./archive.cjs",
  ],
  platform: "node",
  target: "node24",
  format: "cjs",
  minify: true,
  legalComments: "eof",
});
await writeFile("dist/THIRD-PARTY-NOTICES.txt", notices());
