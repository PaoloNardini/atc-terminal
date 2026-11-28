import type { WaypointSnapshot } from '../../src/shared/protocol'

import { Canvas } from "./graphic/canvas"

export const loadWaypoints = (waypoints: Record<string, WaypointSnapshot>, canvas: Canvas) => {
    void canvas
    console.log( `Received waypoints`)
    Object.entries(waypoints).forEach(([key, wp])  => {
        void key
        canvas.addWaypoint(wp)
    })
}