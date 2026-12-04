# @qrforge/qr

QR matrix and styled SVG/EPS renderer. Pure TypeScript with one runtime dependency (`qrcode-generator`), so it
runs in browsers, Node and Cloudflare Workers. Consumed as TS source (`"exports": { ".": "./src/index.ts" }`).

```ts
import { renderSvg, renderEps, scannabilityWarnings } from '@qrforge/qr';
import { normalizeDesign } from '@qrforge/shared';

const design = normalizeDesign({ dotStyle: 'rounded', frame: { style: 'caption', text: 'SCAN FOR MENU' } });
const svg = renderSvg('https://q.qrforge.example/m7Kp2', design, { size: 1024 });
const eps = renderEps('https://q.qrforge.example/m7Kp2', design, { sizePt: 288 });
const warnings = scannabilityWarnings(design); // [] when the design looks fine
```

## API

| Export | Description |
|---|---|
| `getMatrix(data, ecc): boolean[][]` | Module matrix (`[row][col]`, `true` = dark). UTF-8 byte mode, automatic version and mask. Throws `QrDataTooLongError` (message contains "too long") when the data does not fit version 40. |
| `isEyeModule(row, col, size)` | True inside one of the three 7×7 finder patterns. |
| `isProtectedModule(row, col, size)` | True for modules a logo must never clear: finders + separators, timing, format and version info, the bottom-right alignment pattern. |
| `alignmentCenters(size)`, `versionOf(size)` | Alignment pattern centres; QR version from the module count. |
| `renderSvg(data, design, { size?, logoHref? }): string` | Standalone SVG (see below). `size` = output width in px, default `DEFAULT_RENDER_SIZE` (1024). |
| `renderEps(data, design, { sizePt? }): string` | EPS 3.0 with the same vector shapes. `sizePt` = width in points, default `DEFAULT_EPS_SIZE` (288 = 4 in). |
| `renderDimensions(design, width)` | `{ width, height }` of a render. Frames add height; the value does not depend on the data. |
| `effectiveEcc(design)`, `designHasLogo(design)` | The ECC the renderer uses (`'H'` whenever a logo is set). |
| `contrastRatio(a, b)`, `relativeLuminance(hex)`, `MIN_CONTRAST` (4) | WCAG maths on hex colours. |
| `scannabilityWarnings(design): string[]` | Human-friendly warnings. Never throws. |
| `scannabilityIssues(design): ScannabilityIssue[]` | The same as `{ id, level: 'warning' \| 'info', message }`. |
| `MAX_LOGO_SIZE_FOR_ECC` | Largest comfortable logo size per ECC level (L 0.12, M 0.16, Q 0.22, H 0.3). |
| `scanTestDesign(design)`, `hasJsqrSensitiveEyes(design)` | For automated jsQR scan tests only. See "jsQR and eye styles". |

Types: `Ecc`, `QrMatrix`, `RenderSvgOptions`, `RenderEpsOptions`, `Dimensions`, `ScannabilityIssue`, `ScannabilityIssueId`.

## What `renderSvg` draws

- **Output.** One `<svg xmlns width height viewBox>` document. It is deterministic (same input, same string) and
  compact: module shapes sit in one `<g transform="translate() scale()">`, so coordinates are small module units,
  and square-ish styles are merged into horizontal runs. A URL code is 3–20 KB depending on the style. The only
  external reference is the logo `href`.
- **Dot styles** (data modules):
  - `square`: merged runs, drawn with `crispEdges`.
  - `rounded`: qr-code-styling's neighbour-aware rule. A corner is rounded (radius 0.5) only when both edges meeting
    there have no dark neighbour. An isolated module becomes a circle, a line end a half circle.
  - `extra-rounded`: the same rule, but a module with exactly one free corner (an L-bend) gets a quarter disc of
    radius 1.
  - `classy`: free top-left and bottom-right corners are cut diagonally (leg 0.5).
  - `dots`: circles, radius 0.45.
- **Eyes.**
  - Frames are `square`, `rounded` or `circle`: a 7×7 ring, 1 module thick.
  - Centres are `square`, `rounded` or `circle`: 3×3.
  - Colour is `eyeColor`, falling back to the module paint, including the gradient.
  - The "rounded" radii depend on the partner shape (`ROUNDED_FRAME_RADII`, `ROUNDED_DOT_RADIUS` in
    `geometry.ts`), so the frame's roundness echoes the centre's. This keeps finder patterns readable for strict
    decoders.
- **Alignment patterns** are drawn as small eyes in the eye-frame style: ring plus centre, in the module paint.
  Drawn module by module (for example as dots), they are not recognised by jsQR.
- **Gradient.** `linear` (with `rotation` in degrees, clockwise, 0 = left→right) or `radial` (from the centre to
  the corners). It spans the code area. Gradient ids are derived from a hash of the gradient, so several SVGs
  inlined in one page cannot pick up each other's definitions.
- **Background.**
  - `bg` fills the whole canvas unless `transparentBg` is set.
  - Codes with a `caption` or `card` frame always get a solid `bg` tile behind the modules. Without it the modules
    would sit on the frame colour. With these frames `transparentBg` only affects the area outside the frame.
