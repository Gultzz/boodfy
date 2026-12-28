import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const isWin = process.platform === 'win32';
const pathSep = isWin ? ';' : ':';
const cargoBin = path.join(os.homedir(), '.cargo', 'bin');
const cargoExe = path.join(cargoBin, isWin ? 'cargo.exe' : 'cargo');

const env = { ...process.env };
const currentPath = env.PATH || env.Path || '';

if (fs.existsSync(cargoExe)) {
  const entries = currentPath.split(pathSep).filter(Boolean);
  const alreadyPresent = entries.some((entry) =>
    isWin ? entry.toLowerCase() === cargoBin.toLowerCase() : entry === cargoBin,
  );
  if (!alreadyPresent) {
    const nextPath = `${cargoBin}${pathSep}${currentPath}`;
    env.PATH = nextPath;
    if (isWin) env.Path = nextPath;
  }
}

const tauriArgs = process.argv.slice(2);
const cmdName = tauriArgs[0] || '';

// Auto-fetch platform-native Sherpa-ONNX runtime if missing before dev/build
if (cmdName === 'dev' || cmdName === 'build') {
  const fetchScript = path.resolve(process.cwd(), 'scripts', 'fetch-sherpa-runtime.mjs');
  if (fs.existsSync(fetchScript)) {
    const res = spawnSync(process.execPath, [fetchScript], { stdio: 'inherit', env });
    if (res.status !== 0) {
      console.warn('[run-tauri] Aviso: não foi possível baixar o runtime Sherpa-ONNX agora; continuando.');
    }
  }
}

const localTauriBin = path.resolve(
  process.cwd(),
  'node_modules',
  '.bin',
  isWin ? 'tauri.cmd' : 'tauri',
);

if (!fs.existsSync(localTauriBin)) {
  console.error('CLI do Tauri não encontrada em node_modules/.bin. Execute: npm install');
  process.exit(1);
}

const child = isWin
  ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', localTauriBin, ...tauriArgs], {
      stdio: 'inherit',
      env,
      windowsHide: false,
    })
  : spawn(localTauriBin, tauriArgs, {
      stdio: 'inherit',
      env,
    });

child.on('error', (err) => {
  console.error('Falha ao iniciar o Tauri CLI:', err.message);
  process.exit(1);
});

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
  } else {
    process.exit(code ?? 0);
  }
});
