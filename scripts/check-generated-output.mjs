import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { parse } from "parse5";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outputDirectory = path.join(projectRoot, "dist");
assert.ok(!(await readdir(outputDirectory)).includes("drafts"), "Development draft previews must never appear in production dist.");
const siteOrigin = "https://www.mmahad.com";
const sourceRepository = JSON.parse(await readFile(new URL("../src/data/source-repository.json", import.meta.url), "utf8"));
const rasterImageExtensions = new Set([".jpeg", ".jpg", ".png", ".webp"]);

function metaContent(html, property) {
  const tags = html.match(/<meta\b[^>]*>/gi) ?? [];

  for (const tag of tags) {
    const attributes = Object.fromEntries([...tag.matchAll(/([:\w-]+)\s*=\s*(["'])(.*?)\2/g)].map((match) => [match[1].toLowerCase(), match[3]]));

    if (attributes.property === property || attributes.name === property) return attributes.content;
  }

  return undefined;
}

async function assertOpenGraphMetadata(relativePath, expectedImage) {
  const outputPath = path.join(outputDirectory, relativePath);
  const html = await readFile(outputPath, "utf8");
  const label = path.relative(projectRoot, outputPath);
  const document = parse(html, {
    onParseError: ({ code }) => assert.notEqual(code, "duplicate-attribute", `${label} contains duplicate HTML attributes.`),
  });
  function checkImageLoading(node) {
    if (node.tagName === "img") {
      const attrs = Object.fromEntries(node.attrs.map(({ name, value }) => [name, value]));
      if (attrs.fetchpriority === "high") assert.notEqual(attrs.loading, "lazy", `${label} must load its high-priority image eagerly.`);
    }
    for (const child of node.childNodes ?? []) checkImageLoading(child);
  }
  checkImageLoading(document);
  const image = metaContent(html, "og:image");

  assert.equal(image, expectedImage, `${label} has the wrong og:image.`);

  const imageUrl = new URL(image);
  assert.equal(imageUrl.origin, siteOrigin, `${label} uses an OG image outside the canonical site.`);

  const assetPath = path.resolve(outputDirectory, `.${decodeURIComponent(imageUrl.pathname)}`);
  const assetRelativePath = path.relative(outputDirectory, assetPath);
  assert.ok(
    assetRelativePath && !assetRelativePath.startsWith(`..${path.sep}`) && !path.isAbsolute(assetRelativePath),
    `${label} has an unsafe OG image path.`
  );

  const metadata = await sharp(assetPath).metadata();
  assert.ok(metadata.width && metadata.height, `${label}'s OG image has no readable dimensions.`);
  assert.equal(metaContent(html, "og:image:width"), String(metadata.width), `${label} has an og:image:width that does not match the image file.`);
  assert.equal(metaContent(html, "og:image:height"), String(metadata.height), `${label} has an og:image:height that does not match the image file.`);
}

async function listFiles(directory) {
  const files = [];

  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await listFiles(entryPath)));
    else files.push(entryPath);
  }

  return files;
}

async function assertPrivateDataStaysServerSide() {
  if (sourceRepository.public) return;
  const textExtensions = new Set([".css", ".html", ".js", ".json", ".md", ".txt", ".xml"]);

  for (const outputPath of await listFiles(outputDirectory)) {
    if (!textExtensions.has(path.extname(outputPath))) continue;

    const output = await readFile(outputPath, "utf8");
    assert.ok(!output.includes(sourceRepository.url), `${path.relative(projectRoot, outputPath)} exposes the private repository URL.`);
  }
}

function assertJpegHasNoPrivateMetadata(buffer, label) {
  assert.ok(buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xd8, `${label} is not a valid JPEG.`);

  let offset = 2;
  while (offset + 4 <= buffer.length) {
    if (buffer[offset] !== 0xff) break;
    while (buffer[offset] === 0xff) offset += 1;

    const marker = buffer[offset];
    offset += 1;
    if (marker === 0xda || marker === 0xd9) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;

    const lengthOffset = offset;
    const length = buffer.readUInt16BE(lengthOffset);
    assert.ok(length >= 2 && lengthOffset + length <= buffer.length, `${label} has an invalid JPEG segment.`);

    const payload = buffer.subarray(lengthOffset + 2, lengthOffset + length);
    const isExif = marker === 0xe1 && payload.subarray(0, 6).equals(Buffer.from("Exif\0\0"));
    const isXmp = marker === 0xe1 && payload.subarray(0, 35).toString("ascii").includes("http://ns.adobe.com/xap/1.0/");
    const isExtendedXmp = marker === 0xe1 && payload.subarray(0, 45).toString("ascii").includes("http://ns.adobe.com/xmp/extension/");
    const isPhotoshop = marker === 0xed;

    assert.ok(!(isExif || isXmp || isExtendedXmp || isPhotoshop), `${label} contains publishable camera, XMP, or IPTC metadata.`);
    offset = lengthOffset + length;
  }
}

function assertPngHasNoPrivateMetadata(buffer, label) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  assert.ok(buffer.subarray(0, 8).equals(signature), `${label} is not a valid PNG.`);

  let offset = 8;
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const chunkType = buffer.subarray(offset + 4, offset + 8).toString("ascii");
    assert.ok(offset + length + 12 <= buffer.length, `${label} has an invalid PNG chunk.`);
    assert.notEqual(chunkType, "eXIf", `${label} contains publishable EXIF metadata.`);
    offset += length + 12;
    if (chunkType === "IEND") break;
  }
}

