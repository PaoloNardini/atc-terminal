export type Point = { x: number; y: number }
export type Box = Point & { width: number; height: number }
export type Line = { from: Point; to: Point; padding?: number }
export const boxesOverlap = (a: Box, b: Box) =>
  a.x < b.x + b.width &&
  a.x + a.width > b.x &&
  a.y < b.y + b.height &&
  a.y + a.height > b.y
export const lineIntersectsBox = (
  { from, to, padding = 0 }: Line,
  rect: Box
) => {
  const box = {
    x: rect.x - padding,
    y: rect.y - padding,
    width: rect.width + padding * 2,
    height: rect.height + padding * 2,
  }
  return !!clipLine({ from, to }, box)
}

/** Parametric interval of a segment inside a rectangle, including crossing segments. */
export const clipLine = (
  { from, to }: Line,
  box: Box
): { low: number; high: number } | undefined => {
  let low = 0,
    high = 1
  for (const [start, delta, min, max] of [
    [from.x, to.x - from.x, box.x, box.x + box.width],
    [from.y, to.y - from.y, box.y, box.y + box.height],
  ]) {
    if (Math.abs(delta) < 1e-9) {
      if (start < min || start > max) return undefined
      continue
    }
    const a = (min - start) / delta,
      b = (max - start) / delta
    low = Math.max(low, Math.min(a, b))
    high = Math.min(high, Math.max(a, b))
    if (low > high) return undefined
  }
  return { low, high }
}
/** Greedy priority placement. Suppress labels when no clear position exists. */
export const placeLabel = (
  anchor: Point,
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  occupied: Box[] | LabelIndex,
  lines: Line[],
  important = false
): Box | undefined => {
  if (
    anchor.x < -30 ||
    anchor.y < -30 ||
    anchor.x > viewport.width + 30 ||
    anchor.y > viewport.height + 30
  )
    return
  const offsets: Point[] = []
  for (const gap of important ? [10, 24, 42, 64, 92, 128] : [8, 18, 32])
    offsets.push(
      { x: gap, y: -size.height - gap },
      { x: gap, y: gap },
      { x: -size.width - gap, y: -size.height - gap },
      { x: -size.width - gap, y: gap },
      { x: -size.width / 2, y: -size.height - gap },
      { x: -size.width / 2, y: gap },
      { x: gap, y: -size.height / 2 },
      { x: -size.width - gap, y: -size.height / 2 }
    )
  for (const offset of offsets) {
    const box = { x: anchor.x + offset.x, y: anchor.y + offset.y, ...size }
    if (
      box.x < 4 ||
      box.y < 4 ||
      box.x + box.width > viewport.width - 4 ||
      box.y + box.height > viewport.height - 4
    )
      continue
    const padded = {
      x: box.x - 3,
      y: box.y - 3,
      width: box.width + 6,
      height: box.height + 6,
    }
    if (
      (Array.isArray(occupied)
        ? occupied.some((other) => boxesOverlap(padded, other))
        : occupied.overlaps(padded)) ||
      lines.some((line) => lineIntersectsBox(line, padded))
    )
      continue
    if (Array.isArray(occupied)) occupied.push(padded)
    else occupied.add(padded)
    return box
  }
  return undefined
}

/** Screen-space bins keep dense scenes from doing an all-pairs label/marker scan. */
export class LabelIndex {
  private cells = new Map<string, Box[]>()
  constructor(boxes: Box[] = []) {
    for (const box of boxes) this.add(box)
  }
  private keys(box: Box) {
    const result: string[] = []
    for (
      let x = Math.floor(box.x / 32);
      x <= Math.floor((box.x + box.width) / 32);
      x++
    )
      for (
        let y = Math.floor(box.y / 32);
        y <= Math.floor((box.y + box.height) / 32);
        y++
      )
        result.push(`${x}/${y}`)
    return result
  }
  add(box: Box) {
    for (const key of this.keys(box)) {
      const entries = this.cells.get(key)
      if (entries) entries.push(box)
      else this.cells.set(key, [box])
    }
  }
  overlaps(box: Box) {
    return this.keys(box).some((key) =>
      this.cells.get(key)?.some((other) => boxesOverlap(box, other))
    )
  }
}
