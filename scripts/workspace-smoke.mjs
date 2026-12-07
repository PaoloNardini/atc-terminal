/** Run against the compiled application: pnpm build && pnpm test:workspace.
 * Uses installed Chrome; CHROME_BIN overrides its executable. No test commands reach a user server.
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdir, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
process.env.APP_ENV = 'qa'
const require = createRequire(import.meta.url)
const { createApplication } = require('../dist/start.js')
// Explicit legacy fixture; database startup/selection is covered by database-scenario-smoke.mjs.
const { makeScenarioGateway: legacyGateway } = require('../dist/infrastructure/navdata/plainTextGateway/Scenario.js')
const app = createApplication({ scenarioGateway: legacyGateway(), random: () => 0.5 })
const address = await app.listen(0)
const origin = `http://127.0.0.1:${address.port}`
const browser = await chromium.launch({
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
  viewport: { width: 1700, height: 1120 },
})
const errors = [],
  checks = []

await context.addInitScript(() => {
  window.__workspaceSockets = []
  const Original = window.WebSocket
  window.WebSocket = class extends Original {
    constructor(...args) {
      super(...args)
      window.__workspaceSockets.push(this)
    }
  }
})
const socketCount = (page) =>
  page.evaluate(
    () =>
      window.__workspaceSockets.filter(
        (socket) =>
          socket.readyState === WebSocket.OPEN &&
          socket.url.includes('/socket.io/')
      ).length
  )
context.on('page', (page) =>
  page.on('pageerror', (error) => errors.push(error.message))
)
const panel = (page, id) => page.locator(`section.panel[data-panel-id="${id}"]`)
const until = async (test, description, timeout = 15000) => {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    if (await test()) return
    await new Promise((r) => setTimeout(r, 100))
  }
  throw Error(`Timed out: ${description}`)
}
const connected = async (page) => {
  await page.waitForFunction(
    () =>
      document.getElementById('connection-status')?.textContent === 'Connected',
    {},
    { polling: 100 }
  )
  const toggle = page.getByRole('button', { name: 'Layout', exact: true })
  if ((await toggle.getAttribute('aria-pressed')) === 'false')
    await toggle.click()
}
const command = async (page, id, text) => {
  const root = panel(page, id),
    input = root.locator('.command-form input')
  await input.fill(text)
  await input.press('Enter')
  await until(
    async () =>
      /^(success|partial|error):/.test(
        await root.locator('.command-result').textContent()
      ),
    `command ${text}`
  )
  const result = await root.locator('.command-result').textContent()
  assert.match(result, /^success:/, result)
}
const control = async (page, label) => {
  const root = panel(page, 'controls-main')
  await root.getByRole('button', { name: label, exact: true }).click()
  await until(
    async () =>
      /^(success|partial|error):/.test(
        await root.locator('.command-result').textContent()
      ),
    `control ${label}`
  )
  assert.match(await root.locator('.command-result').textContent(), /^success:/)
}
const layout = (page, id) =>
  page.evaluate(
    (key) => JSON.parse(localStorage.getItem(`atc-workspace:${key}:v1`)),
    id
  )
const detach = async (page, id) => {
  const next = context.waitForEvent('page')
  await panel(page, id)
    .getByRole('button', { name: 'Detach', exact: true })
    .click()
  const popup = await next
  await popup.bringToFront()
  await connected(popup)
  await panel(popup, id).waitFor()
  await until(
    async () => (await panel(page, id).count()) === 0,
    'source disposed after handoff'
  )
  return popup
}
const attach = async (popup, main, id) => {
  await panel(popup, id)
    .getByRole('button', { name: 'Attach back', exact: true })
    .click()
  await panel(main, id).waitFor()
  await until(
    async () =>
      (await panel(main, id).locator('.command-form input').count()) === 1,
    'target panel lease acquired'
  )
  await until(
    async () => (await panel(popup, id).count()) === 0,
    'detached source disposed'
  )
}
try {
  const key = `smoke-${Date.now()}`,
    main = await context.newPage()
  await main.goto(`${origin}/?workspace=${key}`)
  await connected(main)
  await until(
    async () => (await main.locator('section.panel').count()) === 4,
    'default four panels'
  )
  const groupsBeforeRunways = await main.locator('.dv-groupview').count()
  await main.getByRole('button', { name: 'Add Runways', exact: true }).click()
  const runwayTab = main.getByRole('tab', { name: /^Runways/ })
  await runwayTab.waitFor()
  await main.locator('section.panel .runways-body').waitFor()
  await runwayTab.getByRole('button', { name: /^Close Runways/ }).click()
  await until(
    async () => (await main.locator('.dv-groupview').count()) === groupsBeforeRunways &&
      (await runwayTab.count()) === 0,
    'closing Runways removes its tab and entire column'
  )
  await until(
    async () => (await layout(main, key)).panels.find((p) => p.type === 'runways')?.hidden === true,
    'Runways close persists as hidden'
  )
  checks.push('closing Runways removes its group without leaving an empty column')
  await command(main, 'radar-main', '!LS ROME')
  assert.equal(app.context.scenario.name, 'ROME')
  await control(main, 'Add aircraft')
  await control(main, 'Pause')
  await until(
    async () =>
      (await panel(main, 'strips-main').locator('.flight-strip').count()) === 1,
    'live strip'
  )
  const id = app.context.planes[0].id
  await panel(main, 'strips-main').locator('.flight-strip').click()
  await command(main, 'strips-main', 'TST0 H180 S240 F120')
  assert.equal(app.context.planes[0].heading_target, 180)
  assert.equal(app.context.planes[0].speed_target, 240)
  assert.equal(app.context.planes[0].fl_target, 12000)
  await until(
    async () =>
      /TST0, heading 180; maintain 240 knots;.*flight level 120/.test(
        await panel(main, 'communications-main').innerText()
      ),
    'shared command history'
  )
  checks.push(
    'default panels, live strips, stable aircraft command, communications'
  )
  await mkdir('docs/validation', { recursive: true })
  await main.screenshot({
    path: 'docs/validation/phase-7-default.png',
    timeout: 15000,
  })
  await main.getByRole('button', { name: 'Add Radar', exact: true }).click()
  await until(
    async () => (await main.locator('section.panel canvas').count()) === 2,
    'second independent radar'
  )
  const radars = main
    .locator('section.panel')
    .filter({ has: main.locator('canvas') })
  await radars
    .nth(0)
    .getByLabel('Radar callsign filter', { exact: true })
    .fill('TST0')
  assert.equal(
    await radars
      .nth(1)
      .getByLabel('Radar callsign filter', { exact: true })
      .inputValue(),
    ''
  )
  const canvas = radars.nth(0).locator('canvas')
  await canvas.hover()
  await main.mouse.wheel(0, -100)
  await until(
    async () =>
      ((await layout(main, key)).panels.find((p) => p.id === 'radar-main')
        .settings.radar?.zoom ?? 1) > 1,
    'local radar zoom saved'
  )
  checks.push('independent radar filtering and zoom')
  await panel(main, 'strips-main')
    .getByRole('button', { name: 'All', exact: true })
    .click()
  await panel(main, 'strips-main')
    .locator('.command-form input')
    .fill('TST0 H90')
  let popup = await detach(main, 'strips-main')
  assert.equal(
    await panel(popup, 'strips-main')
      .getByRole('button', { name: 'All', exact: true })
      .getAttribute('aria-pressed'),
    'true'
  )
  assert.equal(
    await panel(popup, 'strips-main')
      .locator('.command-form input')
      .inputValue(),
    'TST0 H90'
  )
  assert.equal(
    await panel(popup, 'strips-main')
      .locator('.flight-strip')
      .getAttribute('data-plane-id'),
    id
  )
  const staleError = await main.evaluate(
    async ({ key, settings, epoch }) => {
      const channel = new BroadcastChannel(`atc-workspace:${key}`),
        request = crypto.randomUUID()
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          channel.close()
          reject(Error('No stale-update acknowledgement'))
        }, 4000)
        channel.onmessage = (event) => {
          if (event.data.type === 'ack' && event.data.request === request) {
            clearTimeout(timer)
            channel.close()
            resolve(event.data.error)
          }
        }
        channel.postMessage({
          type: 'action',
          sender: 'retired-window-test',
          token: 'main',
          epoch,
          request,
          action: {
            type: 'settings',
            id: 'strips-main',
            settings: { ...settings, filter: 'STALE' },
          },
        })
      })
    },
    {
      key,
      epoch: (await layout(main, key)).epoch,
      settings: (await layout(main, key)).panels.find(
        (p) => p.id === 'strips-main'
      ).settings,
    }
  )
  assert.match(String(staleError), /stale update ignored/)
  checks.push('retired window settings are fenced after ownership handoff')
  await command(popup, 'strips-main', 'TST0 H90')
  assert.equal(app.context.planes[0].heading_target, 90)
  await until(
    async () => (await socketCount(popup)) === 1,
    'one transport per detached window'
  )
  const detachedLocation = (await layout(main, key)).panels.find(
    (p) => p.id === 'strips-main'
  ).location
  await popup.evaluate(() =>
    window.__workspaceSockets
      .filter((socket) => socket.url.includes('/socket.io/'))
      .forEach((socket) => socket.close())
  )
  await popup.waitForFunction(
    () =>
      document.getElementById('connection-status')?.textContent !== 'Connected',
    {},
    { polling: 50 }
  )
  await connected(popup)
  assert.equal(
    (await layout(main, key)).panels.find((p) => p.id === 'strips-main')
      .location,
    detachedLocation
  )
  assert.equal(app.context.planes[0].id, id)
  assert.equal(await panel(main, 'strips-main').count(), 0)
  await until(
    async () => (await socketCount(popup)) === 1,
    'transport replaced without duplicate connections'
  )
  checks.push(
    'transport reconnection preserves panel ownership and aircraft identity'
  )
  await popup.reload()
  await connected(popup)
  await panel(popup, 'strips-main').locator('.flight-strip').waitFor()
  assert.equal(app.context.planes[0].id, id)
  await popup.evaluate(() => {
    window.opener = null
  })
  await attach(popup, main, 'strips-main')
  await popup.close()
  for (let i = 0; i < 2; i++) {
    popup = await detach(main, 'strips-main')
    await attach(popup, main, 'strips-main')
    await popup.close()
  }
  assert.equal(await socketCount(main), 1)
  const held = await main.evaluate(async () =>
    ((await navigator.locks.query()).held ?? []).map((lock) => lock.name)
  )
  assert.equal(
    held.filter((name) => name.startsWith(`atc:${key}:panel:`)).length,
    5
  )
  assert.equal(held.filter((name) => name === `atc:${key}:writer`).length, 1)
  checks.push(
    'detach/attach cycles, settings, reload, no opener, exclusive panel/writer locks'
  )
  await main.evaluate(() => {
    window.__originalOpen = window.open
    window.open = () => null
  })
  await panel(main, 'strips-main')
    .getByRole('button', { name: 'Detach', exact: true })
    .click()
  assert.match(
    await main.locator('#workspace-status').textContent(),
    /Popup blocked/
  )
  assert.equal(
    (await layout(main, key)).panels.find((p) => p.id === 'strips-main')
      .location,
    'main'
  )
  await main.evaluate(() => {
    window.open = window.__originalOpen
  })
  checks.push('popup blocking retains the source')
  popup = await detach(main, 'strips-main')
  await popup.close()
  await new Promise((r) => setTimeout(r, 250))
  await main.reload()
  await connected(main)
  assert.equal(
    context.pages().length,
    1,
    'saved detached windows must not open automatically'
  )
  const reopenedClosed = context.waitForEvent('page')
  await main
    .locator('.panel-list-row[data-panel-id="strips-main"]')
    .getByRole('button', { name: 'Reopen window', exact: true })
    .click()
  popup = await reopenedClosed
  await connected(popup)
  await panel(popup, 'strips-main').locator('.flight-strip').waitFor()
  await popup.close()
  await main
    .locator('.panel-list-row[data-panel-id="strips-main"]')
    .getByRole('button', { name: 'Recover here', exact: true })
    .click()
  await panel(main, 'strips-main').locator('.flight-strip').waitFor()
  checks.push(
    'closed-window recovery, user-triggered reopening and no automatic popups on reload'
  )

  // GPU views must also release their context and preserve their own view settings.
  const radarSaved = (await layout(main, key)).panels.find(
    (p) => p.id === 'radar-main'
  ).settings.radar
  popup = await detach(main, 'radar-main')
  await popup.bringToFront()
  await panel(popup, 'radar-main')
    .locator('.radar-host[aria-busy="false"] canvas')
    .waitFor()
  const metrics = await popup.evaluate(() => ({
    width: innerWidth,
    height: innerHeight,
  }))
  const cdp = await context.newCDPSession(popup)
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    ...metrics,
    width: metrics.width + 1,
    deviceScaleFactor: 2,
    mobile: false,
  })
  await until(
    async () =>
      await panel(popup, 'radar-main')
        .locator('canvas')
        .evaluate(
          (canvas) => canvas.width >= canvas.getBoundingClientRect().width * 1.9
        ),
    'monitor pixel ratio transition updates backing canvas'
  )
  await cdp.detach()
  checks.push(
    'monitor DPR transition updates the backing canvas without losing view settings'
  )

  assert.equal(
    await panel(popup, 'radar-main')
      .getByLabel('Radar callsign filter', { exact: true })
      .inputValue(),
    'TST0'
  )
  await attach(popup, main, 'radar-main')
  await popup.close()
  const restoredRadar = (await layout(main, key)).panels.find(
    (p) => p.id === 'radar-main'
  ).settings.radar
  for (const field of ['zoom', 'centerX', 'centerY'])
    assert.ok(
      Math.abs(restoredRadar[field] - radarSaved[field]) < 1e-6,
      `restored ${field}`
    )
  assert.equal(restoredRadar.filter, radarSaved.filter)
  checks.push('radar GPU handoff preserves geographic center, zoom and filters')
  const sizePanel = panel(main, 'strips-main'),
    widthBefore = (await sizePanel.boundingBox()).width
  await sizePanel.locator('.panel-size summary').click()
  await sizePanel
    .getByLabel('Panel width', { exact: true })
    .fill(String(Math.round(widthBefore + 70)))
  await sizePanel
    .getByRole('button', { name: 'Apply size', exact: true })
    .click()
  await until(
    async () =>
      Math.abs((await sizePanel.boundingBox()).width - widthBefore) > 10,
    'keyboard-accessible resizing'
  )
  checks.push('keyboard-accessible panel resizing')
  // Move via keyboard-accessible controls; draft and aircraft state must survive.
  await panel(main, 'strips-main')
    .locator('.command-form input')
    .fill('TST0 S245')
  await panel(main, 'strips-main')
    .getByRole('button', { name: 'Move below', exact: true })
    .click()
  assert.equal(
    await panel(main, 'strips-main')
      .locator('.command-form input')
      .inputValue(),
    'TST0 S245'
  )
  await panel(main, 'strips-main')
    .getByRole('button', { name: 'Hide', exact: true })
    .click()
  await until(
    async () => (await panel(main, 'strips-main').count()) === 0,
    'hidden panel unmounted'
  )
  await main
    .locator('.panel-list-row[data-panel-id="strips-main"]')
    .getByRole('button', { name: 'Show', exact: true })
    .click()
  await panel(main, 'strips-main').locator('.flight-strip').waitFor()
  assert.equal(
    await panel(main, 'strips-main')
      .locator('.command-form input')
      .inputValue(),
    'TST0 S245'
  )
  await until(
    async () => !!(await layout(main, key)).docks.main,
    'saved dock structure'
  )
  await main.reload()
  await connected(main)
  await panel(main, 'strips-main').locator('.flight-strip').waitFor()
  assert.equal(
    await panel(main, 'strips-main')
      .locator('.command-form input')
      .inputValue(),
    'TST0 S245'
  )
  assert.equal(app.context.planes[0].id, id)
  checks.push('rearrange, hide/show, layout restoration, command focus/draft')
  // A second page with the same main-window identity must not render duplicate panels.
  const duplicate = await context.newPage()
  await duplicate.goto(`${origin}/?workspace=${key}`)
  await duplicate.locator('.window-conflict').waitFor()
  assert.equal(await duplicate.locator('section.panel').count(), 0)
  await duplicate.close()
  const corrupt = await context.newPage()
  await corrupt.goto(origin)
  await corrupt.evaluate(() =>
    localStorage.setItem('atc-workspace:corrupt:v1', '{"version":999}')
  )
  await corrupt.goto(`${origin}/?workspace=corrupt`)
  await connected(corrupt)
  await until(
    async () => (await corrupt.locator('section.panel').count()) === 4,
    'invalid layout fallback'
  )
  assert.equal(app.context.planes[0].id, id)
  await corrupt.close()
  checks.push('duplicate window ownership and corrupt layout recovery')
  await mkdir('docs/validation', { recursive: true })
  await main.screenshot({
    path: 'docs/validation/phase-7-arranged.png',
    timeout: 15000,
  })
  popup = await detach(main, 'strips-main')
  await popup.screenshot({
    path: 'docs/validation/phase-7-detached.png',
    timeout: 15000,
  })
  await main.close()
  await until(
    async () =>
      /Saving layout in this window/.test(
        await popup.locator('.ownership-note').textContent()
      ),
    'writer takeover after main closes'
  )
  await command(popup, 'strips-main', 'TST0 H220')
  assert.equal(app.context.planes[0].heading_target, 220)
  await popup.reload()
  await connected(popup)
  await panel(popup, 'strips-main').locator('.flight-strip').waitFor()
  assert.equal(app.context.planes[0].id, id)
  const reopened = context.waitForEvent('page')
  await panel(popup, 'strips-main')
    .getByRole('button', { name: 'Attach back', exact: true })
    .click()
  const newMain = await reopened
  await connected(newMain)
  await panel(newMain, 'strips-main').locator('.flight-strip').waitFor()
  await popup.close()
  checks.push(
    'detached operation, writer takeover, reload and attach-back after main closure'
  )
  await control(newMain, 'Start/Reset simulation')
  assert.equal(app.context.traffic.running, true)
  assert.ok(app.context.traffic.flights.length > 0)
  await command(newMain, 'radar-main', '!LS ROME')
  assert.equal(app.context.scenario.name, 'ROME')
  await control(newMain, 'Add aircraft')
  await panel(newMain, 'strips-main').locator('.flight-strip').waitFor()
  assert.notEqual(app.context.planes[0].id, id)
  const generation = app.context.generation,
    newPlaneId = app.context.planes[0].id
  await newMain
    .getByRole('button', { name: 'Reset workspace layout', exact: true })
    .click()
  await until(
    async () => (await newMain.locator('section.panel').count()) === 4,
    'workspace reset restores its panels'
  )
  assert.equal(app.context.generation, generation)
  assert.equal(app.context.planes[0].id, newPlaneId)
  checks.push('workspace reset is independent from simulation reset')

  assert.deepEqual(errors, [])
  const report = {
    date: new Date().toISOString(),
    browser: browser.version(),
    checks,
    errors,
    physicalSecondMonitor:
      'not tested; same-origin multi-window handoff verified',
  }
  await writeFile(
    'docs/validation/phase-7-browser.json',
    JSON.stringify(report, null, 2) + '\n'
  )
  console.log(JSON.stringify(report, null, 2))
} finally {
  await browser.close()
  await app.close()
}
