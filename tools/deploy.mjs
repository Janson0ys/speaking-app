// Publishes site/ to the gh-pages branch of this repository's "origin" remote, which GitHub Pages serves.
// That branch holds nothing but the published copy, so each run replaces it.
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const git = (cwd, ...args) => execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "inherit"] }).toString().trim();

const root = join(import.meta.dirname, "..");
const remote = git(root, "remote", "get-url", "origin");
const author = [`user.name=${git(root, "config", "user.name")}`, `user.email=${git(root, "config", "user.email")}`];
const source = git(root, "rev-parse", "--short", "HEAD");

const copy = mkdtempSync(join(tmpdir(), "speaking-app-pages-"));
try {
  cpSync(join(root, "site"), copy, { recursive: true });
  writeFileSync(join(copy, ".nojekyll"), ""); // tells GitHub Pages to serve the files as they are
  git(copy, "init", "--quiet", "--initial-branch", "gh-pages");
  git(copy, "add", "--all");
  git(copy, "-c", author[0], "-c", author[1], "commit", "--quiet", "-m", `Publish site from ${source}`);
  git(copy, "push", "--force", remote, "gh-pages");
  console.log(`published site/ to the gh-pages branch of ${remote}`);
} finally {
  rmSync(copy, { recursive: true, force: true });
}