async function assertPublicImagesHaveNoPrivateMetadata() {
  const imagePaths = (await listFiles(outputDirectory)).filter((file) => rasterImageExtensions.has(path.extname(file).toLowerCase()));

  for (const imagePath of imagePaths) {
    const extension = path.extname(imagePath).toLowerCase();
    if (!rasterImageExtensions.has(extension)) continue;

    const image = await readFile(imagePath);
    const label = path.relative(projectRoot, imagePath);
    if (extension === ".png") assertPngHasNoPrivateMetadata(image, label);
    else if (extension === ".jpg" || extension === ".jpeg") assertJpegHasNoPrivateMetadata(image, label);

    const metadata = await sharp(image).metadata();
    for (const metadataType of ["exif", "iptc", "xmp"]) {
      assert.ok(!metadata[metadataType], `${label} exposes ${metadataType} metadata.`);
    }
  }
}

async function assertFaviconMetadata() {
  const expected = [
    { rel: "icon", href: "/favicon.ico?v=portrait-2", type: "image/x-icon", sizes: "16x16 32x32 48x48" },
    { rel: "icon", href: "/favicon-96x96.png?v=portrait", type: "image/png", sizes: "96x96" },
    { rel: "icon", href: "/favicon-48x48.png", type: "image/png", sizes: "48x48" },
    { rel: "icon", href: "/favicon-32x32.png", type: "image/png", sizes: "32x32" },
    { rel: "icon", href: "/favicon-16x16.png", type: "image/png", sizes: "16x16" },
    { rel: "apple-touch-icon", href: "/apple-touch-icon.png?v=portrait", type: undefined, sizes: "180x180" },
  ];
  for (const outputPath of (await listFiles(outputDirectory)).filter((file) => file.endsWith(".html"))) {
    const document = parse(await readFile(outputPath, "utf8"));
    const head = document.childNodes.find((node) => node.tagName === "html")?.childNodes.find((node) => node.tagName === "head");
    assert.ok(head, `${outputPath} has no head.`);
    const elements = head.childNodes.map((node) => ({
      tag: node.tagName,
      ...Object.fromEntries((node.attrs ?? []).map(({ name, value }) => [name, value])),
    }));
    // Astro's static redirect documents do not use the site's layouts.
    if (elements.some((element) => element.tag === "meta" && element["http-equiv"]?.toLowerCase() === "refresh")) continue;
    const icons = elements.filter((element) => element.tag === "link" && element.rel?.includes("icon"));
    assert.deepEqual(
      icons.map(({ rel, href, type, sizes }) => ({ rel, href, type, sizes })),
      expected,
      `${path.relative(projectRoot, outputPath)} must contain exactly the shared favicon set.`
    );
  }
}

async function assertIconPng(input, size, transparent, label, portrait = false) {
  const metadata = await sharp(input).metadata();
  assert.equal(metadata.format, "png", `${label} must be PNG.`);
  assert.equal(metadata.width, size, `${label} has the wrong width.`);
  assert.equal(metadata.height, size, `${label} has the wrong height.`);
  if (transparent) assert.ok(metadata.hasAlpha, `${label} must retain alpha transparency.`);
  const { data, info } = await sharp(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const alphaAt = (x, y) => data[(y * size + x) * info.channels + info.channels - 1];
  for (const [x, y] of [
    [0, 0],
    [size - 1, 0],
    [0, size - 1],
    [size - 1, size - 1],
  ]) {
    assert.equal(alphaAt(x, y), transparent ? 0 : 255, `${label} has the wrong corner transparency.`);
  }
  let visiblePixels = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const alpha = alphaAt(x, y);
      if (alpha > 16) visiblePixels++;
      if (!transparent) assert.equal(alpha, 255, `${label} must be fully opaque.`);
      else if (portrait) {
        const radius = Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2);
        if (radius < size / 2 - 1) assert.ok(alpha >= 240, `${label} has a gap inside the portrait.`);
        if (radius > size / 2 + 1) assert.ok(alpha <= 16, `${label} extends beyond the circular crop.`);
      } else if (x === 0 || y === 0 || x === size - 1 || y === size - 1) {
        assert.ok(alpha <= 16, `${label} clips visible artwork at its canvas edge.`);
      }
    }
  }
  assert.ok(visiblePixels > 0, `${label} has no visible artwork.`);
}

