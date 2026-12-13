// Shared graphite pencil primitives.
//
// Public API:
// - strokeFromPoints(points, opts?)  turns any polyline/curve (with optional pressure) into graphite Stroke[]
// - PencilStrokes                    SVG component that renders Stroke[] with cotton-paper tooth and hand-paced drawing animation
// - PencilHandwriting                SVG component for short handwritten text with per-glyph variation and glyph-by-glyph reveal
// - layoutHandwriting(text, opts?)   pure layout/timing generator behind PencilHandwriting
// - pencilHandReady(size, opts?)     resolves when the hand's face can be measured (call before layoutHandwriting)
// - questionMark(opts?)              two-stroke hand-drawn "?" (hook + dot), tuned for 28-40 px tall buttons
// - signatureStrokes(opts?)          connected single-stroke handwritten "shaurya" signature with natural ligatures
// - drawGraphiteStroke(ctx, ...)     high-speed Retina canvas graphite renderer sharing the exact same cotton-paper grain
// - PaperFilter, StrokeLead          low-level SVG primitives for custom layers (PencilLayer, GoldenGateSketch)

export {
  GRAPHITE_INK,
  LEAD_PRESETS,
  PAPER_TILE,
  PaperFilter,
  getPaperHeightField,
  getPaperPatterns,
  getPaperTextureUrl,
  type LeadStyle,
  type PaperFilterProps,
  type PaperHeightField,
  type PaperPatterns,
  type PencilPreset,
} from "./paper";

export {
  bboxOfPaths,
  bboxOfStrokes,
  evalTiming,
  freshSeed,
  handEase,
  padBox,
  questionMark,
  rng,
  scheduleStrokes,
  seedOf,
  strokeFromPoints,
  unionBox,
  wander,
  type Box,
  type Point,
  type Pt,
  type QuestionMarkOptions,
  type Stroke,
  type StrokeGeom,
  type StrokeOptions,
  type StrokeTiming,
} from "./stroke";

export { paced } from "./pace";

export {
  MASK_SLACK,
  PencilStrokes,
  StrokeLead,
  finishStrokeMasks,
  hideStrokeMasks,
  playStrokeMasks,
  type PencilStrokesProps,
} from "./pencil-strokes";

export { drawGraphiteStroke, drawGraphiteWash, type CanvasGraphiteOptions, type GraphiteWash } from "./canvas";

export { signatureStrokes, type SignatureOptions, type SignatureResult } from "./signature";

export {
  HandwritingDefs,
  HandwritingGlyphs,
  PencilHandwriting,
  finishHandwritingMasks,
  hideHandwritingMasks,
  layoutHandwriting,
  pencilHandFamily,
  pencilHandLoaded,
  pencilHandReady,
  setGlyphMask,
  updateHandwritingFrame,
  type HandwritingGlyph,
  type HandwritingLayout,
  type HandwritingLayoutOptions,
  type PencilHandwritingProps,
} from "./handwriting";
