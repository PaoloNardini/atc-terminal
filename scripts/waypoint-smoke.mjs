/** Build first. Exercises the waypoint panel, independent airport controls and local persistence. */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { chromium } from 'playwright-core'
const require = createRequire(import.meta.url)
process.env.APP_ENV = 'qa'
const { createApplication } = require('../dist/start.js')
const {
  makeScenarioGateway,
} = require('../dist/infrastructure/navdata/plainTextGateway/Scenario.js')
const app = createApplication({
  scenarioGateway: makeScenarioGateway(),
  random: () => 0.5,
})
let browser
try {
  const address = await app.listen(0)
  browser = await chromium.launch({
    ...(process.env.CHROME_BIN
      ? { executablePath: process.env.CHROME_BIN }
      : { channel: 'chrome' }),
    headless: true,
  })
  const page = await browser.newPage({
    viewport: { width: 1700, height: 1120 },
  })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(`http://127.0.0.1:${address.port}/?workspace=waypoint-smoke`)
  await page.waitForFunction(
    () =>
      document.getElementById('connection-status')?.textContent === 'Connected'
  )
  const radar = page.locator('section.panel[data-panel-id="radar-main"]')
  const input = radar.locator('.command-form input')
  await input.fill('!LS ROME')
  await input.press('Enter')
  await radar
    .locator('.command-result')
    .filter({ hasText: /^success:/ })
    .waitFor()
  const dropdown = radar.locator('.waypoint-dropdown')
  await dropdown.locator('summary').click()
  await dropdown.getByLabel('Enroute navaids', { exact: true }).uncheck()
  await dropdown.getByLabel('High level routes', { exact: true }).uncheck()
  const airport = dropdown.getByLabel(/^LIRF/)
  await airport.waitFor()
  const section = airport.locator('..').locator('..')
  await section.getByLabel('STAR Waypoints', { exact: true }).uncheck()
  await airport.uncheck()
  await assert.equal(
    await section.getByLabel('SID Waypoints', { exact: true }).isDisabled(),
    true
  )
  await airport.check()
  await assert.equal(
    await section.getByLabel('STAR Waypoints', { exact: true }).isChecked(),
    false
  )
  await page.waitForTimeout(500)
  await page.reload()
  await page.waitForFunction(
    () =>
      document.getElementById('connection-status')?.textContent === 'Connected'
  )
  await dropdown.locator('summary').click()
  assert.equal(
    await dropdown.getByLabel('Enroute navaids', { exact: true }).isChecked(),
    false
  )
  assert.equal(
    await dropdown.getByLabel('High level routes', { exact: true }).isChecked(),
    false
  )
  assert.equal(
    await section.getByLabel('STAR Waypoints', { exact: true }).isChecked(),
    false
  )
  await dropdown.locator('summary').click()
  const canvas = radar.locator('canvas')
  const bounds = await canvas.boundingBox()
  await page.mouse.move(
    bounds.x + bounds.width / 2,
    bounds.y + bounds.height / 2
  )
  await page.mouse.wheel(0, -1800)
  await page.waitForTimeout(500)
  assert.deepEqual(errors, [])
  console.log(
    'Waypoint dropdown, airport master/subcategories, persisted preferences and zoom: passed'
  )
} finally {
  await browser?.close()
  await app.close()
}