async function assertFaviconAssets() {
  // Keep the original monogram available as separate artwork.
  const svg = await readFile(path.join(outputDirectory, "brand/mahad-circle.svg"), "utf8");
  const mark = JSON.parse(await readFile(path.join(projectRoot, "design/favicon/mark.json"), "utf8"));
  assert.ok(Buffer.byteLength(svg) < 2048, "The monogram SVG must remain smaller than 2KB.");
  assert.match(svg, /viewBox="0 0 32 32"/);
  assert.equal((svg.match(/<path\b/g) ?? []).length, 4, "Preserve the four-stroke monogram.");
  assert.doesNotMatch(svg, /<(?:rect|image|script|filter|foreignObject|text|linearGradient|radialGradient)\b|(?:href|url\(|@import|font-)/i);
  const circleSource = await readFile(path.join(projectRoot, "design/favicon/circle.svg"), "utf8");
  assert.equal(svg, circleSource, "Export the selected circle without changing its geometry.");

  assert.match(svg, /<circle cx="16" cy="16" r="14\.5" fill="#171717" stroke="#fff" stroke-width="1"\/>/);
  assert.ok(svg.includes('transform="translate(4 3) scale(.75)"'));
  assert.ok(svg.includes('stroke="#fff" stroke-width="4"'));
  assert.deepEqual(
    [...svg.matchAll(/<path d="([^"]+)"/g)].map((match) => match[1]),
    mark.paths
  );
  const svgMetadata = await sharp(Buffer.from(svg)).metadata();
  assert.equal(svgMetadata.width, 32);
  assert.equal(svgMetadata.height, 32);

  const portrait = await readFile(path.join(outputDirectory, "brand/mahad-substack-512.png"));
  async function assertPortrait(input, size, name) {
    const kernel = size <= 48 ? sharp.kernel.mks2021 : sharp.kernel.lanczos3;
    const expected = await sharp(portrait).resize(size, size, { kernel }).raw().toBuffer();
    const actual = await sharp(input).raw().toBuffer();
    assert.ok(actual.equals(expected), `${name} must match the Substack portrait.`);
  }
  const ico = await readFile(path.join(outputDirectory, "favicon.ico"));
  assert.ok(ico.length >= 54, "The favicon ICO directory is truncated.");
  assert.equal(ico.readUInt16LE(0), 0);
  assert.equal(ico.readUInt16LE(2), 1);
  assert.equal(ico.readUInt16LE(4), 3, "The favicon ICO must have three frames.");
  for (const [index, size] of [16, 32, 48].entries()) {
    const entry = 6 + index * 16;
    assert.equal(ico[entry], size);
    assert.equal(ico[entry + 1], size);
    assert.equal(ico.readUInt16LE(entry + 6), 32);
    const length = ico.readUInt32LE(entry + 8);
    const offset = ico.readUInt32LE(entry + 12);
    assert.ok(offset >= 54 && length > 0 && offset + length <= ico.length, `Invalid ${size}px ICO frame bounds.`);
    const frame = ico.subarray(offset, offset + length);
    await assertIconPng(frame, size, true, `favicon.ico ${size}px frame`, true);
    await assertPortrait(frame, size, "favicon.ico");
    const file = `favicon-${size}x${size}.png`;
    assert.ok(frame.equals(await readFile(path.join(outputDirectory, file))), `${file} must match its ICO frame.`);
  }
  for (const [name, size, transparent] of [
    ["favicon-96x96.png", 96, true],
    ["apple-touch-icon.png", 180, false],
    ["brand/mahad-monogram-512.png", 512, true],
    ["brand/mahad-substack-512.png", 512, true],
  ]) {
    const input = path.join(outputDirectory, name);
    await assertIconPng(input, size, transparent, name, name === "favicon-96x96.png" || name === "brand/mahad-substack-512.png");
    if (name === "favicon-96x96.png") await assertPortrait(input, size, name);
  }
}

const defaultImage = "https://www.mmahad.com/images/mahad-southeast-asia.jpg";

for (const relativePath of [
  "404.html",
  "index.html",
  "blog/index.html",
  "contact/index.html",
  "education/index.html",
  "open-source/index.html",
  "teaching/index.html",
  "volunteering/index.html",
  "notes/index.html",
  "notes/courses/index.html",
  "notes/tags/index.html",
  "notes/topics/index.html",
]) {
  await assertOpenGraphMetadata(relativePath, defaultImage);
}

for (const [relativePath, expected] of [
  [
    "volunteering/open-source-connect-pakistan-2026/index.html",
    "https://www.mmahad.com/workshops/open-source-connect-pakistan-2026/open-source-connect-pakistan-community-group.jpeg",
  ],
  ["volunteering/hacktoberfest-lahore-2025/index.html", "https://www.mmahad.com/workshops/hacktoberfest-lahore-2025/whole-group-picture.jpg"],
  ["volunteering/gsoc-lgu-2025/index.html", "https://www.mmahad.com/workshops/gsoc-lgu-2025/full-group-picture.jpg"],
  [
    "volunteering/gsoc-unlocked-comsats-lahore-2026/index.html",
    "https://www.mmahad.com/workshops/gsoc-unlocked-comsats-lahore-2026/announcement.jpg",
  ],
]) {
  await assertOpenGraphMetadata(relativePath, expected);
}

// The email field must ship in HTML, without depending on a provider frame or scripts.
const signupPages = new Set(["index.html", "contact/index.html"]);
const expectedFrameSources = new Set();
for (const file of (await listFiles(outputDirectory)).filter((file) => file.endsWith(".html"))) {
  const relativePath = path.relative(outputDirectory, file);
  const html = await readFile(file, "utf8");
  const document = parse(html);
  const elements = [];
  function collectElements(node) {
    if (node.tagName) elements.push({ tag: node.tagName, ...Object.fromEntries(node.attrs.map(({ name, value }) => [name, value])) });
    for (const child of node.childNodes ?? []) collectElements(child);
  }
  collectElements(document);
  for (const frame of elements.filter((element) => element.tag === "iframe")) {
    const frameUrl = new URL(frame.src);
    assert.equal(frameUrl.origin, "https://docs.google.com", `${relativePath}: unexpected embedded content provider.`);
    assert.match(frameUrl.pathname, /^\/presentation\/d\/e\/[A-Za-z0-9_-]+\/pubembed$/, `${relativePath}: use a published Google Slides player.`);
    assert.ok(frame.title, `${relativePath}: embedded slides need an accessible title.`);
    expectedFrameSources.add(`${frameUrl.origin}${frameUrl.pathname}`);
  }
  const forms = elements.filter((element) => element.tag === "form" && element.action?.includes("substack.com"));
  assert.equal(forms.length, signupPages.has(relativePath) ? 1 : 0, `${relativePath}: unexpected newsletter placement.`);
  assert.ok(
    !elements.some((element) => element.tag === "iframe" && element.src?.includes("substack.com")),
    `${relativePath}: signup must not depend on an iframe.`
  );
  for (const form of forms) {
    assert.equal(form.action, "https://mmahad.substack.com/subscribe");
    assert.equal(form.method, "get");
    const email = elements.find((element) => element.tag === "input" && element.name === "email");
    assert.equal(email?.type, "email");
    assert.equal(email.required, "");
    assert.equal(email.autocomplete, "email");
    assert.ok(
      elements.some((element) => element.tag === "label" && element.for === email.id),
      `${relativePath}: email needs a visible label.`
    );
    assert.ok(
      elements.some((element) => element.id === form["aria-describedby"]),
      `${relativePath}: describe the Substack confirmation step.`
    );
    assert.ok(html.includes('href="https://mmahad.substack.com/subscribe"'), `${relativePath}: retain a direct Substack link.`);
  }
}
const generatedHeaders = await readFile(path.join(outputDirectory, "_headers"), "utf8");
const expectedFramePolicy = `frame-src ${expectedFrameSources.size > 0 ? [...expectedFrameSources].toSorted().join(" ") : "'none'"};`;
assert.ok(generatedHeaders.includes(expectedFramePolicy), "Only the published presentations used by the site may be embedded.");
assert.ok(generatedHeaders.includes("form-action 'self' https://mmahad.substack.com;"), "Only the selected publication may receive the signup form.");
assert.ok(generatedHeaders.includes("connect-src 'self';"), "Signup must not require client-side API access.");

await assertFaviconMetadata();
await assertFaviconAssets();
await assertPrivateDataStaysServerSide();
await assertPublicImagesHaveNoPrivateMetadata();

console.log(
  "Generated metadata and transparent favicon assets are valid, private configuration stays server-side, and images contain no identifying metadata."
);
