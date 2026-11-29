import { Application, BitmapFont, Container, Rectangle } from 'pixi.js'
import type {
  PlaneSnapshot,
  RunwaySnapshot,
  ScenarioSnapshot,
  WaypointSnapshot,
} from '../../../src/shared/protocol'
import type { RadarDisplay } from '../display'
import type { SocketFactoryInterface } from '../socket'
import { SocketMsgType } from '../../../src/core/entities/SocketMsgType'
import { ViewParameters, zoomAt } from './view'
import { RunwayGraphic } from './runway'
import { WaypointGraphic } from './waypoint'
import { PlaneGraphic } from './plane'
import { GridGraphic } from './grid'

let sequence = 0
export class Canvas implements RadarDisplay {
  readonly app = new Application()
  readonly mainContainer = new Container()
  readonly parameters = new ViewParameters()
  readonly planes = new Map<string, PlaneGraphic>()
  readonly navigation = new Container()
  readonly trails = new Container()
  readonly symbols = new Container()
  readonly labels = new Container()
  private readonly fontFamily = `Radar${sequence++}`
  private element?: HTMLCanvasElement
  private observer?: ResizeObserver
  private socket?: SocketFactoryInterface
  private frame?: number
  private disposed = false
  private ready = false
  private drag?: {
    pointerId: number
    x: number
    y: number
    mapX: number
    mapY: number
    moved: boolean
  }
  private selectedId?: string
  private suppressSelection = false

