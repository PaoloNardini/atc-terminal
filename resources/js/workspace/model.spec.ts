import { defaultLayout, readLayout, reduceLayout, settings } from './model'

it('retains panel identity and settings through detach, close and attach without touching the original model', () => {
  const original = defaultLayout()
  const changed = reduceLayout(original, {
    type: 'settings',
    id: 'radar-main',
    settings: {
      ...settings(),
      draft: 'PLANE0 H270',
      radar: {
        zoom: 2,
        centerX: 400,
        centerY: 300,
        navigation: false,
        labels: true,
        trails: false,
        filter: 'PLANE0',
      },
    },
  })
  const detached = reduceLayout(changed, {
    type: 'move',
    id: 'radar-main',
    location: 'window-2',
  })
  const hidden = reduceLayout(detached, {
    type: 'hide',
    id: 'radar-main',
    hidden: true,
  })
  const attached = reduceLayout(hidden, {
    type: 'move',
    id: 'radar-main',
    location: 'main',
  })
  expect(attached.panels[0]).toMatchObject({
    id: 'radar-main',
    location: 'main',
    hidden: false,
    settings: changed.panels[0].settings,
  })
  expect(original.panels[0].settings.draft).toBe('')
  expect(readLayout(JSON.parse(JSON.stringify(attached)))).toEqual(attached)
})
it('rejects corrupt, duplicate, oversized and obsolete layouts', () => {
  expect(() => readLayout({ version: 0 })).toThrow()
  const layout = defaultLayout()
  layout.panels.push(layout.panels[0])
  expect(() => readLayout(layout)).toThrow('Duplicate')
  expect(() =>
    readLayout({
      ...defaultLayout(),
      panels: Array(25).fill(defaultLayout().panels[0]),
    })
  ).toThrow()
  expect(() =>
    reduceLayout(defaultLayout(), {
      type: 'settings',
      id: 'radar-main',
      settings: {
        ...settings(),
        radar: {
          zoom: 0,
          centerX: 0,
          centerY: 0,
          navigation: true,
          labels: true,
          trails: true,
          filter: '',
        },
      },
    })
  ).toThrow()
})
it('keeps multiple radar views independent, prunes obsolete detached geometry and versions explicit layout reset', () => {
  let layout = reduceLayout(defaultLayout(), {
    type: 'add',
    panel: {
      id: 'radar-2',
      type: 'radar',
      title: 'Radar 2',
      location: 'main',
      hidden: false,
      settings: settings(),
    },
  })
  layout = reduceLayout(layout, {
    type: 'settings',
    id: 'radar-2',
    settings: { ...settings(), filter: 'OTHER' },
  })
  expect(layout.panels[0].settings.filter).toBe('')
  layout = reduceLayout(layout, {
    type: 'move',
    id: 'radar-2',
    location: 'away',
  })
  layout = reduceLayout(layout, {
    type: 'dock',
    location: 'away',
    dock: { panels: {} },
  })
  layout = reduceLayout(layout, {
    type: 'move',
    id: 'radar-2',
    location: 'main',
  })
  expect(layout.docks.away).toBeUndefined()
  const reset = reduceLayout(layout, { type: 'reset' })
  expect(reset.epoch).toBe(layout.epoch + 1)
  expect(reset.panels.filter((p) => !p.hidden)).toHaveLength(4)
  expect(reset.panels.map((p) => p.type)).toEqual(
    expect.arrayContaining(['schedule', 'metar', 'runways'])
  )
  expect(reset.revision).toBe(layout.revision + 1)
})

it('restores an explicitly saved preference with fresh fencing versions', () => {
  const saved = defaultLayout()
  saved.panels[0].hidden = true
  const current = { ...defaultLayout(), epoch: 4, revision: 30 }
  const restored = reduceLayout(current, { type: 'restore', layout: saved })
  expect(restored.panels[0].hidden).toBe(true)
  expect(restored.epoch).toBe(5)
  expect(restored.revision).toBe(31)
  expect(saved.epoch).toBe(0)
})

it('upgrades old radar preferences and retains independent map-layer selections', () => {
  const layout = defaultLayout()
  const radar = {
    zoom: 1,
    centerX: 512,
    centerY: 384,
    navigation: true,
    labels: true,
    trails: true,
    filter: '',
  }
  layout.panels[0].settings.radar = radar
  const upgraded = readLayout(layout)
  expect(upgraded.panels[0].settings.radar).toMatchObject({
    navaids: true,
    fixes: true,
    atsPoints: true,
    waypoints1: true,
    waypoints2: true,
    runways: true,
    centerlines: true,
    pointLabels: true,
    grid: false,
  })
  upgraded.panels[0].settings.radar!.navaids = false
  upgraded.panels[0].settings.radar!.grid = true
  expect(readLayout(upgraded).panels[0].settings.radar).toMatchObject({
    navaids: false,
    grid: true,
  })
  expect(() =>
    readLayout({
      ...layout,
      panels: [
        {
          ...layout.panels[0],
          settings: {
            ...layout.panels[0].settings,
            radar: { ...radar, fixes: 'invalid' },
          },
        },
      ],
    })
  ).toThrow('Invalid radar layer')
})

it('migrates the old generic-waypoint toggle and preserves independent name groups', () => {
  const layout = defaultLayout()
  layout.panels[0].settings.radar = {
    zoom: 1,
    centerX: 512,
    centerY: 384,
    navigation: true,
    labels: true,
    trails: true,
    filter: '',
    waypoints: false,
  }
  expect(readLayout(layout).panels[0].settings.radar).toMatchObject({
    waypoints1: false,
    waypoints2: false,
  })
  layout.panels[0].settings.radar.waypoints1 = true
  expect(readLayout(layout).panels[0].settings.radar).toMatchObject({
    waypoints1: true,
    waypoints2: false,
  })
})

it('validates and restores the strips traffic filter while upgrading old settings to All', () => {
  const layout = defaultLayout()
  const panel = layout.panels.find((p) => p.type === 'strips')!
  delete panel.settings.stripView
  expect(
    readLayout(layout).panels.find((p) => p.type === 'strips')!.settings
      .stripView
  ).toBe('all')
  panel.settings.stripView = 'arrival'
  expect(
    readLayout(layout).panels.find((p) => p.type === 'strips')!.settings
      .stripView
  ).toBe('arrival')
  ;(panel.settings as unknown as { stripView: string }).stripView = 'invalid'
  expect(() => readLayout(layout)).toThrow('Invalid strip view')
})

it('round trips independent airport waypoint settings and rejects malformed preferences', () => {
  const layout = defaultLayout()
  const layers = {
    enroute: false,
    terminal: true,
    low: true,
    high: false,
    airports: {
      LIRF: {
        enabled: false,
        sid: true,
        star: false,
        approach: true,
        centerlines: false,
        runways: true,
      },
      LIRA: {
        enabled: true,
        sid: false,
        star: true,
        approach: false,
        centerlines: true,
        runways: false,
      },
    },
  }
  layout.panels[0].settings.radar = {
    zoom: 1,
    centerX: 512,
    centerY: 384,
    navigation: true,
    labels: true,
    trails: true,
    filter: '',
    waypointLayers: layers,
  }
  expect(
    readLayout(JSON.parse(JSON.stringify(layout))).panels[0].settings.radar
      ?.waypointLayers
  ).toEqual(layers)
  ;(layers.airports.LIRF as any).sid = 'invalid'
  expect(() => readLayout(layout)).toThrow('Invalid airport layers')
})
