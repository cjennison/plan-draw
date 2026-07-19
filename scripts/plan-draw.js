/**
 * Plan Draw — Tactical Gestures
 * ------------------------------------------------------------------
 * Ephemeral, non-persistent "plan drawing" for Foundry VTT.
 *
 * Any player can left-drag on the canvas (while the "Plan Draw" control
 * category is active) to sketch a quick gesture in one of three intents:
 *   - Move   -> green
 *   - Attack -> red
 *   - Hold   -> blue
 *
 * The stroke is broadcast to every connected client, drawn on top of the
 * scene, held fully visible for HOLD_MS, then faded to zero over FADE_MS,
 * then destroyed. Nothing is ever written to the world database.
 */

const MID = "plan-draw";

/* -------------------------------------------- */
/*  Tunables                                    */
/* -------------------------------------------- */

const HOLD_MS = 7000; // fully visible
const FADE_MS = 3000; // fade 1 -> 0
const MAX_STROKE_MS = 20000; // safety cap on how long a single gesture may be drawn

const COLORS = {
  move: 0x35c759,   // green
  attack: 0xff3b30, // red
  hold: 0x0a84ff    // blue
};

/* -------------------------------------------- */
/*  Module state                                */
/* -------------------------------------------- */

let currentTool = "move";           // which intent/color is selected
const strokes = new Map();          // strokeId -> { g, tick, author }
let drawing = null;                 // in-progress author stroke

/* -------------------------------------------- */
/*  Helpers                                     */
/* -------------------------------------------- */

function colorFor(tool) {
  return COLORS[tool] ?? COLORS.move;
}

/** World-space stroke width, scaled to the scene grid so it reads at any zoom. */
function strokeWidth() {
  const size = canvas?.dimensions?.size || 100;
  return Math.max(4, size * 0.06);
}

/** Minimum world distance between sampled points (keeps payloads small). */
function minPointDist() {
  const size = canvas?.dimensions?.size || 100;
  return Math.max(4, size * 0.05);
}

function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Extract world coordinates from an interaction event (with a safe fallback). */
function eventPoint(event) {
  const d = event?.interactionData?.destination ?? event?.interactionData?.origin;
  if (d && Number.isFinite(d.x) && Number.isFinite(d.y)) return { x: d.x, y: d.y };
  const m = canvas.mousePosition;
  return { x: m.x, y: m.y };
}

/* -------------------------------------------- */
/*  Rendering                                   */
/* -------------------------------------------- */

/** Draw a polyline (with soft glow + optional arrowhead) into a Graphics object. */
function paintStroke(g, points, color, w) {
  g.clear();
  if (!points.length) return;

  const capJoin = {
    cap: PIXI.LINE_CAP.ROUND,
    join: PIXI.LINE_JOIN.ROUND
  };

  // Soft outer glow for readability over busy maps.
  g.lineStyle({ width: w * 2.4, color, alpha: 0.22, ...capJoin });
  strokePath(g, points);

  // Core line.
  g.lineStyle({ width: w, color, alpha: 0.95, ...capJoin });
  strokePath(g, points);

  // Start marker.
  g.beginFill(color, 0.95);
  g.drawCircle(points[0].x, points[0].y, w * 0.9);
  g.endFill();

  // Arrowhead at the end, aligned to the final segment direction.
  if (points.length >= 2) {
    const p1 = points[points.length - 1];
    let p0 = points[points.length - 2];
    // Use a point a little back along the path for a stable angle.
    for (let i = points.length - 2; i >= 0; i--) {
      if (dist(points[i], p1) >= w) { p0 = points[i]; break; }
    }
    const ang = Math.atan2(p1.y - p0.y, p1.x - p0.x);
    const L = w * 3.2;
    const spread = Math.PI / 6;
    const left = { x: p1.x - L * Math.cos(ang - spread), y: p1.y - L * Math.sin(ang - spread) };
    const right = { x: p1.x - L * Math.cos(ang + spread), y: p1.y - L * Math.sin(ang + spread) };
    g.lineStyle(0);
    g.beginFill(color, 0.95);
    g.drawPolygon([p1.x, p1.y, left.x, left.y, right.x, right.y]);
    g.endFill();
  }
}

function strokePath(g, points) {
  g.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length; i++) g.lineTo(points[i].x, points[i].y);
}

/** Materialize a completed stroke on this client and start its fade lifecycle. */
function renderStroke({ id, tool, points, author }) {
  const layer = canvas?.[MID];
  if (!layer || !points?.length) return;

  // Replace any existing stroke with the same id (idempotent).
  removeStroke(id);

  const color = colorFor(tool);
  const w = strokeWidth();
  const g = new PIXI.Graphics();
  g.eventMode = "none";
  paintStroke(g, points, color, w);
  layer.addChild(g);

  const born = performance.now();
  const tick = () => {
    if (g.destroyed) return removeStroke(id);
    const t = performance.now() - born;
    if (t <= HOLD_MS) { g.alpha = 1; return; }
    const f = (t - HOLD_MS) / FADE_MS;
    if (f >= 1) return removeStroke(id);
    g.alpha = 1 - f;
  };
  canvas.app.ticker.add(tick);
  strokes.set(id, { g, tick, author });
}

