import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const outFile = path.resolve('.tmp-tests/core-algorithms.test.mjs');
fs.mkdirSync(path.dirname(outFile), { recursive: true });

await build({
  entryPoints: [path.resolve('tests/core-algorithms.test.ts')],
  outfile: outFile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  sourcemap: 'inline',
  alias: {
    '@': path.resolve('src'),
  },
});

try {
  execFileSync(process.execPath, ['--test', outFile], { stdio: 'inherit' });
} finally {
  fs.rmSync(path.dirname(outFile), { recursive: true, force: true });
}
