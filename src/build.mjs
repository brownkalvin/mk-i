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
await copyFile("shared/spotify.mjs", "web/spotify.mjs");
await copyFile(
  "node_modules/@fontsource-variable/inter/files/inter-latin-opsz-normal.woff2",
  "web/inter-latin.woff2",
);
await copyFile(
  "node_modules/@fontsource-variable/inter/files/inter-latin-ext-opsz-normal.woff2",
  "web/inter-latin-ext.woff2",
);
