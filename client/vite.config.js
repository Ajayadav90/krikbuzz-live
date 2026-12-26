import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

function offlineShell() {
  return {
    name:'krikbuzz-offline-shell',
    apply:'build',
    enforce:'post',
    generateBundle(_options,bundle) {
      const assets=[...new Set(['/','/index.html','/manifest.webmanifest','/favicon.svg','/icon-192.png','/icon-512.png','/apple-touch-icon.png',
        ...Object.keys(bundle).filter(name=>name.endsWith('.js')||name.endsWith('.css')).map(name=>'/'+name)])].sort();
      const template=readFileSync(new URL('./src/lib/pwaWorkerTemplate.js',import.meta.url),'utf8');
      const version=createHash('sha256').update(JSON.stringify(assets)).update(template).digest('hex').slice(0,16);
      this.emitFile({type:'asset',fileName:'sw.js',source:template.replace('__CACHE_NAME__',JSON.stringify('krikbuzz-shell-'+version)).replace('__PRECACHE_ASSETS__',JSON.stringify(assets))});
    }
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), offlineShell()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:5000',
        changeOrigin: true,
      },
      '/ws': {
        target: 'ws://localhost:5000',
        ws: true,
        changeOrigin: true,
      },
    },
  },
});
