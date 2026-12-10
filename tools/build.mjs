// Builds hero-standalone.html: one file, every asset inlined as a data: URI.
import { build } from 'esbuild';
import { readFileSync, writeFileSync, existsSync, statSync, readdirSync } from 'node:fs';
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
  photos: {},
};
// bouquet photos: assets/photos/<preset id>.jpg (fog, peach, midnight, rain, tender, fireflies)
const photoDir = A('photos');
if (existsSync(photoDir)) {
  const MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
  for (const f of readdirSync(photoDir)) {
    const m = f.match(/^([a-z]+)\.(jpe?g|png|webp)$/i);
    if (m) assets.photos[m[1].toLowerCase()] = uri(join(photoDir, f), MIME[m[2].toLowerCase()]);
  }
}
console.log('photos:', Object.keys(assets.photos).join(', ') || 'none (drawn bouquets)');
const fonts = join(root, 'node_modules/@fontsource');
const RANGES = {
  latin: 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD',
  'latin-ext': 'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF',
  cyrillic: 'U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116',
};
const FACES = [
  ['Cormorant Garamond', 'cormorant-garamond', [[300, 'normal'], [300, 'italic'], [400, 'normal'], [400, 'italic'], [500, 'normal']]],
  ['Manrope', 'manrope', [[400, 'normal'], [500, 'normal'], [600, 'normal']]],
];
const fontCss = FACES.flatMap(([family, pkg, styles]) => styles.flatMap(([w, st]) => Object.entries(RANGES).map(([sub, range]) =>
  `@font-face{font-family:"${family}";font-style:${st};font-weight:${w};font-display:swap;src:url(${uri(join(fonts, pkg, 'files', `${pkg}-${sub}-${w}-${st}.woff2`), 'font/woff2')}) format("woff2");unicode-range:${range}}`
))).join('\n');
const page = readFileSync(join(root, 'src/page.html'), 'utf8')
  .replace('%%FONTS%%', () => fontCss)
  .replace('%%ASSETS%%', () => JSON.stringify(assets))
  .replace('%%ENGINE%%', () => engine);

const out = join(root, 'hero-standalone.html');
writeFileSync(out, page);
writeFileSync(join(root, 'index.html'), page);           // GitHub Pages entry point
console.log(`hero-standalone.html  ${(page.length / 1024 / 1024).toFixed(2)} MB  (engine ${(engine.length / 1024).toFixed(0)} KB)`);
