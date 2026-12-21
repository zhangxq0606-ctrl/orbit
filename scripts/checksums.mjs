import { createHash } from "node:crypto";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";

const args = process.argv.slice(2);
let outPath = null;
const files = [];

for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg === "--out") {
    outPath = args[i + 1] ?? null;
    i += 1;
    continue;
  }
  if (arg.startsWith("--out=")) {
    outPath = arg.slice("--out=".length);
    continue;
  }
  files.push(arg);
}

if (files.length === 0) {
  console.error("Usage: node scripts/checksums.mjs [--out SHA256SUMS.txt] <file...>");
  process.exit(1);
}

const lines = [];
for (const file of files) {
  const full = resolve(file);
  const st = statSync(full);
  if (!st.isFile() || st.size === 0) {
    console.error(`无效产物文件：${full}`);
    process.exit(1);
  }
  const hash = createHash("sha256").update(readFileSync(full)).digest("hex");
  lines.push(`${hash}  ${basename(full)}`);
}

const content = `${lines.join("\n")}\n`;
if (outPath) {
  writeFileSync(resolve(outPath), content, "utf8");
}
process.stdout.write(content);
