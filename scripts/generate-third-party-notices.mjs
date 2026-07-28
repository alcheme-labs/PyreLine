import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const outputPath = join(root, "THIRD_PARTY_NOTICES.md");

const workspaceList = JSON.parse(
  execFileSync(
    "pnpm",
    ["list", "-r", "--prod", "--json", "--depth", "Infinity"],
    {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    },
  ),
);

const packages = new Map();
const unresolved = [];

function inferLicense(text) {
  if (/Apache License[\s\S]{0,120}Version 2\.0/i.test(text)) return "Apache-2.0";
  if (/Mozilla Public License[\s\S]{0,80}2\.0/i.test(text)) return "MPL-2.0";
  if (/GNU LESSER GENERAL PUBLIC LICENSE[\s\S]{0,120}Version 3/i.test(text)) {
    return "LGPL-3.0-or-later";
  }
  if (/GNU LESSER GENERAL PUBLIC LICENSE[\s\S]{0,120}Version 2\.1/i.test(text)) {
    return "LGPL-2.1-or-later";
  }
  if (/GNU GENERAL PUBLIC LICENSE[\s\S]{0,120}Version 3/i.test(text)) {
    return "GPL-3.0-or-later";
  }
  if (/Permission is hereby granted, free of charge/i.test(text)) return "MIT";
  if (/Permission to use, copy, modify, and\/or distribute this software/i.test(text)) {
    return "ISC";
  }
  if (/Redistribution and use in source and binary forms/i.test(text)) return "BSD";
  if (/The Unlicense|free and unencumbered software released into the public domain/i.test(text)) {
    return "Unlicense";
  }
  if (/Creative Commons Zero|CC0 1\.0/i.test(text)) return "CC0-1.0";
  if (/Blue Oak Model License[\s\S]{0,80}1\.0\.0/i.test(text)) return "BlueOak-1.0.0";
  return null;
}

function declaredLicense(pkg, packagePath) {
  let declared = pkg.license;
  if (declared && typeof declared === "object") declared = declared.type;
  if (!declared && Array.isArray(pkg.licenses)) {
    declared = pkg.licenses
      .map((entry) => (typeof entry === "string" ? entry : entry?.type))
      .filter(Boolean)
      .join(" OR ");
  }
  if (typeof declared === "string" && !/^SEE LICENSE IN /i.test(declared)) {
    return declared.trim();
  }

  const requested =
    typeof declared === "string"
      ? declared.replace(/^SEE LICENSE IN /i, "").trim()
      : null;
  const candidates = requested
    ? [requested]
    : ["LICENSE", "LICENSE.md", "LICENSE.txt", "LICENCE", "COPYING"];

  for (const candidate of candidates) {
    const licensePath = join(packagePath, candidate);
    if (!existsSync(licensePath)) continue;
    const inferred = inferLicense(readFileSync(licensePath, "utf8"));
    if (inferred) return inferred;
  }
  return null;
}

function visit(dependencies = {}) {
  for (const [dependencyName, dependency] of Object.entries(dependencies)) {
    if (!dependency || typeof dependency !== "object") continue;
    if (dependency.path && dependency.version && !String(dependency.version).startsWith("link:")) {
      const packageJsonPath = join(dependency.path, "package.json");
      if (!existsSync(packageJsonPath)) {
        unresolved.push(`${dependencyName}@${dependency.version}: package.json not found`);
      } else {
        const pkg = JSON.parse(readFileSync(packageJsonPath, "utf8"));
        const name = pkg.name ?? dependencyName;
        const version = pkg.version ?? dependency.version;
        const license = declaredLicense(pkg, dependency.path);
        if (!license) unresolved.push(`${name}@${version}: license not identified`);
        packages.set(`${name}@${version}`, { name, version, license });
      }
    }
    visit(dependency.dependencies);
  }
}

for (const workspace of workspaceList) visit(workspace.dependencies);

if (unresolved.length > 0) {
  throw new Error(`Third-party license review required:\n${unresolved.sort().join("\n")}`);
}

const rows = [...packages.values()].sort((a, b) =>
  `${a.name}@${a.version}`.localeCompare(`${b.name}@${b.version}`),
);

const markdown = `# Third-Party Software Notices

PyreLine is licensed under the Apache License 2.0. Its production dependencies are separate works distributed under their respective licenses. This inventory is generated from the installed production dependency graph locked by \`pnpm-lock.yaml\`; it does not replace the license texts supplied by each upstream package.

Binary distributors must also retain license and notice files shipped by bundled native libraries and must regenerate this inventory for the exact release artifact.

| Package | Version | Declared license |
| --- | --- | --- |
${rows.map(({ name, version, license }) => `| ${name.replaceAll("|", "\\|")} | ${version} | ${license.replaceAll("|", "\\|")} |`).join("\n")}
`;

writeFileSync(outputPath, markdown, "utf8");
console.log(`Wrote ${outputPath} with ${rows.length} production packages.`);
