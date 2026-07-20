import { cp, mkdir, rm, symlink } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const exportRoot = path.join(root, "export");
const stageRoot = path.join(tmpdir(), `handwave-export-${process.pid}`);
const app = path.join(stageRoot, "Handwave.app");
const contents = path.join(app, "Contents");
const resources = path.join(contents, "Resources");
const bundledApp = path.join(resources, "app");
const nodeSource = process.execPath;
const nodeDestination = path.join(resources, "node");

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", stdio: "inherit", ...options });
  if (result.status !== 0) throw new Error(`${command} failed with status ${result.status}`);
}

run("npm", ["run", "build"], { cwd: root });
await rm(stageRoot, { recursive: true, force: true });
await mkdir(exportRoot, { recursive: true });
await rm(path.join(exportRoot, "Handwave.app"), { recursive: true, force: true });
await mkdir(path.join(contents, "MacOS"), { recursive: true });
await mkdir(bundledApp, { recursive: true });
await cp(path.join(root, "packaging", "Info.plist"), path.join(contents, "Info.plist"));
await cp(path.join(root, "packaging", "Handwave"), path.join(contents, "MacOS", "Handwave"));
await cp(path.join(root, "dist"), path.join(bundledApp, "dist"), { recursive: true });
await mkdir(path.join(bundledApp, "scripts"), { recursive: true });
await cp(path.join(root, "scripts", "start-export.mjs"), path.join(bundledApp, "scripts", "start-export.mjs"));

run("lipo", [nodeSource, "-thin", "arm64", "-output", nodeDestination]);
run("chmod", ["+x", path.join(contents, "MacOS", "Handwave"), nodeDestination]);
run("plutil", ["-lint", path.join(contents, "Info.plist")]);
spawnSync("xattr", ["-cr", app]);
run("codesign", ["--force", "--deep", "--sign", "-", app]);
run("codesign", ["--verify", "--deep", "--strict", "--verbose=2", app]);

const zip = path.join(exportRoot, "Handwave-macOS-arm64.zip");
await rm(zip, { force: true });
run("ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", app, zip]);
await symlink("/Applications", path.join(stageRoot, "Applications"));
const dmg = path.join(exportRoot, "Handwave-macOS-arm64.dmg");
await rm(dmg, { force: true });
run("hdiutil", ["create", "-volname", "Handwave", "-srcfolder", stageRoot, "-ov", "-format", "UDZO", dmg]);
await rm(stageRoot, { recursive: true, force: true });
console.log(`Exported ${dmg}`);
console.log(`Archive ${zip}`);
