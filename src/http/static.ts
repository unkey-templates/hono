import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const publicDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../public');

function read(file: string): string {
  return readFileSync(resolve(publicDir, file), 'utf8');
}

/** The demo page, read once at startup. */
export const demoPage = read('index.html');

export const demoAssets = {
  '/demo/app.css': { body: read('app.css'), type: 'text/css; charset=utf-8' },
  '/demo/app.js': { body: read('app.js'), type: 'text/javascript; charset=utf-8' },
};
