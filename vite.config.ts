import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig, type Plugin } from 'vite';

const pkg = JSON.parse(
  fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8'),
) as { version: string };

function getGitShortCommit(): string {
  try {
    return execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
  } catch {
    return 'local';
  }
}

function injectPrecacheManifest(): Plugin {
  return {
    name: 'inject-precache-manifest',
    apply: 'build',
    closeBundle() {
      const distDir = path.resolve(process.cwd(), 'dist');
      const swPath = path.join(distDir, 'sw.js');
      if (!fs.existsSync(swPath)) return;

      const assets: string[] = ['./', './index.html', './manifest.webmanifest'];
      const walk = (dir: string, prefix = '') => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
          if (entry.isDirectory()) {
            if (entry.name === 'audio') continue;
            walk(full, rel);
          } else if (
            entry.name !== 'sw.js' &&
            entry.name !== 'index.html' &&
            entry.name !== 'manifest.webmanifest' &&
            !entry.name.endsWith('.map')
          ) {
            assets.push(`./${rel}`);
          }
        }
      };
      walk(distDir);

      const content = fs.readFileSync(swPath, 'utf8');
      const updated = content.replace(
        '/*__PRECACHE_URLS__*/[]',
        JSON.stringify(assets),
      );
      fs.writeFileSync(swPath, updated, 'utf8');
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [tailwindcss(), injectPrecacheManifest()],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __APP_COMMIT__: JSON.stringify(getGitShortCommit()),
  },
});
