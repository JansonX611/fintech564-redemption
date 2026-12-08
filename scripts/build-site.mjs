import { copyFile, mkdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = join(root, "dist");
const files = [
  ["web/index.html", "index.html"],
  ["web/investor.css", "investor.css"],
  ["web/verify.js", "verify.js"],
  ["web/vendor/ethers-6.17.0.umd.min.js", "ethers.js"],
  ["web/vendor/THIRD-PARTY-NOTICES.txt", "THIRD-PARTY-NOTICES.txt"],
  ["operator/index.html", "operator/index.html"],
  ["operator/style.css", "style.css"],
  ["operator/batches.js", "batches.js"],
  ["operator/app.js", "app.js"],
];

for (const [source] of files) {
  if (!(await stat(join(root, source))).isFile()) throw new Error(`Missing site file: ${source}`);
}

for (const [source, target] of files) {
  const destination = join(output, target);
  await mkdir(dirname(destination), { recursive: true });
  await copyFile(join(root, source), destination);
}

console.log(`Built the investor page (/) and operator workspace (/operator/) in ${output}.`);
