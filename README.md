# Lilac Arbor — hanging wisteria canopy hero

A single full-screen hero for **Lilac Arbor**, a fictional hillside winery and wisteria garden:
a glowing WebGL point-cloud canopy of wisteria, blossoms and grapes, with falling petals,
cursor push/glow, virtual-scroll fly-through and a dispersal effect on the arrow button.

Live: https://kanykei2009.github.io/lilac-arbor/

**Open `hero-standalone.html`** (`index.html` is the same file, for GitHub Pages) — one self-contained file (fonts, textures and the ambient
loop are inlined as `data:` URIs). It runs from `file://` and makes no network requests.

## Layout

| Path | What |
|---|---|
| `hero-standalone.html` | built deliverable |
| `src/engine.js` | three.js r154 engine (points, camera path, post-processing, audio) |
| `src/page.html` | markup, styles, falling-petal canvas, UI wiring |
| `tools/gen_assets.py` | procedural sprite atlas, terrain map, god rays, dust, ambient loop |
| `tools/build.mjs` | bundles the engine with esbuild and inlines everything |
| `assets/` | generated assets |

## Build

Requires Node 18+, Python 3 with numpy and Pillow, and ffmpeg (libmp3lame).

```bash
npm install
python3 tools/gen_assets.py
node tools/build.mjs
```

## Notes

- The scene is built as an upright valley and mirrored with CSS `scaleY(-1)`, so it hangs
  from above; atlas sprites are stored upside down for the same reason.
- Point count: `POINT_COUNT` in `src/engine.js` (110k desktop, 60k on small/low-power devices).
