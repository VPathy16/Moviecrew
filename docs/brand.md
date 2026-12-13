# MovieCrew identity

The interlocking-frame mark represents a film crew building one story. Use the flat SVG master in `moviecrew/portal/static/moviecrew-mark.svg`; preserve its proportions and clear space. The sidebar and home screen inline the same paths, and the browser icon uses the same mark.

| Token | Color | Use |
| --- | --- | --- |
| Ink | #17191D | Main canvas |
| Slate | #24272D | Panels and composer |
| Ivory | #F4F1EB | Primary text |
| Ember | #F27656 | Primary actions, selections and playhead |
| Mist | #A5ABB5 | Secondary text |

Keep accents sparse. Preview imagery retains its original colors. Avoid neon greens, decorative glow, gradients on the logo, or color filters over footage. Primary coral buttons use dark Ink text. Error and success states must also communicate their meaning with text.

## Interface system

The studio's look lives in one stylesheet, `moviecrew/portal/static/studio.css`. It is loaded after the page's older inline styles and has the last word; new work goes there and uses its tokens.

| Token | Value | Use |
| --- | --- | --- |
| `--bg` | #0D0E11 | App canvas, one step under Ink so panels can sit above it |
| `--surface-1` | #121418 | Sidebar and side panels |
| `--surface-2` | #17191D (Ink) | Cards, dialogs and the composer |
| `--surface-3` | #1E2126 | Buttons, inputs at rest, hover rows |
| `--surface-4` | #24272D (Slate) | Hover and pressed states, menus |
| `--text` / `--text-2` / `--text-3` | Ivory / Mist / #7C818A | Primary, secondary and tertiary text |

Depth comes from the surface steps and hairline borders, not from glow. Ember is for the one primary action on a screen, the current selection and focus.

Type is Inter for the interface and Fraunces for film and page titles; both are bundled in `static/fonts` so the app works offline. Interface text is sentence case, with no letter-spaced capitals.

Icons are the line set in the sprite at the top of `studio.html` (24-unit grid, 1.6 stroke, round caps). Add a symbol there and use it by id; do not use text glyphs or emoji as icons.
