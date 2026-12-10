// Builds hero-standalone.html: one file, every asset inlined as a data: URI.
import { build } from 'esbuild';
import { readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const A = (p) => join(root, 'assets', p);
const uri = (file, mime) => `data:${mime};base64,${readFileSync(file).toString('base64')}`;

// ambient loop -> mp3
const wav = A('ambient.wav'), mp3 = A('ambient.mp3');
if (!existsSync(mp3) || statSync(mp3).mtimeMs < statSync(wav).mtimeMs) {
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', wav, '-codec:a', 'libmp3lame', '-b:a', '128k', mp3]);
}

const bundle = await build({
  entryPoints: [join(root, 'src/engine.js')],
  bundle: true, minify: true, format: 'iife', globalName: 'ArborEngine',
  target: ['es2019'], write: false, legalComments: 'none',
});
const engine = bundle.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');

const assets = {
  atlas: uri(A('atlas.png'), 'image/png'),
  atlasInfo: JSON.parse(readFileSync(A('atlas.json'), 'utf8')),
  terrain: uri(A('terrain.png'), 'image/png'),
  rays: [0, 1, 2].map((i) => uri(A(`ray${i}.png`), 'image/png')),
  dust: uri(A('dust.png'), 'image/png'),
  audio: uri(mp3, 'audio/mpeg'),
};
const fonts = join(root, 'node_modules/@fontsource');
const page = readFileSync(join(root, 'src/page.html'), 'utf8')
  .replace('%%FONT_ANTONIO%%', () => uri(join(fonts, 'antonio/files/antonio-latin-400-normal.woff2'), 'font/woff2'))
  .replace('%%FONT_MANROPE_400%%', () => uri(join(fonts, 'manrope/files/manrope-latin-400-normal.woff2'), 'font/woff2'))
  .replace('%%FONT_MANROPE_500%%', () => uri(join(fonts, 'manrope/files/manrope-latin-500-normal.woff2'), 'font/woff2'))
  .replace('%%ASSETS%%', () => JSON.stringify(assets))
  .replace('%%ENGINE%%', () => engine);

const out = join(root, 'hero-standalone.html');
writeFileSync(out, page);
writeFileSync(join(root, 'index.html'), page);           // GitHub Pages entry point
console.log(`hero-standalone.html  ${(page.length / 1024 / 1024).toFixed(2)} MB  (engine ${(engine.length / 1024).toFixed(0)} KB)`);
