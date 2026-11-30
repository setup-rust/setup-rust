import { build } from "esbuild";
await build({
  entryPoints: {
    index: "src/index.ts",
    post: "src/post.ts",
    remote: "src/remote.ts",
  },
  outdir: "dist",
  outExtension: { ".js": ".cjs" },
  bundle: true,
  external: ["supports-color"],
  platform: "node",
  target: "node24",
  format: "cjs",
  minify: true,
  legalComments: "eof",
});
