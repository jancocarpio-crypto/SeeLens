export type CropRect = { x: number; y: number; width: number; height: number };
export type CropRatio = "free" | "landscape" | "portrait" | "square";
export type Corner = "nw" | "ne" | "sw" | "se";
export type CropPosition = "top-left" | "center" | "top-right" | "bottom-left" | "bottom-right";
export const INITIAL_CROP: CropRect = { x: 0.1, y: 0.1, width: 0.8, height: 0.8 };

export function positionCrop(rect: CropRect, position: CropPosition): CropRect {
  return {
    ...rect,
    x: position === "center" ? (1 - rect.width) / 2 : position.endsWith("right") ? 1 - rect.width : 0,
    y: position === "center" ? (1 - rect.height) / 2 : position.startsWith("bottom") ? 1 - rect.height : 0,
  };
}

export function cropZoom(rect: CropRect): number {
  return 1 / Math.max(rect.width, rect.height);
}

// Zoom keeps the current aspect and center, clamping at the source edges.
export function zoomCrop(rect: CropRect, zoom: number): CropRect {
  const scale = cropZoom(rect) / Math.max(1, zoom);
  const width = rect.width * scale;
  const height = rect.height * scale;
  return {
    x: Math.max(0, Math.min(1 - width, rect.x + (rect.width - width) / 2)),
    y: Math.max(0, Math.min(1 - height, rect.y + (rect.height - height) / 2)),
    width, height,
  };
}

export function ratioValue(ratio: CropRatio): number | null {
  return ratio === "landscape" ? 16 / 9 : ratio === "portrait" ? 9 / 16 : ratio === "square" ? 1 : null;
}

export function moveCrop(rect: CropRect, dx: number, dy: number): CropRect {
  return { ...rect, x: Math.max(0, Math.min(1 - rect.width, rect.x + dx)), y: Math.max(0, Math.min(1 - rect.height, rect.y + dy)) };
}

export function fitRatio(rect: CropRect, ratio: CropRatio, sourceWidth: number, sourceHeight: number): CropRect {
  const value = ratioValue(ratio);
  if (!value) return rect;
  const normalizedRatio = value * sourceHeight / sourceWidth;
  let width = rect.width;
  let height = width / normalizedRatio;
  if (height > 1) { height = 1; width = height * normalizedRatio; }
  return {
    x: Math.max(0, Math.min(1 - width, rect.x + (rect.width - width) / 2)),
    y: Math.max(0, Math.min(1 - height, rect.y + (rect.height - height) / 2)),
    width, height,
  };
}

export function resizeCrop(rect: CropRect, corner: Corner, dx: number, dy: number, ratio: CropRatio, sourceWidth: number, sourceHeight: number): CropRect {
  const west = corner.includes("w");
  const north = corner.includes("n");
  const anchorX = west ? rect.x + rect.width : rect.x;
  const anchorY = north ? rect.y + rect.height : rect.y;
  const maxWidth = west ? anchorX : 1 - anchorX;
  const maxHeight = north ? anchorY : 1 - anchorY;
  let width = Math.max(Math.min(0.03, maxWidth), Math.min(maxWidth, rect.width + (west ? -dx : dx)));
  let height = Math.max(Math.min(0.03, maxHeight), Math.min(maxHeight, rect.height + (north ? -dy : dy)));
  const value = ratioValue(ratio);
  if (value) {
    const normalizedRatio = value * sourceHeight / sourceWidth;
    if (Math.abs(dx) > Math.abs(dy)) height = width / normalizedRatio;
    else width = height * normalizedRatio;
    const scale = Math.min(1, maxWidth / width, maxHeight / height);
    width *= scale;
    height *= scale;
  }
  return { x: west ? anchorX - width : anchorX, y: north ? anchorY - height : anchorY, width, height };
}

export function sourceCrop(rect: CropRect, width: number, height: number): CropRect {
  return { x: rect.x * width, y: rect.y * height, width: rect.width * width, height: rect.height * height };
}

// The encoded frame stays stable after recording starts; changing ratios adds
// empty margins rather than stretching pixels or changing encoder dimensions.
export function outputSize(rect: CropRect, width: number, height: number, quality: number) {
  const crop = sourceCrop(rect, width, height);
  const scale = Math.min(1, quality / Math.min(crop.width, crop.height));
  return { width: Math.max(2, Math.round(crop.width * scale / 2) * 2), height: Math.max(2, Math.round(crop.height * scale / 2) * 2) };
}