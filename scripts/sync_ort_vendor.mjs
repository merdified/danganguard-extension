import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const srcDir = path.join(repoRoot, "node_modules", "onnxruntime-web", "dist");
const extDir = path.join(repoRoot, "extension");
if (!fs.existsSync(extDir)) {
  throw new Error(`Missing extension directory: ${extDir}`);
}
const dstDir = path.join(extDir, "vendor", "ort");

const FILES = [
  "ort.webgpu.min.js",
  "ort-wasm-simd-threaded.asyncify.mjs",
  "ort-wasm-simd-threaded.asyncify.wasm",
];
const KEEP = new Set(FILES);

fs.mkdirSync(dstDir, { recursive: true });

for (const entry of fs.readdirSync(dstDir)) {
  if (!KEEP.has(entry)) {
    fs.unlinkSync(path.join(dstDir, entry));
    console.log(`removed stale ${entry}`);
  }
}

for (const name of FILES) {
  const src = path.join(srcDir, name);
  const dst = path.join(dstDir, name);
  if (!fs.existsSync(src)) {
    throw new Error(`Missing required ORT dist file: ${src}`);
  }
  fs.copyFileSync(src, dst);
  const size = fs.statSync(dst).size;
  console.log(`copied ${name} (${size} bytes)`);
}