  async init() {
    const canvas = document.getElementById('mainCanvas') as HTMLCanvasElement
    this.element = canvas
    const host = canvas.parentElement!
    await this.app.init({
      canvas,
      width: 1280,
      height: 1024,
      preference: ['webgl'],
      resolution: window.devicePixelRatio || 1,
      autoDensity: true,
      antialias: true,
      background: 0x000000,
      autoStart: false,
      sharedTicker: false,
    })
    if (this.disposed) {
      this.app.destroy(false, { children: true, context: true, style: true })
      return
    }
    BitmapFont.install({
      name: this.fontFamily,
      style: { fontFamily: 'Courier', fontSize: 10, fill: 0xffffff },
      chars: [[' ', '~'], '↑↓'],
      resolution: Math.max(2, window.devicePixelRatio || 1),
    })
    this.ready = true
    this.navigation.eventMode = 'none'
    this.trails.eventMode = 'none'
    this.labels.eventMode = 'none'
    this.mainContainer.addChild(
      this.navigation,
      this.trails,
      this.symbols,
      this.labels
    )
    this.app.stage.addChild(this.mainContainer)
    this.app.stage.eventMode = 'static'
    this.app.stage.hitArea = new Rectangle(0, 0, 1280, 1024)
    this.app.stage.on('pointerdown', this.pointerDown)
    this.app.stage.on('globalpointermove', this.pointerMove)
    this.app.stage.on('pointerup', this.pointerUp)
    this.app.stage.on('pointerupoutside', this.pointerUp)
    this.app.stage.on('pointercancel', this.pointerCancel)
    canvas.addEventListener('wheel', this.wheel, { passive: false })
    canvas.addEventListener('lostpointercapture', this.pointerCancel)
    this.observer = new ResizeObserver(() =>
      this.resize(host.clientWidth, host.clientHeight)
    )
    this.observer.observe(host)
    this.invalidate()
  }
  connect(socket: SocketFactoryInterface) {
    this.socket = socket
  }
  private pointerDown = (event: import('pixi.js').FederatedPointerEvent) => {
    if (event.button !== 0) return
    this.suppressSelection = false
    this.drag = {
      pointerId: event.pointerId,
      x: event.global.x,
      y: event.global.y,
      mapX: this.mainContainer.x,
      mapY: this.mainContainer.y,
      moved: false,
    }
    this.app.canvas.setPointerCapture(event.pointerId)
  }
  private pointerMove = (event: import('pixi.js').FederatedPointerEvent) => {
    const d = this.drag
    if (!d || d.pointerId !== event.pointerId) return
    if (Math.hypot(event.global.x - d.x, event.global.y - d.y) > 3) {
      d.moved = true
      this.suppressSelection = true
    }
    if (d.moved) {
      this.mainContainer.position.set(
        d.mapX + event.global.x - d.x,
        d.mapY + event.global.y - d.y
      )
      this.invalidate()
    }
  }
  private pointerUp = (event: import('pixi.js').FederatedPointerEvent) => {
    const d = this.drag
    if (!d || d.pointerId !== event.pointerId) return
    if (this.app.canvas.hasPointerCapture(event.pointerId))
      this.app.canvas.releasePointerCapture(event.pointerId)
    this.drag = undefined
    if (!d.moved && event.target === this.app.stage)
      void this.socket?.sendMessage(SocketMsgType.MSG_MOUSE, {
        e: 'click',
        x: event.global.x,
        y: event.global.y,
      })
  }
  private pointerCancel = () => {
    this.drag = undefined
  }
  private wheel = (event: WheelEvent) => {
    event.preventDefault()
    const rect = this.app.canvas.getBoundingClientRect()
    const x =
        ((event.clientX - rect.left) * this.app.screen.width) / rect.width,
      y = ((event.clientY - rect.top) * this.app.screen.height) / rect.height
    const next = zoomAt(
      {
        x: this.mainContainer.x,
        y: this.mainContainer.y,
        scale: this.mainContainer.scale.x,
      },
      x,
      y,
      event.deltaY > 0 ? 0.9 : 1 / 0.9
    )
    this.mainContainer.position.set(next.x, next.y)
    this.mainContainer.scale.set(next.scale)
    this.parameters.currentScale = next.scale
    this.invalidate()
  }
  resize(width: number, height: number) {
    if (!this.ready || this.disposed || width <= 0 || height <= 0) return
    const dx = (width - this.app.screen.width) / 2,
      dy = (height - this.app.screen.height) / 2
    this.mainContainer.x += dx
    this.mainContainer.y += dy
    this.app.renderer.resize(width, height, window.devicePixelRatio || 1)
    this.app.stage.hitArea = new Rectangle(0, 0, width, height)
    this.invalidate()
  }
  invalidate = () => {
    if (!this.ready || this.disposed || this.frame !== undefined) return
    this.frame = requestAnimationFrame(() => {
      this.frame = undefined
      if (!this.disposed) this.app.render()
    })
  }
  addRunway = (runway: RunwaySnapshot) => {
    this.navigation.addChild(new RunwayGraphic(runway, this.parameters))
    this.invalidate()
  }
  addWaypoint = (waypoint: WaypointSnapshot) => {
    this.navigation.addChild(
      new WaypointGraphic(waypoint, this.parameters, this.fontFamily)
    )
    this.invalidate()
  }
  addGrid = () => {
    this.navigation.addChild(new GridGraphic(this.parameters))
    this.invalidate()
  }
  replaceState = (
    scenario: ScenarioSnapshot | null,
    planes: PlaneSnapshot[]
  ) => {
    if (!this.ready || this.disposed) return
    this.selectedId = undefined
    for (const graphic of this.planes.values()) graphic.destroy()
    this.planes.clear()
    for (const child of this.navigation.removeChildren())
      child.destroy({ children: true, context: true, style: true })
    // Full replacements can arrive in quick succession. Compact Pixi's released-resource
    // hashes now rather than retaining tombstones until its periodic GC pass.
    this.app.renderer.gc.run()
    if (scenario) {
      this.parameters.latitudeCenter = scenario.latitudeCenter
      this.parameters.longitudeCenter = scenario.longitudeCenter
      for (const runway of scenario.runways) this.addRunway(runway)
      for (const waypoint of Object.values(scenario.waypoints))
        this.addWaypoint(waypoint)
    }
    for (const plane of planes) this.upsertPlane(plane)
    this.invalidate()
  }
  upsertPlane = (plane: PlaneSnapshot) => {
    if (!this.ready || this.disposed) return
    const existing = this.planes.get(plane.id)
    if (existing) existing.update(plane, this.parameters)
    else {
      const graphic = new PlaneGraphic(
        plane,
        this.parameters,
        this.fontFamily,
        this.select
      )
      this.planes.set(plane.id, graphic)
      this.trails.addChild(graphic.trail)
      this.symbols.addChild(graphic.symbol)
      this.labels.addChild(graphic.annotation)
    }
    this.invalidate()
  }
  private select = (plane: PlaneSnapshot) => {
    if (this.suppressSelection) return
    this.selectedId = plane.id
    for (const [id, graphic] of this.planes)
      graphic.setSelected(id === this.selectedId)
    const input = document.getElementById('input') as HTMLInputElement | null
    if (input) {
      input.value = `${plane.callsign} `
      input.focus()
    }
    this.invalidate()
  }
  dispose = () => {
    if (this.disposed) return
    this.disposed = true
    if (this.frame !== undefined) cancelAnimationFrame(this.frame)
    this.observer?.disconnect()
    // A destroyed WebGL context cannot be reused on the same canvas. Leave a clean
    // element for remount/HMR, including when disposal races asynchronous init.
    if (this.element?.isConnected)
      this.element.replaceWith(this.element.cloneNode(false))
    if (!this.ready) return // init releases its application if disposal races asynchronous setup
    this.app.canvas.removeEventListener('wheel', this.wheel)
    this.app.canvas.removeEventListener(
      'lostpointercapture',
      this.pointerCancel
    )
    for (const graphic of this.planes.values()) graphic.destroy()
    this.planes.clear()
    this.app.stage.removeAllListeners()
    this.app.destroy(false, { children: true, context: true, style: true })
    BitmapFont.uninstall(this.fontFamily)
  }
}
