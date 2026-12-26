# Galaxy Design Notes

These notes name the two visual directions in Slice 6. The current design is the
default. Prototype B is a real toggle, not a mockup image, and it is **prototype,
not final**. Jatin picks the final direction later.

## Current default — Cosmic Plum

Source: `src/index.css` `@theme` tokens. Do not change this default as part of
the prototype.

| Token | Value | Use |
| --- | --- | --- |
| `--color-ground` | `#120e1e` | Page ground |
| `--color-surface` | `#1b1530` | Panels and active rows |
| `--color-raised` | `#241b42` | Raised controls and menus |
| `--color-ink` | `#f4f0ff` | Main text |
| `--color-soft` | `#a99bc7` | Secondary text |
| `--color-tyrian` | `#7b2d8e` | Primary button |
| `--color-bright` | `#a855f7` | Focus and active accent |
| `--color-glow` | `#c9a7eb` | Soft glow and labels |
| `--color-line` | `#332a52` | Borders and dividers |
| `--color-danger` | `#9f2f45` | Destructive action |
| `--color-rose` | `#ffb4c0` | Destructive text |

Type: Inter Variable for UI, IBM Plex Mono for labels and counts. Shape: 8 px
controls, 12 px panels. Full starfield background.

## Prototype B — Tidal Teal (prototype, not final)

Source: `.design-prototype` block in `src/index.css`, added in Slice 6 turn 1.
The toggle is in the sidebar on desktop and in the navigation sheet on mobile
(`data-testid="design-toggle"`). The choice is stored in
`localStorage["galaxy.design"]`. New sessions start on Cosmic Plum. When
Prototype B is on, a banner says "Prototype B visual direction. Prototype, not
final. Jatin picks the final design later. The current design stays the
default." The same components and the same data are used in both directions.

| Token | Value | Use |
| --- | --- | --- |
| `--color-ground` | `#08131a` | Page ground |
| `--color-surface` | `#0f2029` | Panels and active rows |
| `--color-raised` | `#16323d` | Raised controls and menus |
| `--color-ink` | `#f1fbfb` | Main text |
| `--color-soft` | `#9bb9bd` | Secondary text |
| `--color-tyrian` | `#0f6f78` | Primary button |
| `--color-bright` | `#14b8a6` | Focus and active accent |
| `--color-glow` | `#7dd3fc` | Soft glow and labels |
| `--color-line` | `#23434d` | Borders and dividers |
| `--color-danger` | `#9f2f45` | Destructive action |
| `--color-rose` | `#ffb4c0` | Destructive text |

Type stays Inter Variable and IBM Plex Mono. Shape changes to 10 px controls
and 18 px panels. The starfield is quieted to 22% opacity. Prototype B is not
shipped as the default and is not a final visual sign-off.
