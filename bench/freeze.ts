// Turns a saved HTML file into a frozen benchmark page, using the extension's own extractor.
// Usage: node bench/freeze.ts <html file> <name> <source url> <license>
import { readFileSync, writeFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { extractPage } from "../src/content/extract.ts";

const [file, name, url, license] = process.argv.slice(2) as [string, string, string, string];
// Scripts in the saved page are not run: JSDOM leaves them off by default.
const dom = new JSDOM(readFileSync(file));
const { page } = extractPage(dom.window.document, url);
writeFileSync(`bench/pages/${name}.json`, JSON.stringify({ license, retrieved: new Date().toISOString().slice(0, 10), ...page }, null, 1));
const words = page.blocks.reduce((n, b) => n + b.text.split(" ").length, 0);
console.log(`${name}: ${page.blocks.length} blocks, ${page.headings.length} headings, ${words} words${page.truncated ? ", TRUNCATED" : ""}`);
