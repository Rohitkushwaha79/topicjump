import { build } from "esbuild";
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { crc32, deflateSync } from "node:zlib";

rmSync("dist", { recursive: true, force: true });
mkdirSync("dist", { recursive: true });
const common = { bundle: true, target: "chrome123", platform: "browser", legalComments: "none", logLevel: "info", outdir: "dist" };
await build({ ...common, format: "esm", entryPoints: { background: "src/background.ts", panel: "src/panel/panel.ts", reader: "src/reader/reader.ts" } });
await build({ ...common, format: "iife", entryPoints: { content: "src/content/content.ts" } });
for (const f of ["manifest.json", "panel/panel.html", "panel/panel.css", "reader/reader.html", "reader/reader.css"]) cpSync(`src/${f}`, `dist/${f.split("/").pop()}`);
const pdfjs = "node_modules/pdfjs-dist";
cpSync(`${pdfjs}/legacy/build/pdf.worker.min.mjs`, "dist/pdf.worker.min.mjs");
for (const f of ["cmaps", "standard_fonts", "wasm", "iccs", "LICENSE"]) cpSync(`${pdfjs}/${f}`, `dist/pdfjs/${f}`, { recursive: true });
for (const size of [16, 48, 128]) writeFileSync(`dist/icon${size}.png`, icon(size));

// Icon: three outline lines on a teal square, the middle one highlighted.
function icon(n) {
  const lines = [[0.2, 0.32, 0.8], [0.42, 0.58, 0.8], [0.68, 0.8, 0.6]];
  const rows = [];
  for (let y = 0; y < n; y++) {
    const row = [0];
    for (let x = 0; x < n; x++) {
      const u = (x + 0.5) / n, v = (y + 0.5) / n;
      const line = lines.findIndex(([top, bottom, end]) => v > top && v < bottom && u > 0.2 && u < end);
      row.push(...(line === 1 ? [255, 224, 102, 255] : line >= 0 ? [255, 255, 255, 255] : [11, 95, 89, 255]));
    }
    rows.push(Buffer.from(row));
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(n, 0);
  header.writeUInt32BE(n, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([signature, chunk("IHDR", header), chunk("IDAT", deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]);
}
