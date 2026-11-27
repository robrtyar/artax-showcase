// Builds the static demo (no backend: API answers are mocked in the browser)
// into ./_site — the same folder GitHub Pages publishes.
//
//   npm run build:demo
//   npx vite preview --outDir _site   # or any static server
import { execSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';

const run = (cmd) => execSync(cmd, { stdio: 'inherit' });

rmSync('_site', { recursive: true, force: true });
run('npm run build:demo -w @artax/miniapp');
run('npm run build:demo -w @artax/admin');

for (const [app, dir] of [
  ['miniapp', 'driver'],
  ['admin', 'admin'],
]) {
  mkdirSync(`_site/${dir}`, { recursive: true });
  cpSync(`apps/${app}/dist-demo`, `_site/${dir}`, { recursive: true });
  if (existsSync(`_site/${dir}/preview.html`)) {
    renameSync(`_site/${dir}/preview.html`, `_site/${dir}/index.html`);
  }
}

cpSync('demo', '_site', { recursive: true });
writeFileSync('_site/.nojekyll', '');
console.log('Demo is ready in ./_site');
