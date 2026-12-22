# Design

**World:** a cutting mat on a desk. The model lies on a mat printed true to scale, with centimetres at the edge, so its size can be read without a dimension line. The dark theme is the black side of the same mat.

**Colour** (tokens in `src/app/styles/base.css`; never write a colour elsewhere)
- White panels, a slightly green second neutral (`--inset`) for the rail and fields.
- Mat green `--accent` only for the main action of an area, the current choice, focus and progress.
- Knife orange `--tag` only for marks on the model and the counters that belong to them.
- `--bad`, `--warn`, `--good` with their backgrounds only for results.
- The start screen may be covered in `--mat`. Everywhere else the mat exists only under the model.

**Type:** Atkinson Hyperlegible Next, one family. Its figures cannot be confused, which matters when a 1 or a 7 is a wall thickness. Sizes `--t-small`, `--t-body`, `--t-h2`, `--t-h1`; nothing below 0.75rem. Numbers use `.num`.

**Layout:** chat | stage | one open tool | rail. One tool at a time, opened and closed from the rail. Export is the main action in the top bar. On a phone the model stays on top and one sheet lies below it. Settings are the only dialog.

**Controls:** `Button` (main, plain, quiet, danger; one `main` per area), `Rule` for sizes, `Switch`, `Choice`, `Section`. Icons only from `src/app/ui/icons.tsx` (Lucide, 20 px). Every control has hover, focus, disabled and, where it takes time, a working state.

**Spacing:** steps `--s1` to `--s7`. Tight inside a group, wide between groups, more space above a heading than below.

**Motion:** 150 to 250 ms, only to show a change of state. Respects reduced motion.

**Not used:** cards inside cards, a coloured bar on one side of a box, small caps labels above headings, gradients, glass, glowing shadows, emoji or characters as icons, dialogs where an inline step will do, monospace except for code and commands.

**Text:** headings name the thing with a noun ("Print check", not "Is it printable?"). Buttons name the action. Errors say what happened and what to do next. No slogans, no exclamation marks, no em dashes. German is written as German, with "du", and not translated word for word.
