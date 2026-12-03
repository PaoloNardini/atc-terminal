/** Isolated published-approach regression; requires built server/assets and installed Chrome. */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
const require = createRequire(import.meta.url)
process.env.APP_ENV = 'qa'
const { createApplication } = require('../dist/start.js')
// Explicit legacy fixture; database startup/selection is covered by database-scenario-smoke.mjs.
const { makeScenarioGateway: legacyGateway } = require('../dist/infrastructure/navdata/plainTextGateway/Scenario.js')
const { Coordinate } = require('../dist/core/valueObjects/Coordinate.js')
const { LatLon } = require('../dist/helpers/latlon.js')
const app = createApplication({ scenarioGateway: legacyGateway(), random: () => 0.5, now: () => 0 })
let browser
try {
  await app.useCases.loadScenario({
    context: app.context,
    useCases: app.useCases,
    name: 'ROME',
  })
  for (const runway of app.context.scenario.runways) runway.landing = true
  const makePlane = (name) => {
    const route = app.context.scenario.atsRoutes.find(
      (r) => r.type === 'FINAL' && r.name === name
    )
    const plane = app.simulation.createPlane()
    plane.airp_dest = route.icao
    plane.setCoordinate(
      new Coordinate(
        route.legs[0].coordinate.latitude,
        route.legs[0].coordinate.longitude
      )
    )
    plane.setCurrentAltitudeFeet(route.legs[0].altitude_1)
    plane.setCurrentSpeedKts(180)
    plane.setCurrentHeadingDegrees(
      new LatLon(plane.latitude, plane.longitude).bearingTo(
        new LatLon(
          route.legs[1].coordinate.latitude,
          route.legs[1].coordinate.longitude
        )
      )
    )
    return plane
  }
  const ils = makePlane('I16RY'),
    rnav = makePlane('R34R')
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
  const page = await browser.newPage({
    viewport: { width: 1920, height: 1200 },
  })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.setDefaultTimeout(15000)
  await page.goto(`http://127.0.0.1:${address.port}/?workspace=approach-test`)
  await page.waitForFunction(
    () =>
      document.getElementById('connection-status')?.textContent === 'Connected'
  )
  const comms = page.locator(
    'section.panel[data-panel-id="communications-main"]'
  )
  const input = comms.locator('.command-form input')
  const send = async (text) => {
    await input.fill(text)
    await comms.getByRole('button', { name: 'Send', exact: true }).click()
    await comms.locator(`.radio-entry[data-command="${text}"]`).last().waitFor()
  }
  const sync = () =>
    app.useCases.dispatch({
      context: app.context,
      msgType: 'GEN',
      payload: { type: 'SNAPSHOT' },
    })
  await input.fill(`${ils.callsign} C`)
  await page.getByRole('option', { name: /ILS I16RY RWY 16R/ }).waitFor()
  await send(`${ils.callsign} C 16R`)
  assert.equal(ils.navigation.approach.procedure, 'I16RY')
  app.simulation.tick(2)
  await sync()
  await page
    .locator(`[data-plane-id="${ils.id}"]`)
    .filter({ hasText: 'ILS I16RY RWY 16R' })
    .waitFor()
  assert.equal(ils.navigation.approach.verticalCaptured, true)
  await page.locator(`[data-plane-id="${ils.id}"]`).click({ button: 'right' })
  await page
    .locator('.route-details')
    .filter({ hasText: 'glideslope' })
    .waitFor()
  await page.screenshot({ path: 'docs/validation/approach-ils.png' })
  await send(`${ils.callsign} GA`)
  assert.equal(ils.navigation.approach.phase, 'missed')
  await page
    .locator(`[data-plane-id="${ils.id}"]`)
    .filter({ hasText: 'missed' })
    .waitFor()
  await page.screenshot({ path: 'docs/validation/approach-missed.png' })
  await page.reload()
  await page.waitForFunction(
    () =>
      document.getElementById('connection-status')?.textContent === 'Connected'
  )
  await page
    .locator(`[data-plane-id="${ils.id}"]`)
    .filter({ hasText: 'missed' })
    .waitFor()
  const before = rnav.navigation
  await send(`${rnav.callsign} C 34R`)
  assert.equal(
    rnav.navigation,
    before,
    'ambiguous approach selection preserves clearance'
  )
  await send(`${rnav.callsign} C 34R APP R34R`)
  for (let i = 0; i < 180 && !rnav.navigation.approach.verticalCaptured; i += 2)
    app.simulation.tick(2)
  await sync()
  assert.equal(rnav.navigation.approach.verticalCaptured, true)
  await page
    .locator(`[data-plane-id="${rnav.id}"]`)
    .filter({ hasText: 'RNAV R34R RWY 34R' })
    .waitFor()
  await page.screenshot({ path: 'docs/validation/approach-rnav.png' })
  assert.deepEqual(errors, [])
  const report = {
    date: new Date().toISOString(),
    checks: [
      'ILS clearance selection and pilot readback',
      'published final preview and glideslope capture',
      'GA activates assigned missed approach',
      'reconnect preserves approach state',
      'ambiguous runway approach rejected atomically',
      'explicit RNAV selection and advisory vertical guidance',
    ],
    errors,
  }
  await writeFile(
    'docs/validation/approach-browser.json',
    JSON.stringify(report, null, 2) + '\n'
  )
  console.log(JSON.stringify(report, null, 2))
} finally {
  await browser?.close()
  await app.close()
}
