import { describe, expect, it } from "vitest";
import { cropZoom, fitRatio, moveCrop, outputSize, positionCrop, resizeCrop, sourceCrop, zoomCrop } from "@/components/recorder/crop";
import type { Corner, CropRatio } from "@/components/recorder/crop";

const rect = { x: 0.2, y: 0.2, width: 0.4, height: 0.4 };
describe("Area recording coordinates", () => {
  it("positions at Arriba-Izquierda without changing size", () => {
    expect(positionCrop(rect, "top-left")).toEqual({ ...rect, x: 0, y: 0 });
  });
  it("positions at Centro without changing size", () => {
    expect(positionCrop(rect, "center")).toEqual({ ...rect, x: 0.3, y: 0.3 });
  });
  it("positions at Arriba-Derecha without changing size", () => {
    expect(positionCrop(rect, "top-right")).toEqual({ ...rect, x: 0.6, y: 0 });
  });
  it("positions at Abajo-Izquierda without changing size", () => {
    expect(positionCrop(rect, "bottom-left")).toEqual({ ...rect, x: 0, y: 0.6 });
  });
  it("positions at Abajo-Derecha without changing size", () => {
    expect(positionCrop(rect, "bottom-right")).toEqual({ ...rect, x: 0.6, y: 0.6 });
  });
  it("zooms in and out around the selection center", () => {
    const next = zoomCrop(rect, 5);
    expect(next.width).toBeCloseTo(0.2);
    expect(next.height).toBeCloseTo(0.2);
    expect(next.x).toBeCloseTo(0.3);
    expect(next.y).toBeCloseTo(0.3);
    expect(cropZoom(next)).toBeCloseTo(5);
    const restored = zoomCrop(next, 2.5);
    expect(restored.x).toBeCloseTo(0.2);
    expect(restored.y).toBeCloseTo(0.2);
    expect(restored.width).toBeCloseTo(0.4);
    expect(restored.height).toBeCloseTo(0.4);
  });
  it("keeps zoom within the source and preserves a portrait ratio", () => {
    const portrait = positionCrop(fitRatio(rect, "portrait", 1920, 1080), "bottom-right");
    const next = zoomCrop(portrait, 1);
    expect(next.y).toBe(0);
    expect(next.height).toBe(1);
    expect(next.x + next.width).toBeLessThanOrEqual(1);
    expect(next.width * 1920 / (next.height * 1080)).toBeCloseTo(9 / 16);
  });
  it("captures only the exact selected source coordinates", () => {
    expect(sourceCrop(rect, 1920, 1080)).toEqual({ x: 384, y: 216, width: 768, height: 432 });
  });
  it("moves freely but never leaves the shared image", () => {
    expect(moveCrop(rect, 0.1, -0.1)).toEqual({ ...rect, x: 0.30000000000000004, y: 0.1 });
    expect(moveCrop(rect, 5, -5)).toEqual({ ...rect, x: 0.6, y: 0 });
  });
  it("keeps free resizing unconstrained by aspect ratio", () => {
    expect(resizeCrop(rect, "se", 0.1, 0.2, "free", 1920, 1080)).toEqual({ x: 0.2, y: 0.2, width: 0.5, height: 0.6000000000000001 });
    expect(fitRatio(rect, "free", 1920, 1080)).toEqual(rect);
  });
  it.each<[CropRatio, number]>([["landscape", 16 / 9], ["portrait", 9 / 16], ["square", 1]])("applies %s in source pixels, not preview percentages", (ratio, expected) => {
    const selected = sourceCrop(fitRatio(rect, ratio, 1920, 1080), 1920, 1080);
    expect(selected.width / selected.height).toBeCloseTo(expected, 8);
  });
  it.each<Corner>(["nw", "ne", "sw", "se"])("resizes corner %s without leaving source bounds", (corner) => {
    const next = resizeCrop(rect, corner, 3, -3, "portrait", 1920, 1080);
    expect(next.x).toBeGreaterThanOrEqual(0);
    expect(next.y).toBeGreaterThanOrEqual(0);
    expect(next.x + next.width).toBeLessThanOrEqual(1.00000001);
    expect(next.y + next.height).toBeLessThanOrEqual(1.00000001);
    expect(next.width * 1920 / (next.height * 1080)).toBeCloseTo(9 / 16, 8);
  });
  it("produces even encoder dimensions matching the selected aspect", () => {
    expect(outputSize(rect, 1920, 1080, 1080)).toEqual({ width: 768, height: 432 });
  });
});