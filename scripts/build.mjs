// Bundles the server (with ws) into one file so Render needs no install step.
import { build } from 'esbuild';
await build({ entryPoints: ['src/server.mjs'], bundle: true, platform: 'node', target: 'node20', format: 'cjs',
  outfile: 'dist/server.js', external: ['bufferutil', 'utf-8-validate'] });
console.log('Built dist/server.js');
