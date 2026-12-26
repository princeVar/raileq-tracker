/**
 * Copies the single-source-of-truth web app files into Android assets/www
 * and generates Android launcher icon mipmaps.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WWW_DIR = path.join(ROOT, 'android', 'app', 'src', 'main', 'assets', 'www');
const RES_DIR = path.join(ROOT, 'android', 'app', 'src', 'main', 'res');

function copyRecursive(src, dest) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      copyRecursive(path.join(src, entry), path.join(dest, entry));
    }
  } else {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
}

// Clean & rebuild www/
fs.rmSync(WWW_DIR, { recursive: true, force: true });
fs.mkdirSync(WWW_DIR, { recursive: true });

for (const item of ['index.html', 'manifest.webmanifest', 'css', 'js', 'assets']) {
  copyRecursive(path.join(ROOT, item), path.join(WWW_DIR, item));
}

// Copy launcher icons into Android mipmap densities
const icon192 = path.join(ROOT, 'assets', 'icon-192.png');
const icon512 = path.join(ROOT, 'assets', 'icon-512.png');
const mipmapTargets = [
  ['mipmap-mdpi', icon192],
  ['mipmap-hdpi', icon192],
  ['mipmap-xhdpi', icon192],
  ['mipmap-xxhdpi', icon512],
  ['mipmap-xxxhdpi', icon512]
];

for (const [folder, srcIcon] of mipmapTargets) {
  const targetDir = path.join(RES_DIR, folder);
  fs.mkdirSync(targetDir, { recursive: true });
  fs.copyFileSync(srcIcon, path.join(targetDir, 'ic_launcher.png'));
}

console.log('Synced web assets to android/app/src/main/assets/www and Android launcher icons.');