function removeStroke(id) {
  const s = strokes.get(id);
  if (!s) return;
  strokes.delete(id);
  try { canvas.app?.ticker?.remove(s.tick); } catch (_) {}
  try { if (!s.g.destroyed) s.g.destroy(); } catch (_) {}
}

function clearAllStrokes() {
  for (const id of [...strokes.keys()]) removeStroke(id);
}

/** Remove every stroke authored by a given user (used by "Clear mine"). */
function clearAuthor(userId) {
  for (const [id, s] of [...strokes.entries()]) {
    if (s.author === userId) removeStroke(id);
  }
}

/* -------------------------------------------- */
/*  Networking                                  */
/* -------------------------------------------- */

function emit(data) {
  game.socket.emit(`module.${MID}`, data);
}

function onSocket(data) {
  if (!data || typeof data !== "object") return;
  switch (data.t) {
    case "stroke": return renderStroke(data.stroke);
    case "clear": return clearAuthor(data.author);
  }
}

/* -------------------------------------------- */
/*  Custom canvas layer                         */
/* -------------------------------------------- */

class PlanDrawLayer extends foundry.canvas.layers.InteractionLayer {
  static get layerOptions() {
    return foundry.utils.mergeObject(super.layerOptions, {
      name: MID,
      zIndex: 700
    });
  }

  async _draw(options) {
    await super._draw?.(options);
    this.eventMode = "passive";
    this.interactiveChildren = false;
    this.visible = true;
  }

  _deactivate() {
    super._deactivate?.();
    // Gestures must stay visible even when another layer is active.
    this.visible = true;
  }

  _canDragLeftStart() {
    return !!canvas?.scene;
  }

  _onDragLeftStart(event) {
    super._onDragLeftStart?.(event);
    const p = eventPoint(event);
    drawing = {
      id: foundry.utils.randomID(),
      tool: currentTool,
      author: game.user.id,
      points: [p],
      startedAt: performance.now(),
      g: new PIXI.Graphics()
    };
    drawing.g.eventMode = "none";
    this.addChild(drawing.g);
    paintStroke(drawing.g, drawing.points, colorFor(drawing.tool), strokeWidth());
  }

  _onDragLeftMove(event) {
    if (!drawing) return;
    if (performance.now() - drawing.startedAt > MAX_STROKE_MS) return this._finishStroke(event);
    const p = eventPoint(event);
    const last = drawing.points[drawing.points.length - 1];
    if (!last || dist(last, p) >= minPointDist()) {
      drawing.points.push(p);
      paintStroke(drawing.g, drawing.points, colorFor(drawing.tool), strokeWidth());
    }
  }

  _onDragLeftDrop(event) {
    this._finishStroke(event);
  }

  _onDragLeftCancel(event) {
    this._finishStroke(event);
  }

  _finishStroke() {
    if (!drawing) return;
    const finished = drawing;
    drawing = null;

    // A tap with no drag isn't a gesture.
    if (finished.points.length < 2) {
      try { finished.g.destroy(); } catch (_) {}
      return;
    }

    // Discard the live preview graphic; renderStroke rebuilds it uniformly
    // and attaches the fade lifecycle (so the author's stroke fades too).
    try { finished.g.destroy(); } catch (_) {}

    const payload = { id: finished.id, tool: finished.tool, points: finished.points, author: finished.author };
    renderStroke(payload);
    emit({ t: "stroke", stroke: payload });
  }
}

/* -------------------------------------------- */
/*  Scene controls                              */
/* -------------------------------------------- */

Hooks.on("getSceneControlButtons", (controls) => {
  const group = {
    name: MID,
    title: "Plan Draw",
    icon: "fa-solid fa-pen-nib",
    layer: MID,
    visible: true,
    order: 100,
    activeTool: "move",
    onChange: (event, active) => {
      if (active) canvas[MID]?.activate();
    },
    tools: {
      move: {
        name: "move",
        title: "Move (green) — drag to draw",
        icon: "fa-solid fa-person-running",
        order: 1,
        onChange: () => { currentTool = "move"; }
      },
      attack: {
        name: "attack",
        title: "Attack (red) — drag to draw",
        icon: "fa-solid fa-burst",
        order: 2,
        onChange: () => { currentTool = "attack"; }
      },
      hold: {
        name: "hold",
        title: "Hold (blue) — drag to draw",
        icon: "fa-solid fa-shield-halved",
        order: 3,
        onChange: () => { currentTool = "hold"; }
      },
      clear: {
        name: "clear",
        title: "Clear my gestures",
        icon: "fa-solid fa-eraser",
        button: true,
        order: 4,
        onChange: () => {
          clearAuthor(game.user.id);
          emit({ t: "clear", author: game.user.id });
        }
      }
    }
  };

  if (Array.isArray(controls)) controls.push(group);
  else controls[MID] = group;
});

/* -------------------------------------------- */
/*  Lifecycle                                   */
/* -------------------------------------------- */

Hooks.once("init", () => {
  CONFIG.Canvas.layers[MID] = { group: "interface", layerClass: PlanDrawLayer };
});

Hooks.once("ready", () => {
  game.socket.on(`module.${MID}`, onSocket);
  console.log(`${MID} | ready`);
});

Hooks.on("canvasTearDown", () => {
  clearAllStrokes();
  drawing = null;
});
