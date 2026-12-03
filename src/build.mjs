import { build } from "esbuild";
import { copyFile } from "node:fs/promises";
await build({
  entryPoints: ["src/inspect.js"],
  outfile: "web/inspect.js",
  bundle: true,
  platform: "browser",
  format: "esm",
  minify: true,
});
await copyFile("shared/library.mjs", "web/library.mjs");
