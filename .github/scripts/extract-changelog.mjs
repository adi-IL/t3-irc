#!/usr/bin/env node
import { readFileSync } from "node:fs";

const [rawTag, changelogPath = "CHANGELOG.md"] = process.argv.slice(2);

if (!rawTag) {
	console.error("usage: extract-changelog.mjs <tag-or-version> [changelog-path]");
	process.exit(1);
}

const match = /^v?(\d+\.\d+\.\d+)$/.exec(rawTag);
if (!match) {
	console.error(`error: invalid version or tag "${rawTag}" (expected vMAJOR.MINOR.PATCH or MAJOR.MINOR.PATCH)`);
	process.exit(1);
}

const version = match[1];
const escapedVersion = version.replaceAll(".", "\\.");
const targetHeading = new RegExp(`^##\\s+(?:\\[)?${escapedVersion}(?:\\])?(?:\\s|\\(|$)`);

let content;
try {
	content = readFileSync(changelogPath, "utf8");
} catch (error) {
	console.error(`error: could not read ${changelogPath}: ${error.message}`);
	process.exit(1);
}

const lines = content.split(/\r?\n/);
const startIndex = lines.findIndex(line => targetHeading.test(line));
if (startIndex === -1) {
	console.error(`error: ${changelogPath} has no section for version ${version}`);
	process.exit(1);
}

const section = [];
let inFence = false;
for (let i = startIndex + 1; i < lines.length; i += 1) {
	const line = lines[i];
	if (/^```/.test(line)) {
		inFence = !inFence;
	} else if (!inFence && /^##\s/.test(line)) {
		break;
	}
	section.push(line);
}

while (section.length > 0 && section[0].trim() === "") section.shift();
while (section.length > 0 && section[section.length - 1].trim() === "") section.pop();

if (section.length === 0) {
	console.error(`error: ${changelogPath} section for version ${version} is empty`);
	process.exit(1);
}

process.stdout.write(`${section.join("\n")}\n`);
