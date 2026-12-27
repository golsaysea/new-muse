// Builds macOS release disk images (Apple Silicon arm64 and Intel x64): New-muse-<version>-mac-<arch>.dmg + .sha256.
// Usage: node scripts/package-mac.mjs [--arch=arm64|x64|all]   (run `npm run build` first; requires macOS sips/iconutil/hdiutil)
import { packager } from "@electron/packager";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform !== "darwin") {
  throw new Error("package:mac must run on macOS (needs sips, iconutil, and hdiutil)");
}

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const version = pkg.version;
const out = path.join(root, "release");
const work = path.join(out, "mac-work");

const archArg = process.argv.find((a) => a.startsWith("--arch="))?.split("=")[1] ?? "all";
const arches = archArg === "all" ? ["arm64", "x64"] : archArg === "arm64" || archArg === "x64" ? [archArg] : null;
if (!arches) throw new Error(`Unsupported --arch=${archArg}; expected arm64, x64, or all`);

for (const f of ["dist/main/main.cjs", "dist/main/preload.cjs", "dist/renderer/index.html", "dist/renderer/probe.html"]) {
  if (!fs.existsSync(path.join(root, f))) throw new Error(`Missing ${f} — run npm run build first`);
}

fs.rmSync(work, { recursive: true, force: true });
for (const f of fs.existsSync(out) ? fs.readdirSync(out) : []) {
  if (/^New-muse-.*-mac-(arm64|x64)\.dmg(\.sha256)?$/.test(f)) fs.rmSync(path.join(out, f), { force: true });
}
fs.mkdirSync(work, { recursive: true });

// Generate icon.icns cleanly from the 1024x1024 PNG using macOS sips + iconutil.
const iconSrc = path.join(root, "resources", "icon.png");
const iconsetDir = path.join(work, "icon.iconset");
const icnsPath = path.join(work, "icon.icns");
fs.mkdirSync(iconsetDir, { recursive: true });
for (const [size, suffix] of [
  [16, "16x16"],
  [32, "16x16@2x"],
  [32, "32x32"],
  [64, "32x32@2x"],
  [128, "128x128"],
  [256, "128x128@2x"],
  [256, "256x256"],
  [512, "256x256@2x"],
  [512, "512x512"],
  [1024, "512x512@2x"],
]) {
  execFileSync("sips", ["-z", String(size), String(size), iconSrc, "--out", path.join(iconsetDir, `icon_${suffix}.png`)], { stdio: "ignore" });
}
execFileSync("iconutil", ["-c", "icns", iconsetDir, "-o", icnsPath], { stdio: "inherit" });

const cliStage = path.join(work, "cli-stage", "cli");
fs.mkdirSync(cliStage, { recursive: true });
for (const f of ["new-muse.mjs", "new-muse"]) {
  fs.writeFileSync(path.join(cliStage, f), fs.readFileSync(path.join(root, "cli", f), "utf8").replace(/\r?\n/g, "\n"), { mode: 0o755 });
}
const cliVersion = /^export const VERSION = "([^"]+)";$/m.exec(fs.readFileSync(path.join(cliStage, "new-muse.mjs"), "utf8"))?.[1];
if (cliVersion !== version) throw new Error(`cli/new-muse.mjs says version ${cliVersion}, package.json says ${version}`);

const keep = [/^\/package\.json$/, /^\/dist(\/|$)/, /^\/resources(\/|$)/, /^\/LICENSES(\/|$)/];
const results = [];

for (const arch of arches) {
  const pkgOut = path.join(work, `pkg-${arch}`);
  const [appOutDir] = await packager({
    dir: root,
    name: "New-muse",
    executableName: "New-muse",
    platform: "darwin",
    arch,
    out: pkgOut,
    overwrite: true,
    asar: true,
    prune: false,
    appBundleId: "io.github.golsaysea.new-muse",
    appCategoryType: "public.app-category.productivity",
    appVersion: version,
    appCopyright: "© 2026 New-muse Contributors",
    extendInfo: {
      NSMicrophoneUsageDescription:
        "New-muse only accesses the microphone when you explicitly confirm voice chat inside an active Muse or AI browser window.",
    },
    icon: icnsPath,
    extraResource: ["resources/icon.png", "resources/tray.png", "LICENSES/muse2api.txt", "LICENSES/VibesAI-api.txt"].map((p) => path.join(root, p)).concat(cliStage),
    ignore: (p) => p !== "" && !keep.some((re) => re.test(p.replaceAll("\\", "/"))) && !/^\/(dist|resources|LICENSES)$/.test(p),
  });

  const appBundle = path.join(appOutDir, "New-muse.app");
  if (!fs.existsSync(appBundle)) throw new Error(`Missing New-muse.app in ${appOutDir}`);
  const cliDir = path.join(appBundle, "Contents", "Resources", "cli");
  for (const f of ["new-muse", "new-muse.mjs"]) {
    const p = path.join(cliDir, f);
    if (!fs.existsSync(p)) throw new Error(`Missing ${p}`);
    fs.chmodSync(p, 0o755);
  }

  // Build DMG with New-muse.app + Applications symlink.
  const dmgStage = path.join(work, `dmg-stage-${arch}`);
  fs.rmSync(dmgStage, { recursive: true, force: true });
  fs.mkdirSync(dmgStage, { recursive: true });
  execFileSync("ditto", [appBundle, path.join(dmgStage, "New-muse.app")], { stdio: "inherit" });
  fs.symlinkSync("/Applications", path.join(dmgStage, "Applications"));

  const dmgName = `New-muse-${version}-mac-${arch}.dmg`;
  const dmgPath = path.join(out, dmgName);
  // Spotlight (`mds`) on macOS runners can briefly lock freshly copied .app files; retry transient hdiutil busy errors.
  for (let attempt = 1; ; attempt++) {
    try {
      execFileSync("hdiutil", ["create", "-volname", "New-muse", "-srcfolder", dmgStage, "-ov", "-format", "UDZO", dmgPath], { stdio: "inherit" });
      break;
    } catch (err) {
      if (attempt >= 3) throw err;
      fs.rmSync(dmgPath, { force: true });
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2500 * attempt);
    }
  }

  const sha = createHash("sha256").update(fs.readFileSync(dmgPath)).digest("hex");
  fs.writeFileSync(`${dmgPath}.sha256`, `${sha}  ${dmgName}\n`);
  results.push({ arch, dmg: dmgPath, sha256: sha, bytes: fs.statSync(dmgPath).size });
}

console.log(JSON.stringify(results, null, 2));
