"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const sourceRoot = path.join(root, "src");
const files = [];
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.isFile() && entry.name.endsWith(".js")) files.push(full);
  }
}
walk(sourceRoot);

test("all static relative imports in src resolve to existing modules", () => {
  const failures = [];
  for (const file of files) {
    const source = fs.readFileSync(file, "utf8");
    const pattern = /\brequire\s*\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g;
    for (const match of source.matchAll(pattern)) {
      try {
        require.resolve(match[1], { paths: [path.dirname(file)] });
      } catch (error) {
        failures.push(path.relative(root, file) + " -> " + match[1] + " (" + (error.code || error.message) + ")");
      }
    }
  }
  assert.deepEqual(failures, [], failures.join("\n"));
});
