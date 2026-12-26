# Brand assets

All brand marks are hand-written SVG files with flat colors, transparent outer backgrounds, and zero gradients, text elements, or raster images.

## Assets

| File | ViewBox | Use |
| --- | --- | --- |
| `icon.svg` | `0 0 256 256` | Primary square mark for README icons, avatars, and cards at `24px` or larger. |
| `favicon.svg` | `0 0 256 256` | Simplified mark with a heavier rim and slightly larger peer nodes and aperture for `16px` browser tabs. |
| `logo.svg` | `0 0 880 256` | Horizontal lockup pairing `icon.svg` with a geometric `t3-IRC` wordmark built from SVG paths only (no font dependency). |

## Palette

Colors match the T3 Code `classic-dark` theme (`~/.t3/userdata/themes/classic-dark.json`). OKLCH values convert to sRGB hex inside gamut.

| Role | Hex | Theme token / source |
| --- | --- | --- |
| Accent blue (broker cross and hub) | `#346bf1` | `accent`: `oklch(0.570912 0.210134 263.99)` (also `--app-theme-accent: #346bf1`) |
| Tile fill (dark surface) | `#111111` | `surface`: `oklch(0.177638 0 0)` |
| Tile rim (dark background separation) | `#2c2c2c` | Neutral edge above `input` (`#1e1e1e`) so the squircle separates cleanly from `#0e0e0e` and `#0d1117` |
| Peer nodes (high contrast) | `#f5f5f5` | `text`: `oklch(0.970151 0 0)` |
| Wordmark glyphs (`logo.svg`) | `#818181` | `textMuted`: `oklch(0.603247 0 0)` (contrasts on both dark and light GitHub themes) |

Canvas reference in `classic-dark` is `#0e0e0e`. Contrast of `#346bf1` is `4.15:1` on `#0e0e0e`, `4.07:1` on `#0d1117`, and `4.65:1` on `#ffffff`. Contrast of `#818181` is `4.96:1` on `#0e0e0e`, `4.86:1` on `#0d1117`, and `3.90:1` on `#ffffff`.

## Clear space and minimum sizes

- Clear space: keep at least `0.25x` the mark height empty on every side (`64` units around the `256` viewBox).
- Minimum size for `favicon.svg`: `16px` square.
- Minimum size for `icon.svg`: `24px` square (still legible at `16px`, though `favicon.svg` is sharper).
- Minimum size for `logo.svg`: `120px` wide (about `35px` tall). Display at `height="64"` in README headers.

## Do not

- Do not add gradients, drop shadows, glow effects, or raster images.
- Do not restore the removed blue/amber/green triad or invent extra accent hues.
- Do not remove the `#2c2c2c` rim when placing the mark on dark surfaces.
- Do not stretch, rotate, or skew the viewBox aspect ratio.
- Do not replace the path-based `t3-IRC` wordmark with a `<text>` element.
- Do not place text inside `icon.svg` or `favicon.svg`.

## Render checks

Verify all three SVGs at `256`, `64`, and `16` pixels with `rsvg-convert`:

```sh
rsvg-convert -w 256 -h 256 assets/icon.svg -o /tmp/icon-256.png
rsvg-convert -w 64 -h 64 assets/icon.svg -o /tmp/icon-64.png
rsvg-convert -w 16 -h 16 assets/icon.svg -o /tmp/icon-16.png

rsvg-convert -w 256 -h 256 assets/favicon.svg -o /tmp/favicon-256.png
rsvg-convert -w 64 -h 64 assets/favicon.svg -o /tmp/favicon-64.png
rsvg-convert -w 16 -h 16 assets/favicon.svg -o /tmp/favicon-16.png

rsvg-convert -w 880 -h 256 assets/logo.svg -o /tmp/logo-256.png
rsvg-convert -w 220 -h 64 assets/logo.svg -o /tmp/logo-64.png
rsvg-convert -w 55 -h 16 assets/logo.svg -o /tmp/logo-16.png
```

Inspect renders on `#0e0e0e` (classic-dark), `#0d1117` (GitHub dark), and `#ffffff` (GitHub light) before merging brand edits.

## Sources

Design choices draw on these references checked on 2026-12-26:

1. Minimal geometric tech marks, negative space, monochrome-plus-accent restraint, and silhouette testing: [Awesome Sauce](https://www.awesomesauce.in/), [BrandCrowd](https://www.brandcrowd.com/), and [LogoSystem](https://www.logosystem.co/).
2. Adaptive responsive logo tiers (full lockup, standalone icon mark, simplified micro favicon) and progressive detail reduction: [PublishKaro](https://publishkaro.com/), [Talha Aslan](https://talhaaslan.com/), and [Inkbot Design](https://inkbotdesign.com/).
3. SVG favicon legibility at `16px`, solid container contrast against unknown browser tab bars, and cross-theme checks: [web.dev](https://web.dev/), [Hypermatic](https://www.hypermatic.com/), and [Flavio Copes](https://flaviocopes.com/).
