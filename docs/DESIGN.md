# Design decisions

## Subject

- **Who and where:** students who leave it running on a laptop and look at it for a few seconds, to see if it works and what it answered.
- **The one job of the first screen:** say in one sentence what the bot is doing.
- **Where the look comes from:** the Romanian squared maths notebook (*caiet de matematică*): 24 px squares, a red margin line, blue pen, tabs like dividers.
- **It should feel** familiar, quick and precise. It must not feel like a server dashboard.
- **The memorable element:** the pen line. Flat when stopped, a short pulse when listening, loops when writing, a jolt on an error. Everything else stays still.

## Colour

All values are in `src/renderer/styles.css` under `:root`, named by role.

- **Ink** is the accent: the main button, questions, the current choice and the pen line. The user can change it to green, turquoise or orange.
- **Red** belongs to the margin line and to errors, like a teacher's pen. It is never decoration elsewhere.
- Errors always come with words, never colour alone. Text is at least 4.5:1 on its background in both themes.

## Type

- **Bricolage Grotesque** for the interface: friendly irregular shapes, complete Romanian letters. **IBM Plex Mono** for code, keys and model names only.
- Sizes 13 / 15 / 18 / 34. Weights 400, 600 and 750.
- Every line of text is 24 px high, so it sits on the squares.

## Space and shape

- Everything is a multiple of 12 px. The margin column is 144 px and holds times and group names.
- Radius: 8 for code and fields, 10 for buttons and boxes. A 2 px line marks an object you can act on. Only menus and dialogs have a shadow.

## Words

- "Answer", "key", "service", "model" and "chat with yourself", used the same way everywhere.
- Buttons name the action. Errors say what happened and offer the button that fixes it.

## Motion

- 180 ms for changes of screen and state. New answers slide down from the pen line. Nothing moves with reduced motion turned on.

## Not here

Cards in grids, icons next to words that already say it, emoji, gradients, sidebars, numbers without a unit.
