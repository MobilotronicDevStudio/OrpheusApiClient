import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const APP_ROOT = path.join(__dirname, '../..');
export const VITE_DEV_SERVER_URL = process.env['VITE_DEV_SERVER_URL'];
export const MAIN_DIST = path.join(APP_ROOT, 'dist-electron/main');
export const RENDERER_DIST = path.join(APP_ROOT, 'dist');
export const PRELOAD_DIST = path.join(APP_ROOT, 'dist-electron/preload');

export const VITE_PUBLIC = VITE_DEV_SERVER_URL 
  ? path.join(APP_ROOT, 'src/media-assets') 
  : RENDERER_DIST;

process.env.APP_ROOT = APP_ROOT;
process.env.VITE_PUBLIC = VITE_PUBLIC;
