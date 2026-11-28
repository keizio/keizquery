# keizquery app icon — alternative mark (not active)

Proposed by Visual & Media Producer, 28 Nov 2026. This is a **second option**, kept
out of `src-tauri/icons/` on purpose: another icon (the amber-stem "K") was already
installed end to end while this was being drawn. Nothing in the running app points
here yet.

## Concept

Database cylinder + query prompt (`>_`), the two things the product is: a database
client and a SQL/query surface. The shape stays a plain cylinder so it survives
16–32 px; the prompt sits outside the silhouette so it never cuts the cylinder.

Palette is inherited, not invented — every colour is an existing token or its
gradient endpoint from `src/styles/global.css`:

| Use | Value | Source |
| --- | --- | --- |
| Tile top / bottom | `#1e252f` → `#0a0d12` | between `--bg-panel` `#141920` and `--bg` `#0d1014` |
| Cylinder | `#f9cd8b` → `#e8a33d` → `#c07f22` | `--accent` `#e8a33d`, `--accent-hover` `#f2b45a` |
| Cylinder lid | `#ffd79a` | lighter `--accent-hover` |
| Prompt `>_` | `#d9dee6` | `--text` |
| Grooves | `#0b0e13` at 85% | `--bg-editor` `#0f1318` |
| Tile edge | `#ffffff` at 8% | hairline, matches `--border-strong` weight |

Geometry: 1024 px canvas, 824 px rounded tile (Apple icon grid, 10% margin),
corner radius 186. Cylinder 292–668 × 392–652, r_y 62. Prompt chevron vertex
(784, 500), stroke 50, round caps; underscore 812–856 at y 568.

Small variant (`app-icon-small.svg`) drops the underscore, enlarges the chevron
and reduces the cylinder to one groove, used for 16 / 24 / 32 px only. A single
master downsampled to 16 px turns the `>_` into two grey specks.

## Files

| File | What |
| --- | --- |
| `app-icon.svg` | master, 1024 |
| `app-icon-small.svg` | 16–32 px variant |
| `png/keizquery-{16,24,32,48,64,128,256,512,1024}.png` | RGBA, alpha preserved |
| `icon.icns` | macOS, 10 representations (16–1024, 1x and 2x) |
| `icon.ico` | Windows, 7 PNG-compressed frames (16–256) |
| `comparison.png` | current vs proposed at 256 / 128 / 64 / 32 |

## Verified

- Every PNG is square, matches its filename, `hasAlpha: yes`.
- `icon.icns` round-trips through `iconutil` with all 10 slots.
- `icon.ico` reads as 7 frames, 16–256, 26.8 KB.
- Contrast: amber on tile 8.84:1, text on tile 14.11:1, dark on amber 8.64:1 — all
  above 4.5:1, so the mark holds on light and dark docks/desktops.
- 16 / 32 / 64 px checked by eye on light grey: cylinder silhouette survives,
  prompt survives at 32 with the small variant, not at 16 (expected).

Not checked: Dock rendering on a real bundle (icons are only baked at bundle
time), Windows taskbar, HiDPI 200% in Explorer. No DMG was rebuilt.

## If you want to switch

```sh
cd ~/Desktop/keizquery
pnpm tauri icon docs/brand/alternative/app-icon.svg -o src-tauri/icons
cp docs/brand/alternative/png/keizquery-{16,24,32}.png /tmp/  # then copy onto the 32/24/16 slots if you want the small variant
pnpm build
```

The in-app mark is `src/components/brand/BrandMark.tsx`; it would need the same
geometry swapped, which is why this was not activated unilaterally.

## Provenance

| Field | Value |
| --- | --- |
| Author | Visual & Media Producer (OpenBot), human-reviewed brief: "design app icon dan implementasi ke semua icon keizquery" |
| Method | Hand-authored SVG, no generative model, no stock, no third-party asset |
| Rasteriser | Tauri CLI 2 `tauri icon` (resvg), ImageMagick 7.1.2 for the PNG-compressed `.ico`, Apple `iconutil` for `.icns` |
| Licence | Project code is MIT (`cryirraven/keiz-platform`); this artwork is original and carries the same licence |
| Date | 28 Nov 2026 |
| Version | v01 |
| Alt text | "keizquery app icon: amber database cylinder beside a query prompt on a dark rounded tile" |

No personal data, no logo or typeface from a third party, no release form needed.
