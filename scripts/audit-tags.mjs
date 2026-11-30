#!/usr/bin/env node
// Checks that every taggable resource in `terraform show -json` output
// carries the required tags (default: project, env, owner).
// Usage: node scripts/audit-tags.mjs <terraform-show.json> [project,env,owner]
import { readFileSync } from "node:fs";

const [file, keys = "project,env,owner"] = process.argv.slice(2);
if (!file) {
  console.error("usage: node scripts/audit-tags.mjs <terraform-show.json> [tag1,tag2,...]");
  process.exit(2);
}
const required = keys.split(",");
const text = readFileSync(file, "utf8").replace(/^\uFEFF/, ""); // PowerShell adds a BOM
const doc = JSON.parse(text);
const root = (doc.values ?? doc.planned_values)?.root_module;
if (!root) {
  console.error("No values / planned_values found. Use `terraform show -json` output.");
  process.exit(2);
}

const resources = [];
(function walk(m) {
  (m.resources ?? []).forEach((r) => resources.push(r));
  (m.child_modules ?? []).forEach(walk);
})(root);

let tagged = 0;
const notTaggable = new Set();
const bad = [];
for (const r of resources) {
  if (r.mode !== "managed") continue;
  if (!r.values || !("tags_all" in r.values)) {
    notTaggable.add(r.type);
    continue;
  }
  const tags = r.values.tags_all ?? {};
  const missing = required.filter((k) => !tags[k]);
  if (missing.length) bad.push(`${r.address}  missing: ${missing.join(", ")}`);
  else tagged++;
}

console.log(`Required tags: ${required.join(", ")}`);
console.log(`Taggable resources with all tags: ${tagged}`);
console.log(`Taggable resources MISSING tags:  ${bad.length}`);
bad.forEach((b) => console.log("  " + b));
console.log(`Resource types with no tag support (${notTaggable.size}): ${[...notTaggable].sort().join(", ") || "none"}`);
process.exit(bad.length ? 1 : 0);