- **Quiet zone.** `margin` is in modules (0–8).
- **Logo.**
  - The `<image href>` is centred with `preserveAspectRatio="xMidYMid meet"` and sized `logo.size` × the code width
    (quiet zone excluded).
  - `opts.logoHref` overrides `logo.url`.
  - Only `http(s):`, `data:image/(png|jpeg|webp|gif|svg+xml)` and `blob:` hrefs are written; anything else draws no
    image.
  - With `excavate`, every module whose centre is under the logo or within one module of it is cleared, except
    `isProtectedModule` cells. An alignment pattern that touches the hole is left out entirely (it carries no data).
  - With a logo, ECC is forced to `H`.
  - When there is only a `logo.key` and no `logoHref`, the area is cleared but no image is drawn. Pass a data URL
    when the SVG will be drawn onto a canvas or converted to PDF, because SVG-as-image cannot load external files.
- **Frames.** Width stays `size`; height grows. Text uses `<text>` with
  `font-family="Bricolage Grotesque, IBM Plex Sans, Arial, sans-serif"`, bold, letter-spacing 0.06 em. It is
  XML-escaped, control characters are removed, and it is sized from Helvetica-Bold metrics (+12 % safety) so up to
  24 characters fit on one line.
  - `caption`: a rounded panel in `frame.color` behind the code, with the caption below in `frame.textColor`.
  - `card`: a white rounded card with a `frame.color` border, with the caption below. It uses `frame.textColor`
    when that is readable on white (≥ 3:1), otherwise `frame.color`.
  - `badge`: a pill label in `frame.color` with a small pointer, above the code.
  - Empty text: `caption` and `card` become a plain border, and `badge` looks like `none`.
- **Robustness.** Designs are resolved field by field. Invalid colours, enums or numbers fall back to defaults
  instead of throwing, so old or hand-edited designs still render, and nothing unescaped reaches the markup.

## EPS

- EPSF-3.0, LanguageLevel 2, 7-bit clean.
- Includes `%%BoundingBox` and `%%HiResBoundingBox`, and short procedures in a private dictionary
  (`m l a an z f ef rgb` → `moveto lineto arc arcn closepath fill eofill setrgbcolor`).
- The page is flipped once so it uses the same geometry as the SVG; round shapes are real `arc`s.
- Large paths are filled in batches of 64 subpaths.
- Captions use Helvetica-Bold re-encoded to ISO Latin-1, centred with `stringwidth` and letter-spaced with
  `ashow`. Characters outside Latin-1 print as `?`.
- Gradients become the solid `fg`. The logo is omitted, and a comment gives its size and position.

## Scannability warnings

| id | level | when |
|---|---|---|
| `low-contrast` | warning | `fg` vs background < 4:1 (no gradient) |
| `gradient-start-contrast` / `gradient-end-contrast` / `gradient-contrast` | warning | a gradient stop (or both) < 4:1 |
| `inverted` | warning | a module colour (fg, gradient stop, eye colour) is lighter than the background |
| `eye-contrast` | warning | `eyeColor` vs background < 4:1 |
| `logo-too-large` | warning | `logo.size` > `MAX_LOGO_SIZE_FOR_ECC[design.ecc]` |
| `logo-large` | info | logo > 0.25 (at a level that allows it): test before printing |
| `logo-not-cleared` | info | logo > 0.2 without excavation |
| `small-margin` | warning | quiet zone < 2 modules |
| `caption-contrast` | warning | caption text vs what is behind it < 3:1 |
| `transparent-background` | info | transparent unframed code |

A transparent, unframed code is assumed to be printed on white. Framed codes are checked against their own tile.

## jsQR and eye styles

jsQR checks the finder patterns' 1:1:3:1:1 profile along both diagonals, not only along the axes as the QR
standard and phone scanners (ZXing, ML Kit, iOS) do. Two eye combinations can't satisfy that without changing
their look: a square frame with a circle centre, and a circle frame with a square centre. Phones read them, but jsQR
sometimes picks a random spot in the data area as a finder. All other combinations were tuned so jsQR reads them.

Two helpers cover this case:

- `hasJsqrSensitiveEyes(design)` tells you whether a design uses one of these two combinations.
- `scanTestDesign(design)` returns the design to use for an automated jsQR test. It swaps only that eye centre for
  the "rounded" one, so colours, dot style, logo and frame are still tested. Never use it for exported artwork.

## Tests

```sh
cd packages/qr
npx vitest run          # rasterises with @resvg/resvg-js at 600 px and decodes with jsQR
npx tsc --noEmit -p tsconfig.json
```

Files:

- `test/render.test.ts`: all 45 dot × eye-frame × eye-centre combinations. Each is checked module by module and
  decoded with jsQR (or via `scanTestDesign`).
- It also covers gradients, logos (a PNG built in the test) with and without excavation, every frame style, ~300
  character payloads at ECC L–H, size (< 60 KB), determinism and escaping.
- `test/eps.test.ts`: EPS structure. A tiny PostScript interpreter (`test/ps.ts`) turns the EPS back into an image,
  which is then decoded.
- `test/geometry.test.ts`, `test/warnings.test.ts`: shapes, path serialisation, text helpers and warnings.
