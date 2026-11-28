# App icon — keizquery

## Source of truth

`public/brand/keizquery-icon.svg` — 1024×1024, transparent margin 64 px,
rounded tile radius 204. The in-app `BrandMark` component mirrors the same
geometry so the window mark and the OS icon cannot drift.

## Mark

- **Database cylinder** = the stem of a `K`; three stacked disks in amber
  (`#f2b45a` → `#d9912c`).
- **Two query arms** in off-white (`#e9edf3`) form the K's arms.
- **Caret** (`>`) in a small amber tile at the lower arm tip — the "query"
  half of the name.
- Tile: `#151a21` → `#0b0e12` with a `#2d3540` hairline.

It stays legible at 16 px because the silhouette is three shapes: one vertical
amber block, two diagonal bars, one small square.

## Platform assets

Generated from the SVG, never hand-edited:

```bash
pnpm tauri icon public/brand/keizquery-icon.svg
```

This writes to `src-tauri/icons/`:

- macOS: `icon.icns`, `32x32.png`, `128x128.png`, `128x128@2x.png`
- Windows: `icon.ico`, `Square*Logo.png`, `StoreLogo.png`
- Linux: PNG sizes used by the bundler
- `icon.png` (512+) for the window and tray

`src-tauri/tauri.conf.json` lists the bundle icons; the window uses the bundle
icon in packaged builds.

## Web

- Favicon: `public/brand/keizquery-icon.svg` (any modern browser) with
  `keizquery-icon-32.png` as the fallback.
- Social/preview: `keizquery-icon-512.png`.

## Rules

- Change the SVG first, then regenerate; do not edit generated PNG/ICNS/ICO.
- Keep the 64 px transparent margin — macOS applies its own mask and shadow.
- Minimum contrast: amber on tile ≥ 4.5:1, off-white arms ≥ 10:1.
- The icon must read at 16, 32, 128 and 512 px; check the 32 px render before
  shipping.
