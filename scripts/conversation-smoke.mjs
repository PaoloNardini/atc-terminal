/** Isolated radio conversation regression; built server/assets and installed Chrome required. */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
process.env.APP_ENV = 'qa'
const require = createRequire(import.meta.url)
const { createApplication } = require('../dist/start.js')
const {
  AtsRoute,
  Step,
  RouteType,
  StepType,
} = require('../dist/core/entities/AtsRoute.js')
const { Coordinate } = require('../dist/core/valueObjects/Coordinate.js')
const app = createApplication({
  now: () => 0,
  random: () => 0.5,
  utcStart: Date.UTC(2026, 10, 29, 9),
})
let browser
try {
  await app.useCases.loadScenario({
    context: app.context,
    useCases: app.useCases,
    name: 'ROME',
  })
  const route = Object.assign(new AtsRoute(), {
    name: 'RADIO1',
    type: RouteType.STAR,
    legs: [
      Object.assign(new Step(), {
        type: StepType.IF,
        identifier: 'FIRST',
        coordinate: new Coordinate(42.1, 12.3),
      }),
      Object.assign(new Step(), {
        type: StepType.TF,
        identifier: 'MID',
        coordinate: new Coordinate(41.9, 12.3),
      }),
      Object.assign(new Step(), {
        type: StepType.TF,
        identifier: 'LAST',
        coordinate: new Coordinate(41.7, 12.3),
      }),
    ],
  })
  const plane = app.simulation.createPlane()
  plane.callsign = plane.completeCallsign = 'BAW1250'
  plane.airp_dest = 'LIRF'
  plane.setCoordinate(route.legs[0].coordinate)
  plane.setCurrentSpeedKts(240)
  plane.setCurrentAltitudeFeet(12000)
  plane.setTargetAltitudeFeet(12000)
  plane.followProcedure(route)
  plane.pilotRadio.awaitingCheckIn = true
  const address = await app.listen(0)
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
  await context.addInitScript(() => {
    window.__spoken = []
    Object.defineProperty(window, 'speechSynthesis', {
      value: {
        getVoices: () => [],
        cancel: () => {},
        speak: (utterance) => {
          window.__spoken.push(utterance.text)
          setTimeout(() => utterance.onend?.({}), 0)
        },
      },
    })
  })
  const page = await context.newPage(),
    errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.setDefaultTimeout(15000)
  await page.goto(
    `http://127.0.0.1:${address.port}/?workspace=conversation-test`
  )
  await page.waitForFunction(
    () =>
      document.getElementById('connection-status')?.textContent === 'Connected'
  )
  const comms = page.locator(
      'section.panel[data-panel-id="communications-main"]'
    ),
    input = comms.locator('.command-form input')
  await comms.getByLabel('Voice pilot readbacks', { exact: true }).click()
  await page.waitForFunction(
    () =>
      document.querySelector('[aria-label="Voice pilot readbacks"]')?.checked
  )
  await comms.getByLabel('Voice ATC commands', { exact: true }).click()
  const tick = async (seconds) => {
    for (let i = 0; i < seconds; i += 2)
      await app.useCases.timerTick({
        context: app.context,
        useCases: app.useCases,
        elapsedSeconds: Math.min(2, seconds - i),
      })
  }
  await tick(2)
  await comms
    .locator('.radio-entry')
    .filter({ hasText: 'ROME control, with you, good morning, BAW1250.' })
    .waitFor()
  await tick(30)
  await comms
    .locator('.radio-entry')
    .filter({ hasText: 'Request descent, BAW1250.' })
    .waitFor()
  await page.waitForFunction(() => window.__spoken.length === 2)
  assert.match(
    await page.evaluate(() => window.__spoken[0]),
    /B A W one two five zero/
  )
  const send = async (text) => {
    await input.fill(text)
    await comms.getByRole('button', { name: 'Send', exact: true }).click()
    await comms.locator(`.radio-entry[data-command="${text}"]`).last().waitFor()
  }
  await send('BAW1250 F090')
  await comms
    .locator('.radio-entry')
    .filter({ hasText: 'ATC · BAW1250, descend to flight level 90.' })
    .waitFor()
  await comms
    .locator('.radio-entry')
    .filter({ hasText: 'PILOT · descend to flight level 90, BAW1250.' })
    .waitFor()
  await page.waitForFunction(() => window.__spoken.length === 4)
  assert.match(
    await page.evaluate(() => window.__spoken[2]),
    /^B A W one two five zero, descend to flight level nine zero/
  )
  assert.match(
    await page.evaluate(() => window.__spoken[3]),
    /flight level nine zero, B A W one two five zero/
  )
  assert.equal((await comms.innerText()).includes('BAW1250 F090'), false)
  await send('BAW1250 F9000')
  assert.equal(await page.evaluate(() => window.__spoken.length), 4)
  const departure = app.simulation.createPlane()
  departure.callsign = departure.completeCallsign = 'DLH321'
  departure.setCoordinate(new Coordinate(42.3, 12.3))
  departure.setCurrentSpeedKts(200)
  departure.setCurrentAltitudeFeet(4700)
  departure.setTargetAltitudeFeet(5000)
  departure.followProcedure(
    Object.assign(new AtsRoute(), route, { type: RouteType.SID })
  )
  plane.setCoordinate(new Coordinate(41.75, 12.3))
  plane.followProcedure(
    Object.assign(new AtsRoute(), route, { legs: [route.legs[2]] })
  )
  await tick(30)
  await comms
    .locator('.radio-entry')
    .filter({ hasText: 'Request higher level, DLH321.' })
    .waitFor()
  await comms
    .locator('.radio-entry')
    .filter({ hasText: 'Approaching LAST for further instructions, BAW1250.' })
    .waitFor()
  assert.equal(
    app.context.communications.filter(
      (entry) => entry.requestReason === 'descent'
    ).length,
    1
  )
  await comms.screenshot({ path: 'docs/validation/conversation-panel.png' })
  const count = app.context.communications.length
  await page.reload()
  await page.waitForFunction(
    () =>
      document.getElementById('connection-status')?.textContent === 'Connected'
  )
  await comms
    .locator('.radio-entry')
    .filter({ hasText: 'Request descent, BAW1250.' })
    .waitFor()
  assert.equal(app.context.communications.length, count)
  assert.equal(await page.evaluate(() => window.__spoken.length), 0)
  assert.deepEqual(errors, [])
  const report = {
    date: new Date().toISOString(),
    checks: [
      'ATC translated phrases and pilot callsign at end',
      'digit-by-digit flight levels and callsigns with fake browser voice',
      'check-in with shared UTC greeting',
      'descent, higher-level and onward requests without clearance changes',
      'no duplicate requests, invalid readback or history replay on reconnect',
    ],
    errors,
  }
  await writeFile(
    'docs/validation/conversation-browser.json',
    JSON.stringify(report, null, 2) + '\n'
  )
  console.log(JSON.stringify(report, null, 2))
} finally {
  await browser?.close()
  await app.close()
}
