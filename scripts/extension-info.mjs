import { readFile, writeFile } from "node:fs/promises";

const [file, action, from] = process.argv.slice(2);
const info = JSON.parse(await readFile(file, "utf8"));

if (action === "signed-commit") {
  if (info.firefox?.signed === true && /^[0-9a-f]{40}$/.test(info.firefox.commit ?? "")) console.log(info.firefox.commit);
  process.exit(0);
}

if (action === "signed") info.firefox = { ...info.firefox, signed: true, commit: from ?? "" };
else if (action === "copy-firefox" && from) {
  const { version, signed, commit } = JSON.parse(await readFile(from, "utf8")).firefox;
  info.firefox = { ...info.firefox, version, signed, commit };
}
else {
  console.error(`usage: extension-info.mjs <file> signed <commit> | signed-commit | copy-firefox <from>`);
  process.exit(2);
}

await writeFile(file, `${JSON.stringify(info, null, 2)}\n`);
