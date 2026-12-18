// Run this after editing the offline bundle, before publishing a release.
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
const root = new URL("../", import.meta.url);
const path = fileURLToPath(new URL("sw.js", root));
const sw = readFileSync(path, "utf8");
const files = [
  ...sw
    .split("const files = [")[1]
    .split("];")[0]
    .matchAll(/"([^"]+)"/g),
].map((m) => m[1]);
const values = Object.fromEntries(
  files.map((f) => [
    f,
    "sha256-" +
      createHash("sha256")
        .update(readFileSync(new URL(f === "./" ? "index.html" : f, root)))
        .digest("base64"),
  ]),
);
const sealed = sw.replace(
  /const integrity = \{[^;]*\};/,
  "const integrity = " + JSON.stringify(values, null, 2) + ";",
);
if (!files.length || !sealed.includes(values["app.mjs"]))
  throw Error("Проверьте список файлов кеша");
if (process.argv.includes("--check")) {
  if (sw !== sealed)
    throw Error("Изменились файлы кеша. Запустите node tests/seal.mjs");
} else writeFileSync(path, sealed);
