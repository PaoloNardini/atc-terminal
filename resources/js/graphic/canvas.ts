import {
  Application,
  BitmapFont,
  Container,
  Rectangle,
  Graphics,
} from 'pixi.js'
import type {
  PlaneSnapshot,
  RunwaySnapshot,
  ScenarioSnapshot,
  WaypointSnapshot,
} from '../../../src/shared/protocol'
import type { RadarDisplay } from '../display'
import type { SocketFactoryInterface } from '../socket'
import { SocketMsgType } from '../../../src/core/entities/SocketMsgType'
import {
  ViewParameters,
  zoomAt,
  project,
  fitRoutePreview,
  defaultRadarSettings,
  type RadarSettings,
} from './view'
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
  readonly routePreview = new Graphics()
  readonly navigation = new Container()
  readonly trails = new Container()
  readonly symbols = new Container()
  readonly labels = new Container()
  private readonly fontFamily = `Radar${sequence++}`
  private element?: HTMLCanvasElement
  private observer?: ResizeObserver
  private resolutionQuery?: MediaQueryList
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
  private visible = true
  private previewView?: { zoom: number; centerX: number; centerY: number }
  private previewPoints: { x: number; y: number }[] = []
  private filters = defaultRadarSettings()
  constructor(
    private readonly options: {
      element?: HTMLCanvasElement
      input?: HTMLInputElement
      onSelect?: (plane: PlaneSnapshot) => void
      onPreview?: (plane: PlaneSnapshot) => void
      onChange?: (settings: RadarSettings) => void
      settings?: RadarSettings
      selectedId?: string
    } = {}
  ) {
    this.selectedId = options.selectedId
    if (options.settings)
      this.filters = { ...defaultRadarSettings(), ...options.settings }
  }
  getSettings(): RadarSettings {
    if (!this.ready) return { ...this.filters }
    if (this.previewView) return { ...this.filters, ...this.previewView }
    return {
      ...this.filters,
      zoom: this.mainContainer.scale.x,
      centerX:
        (this.app.screen.width / 2 - this.mainContainer.x) /
        this.mainContainer.scale.x,
      centerY:
        (this.app.screen.height / 2 - this.mainContainer.y) /
        this.mainContainer.scale.x,
    }
  }
  setFilters(
    filters: Partial<Omit<RadarSettings, 'zoom' | 'centerX' | 'centerY'>>
  ) {
    Object.assign(this.filters, filters)
    this.applyFilters()
    this.changed()
  }
  setVisible(visible: boolean) {
    this.visible = visible
    if (!visible && this.frame !== undefined) {
      cancelAnimationFrame(this.frame)
      this.frame = undefined
    }
    if (visible) this.invalidate()
  }
  private changed() {
    this.options.onChange?.(this.getSettings())
  }
  private applyFilters() {
    this.navigation.visible = this.filters.navigation
    for (const child of this.navigation.children) {
      if (child instanceof WaypointGraphic) {
        child.visible =
          (child.category === 'waypoints' ||
            this.filters[child.category] !== false) &&
          (child.category === 'navaids' ||
            this.filters[child.nameGroup] !== false)
        child.annotation.visible = this.filters.pointLabels !== false
      } else if (child instanceof RunwayGraphic) {
        child.strip.visible = this.filters.runways !== false
        child.centerline.visible = this.filters.centerlines !== false
      } else if (child instanceof GridGraphic)
        child.visible = this.filters.grid === true
    }
    for (const g of this.planes.values()) this.filterGraphic(g)
    this.invalidate()
  }

  private filterGraphic(g: PlaneGraphic) {
    const visible = g.plane.callsign
      .toUpperCase()
      .includes(this.filters.filter.toUpperCase())
    g.symbol.visible = visible
    g.trail.visible = visible && this.filters.trails
    g.annotation.visible = visible && this.filters.labels
  }
  async init() {
    const canvas =
      this.options.element ??
      (document.getElementById('mainCanvas') as HTMLCanvasElement)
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
    if (this.options.settings) {
      this.mainContainer.scale.set(this.filters.zoom)
      this.parameters.currentScale = this.filters.zoom
      this.mainContainer.position.set(
        640 - this.filters.centerX * this.filters.zoom,
        512 - this.filters.centerY * this.filters.zoom
      )
    }
    this.navigation.eventMode = 'none'
    this.routePreview.eventMode = 'none'
    this.trails.eventMode = 'none'
    this.labels.eventMode = 'none'
    this.mainContainer.addChild(
      this.navigation,
      this.routePreview,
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
    this.watchResolution()
    window.addEventListener('resize', this.resolutionChanged)
    this.invalidate()
  }
  private watchResolution() {
    this.resolutionQuery?.removeEventListener('change', this.resolutionChanged)
    this.resolutionQuery = window.matchMedia(
      `(resolution: ${window.devicePixelRatio || 1}dppx)`
    )
    this.resolutionQuery.addEventListener('change', this.resolutionChanged)
  }
  private resolutionChanged = () => {
    if (this.disposed) return
    const host = this.element?.parentElement
    if (host) this.resize(host.clientWidth, host.clientHeight)
    this.watchResolution()
  }
  center() {
    if (!this.ready || this.disposed) return
    this.mainContainer.position.set(
      this.app.screen.width / 2 -
        this.parameters.screenCenterX * this.mainContainer.scale.x,
      this.app.screen.height / 2 -
        this.parameters.screenCenterY * this.mainContainer.scale.x
    )
    this.changed()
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
    if (d.moved) this.changed()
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
    this.changed()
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
    if (this.previewView) this.fitPreview()
    this.invalidate()
  }
  invalidate = () => {
    if (
      !this.ready ||
      this.disposed ||
      !this.visible ||
      this.frame !== undefined
    )
      return
    this.frame = requestAnimationFrame(() => {
      this.frame = undefined
      if (!this.disposed) this.app.render()
    })
  }
  showRoutePreview(
    segments: { latitude: number; longitude: number }[][],
    callsign?: string
  ) {
    if (!this.ready || this.disposed) return
    if (callsign && segments.some((segment) => segment.length)) {
      if (!this.previewView) {
        const { zoom, centerX, centerY } = this.getSettings()
        this.previewView = { zoom, centerX, centerY }
      }
      this.previewPoints = segments
        .flat()
        .map((point) =>
          project(point.latitude, point.longitude, this.parameters)
        )
      this.fitPreview()
    } else if (this.previewView) {
      const saved = this.previewView
      this.previewView = undefined
      this.previewPoints = []
      this.mainContainer.scale.set(saved.zoom)
      this.parameters.currentScale = saved.zoom
      this.mainContainer.position.set(
        this.app.screen.width / 2 - saved.centerX * saved.zoom,
        this.app.screen.height / 2 - saved.centerY * saved.zoom
      )
    }
    this.routePreview.clear()
    let count = 0
    for (const segment of segments) {
      for (const [index, point] of segment.entries()) {
        const p = project(point.latitude, point.longitude, this.parameters)
        if (index === 0) this.routePreview.moveTo(p.x, p.y)
        else this.routePreview.lineTo(p.x, p.y)
        count++
      }
    }
    this.routePreview.stroke({
      width: 2 / this.mainContainer.scale.x,
      color: 0xffd166,
      alpha: 0.95,
    })
    for (const point of segments.flat()) {
      const p = project(point.latitude, point.longitude, this.parameters)
      this.routePreview.circle(p.x, p.y, 3 / this.mainContainer.scale.x)
    }
    this.routePreview.stroke({
      width: 1 / this.mainContainer.scale.x,
      color: 0xffd166,
      alpha: 0.95,
    })
    this.app.canvas.setAttribute(
      'aria-description',
      callsign
        ? `${callsign}: ${count ? `Assigned route preview; zoom ${this.mainContainer.scale.x.toFixed(4)}` : 'No geographic route assigned'}`
        : ''
    )
    this.invalidate()
  }
  private fitPreview() {
    const next = fitRoutePreview(this.previewPoints, this.app.screen, {
      x: this.mainContainer.x,
      y: this.mainContainer.y,
      scale: this.mainContainer.scale.x,
    })
    this.mainContainer.position.set(next.x, next.y)
    this.mainContainer.scale.set(next.scale)
    this.parameters.currentScale = next.scale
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
      this.addGrid()
      for (const runway of scenario.runways) this.addRunway(runway)
      for (const waypoint of Object.values(scenario.waypoints))
        this.addWaypoint(waypoint)
    }
    for (const plane of planes) this.upsertPlane(plane)
    for (const [id, g] of this.planes) g.setSelected(id === this.selectedId)
    this.applyFilters()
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
        this.select,
        this.options.onPreview
      )
      this.planes.set(plane.id, graphic)
      this.trails.addChild(graphic.trail)
      this.symbols.addChild(graphic.symbol)
      this.labels.addChild(graphic.annotation)
    }
    const graphic = this.planes.get(plane.id)
    if (graphic) this.filterGraphic(graphic)
    this.invalidate()
  }
  private select = (plane: PlaneSnapshot) => {
    if (this.suppressSelection) return
    this.selectedId = plane.id
    for (const [id, graphic] of this.planes)
      graphic.setSelected(id === this.selectedId)
    const input =
      this.options.input ??
      (document.getElementById('input') as HTMLInputElement | null)
    if (input) {
      input.value = `${plane.callsign} `
      input.focus()
    }
    this.options.onSelect?.(plane)
    this.invalidate()
  }
  dispose = () => {
    if (this.disposed) return
    this.disposed = true
    if (this.frame !== undefined) cancelAnimationFrame(this.frame)
    this.observer?.disconnect()
    window.removeEventListener('resize', this.resolutionChanged)
    this.resolutionQuery?.removeEventListener('change', this.resolutionChanged)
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
