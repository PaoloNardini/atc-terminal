/** Builds required. Uses a private application and installed Chrome, never a user server. */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdir, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
process.env.APP_ENV = 'qa'
const require = createRequire(import.meta.url)
const { createApplication } = require('../dist/start.js')
// Explicit legacy fixture; database startup/selection is covered by database-scenario-smoke.mjs.
const { makeScenarioGateway: legacyGateway } = require('../dist/infrastructure/navdata/plainTextGateway/Scenario.js')
const { seededRandom } = require('../dist/core/SimulationClock.js')
const app = createApplication({ scenarioGateway: legacyGateway(), random: seededRandom(42), now: () => 0 })
const address = await app.listen(0)
let browser
const errors = []
try {
  browser = await chromium.launch({
    ...(process.env.CHROME_BIN
      ? { executablePath: process.env.CHROME_BIN }
      : { channel: 'chrome' }),
    headless: process.env.HEADLESS === '1',
    args:
      process.platform === 'linux' && process.env.HEADLESS !== '1'
        ? ['--ozone-platform=x11']
        : [],
  })
  const context = await browser.newContext({
    viewport: { width: 1920, height: 1200 },
  })
  context.on('page', (page) =>
    page.on('pageerror', (e) => errors.push(e.message))
  )
  await context.addInitScript(() => {
    window.__spoken = []
    window.__spokenRoles = []
    Object.defineProperty(window, 'speechSynthesis', {
      value: {
        getVoices: () => [],
        cancel: () => {},
        speak: (utterance) => {
          window.__spoken.push(utterance.text)
          window.__spokenRoles.push(utterance.pitch)
          setTimeout(() => utterance.onend?.({}), 0)
        },
      },
    })
  })
  const page = await context.newPage()
  await page.goto(`http://127.0.0.1:${address.port}/?workspace=schedule-test`)
  await page.waitForFunction(
    () =>
      document.getElementById('connection-status')?.textContent === 'Connected'
  )
  const enableLayout = async (window) => {
    const toggle = window.getByRole('button', { name: 'Layout', exact: true })
    await toggle.waitFor()
    if ((await toggle.getAttribute('aria-pressed')) === 'false')
      await toggle.click()
  }
  assert.equal(await page.locator('.workspace-sidebar').isVisible(), false)
  assert.equal(await page.locator('.panel-toolbar').first().isVisible(), false)
  assert.equal(
    await page.locator('.dv-tabs-and-actions-container').first().isVisible(),
    false
  )
  assert.equal(
    await page.getByPlaceholder('Filter airport / callsign').count(),
    0
  )
  await enableLayout(page)
  assert.equal(await page.locator('.workspace-sidebar').isVisible(), true)
  assert.equal(await page.locator('.panel-toolbar').first().isVisible(), true)
  await page.getByRole('button', { name: 'Layout', exact: true }).click()
  assert.equal(await page.locator('.workspace-sidebar').isVisible(), false)
  assert.equal(await page.locator('.panel-toolbar').first().isVisible(), false)
  assert.equal(
    await page.locator('.dv-tabs-and-actions-container').first().isVisible(),
    false
  )
  await enableLayout(page)
  const panel = (window, id) =>
    window.locator(`section.panel[data-panel-id="${id}"]`)
  const controls = panel(page, 'controls-main')
  await app.useCases.loadScenario({context:app.context,useCases:app.useCases,name:'ROME'})
  await page.waitForFunction(() =>
    document.querySelector('.scenario-label')?.textContent.includes('ROME')
  )
  const mapOptions = [
    'Navaids',
    'Procedure fixes',
    'ATS points',
    'Waypoints-1',
    'Waypoints-2',
    'Runways',
    'Centerlines',
    'Point labels',
    'Grid',
  ]
  const radar = panel(page, 'radar-main')
  for (const name of mapOptions) {
    const checkbox = radar.getByRole('checkbox', { name, exact: true })
    await checkbox.setChecked(name === 'Grid')
  }
  await radar
    .getByRole('checkbox', { name: 'Waypoints-1', exact: true })
    .check()
  assert.equal(
    await radar
      .getByRole('checkbox', { name: 'Waypoints-2', exact: true })
      .isChecked(),
    false
  )
  await radar
    .getByRole('checkbox', { name: 'Waypoints-1', exact: true })
    .uncheck()
  await radar
    .getByLabel('Radar label size', { exact: true })
    .selectOption('medium')
  await page.getByRole('button', { name: 'Add Radar', exact: true }).click()
  const radarPanels = page.locator(
    'section.panel:not([data-panel-id="radar-main"]):has(canvas)'
  )
  await radarPanels.first().waitFor()
  const secondId = await radarPanels.first().getAttribute('data-panel-id')
  assert.notEqual(secondId, 'radar-main')
  assert.equal(
    await panel(page, secondId)
      .getByRole('checkbox', { name: 'Navaids', exact: true })
      .isChecked(),
    true
  )
  assert.equal(
    await panel(page, secondId)
      .getByLabel('Radar label size', { exact: true })
      .inputValue(),
    'small'
  )
  await panel(page, secondId)
    .getByRole('button', { name: 'Hide', exact: true })
    .click()
  // Focus the new types from the default panel list; existing saved layouts use Add buttons.
  for (const title of ['Schedule', 'METAR', 'Runways']) {
    const row = page.locator('.panel-list > div').filter({
      has: page.locator('span', { hasText: new RegExp(`^${title}$`) }),
    })
    await row.getByRole('button', { name: 'Show', exact: true }).click()
  }
  const schedule = panel(page, 'schedule-main')
  await schedule
    .getByLabel('Simulation complexity', { exact: true })
    .selectOption('5')
  await schedule
    .getByRole('button', { name: 'Start/Reset simulation', exact: true })
    .click()
  await schedule.locator('.schedule-flight').first().waitFor()
  assert.equal(app.context.traffic.running, true)
  assert.equal(app.context.traffic.complexity, 5)
  assert.ok(app.context.traffic.flights.some((f) => f.direction === 'arrival'))
  assert.ok(
    app.context.traffic.flights.some((f) => f.direction === 'departure')
  )
  const weather = structuredClone(app.context.scenario.weather)
  assert.equal(
    await panel(page, 'metar-main').locator('.metar-report').count(),
    3
  )
  assert.equal(
    await panel(page, 'runways-main').locator('.runway-row').count(),
    12
  )
  const sync = () =>
    app.useCases.dispatch({
      context: app.context,
      msgType: 'GEN',
      payload: { type: 'SNAPSHOT' },
    })
  const advanceTo = async (seconds) => {
    while (app.context.elapsedSeconds < seconds)
      app.simulation.tick(Math.min(2, seconds - app.context.elapsedSeconds))
    await sync()
  }
  const pending = app.context.traffic.flights.find(
    (f) => f.status === 'scheduled' && f.handoffSeconds > 200
  )
  assert.ok(pending)
  await advanceTo(pending.handoffSeconds - 179)
  const inactive = panel(page, 'strips-main').locator(
    `.inactive-strip[data-flight-id="${pending.id}"]`
  )
  await inactive.waitFor()
  assert.ok(
    app.simulation
      .snapshot()
      .traffic.pendingTracks.every(
        (track) =>
          app.context.traffic.flights.find((f) => f.id === track.flightId)
            ?.direction === 'arrival'
      )
  )
  assert.equal(
    app.context.planes.some((p) => p.scheduleId === pending.id),
    false
  )
  await advanceTo(pending.handoffSeconds + 2)
  await inactive.waitFor({ state: 'detached' })
  const plane = app.context.planes.find((p) => p.scheduleId === pending.id)
  assert.ok(plane)
  await panel(page, 'strips-main')
    .locator(`[data-plane-id="${plane.id}"]`)
    .waitFor()
  const stripsPanel = panel(page, 'strips-main')
  await stripsPanel
    .getByRole('button', { name: 'Arrivals', exact: true })
    .click()
  assert.deepEqual(
    await stripsPanel.locator('.strip-group h3').allTextContents(),
    ['Arrivals']
  )
  await stripsPanel
    .getByRole('button', { name: 'Departures', exact: true })
    .click()
  assert.deepEqual(
    await stripsPanel.locator('.strip-group h3').allTextContents(),
    ['Departures']
  )
  await stripsPanel.getByRole('button', { name: 'All', exact: true }).click()
  assert.equal(
    await stripsPanel.locator('[data-strip-view][aria-pressed="true"]').count(),
    1
  )
  const radarCanvas = panel(page, 'radar-main').locator('canvas')
  const waitPreview = async (shown) => {
    await page.waitForFunction(
      ({ shown }) => {
        const text =
          document
            .querySelector('section.panel[data-panel-id="radar-main"] canvas')
            ?.getAttribute('aria-description') ?? ''
        return shown ? text.includes('Assigned route preview') : text === ''
      },
      { shown },
      { polling: 100, timeout: 10000 }
    )
  }
  const airborne = app.context.planes.find((candidate) => candidate.fl > 0)
  assert.ok(airborne)
  const commandInput = panel(page, 'communications-main').locator(
    '.command-form input'
  )
  await commandInput.fill(`${airborne.callsign} `)
  const commandCount = app.context.communications.length
  await panel(page, 'communications-main').getByRole('option').first().waitFor()
  await page.screenshot({ path: 'docs/validation/command-suggestions.png' })
  await commandInput.press('ArrowDown')
  await commandInput.press('Enter')
  assert.equal(await commandInput.inputValue(), `${airborne.callsign} F`)
  await panel(page, 'communications-main').getByRole('option').first().waitFor()
  assert.equal(
    app.context.communications.length,
    commandCount,
    'action selection is not a command submission'
  )
  await commandInput.press('ArrowDown')
  await commandInput.press('Enter')

  assert.match(
    await commandInput.inputValue(),
    new RegExp(`^${airborne.callsign} .+`)
  )
  assert.equal(
    app.context.communications.length,
    commandCount,
    'choosing a suggestion does not submit a command'
  )
  await commandInput.fill(`${airborne.callsign} `)
  await panel(page, 'communications-main')
    .getByRole('option', { name: /^Go direct to/ })
    .click()
  assert.equal(await commandInput.inputValue(), `${airborne.callsign} TO `)
  await panel(page, 'communications-main').getByRole('option').first().waitFor()
  await page.screenshot({ path: 'docs/validation/command-parameters.png' })
  await panel(page, 'communications-main').getByRole('option').first().click()
  assert.match(await commandInput.inputValue(), / TO [A-Z0-9]+$/)
  assert.equal(
    app.context.communications.length,
    commandCount,
    'direct-to parameter selection does not submit'
  )
  await commandInput.fill(`${airborne.callsign} S`)
  await panel(page, 'communications-main').getByRole('option').first().click()
  assert.match(await commandInput.inputValue(), / S\d+$/)
  assert.equal(app.context.communications.length, commandCount)
  await commandInput.fill('')
  await commandInput.press('Escape')
  const selectedStrip = panel(page, 'strips-main').locator(
    `[data-plane-id="${plane.id}"]`
  )
  await selectedStrip.click()
  await panel(page, 'strips-main')
    .locator('.command-form input')
    .press('Escape')
  assert.equal(await selectedStrip.getAttribute('aria-pressed'), 'true')
  assert.equal(
    await panel(page, 'schedule-main')
      .locator(`[data-flight-id="${pending.id}"]`)
      .getAttribute('aria-current'),
    'true'
  )
  await page.screenshot({ path: 'docs/validation/selected-aircraft.png' })

  for (const source of [
    panel(page, 'strips-main').locator(`[data-plane-id="${plane.id}"]`),
    panel(page, 'schedule-main').locator(`[data-flight-id="${pending.id}"]`),
  ]) {
    const originalPixels = await radarCanvas.screenshot()
    await source.hover()
    await page.mouse.down()
    await waitPreview(true)
    await panel(page, 'radar-main')
      .locator('.route-details:not([hidden])')
      .waitFor()
    assert.ok(
      (await panel(page, 'radar-main').locator('.route-details li').count()) > 0
    )
    assert.match(await radarCanvas.getAttribute('aria-description'), /zoom 0\./)
    await page.mouse.up()
    await waitPreview(false)
    assert.equal(
      await panel(page, 'radar-main').locator('.route-details').isVisible(),
      false
    )
    assert.deepEqual(
      await radarCanvas.screenshot(),
      originalPixels,
      'release restores exact previous radar pixels'
    )
  }
  // Center the aircraft using the same world projection as the saved radar view.
  const box = await radarCanvas.boundingBox()
  const savedRadar = await page.evaluate(
    () =>
      JSON.parse(
        localStorage.getItem('atc-workspace:schedule-test:v1')
      ).panels.find((p) => p.id === 'radar-main').settings.radar
  )
  const dx =
    (plane.longitude - app.context.scenario.longitudeCenter) * 1500 +
    512 -
    savedRadar.centerX
  const dy =
    -(plane.latitude - app.context.scenario.latitudeCenter) * 1500 +
    384 -
    savedRadar.centerY
  let moveX = -dx * savedRadar.zoom,
    moveY = -dy * savedRadar.zoom
  for (
    let i = 0;
    i < 60 && (Math.abs(moveX) > 0.01 || Math.abs(moveY) > 0.01);
    i++
  ) {
    const x = Math.max(-box.width / 3, Math.min(box.width / 3, moveX))
    const y = Math.max(-box.height / 3, Math.min(box.height / 3, moveY))
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(
      box.x + box.width / 2 + x,
      box.y + box.height / 2 + y,
      { steps: 3 }
    )
    await page.mouse.up()
    moveX -= x
    moveY -= y
  }
  await page.mouse.move(box.x + box.width / 2 + 3, box.y + box.height / 2 + 3)
  await page.mouse.down()
  await waitPreview(true)
  await panel(page, 'radar-main').screenshot({
    path: 'docs/validation/route-preview.png',
  })
  await page.mouse.up()
  await waitPreview(false)
  // Right-click pins the route through release, interaction with details and focus changes.
  await page.mouse.move(box.x + box.width / 2 + 3, box.y + box.height / 2 + 3)
  await page.mouse.down({ button: 'right' })
  await page.mouse.up({ button: 'right' })
  await waitPreview(true)
  const pickRadarWaypoint = async (input, withPreview) => {
    await input.fill(`${airborne.callsign} TO `)
    await page.bringToFront()
    await page.waitForFunction(
      () =>
        document
          .querySelector('section.panel[data-panel-id="radar-main"] canvas')
          ?.getAttribute('aria-label')
          ?.includes('choose a waypoint'),
      {},
      { polling: 100, timeout: 10000 }
    )
    const bounds = await radarCanvas.boundingBox()
    const view = await page.evaluate(
      () =>
        JSON.parse(
          localStorage.getItem('atc-workspace:schedule-test:v1')
        ).panels.find((p) => p.id === 'radar-main').settings.radar
    )
    const projectPoint = (point) => ({
      x: 512 + (point.longitude - app.context.scenario.longitudeCenter) * 1500,
      y: 384 - (point.latitude - app.context.scenario.latitudeCenter) * 1500,
    })
    let scale = view.zoom,
      x = bounds.width / 2 - view.centerX * scale,
      y = bounds.height / 2 - view.centerY * scale
    if (withPreview) {
      const points = app.simulation
        .snapshot()
        .planes.find((candidate) => candidate.id === plane.id)
        .navigation.previewSegments.flat()
        .map(projectPoint)
      const xs = points.map((p) => p.x),
        ys = points.map((p) => p.y),
        pad = Math.min(24, bounds.width / 8, bounds.height / 8)
      const width =
          bounds.width - pad * 2 - Math.min(320, bounds.width * 0.45) - 12,
        height = bounds.height - pad * 2
      scale = Math.min(
        scale,
        width / Math.max(1, Math.max(...xs) - Math.min(...xs)),
        height / Math.max(1, Math.max(...ys) - Math.min(...ys))
      )
      x = pad + width / 2 - ((Math.min(...xs) + Math.max(...xs)) / 2) * scale
      y = pad + height / 2 - ((Math.min(...ys) + Math.max(...ys)) / 2) * scale
    }
    const screen = (point) => {
      const p = projectPoint(point)
      return { x: p.x * scale + x, y: p.y * scale + y }
    }
    const points = Object.values(app.context.scenario.waypoints)
    const candidate = points.find((point) => {
      const p = screen(point)
      return (
        /^[A-Z0-9]{1,10}$/.test(point.label) &&
        p.x > 25 &&
        p.y > 25 &&
        p.x <
          bounds.width -
            (withPreview ? Math.min(320, bounds.width * 0.45) + 35 : 25) &&
        p.y < bounds.height - 25 &&
        points.filter((w) => w.label === point.label).length === 1 &&
        !points.some(
          (other) =>
            other !== point &&
            Math.hypot(screen(other).x - p.x, screen(other).y - p.y) < 15
        ) &&
        !app.context.planes.some(
          (other) =>
            Math.hypot(
              screen({ latitude: other.latitude, longitude: other.longitude })
                .x - p.x,
              screen({ latitude: other.latitude, longitude: other.longitude })
                .y - p.y
            ) < 20
        )
      )
    })
    assert.ok(
      candidate,
      'an isolated visible waypoint is available for graphical picking'
    )
    const p = screen(candidate),
      before = app.context.communications.length
    await page.mouse.click(bounds.x + p.x, bounds.y + p.y)
    await input.waitFor({ state: 'attached' })
    await untilInput(input, `${airborne.callsign} TO ${candidate.label}`)
    assert.equal(
      app.context.communications.length,
      before,
      'graphical waypoint picking only fills the draft'
    )
    await input.fill('')
    await input.press('Escape')
  }
  const untilInput = async (input, value) => {
    for (let i = 0; i < 100; i++) {
      if ((await input.inputValue()) === value) return
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal(await input.inputValue(), value)
  }
  const details = panel(page, 'radar-main').locator('.route-details')
  await details.locator('summary').first().click()
  await waitPreview(true)
  assert.ok((await details.locator('li').count()) > 0)
  const metrics = await details.evaluate((node) => ({
    height: node.clientHeight,
    scroll: node.scrollHeight,
  }))
  assert.ok(
    metrics.scroll <= metrics.height + 1,
    'sample route waypoint list fits the expanded panel'
  )
  for (const name of mapOptions)
    await radar
      .getByRole('checkbox', { name, exact: true })
      .setChecked(name !== 'Grid')
  await panel(page, 'radar-main').screenshot({
    path: 'docs/validation/route-pinned-labels.png',
  })
  await pickRadarWaypoint(commandInput, true)

  await panel(page, 'strips-main')
    .locator(`[data-plane-id="${plane.id}"]`)
    .click()
  await waitPreview(false)
  assert.equal(await details.isVisible(), false)
  for (const name of mapOptions)
    await radar
      .getByRole('checkbox', { name, exact: true })
      .setChecked(name === 'Grid')
  assert.deepEqual(app.context.scenario.weather, weather)
  await mkdir('docs/validation', { recursive: true })
  // Put the wide schedule in a separate window to inspect both columns at a useful width.
  const opened = context.waitForEvent('page')
  await schedule.getByRole('button', { name: 'Detach', exact: true }).click()
  const popup = await opened
  await popup.bringToFront()
  await enableLayout(popup)
  const detached = panel(popup, 'schedule-main')
  await detached.locator('.schedule-flight').first().waitFor()
  const detachedFlight = detached.locator(`[data-flight-id="${pending.id}"]`)
  await detachedFlight.hover()
  await popup.mouse.down()
  await waitPreview(true)
  await popup.mouse.up()
  await waitPreview(false)
  await detachedFlight.click({ button: 'right' })
  await waitPreview(true)
  await page.bringToFront()
  await waitPreview(true)
  await panel(page, 'strips-main')
    .locator(`[data-plane-id="${plane.id}"]`)
    .click()
  await waitPreview(false)
  await popup.bringToFront()

  // A composer in a separate window can receive a waypoint clicked on the main radar.
  await page.bringToFront()
  for (const name of mapOptions)
    await radar
      .getByRole('checkbox', { name, exact: true })
      .setChecked(name !== 'Grid')
  await popup.bringToFront()
  await popup
    .getByRole('button', { name: 'Add Communications', exact: true })
    .click()
  const remoteInput = popup.locator('section.panel .command-form input')
  await remoteInput.waitFor()
  await remoteInput.fill(`${airborne.callsign} TO `)
  await page.bringToFront()
  await pickRadarWaypoint(remoteInput, false)
  await popup.bringToFront()
  await popup
    .locator('section.panel:has(.command-form)')
    .getByRole('button', { name: 'Hide', exact: true })
    .click()
  await page.bringToFront()
  for (const name of mapOptions)
    await radar
      .getByRole('checkbox', { name, exact: true })
      .setChecked(name === 'Grid')
  await popup.bringToFront()
  await popup.screenshot({ path: 'docs/validation/schedule-panel.png' })
  await panel(page, 'metar-main').screenshot({
    path: 'docs/validation/metar-panel.png',
  })
  await panel(page, 'runways-main').screenshot({
    path: 'docs/validation/runways-panel.png',
  })
  await popup.reload()
  await enableLayout(popup)
  await detached.locator('.schedule-flight').first().waitFor()
  assert.equal(
    await detached
      .getByLabel('Simulation complexity', { exact: true })
      .inputValue(),
    '5'
  )
  assert.equal(app.context.traffic.complexity, 5)
  assert.equal(
    app.context.planes.filter((p) => p.scheduleId === pending.id).length,
    1
  )
  await detached
    .getByRole('button', { name: 'Attach back', exact: true })
    .click()
  await schedule.locator('.schedule-flight').first().waitFor()
  await popup.close()
  const readbackInput = panel(page, 'communications-main').locator(
    '.command-form input'
  )
  const voice = panel(page, 'communications-main').getByLabel(
    'Voice pilot readbacks',
    { exact: true }
  )
  assert.equal(await voice.isChecked(), false)
  await voice.click()
  await page.waitForFunction(
    () =>
      document.querySelector('[aria-label="Voice pilot readbacks"]')?.checked
  )
  assert.equal(await page.evaluate(() => window.__spoken.length), 0)
  await readbackInput.fill(
    `${airborne.callsign} S${Math.round(airborne.speed_target)}`
  )
  await readbackInput.press('Enter')
  await panel(page, 'communications-main')
    .locator('.radio-entry')
    .filter({ hasText: new RegExp(`PILOT.*maintain.*${airborne.callsign}`) })
    .waitFor()
  assert.ok(
    app.context.communications.some(
      (entry) =>
        entry.speaker === 'pilot' &&
        entry.planeId === airborne.id &&
        entry.replyTo
    )
  )
  await panel(page, 'communications-main').screenshot({
    path: 'docs/validation/pilot-readback.png',
  })
  await page.waitForFunction(() => window.__spoken.length === 1)
  assert.match(await page.evaluate(() => window.__spoken[0]), /maintain.*knots/)
  assert.equal(
    await page.evaluate(
      (callsign) => window.__spoken[0].includes(callsign),
      airborne.callsign
    ),
    false
  )
  const history = panel(page, 'communications-main')
    .locator('.radio-entry')
    .last()
  assert.match(await history.innerText(), /^\d{2}:\d{2}:\d{2}Z · PILOT/)
  assert.equal(
    await panel(page, 'communications-main')
      .locator('.radio-entry')
      .filter({ hasText: 'Instructions applied' })
      .count(),
    0
  )
  const atcVoice = panel(page, 'communications-main').getByLabel(
    'Voice ATC commands',
    { exact: true }
  )
  assert.equal(await atcVoice.isChecked(), false)
  await atcVoice.click()
  await readbackInput.fill(
    `${airborne.callsign} S${Math.round(airborne.speed_target)}`
  )
  await readbackInput.press('Enter')
  await page.waitForFunction(() => window.__spoken.length === 3)
  const pitches = await page.evaluate(() => window.__spokenRoles)
  assert.notEqual(pitches[1], pitches[2])
  const pilotCount = app.context.communications.filter(
    (entry) => entry.speaker === 'pilot'
  ).length
  await readbackInput.fill(`${airborne.callsign} TO UNKNOWNFIX`)
  await readbackInput.press('Enter')
  await panel(page, 'communications-main')
    .locator('.radio-entry')
    .filter({ hasText: 'UNKNOWNFIX' })
    .waitFor()
  assert.equal(
    app.context.communications.filter((entry) => entry.speaker === 'pilot')
      .length,
    pilotCount
  )
  assert.equal(await page.evaluate(() => window.__spoken.length), 3)
  await panel(page, 'communications-main').screenshot({
    path: 'docs/validation/pilot-readback.png',
  })
  await voice.click()
  await atcVoice.click()
  const issue = async (text) => {
    await readbackInput.fill(text)
    await readbackInput.press('Enter')
    await panel(page, 'communications-main')
      .locator(`.radio-entry[data-command="${text}"]`)
      .last()
      .waitFor()
  }
  await issue(`${airborne.callsign} SQ 0042 ID CH TWR`)
  assert.equal(airborne.squack, '0042')
  assert.equal(airborne.identifying, true)
  assert.equal(airborne.control, 'tower')
  const controlledStrip = panel(page, 'strips-main').locator(
    `[data-plane-id="${airborne.id}"]`
  )
  await controlledStrip
    .filter({ hasText: 'TWR frequency · SQ 0042 · IDENT' })
    .waitFor()
  const headingBeforeHandoff = airborne.heading_target
  await issue(`${airborne.callsign} H123`)
  assert.equal(airborne.heading_target, headingBeforeHandoff)
  await readbackInput.fill(`${airborne.callsign} `)
  await page.getByRole('option', { name: /Accept release/ }).waitFor()
  await issue(`${airborne.callsign} REL`)
  assert.equal(airborne.control, 'local')
  await controlledStrip
    .filter({ hasText: 'On frequency · SQ 0042 · IDENT' })
    .waitFor()
  await panel(page, 'communications-main').screenshot({
    path: 'docs/validation/legacy-commands.png',
  })
  const generation = app.context.generation
  await schedule
    .getByLabel('Simulation complexity', { exact: true })
    .selectOption('1')
  await schedule
    .getByRole('button', { name: 'Start/Reset simulation', exact: true })
    .click()
  await page.waitForFunction(() =>
    document
      .querySelector('.schedule-body .operations-note')
      ?.textContent.includes('Complexity 1/5')
  )
  assert.equal(app.context.generation, generation + 1)
  assert.equal(app.context.elapsedSeconds, 0)
  assert.deepEqual(app.context.scenario.weather, weather)
  assert.equal(
    app.context.planes.some((p) => p.id === plane.id),
    false
  )
  const inUse = app.context.scenario.runways.find((r) => r.active && r.label2)
  const opposite = app.context.scenario.runways.find(
    (r) => r.icao === inUse.icao && r.name === inUse.label2
  )
  assert.ok(opposite)
  const statusButton = () =>
    panel(page, 'runways-main').locator(
      `button[data-runway="${opposite.icao}/${opposite.name}"]`
    )
  for (const expected of ['DEP', 'ARR', 'DEP/ARR', 'CLSD']) {
    await statusButton().click()
    await page.waitForFunction(
      ({ icao, name, expected }) =>
        document.querySelector(`button[data-runway="${icao}/${name}"]`)
          ?.textContent === expected,
      { icao: opposite.icao, name: opposite.name, expected }
    )
  }
  await statusButton().click()
  await panel(page, 'runways-main')
    .locator('.runway-conflict')
    .first()
    .waitFor()
  assert.equal(opposite.takeoff, true)
  assert.equal(
    await panel(page, 'runways-main').locator('.runway-conflict').count(),
    2
  )
  await panel(page, 'runways-main').screenshot({
    path: 'docs/validation/runway-conflicts.png',
  })
  const peer = await context.newPage()
  await peer.goto(`http://127.0.0.1:${address.port}/?workspace=runway-peer`)
  await enableLayout(peer)
  await peer
    .locator('.panel-list-row[data-panel-id="runways-main"]')
    .getByRole('button', { name: 'Show', exact: true })
    .click()
  await peer
    .locator(`button[data-runway="${opposite.icao}/${opposite.name}"]`)
    .waitFor()
  assert.equal(
    await panel(peer, 'runways-main').locator('.runway-conflict').count(),
    2
  )
  await peer.close()
  await panel(page, 'controls-main')
    .getByRole('button', { name: 'Hide', exact: true })
    .click()
  await page.getByRole('button', { name: 'Save Layout', exact: true }).click()
  await page.waitForFunction(() =>
    document
      .getElementById('workspace-status')
      ?.textContent.includes('Layout saved')
  )
  await page
    .locator('.panel-list-row[data-panel-id="controls-main"]')
    .getByRole('button', { name: 'Show', exact: true })
    .click()
  await panel(page, 'controls-main').waitFor()
  await panel(page, 'schedule-main')
    .getByRole('button', { name: 'Start/Reset simulation', exact: true })
    .click()
  await panel(page, 'controls-main').waitFor({ state: 'detached' })
  await page.close()
  const restored = await context.newPage()
  await restored.goto(
    `http://127.0.0.1:${address.port}/?workspace=schedule-test`
  )
  await restored.waitForFunction(
    () =>
      document.getElementById('connection-status')?.textContent === 'Connected'
  )
  assert.equal(await panel(restored, 'controls-main').count(), 0)
  assert.equal(await restored.locator('.workspace-sidebar').isVisible(), false)
  assert.equal(
    await restored.locator('.panel-toolbar').first().isVisible(),
    false
  )
  assert.equal(
    await restored.getByPlaceholder('Filter airport / callsign').count(),
    0
  )
  assert.equal(
    await restored.getByLabel('Strip callsign filter', { exact: true }).count(),
    0
  )
  for (const name of mapOptions)
    assert.equal(
      await panel(restored, 'radar-main')
        .getByRole('checkbox', { name, exact: true })
        .isChecked(),
      name === 'Grid'
    )
  assert.equal(
    await panel(restored, 'radar-main')
      .getByLabel('Radar label size', { exact: true })
      .inputValue(),
    'medium'
  )
  await restored.screenshot({ path: 'docs/validation/layout-clean.png' })
  await enableLayout(restored)
  await restored.screenshot({ path: 'docs/validation/layout-editing.png' })
  assert.deepEqual(errors, [])
  const report = {
    date: new Date().toISOString(),
    browser: browser.version(),
    checks: [
      'three panel types, shared synthetic METAR and all runway statuses',
      'squawk leading zeroes, IDENT, handoff/REL command fencing and matching strips/readbacks',
      'UTC message-only history, silent invalid commands, linked pilot readbacks and independent ATC/pilot speech with distinct voice settings using fake browser output',
      'server-owned unlabeled arrival-only pre-handoff radar tracks, replaced by controllable aircraft at handoff',
      'mutually exclusive Arrivals/Departures/All strips filters replace sorting',
      'radar waypoint picking fills local and detached command drafts without submission',
      'saved per-radar label size, shared strip/schedule highlight and staged flight-level/direct-to mouse/keyboard command completion without submission',
      'right-click pinned routes, expanded waypoint lists, readable priority labels and clearing the same aircraft across windows',
      'hold-to-preview from strips, schedule and radar; full-route auto-fit, floating waypoint details and exact viewport restoration on release',
      'independent radar map-category checkboxes and saved visibility restored on restart/reload',
      'clean default mode, layout toggle, removed filters, explicit saved preference restored over unsaved changes',
      'clickable four-state runway cycle, red reciprocal/wind warnings and cross-window synchronization',
      'five-level schedule start/reset and both traffic directions',
      'inactive strips three simulation minutes before handoff, stable automatic activation',
      'weather retained across traffic reset',
      'schedule detach, reload, settings preservation and attach-back without duplicate aircraft',
    ],
    errors,
  }
  await writeFile(
    'docs/validation/schedule-browser.json',
    JSON.stringify(report, null, 2) + '\n'
  )
  console.log(JSON.stringify(report, null, 2))
} finally {
  await browser?.close()
  await app.close()
}
