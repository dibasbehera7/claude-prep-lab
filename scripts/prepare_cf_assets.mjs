#!/usr/bin/env node
/**
 * Build script for Cloudflare Workers Static Assets.
 * Copies static/, read-only data/, and optional prebuilt output/ files into dist/.
 * Zero external dependencies.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DIST = path.join(ROOT, "dist");

const ALLOWED_OUTPUTS = [
  "Claude_Certs_Progress_Tracker.xlsx",
  "Claude_Certs_Cheat_Sheet.docx",
];

function copyDir(src, dest) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDir(srcPath, destPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function copyFileIfExists(src, dest) {
  if (!fs.existsSync(src)) return false;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
  return true;
}

fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(DIST, { recursive: true });

// 1. Frontend static files -> dist/
copyDir(path.join(ROOT, "static"), DIST);

// 2. Read-only metadata & question bank -> dist/data/
for (const file of ["certs.json", "config.json", "study_plan.json"]) {
  copyFileIfExists(path.join(ROOT, "data", file), path.join(DIST, "data", file));
}
copyDir(path.join(ROOT, "data", "questions"), path.join(DIST, "data", "questions"));

// 3. Optional pre-generated exports -> dist/output/
for (const file of ALLOWED_OUTPUTS) {
  copyFileIfExists(path.join(ROOT, "output", file), path.join(DIST, "output", file));
}

console.log(`Prepared Cloudflare assets in ${DIST}`);
