import fs from 'node:fs';
import path from 'node:path';

const rawVersion = (process.argv[2] || '').trim().replace(/^v/i, '');
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(rawVersion)) {
  console.error('Uso: npm run version:set -- <versao>  (ex: npm run version:set -- 2.0.0)');
  process.exit(1);
}

const root = process.cwd();

// 1. package.json
const pkgPath = path.join(root, 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
pkg.version = rawVersion;
fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf-8');

// 2. package-lock.json (keeps `npm ci` in GitHub Actions in sync)
const lockPath = path.join(root, 'package-lock.json');
if (fs.existsSync(lockPath)) {
  const lock = JSON.parse(fs.readFileSync(lockPath, 'utf-8'));
  lock.version = rawVersion;
  if (lock.packages && lock.packages['']) {
    lock.packages[''].version = rawVersion;
  }
  fs.writeFileSync(lockPath, JSON.stringify(lock, null, 2) + '\n', 'utf-8');
}

// 3. src-tauri/tauri.conf.json
const tauriConfPath = path.join(root, 'src-tauri', 'tauri.conf.json');
const tauriConf = JSON.parse(fs.readFileSync(tauriConfPath, 'utf-8'));
tauriConf.version = rawVersion;
fs.writeFileSync(tauriConfPath, JSON.stringify(tauriConf, null, 2) + '\n', 'utf-8');

// 4. src-tauri/Cargo.toml
const cargoPath = path.join(root, 'src-tauri', 'Cargo.toml');
const cargoRaw = fs.readFileSync(cargoPath, 'utf-8');
const cargoUpdated = cargoRaw.replace(
  /(\[package\][\s\S]*?^version\s*=\s*")[^"]+(")/m,
  `$1${rawVersion}$2`,
);
fs.writeFileSync(cargoPath, cargoUpdated, 'utf-8');

// 5. src-tauri/Cargo.lock
const cargoLockPath = path.join(root, 'src-tauri', 'Cargo.lock');
if (fs.existsSync(cargoLockPath)) {
  const cargoLockRaw = fs.readFileSync(cargoLockPath, 'utf-8');
  const cargoLockUpdated = cargoLockRaw.replace(
    /(name = "boodfy-rust"\r?\nversion = ")[^"]+(")/,
    `$1${rawVersion}$2`,
  );
  fs.writeFileSync(cargoLockPath, cargoLockUpdated, 'utf-8');
}

console.log(
  `Versão atualizada para ${rawVersion} em package.json, package-lock.json, src-tauri/tauri.conf.json, src-tauri/Cargo.toml e src-tauri/Cargo.lock.`,
);
