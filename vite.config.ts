import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(({command}) => {
  return {
    base: command === 'build' ? '/waypost/' : '/',
    plugins: [
      react(),
      tailwindcss(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Also bundles php/ backend files and non-sensitive
      // first-run seed JSON (never admin.json/sessions.json) into dist/php/.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }

          const phpSrc = path.resolve(__dirname, 'php');
          const phpDist = path.resolve(distDir, 'php');
          if (fs.existsSync(distDir) && fs.existsSync(phpSrc)) {
            fs.mkdirSync(phpDist, {recursive: true});
            for (const fileName of ['api.php', '.htaccess']) {
              const from = path.join(phpSrc, fileName);
              if (fs.existsSync(from)) {
                fs.copyFileSync(from, path.join(phpDist, fileName));
              }
            }
          }

          // Place initial seed files in php/seed/ so php/api.php creates
          // php/data/*.json only on first run and FTP deploys never overwrite
          // live production data or credentials.
          const dataSrc = path.resolve(__dirname, 'data');
          const seedDist = path.resolve(phpDist, 'seed');
          if (fs.existsSync(distDir) && fs.existsSync(dataSrc)) {
            fs.mkdirSync(seedDist, {recursive: true});
            for (const fileName of ['members.json', 'walks.json', 'routes.json']) {
              const from = path.join(dataSrc, fileName);
              if (fs.existsSync(from)) {
                fs.copyFileSync(from, path.join(seedDist, fileName));
              }
            }
          }
        },
      },
    ],
    // Pre-bundle pre-installed React hook libraries at boot so lazy discovery
    // with HMR disabled cannot split React across mismatched .vite/deps hashes.
    optimizeDeps: {
      include: ['react', 'react-dom', 'react-dom/client', 'lucide-react'],
    },
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
