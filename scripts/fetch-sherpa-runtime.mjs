import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SHERPA_VERSION = '2.0.4';

const PLATFORM_PACKAGES = {
  'win32-x64': 'sherpa-onnx-win-x64',
  'win32-arm64': 'sherpa-onnx-win-arm64',
  'darwin-arm64': 'sherpa-onnx-darwin-arm64',
  'darwin-x64': 'sherpa-onnx-darwin-x64',
  'linux-x64': 'sherpa-onnx-linux-x64',
  'linux-arm64': 'sherpa-onnx-linux-arm64',
};

const EXPECTED_PRIMARY = {
  win32: 'sherpa-onnx-c-api.dll',
  darwin: 'libsherpa-onnx-c-api.dylib',
  linux: 'libsherpa-onnx-c-api.so',
};

const force = process.argv.includes('--force');
const platformKey = `${process.platform}-${process.arch}`;
const pkgName = PLATFORM_PACKAGES[platformKey];
const primaryLib = EXPECTED_PRIMARY[process.platform];
const destDir = path.resolve(process.cwd(), 'src-tauri', 'resources', 'sherpa');

fs.mkdirSync(destDir, { recursive: true });

if (!pkgName || !primaryLib) {
  console.warn(
    `[fetch-sherpa] Plataforma ${platformKey} sem binário pré-compilado Sherpa-ONNX v${SHERPA_VERSION}; o app usará voz do sistema como fallback.`,
  );
  process.exit(0);
}

const primaryPath = path.join(destDir, primaryLib);
if (!force && fs.existsSync(primaryPath) && fs.statSync(primaryPath).size > 100_000) {
  console.log(`[fetch-sherpa] Runtime nativo já presente: ${primaryLib}`);
  process.exit(0);
}

const tarballUrl = `https://registry.npmjs.org/${pkgName}/-/${pkgName}-${SHERPA_VERSION}.tgz`;
console.log(`[fetch-sherpa] Baixando ${pkgName}@${SHERPA_VERSION} (${platformKey})...`);

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'boodfy-sherpa-'));
const tgzPath = path.join(tmpDir, `${pkgName}.tgz`);

try {
  const res = await fetch(tarballUrl);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ao baixar ${tarballUrl}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(tgzPath, buf);

  execFileSync('tar', ['-xzf', tgzPath, '-C', tmpDir], { stdio: 'inherit' });

  const pkgDir = path.join(tmpDir, 'package');
  if (!fs.existsSync(pkgDir)) {
    throw new Error('Estrutura inesperada no pacote Sherpa-ONNX.');
  }

  // Remove old native libs from other platforms before copying current platform libs
  for (const existing of fs.readdirSync(destDir)) {
    if (existing === '.gitkeep') continue;
    fs.rmSync(path.join(destDir, existing), { force: true });
  }

  const isNativeLib = (name) => {
    if (process.platform === 'win32') return name.toLowerCase().endsWith('.dll');
    if (process.platform === 'darwin') return name.endsWith('.dylib');
    return name.endsWith('.so') || /\.so(\.\d+)+$/.test(name);
  };

  let copied = 0;
  for (const entry of fs.readdirSync(pkgDir)) {
    if (!isNativeLib(entry)) continue;
    const src = path.join(pkgDir, entry);
    const stat = fs.lstatSync(src);
    const resolvedSrc = stat.isSymbolicLink() ? fs.realpathSync(src) : src;
    if (!fs.statSync(resolvedSrc).isFile()) continue;
    fs.copyFileSync(resolvedSrc, path.join(destDir, entry));
    copied += 1;
  }

  if (copied === 0 || !fs.existsSync(primaryPath)) {
    throw new Error(`Biblioteca principal ${primaryLib} não encontrada em ${pkgName}.`);
  }

  console.log(`[fetch-sherpa] ${copied} biblioteca(s) nativa(s) instalada(s) em src-tauri/resources/sherpa.`);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
