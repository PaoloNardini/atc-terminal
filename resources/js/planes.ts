import type { PlaneSnapshot } from '../../src/shared/protocol'
import type { Canvas } from './graphic/canvas'
export const addPlane = (plane: PlaneSnapshot, canvas: Canvas) =>
  canvas.upsertPlane(plane)
export const updatePlane = addPlane
