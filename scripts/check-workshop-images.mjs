import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const assets = fileURLToPath(new URL("../src/assets/", import.meta.url));
const output = process.argv[2] ?? fileURLToPath(new URL("../dist/", import.meta.url));
const galleries = ["gsoc-lgu-2025", "hacktoberfest-lahore-2025", "open-source-connect-pakistan-2026"];
let count = 0;
for (const gallery of galleries) {
  const directory = `workshops/${gallery}`;
  for (const file of await readdir(path.join(assets, directory))) {
    const legacy = `${directory}/${file}`;
    if (!/-(640|1280)\.jpe?g$/.test(file)) continue;
    // Older embeds must retain the small JPEG instead of fetching a much larger original.
    assert.deepEqual(await readFile(path.join(output, legacy)), await readFile(path.join(assets, legacy)), `Changed workshop image: ${legacy}`);
    count++;
  }
}
assert.equal(count, 50, "Check the list of previously published workshop image URLs.");
console.log(`Verified ${count} legacy workshop images at their original URLs and sizes.`);
