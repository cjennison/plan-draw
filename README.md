# Plan Draw — Tactical Gestures

Quick, **ephemeral** tactical gestures for Foundry VTT — like the plan-drawing in
*Total War*. Any player can sketch a quick command on the map that everyone sees for
a few seconds and then disappears. Nothing is saved.

![Plan Draw in action — green move, red attack, blue hold gestures on the map](docs/plan-draw-demo.png)

## What it does

- Select the **Plan Draw** control category (pen-nib icon) in the left toolbar.
- Pick an intent:
  - **Move** — green
  - **Attack** — red
  - **Hold** — blue
- **Left-drag** on the map to draw a freehand gesture with a direction arrowhead.
- The gesture is broadcast to **all connected players**, held fully visible for
  **7 seconds**, then fades to zero opacity over **3 seconds**, then self-destroys.
- **Clear my gestures** (eraser) instantly removes gestures you drew, for everyone.

Gestures are purely visual intent — they never create Drawing documents, never touch
the world database, and never persist across a reload.

## How it works

- Registers a custom `InteractionLayer` (`plan-draw`) in the canvas `interface` group.
  Strokes are `PIXI.Graphics` children of that layer, drawn in world coordinates so
  they pan and zoom with the map, and render above tokens.
- While the Plan Draw category is active, left-drag is captured by the layer's
  `_onDragLeftStart/Move/Drop` handlers instead of panning/selecting.
- On drop, the sampled polyline is broadcast over the module socket
  (`module.plan-draw`). Every client renders it and runs its own fade timer via the
  PIXI ticker.

## Compatibility

- Foundry VTT v13+ (verified on v14).
- No dependencies.

## Tunables

Edit the constants at the top of `scripts/plan-draw.js`:

- `HOLD_MS` (default 7000) — fully visible duration.
- `FADE_MS` (default 3000) — fade-out duration.
- `COLORS` — the three intent colors.
