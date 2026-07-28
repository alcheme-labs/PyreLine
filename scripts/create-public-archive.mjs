import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const revision = process.argv[2] ?? "HEAD";
const shortRevision = execFileSync(
  "git",
  ["rev-parse", "--short=12", revision],
  { cwd: root, encoding: "utf8" },
).trim();
const stamp = new Date().toISOString().replaceAll(/[:.]/g, "-");
const output = join(
  root,
  ".public-release",
  `pyreline-source-${shortRevision}-${stamp}.tar.gz`,
);

mkdirSync(dirname(output), { recursive: true });
execFileSync(
  "git",
  ["archive", "--format=tar.gz", `--output=${output}`, revision],
  { cwd: root, stdio: "inherit" },
);

console.log(output);
