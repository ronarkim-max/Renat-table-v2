/**
 * Optional browser regression. Run on a built workspace with an existing
 * Playwright installation (NODE_PATH works) and TABLE_CHROME pointing to Chrome.
 * No audio device is opened. The last check observes messages to a test port.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { lowerAct } from '../src/core/act.ts'
import { startServer } from '../src/host/server.ts'
import { Session } from '../src/host/session.ts'

const { chromium } = createRequire(import.meta.url)('playwright')
const browser = await chromium.launch({ executablePath: process.env.TABLE_CHROME, headless: true,
  chromiumSandbox: true, args: ['--disable-gpu', '--disable-background-networking', '--mute-audio'] })

async function scenario(name, exercise) {
  const dir = mkdtempSync(join(tmpdir(), 'table-edit-'))
  const session = Session.create(dir, 'roundtrip', name)
  const { server, ready } = startServer(session, 0)
  const page = await browser.newPage({ viewport: { width: 1500, height: 980 } })
  try {
    const { url, launch } = await ready
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    page.setDefaultTimeout(10000)
    await page.route('**/*', route => route.request().url().startsWith(url + '/') ? route.continue() : route.abort())
    const work = () => session.store.current
    function edit(text) {
      const { content, head } = work()
      const low = lowerAct(content, session.store.registry, text)
      assert.ok(low.ok, JSON.stringify(low))
      const r = session.commit({ origin: 'human', commandId: 'human' + head.revision, expectedRevision: head.revision,
        expectedHash: head.hash, label: name, ops: low.ops })
      assert.ok(r.ok, JSON.stringify(r))
    }
    async function readyAt(rev) {
      await page.waitForFunction(r => document.querySelector('#rev')?.innerText.startsWith('r' + r + ' '), rev)
    }
    async function open() {
      await page.goto(launch, { waitUntil: 'domcontentloaded' })
      await readyAt(work().head.revision)
      await page.locator('#act-apply:enabled').waitFor()
    }
    const wood = () => work().content.nodes.wood.params
    async function adjust(values) {
      const knobs = page.locator('#inspector input[type=range]')
      await knobs.first().waitFor()
      await knobs.evaluateAll((els, vs) => vs.forEach((v, i) => {
        els[i].value = String(v)
        els[i].dispatchEvent(new Event('input', { bubbles: true }))
      }), values)
    }
    await exercise({ edit, work, wood, page, open, readyAt, adjust, url })
    assert.deepEqual(errors, [])
    console.log('ok', name)
  } finally {
    await page.close()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    session.close()
    const scratch = realpathSync(dir)
    assert.equal(dirname(scratch), realpathSync(tmpdir()))
    assert.match(basename(scratch), /^table-edit-[\w-]{6}$/)
    rmSync(scratch, { recursive: true, maxRetries: 3 })
  }
}
try {
  await scenario('Protected edits, empty replacement and stale drafts', async ({ edit, work, wood, page, open, readyAt }) => {
    edit('wood = oscillator(freq=220)\nleaf = filter(freq=800)\nwood -> leaf.in')
    edit('wood.freq = 330\nprotect wood.freq')
    await open()
    const original = await page.inputValue('#act-text')
    assert.match(original, /freq=330/)
    const dialogs = []
    page.on('dialog', async d => { dialogs.push(d.message()); await d.dismiss() })
    const submit = async text => {
      await page.fill('#act-text', text)
      await page.click('#act-apply')
      await page.locator('#act-apply:enabled').waitFor()
    }
    await submit('')
    await submit(original.replace('freq=330', 'freq=400'))
    assert.equal(dialogs.length, 2)
    assert.equal(work().head.revision, 2)
    const draft = original.replace('freq=800', 'freq=1200')
    await page.fill('#act-text', draft)
    await page.click('#undo')
    await readyAt(3)
    await submit(draft)
    assert.equal(work().head.revision, 3)
    assert.equal(wood().freq, 220)
    assert.equal(work().content.nodes.leaf.params.freq, 800)
    assert.equal(await page.inputValue('#act-text'), draft)
    await page.click('#act-load')
    assert.equal(dialogs.length, 3)
    assert.equal(await page.inputValue('#act-text'), draft)
    // Reject a failed reload without changing the text or silently changing its base.
    await page.route('**/api/act', route => route.fulfill({ status: 503 }), { times: 1 })
    await page.fill('#act-text', original)
    await page.click('#act-load')
    await page.locator('#act-load:enabled').waitFor()
    assert.equal(await page.inputValue('#act-text'), original)
  })

  await scenario('Two controls in one tick and a competing edit during a request', async ({ edit, work, wood, page, open, readyAt, adjust, url }) => {
    edit('wood = oscillator(freq=220,amp=0.1)')
    await open()
    await page.locator('#graph .gnode').first().click()
    const before = work().head
    await adjust([460, 690])
    await readyAt(2)
    assert.equal(wood().freq, 9200)
    assert.equal(wood().phase, 0.69)
    const undo = await page.evaluate(async expected => {
      const r = await fetch('/api/undo', { method: 'POST', headers: { 'content-type': 'application/json', 'x-renat-human': '1' },
        body: JSON.stringify({ origin: 'human', expected }) })
      return [r.status, (await r.json()).code]
    }, before)
    assert.deepEqual(undo, [409, 'stale'])
    assert.equal(work().head.revision, 2)
    let sent, release
    const paused = new Promise(resolve => { sent = resolve })
    const resume = new Promise(resolve => { release = resolve })
    await page.route(url + '/api/commit', async route => { sent(); await resume; await route.continue() }, { times: 1 })
    const response = page.waitForResponse(r => r.url() === url + '/api/commit')
    await adjust([610])
    await Promise.race([paused, response.then(() => assert.fail('edit was never intercepted'))])
    edit('wood.freq = 333')
    await readyAt(3)
    release()
    assert.equal((await response).status(), 409)
    await page.waitForFunction(() => document.querySelector('#toast')?.textContent.includes('작품이 바뀌'))
    assert.equal(work().head.revision, 3)
    assert.equal(wood().freq, 333)
  })

  await scenario('Undo reaches the audio port even when the original hash returns', async ({ edit, wood, page, open, readyAt, adjust }) => {
    edit('wood = oscillator(freq=220,amp=0.1)\nspk = audio_out()\nwood -> spk.left, spk.right')
    await page.addInitScript(() => {
      window.sent = []
      window.AudioContext = class {
        constructor(opts) { this.sampleRate = opts.sampleRate; this.audioWorklet = { addModule: async () => {} } }
        async close() {}
      }
      window.AudioWorkletNode = class {
        constructor() {
          this.port = { postMessage: m => {
            if (m.type === 'plan') window.sent.push(m.plan.nodes.find(n => n.id === 'wood').params.freq)
            if (m.type === 'param' && m.node === 'wood' && m.id === 'freq') window.sent.push(m.value)
          } }
        }
        connect() {}
      }
    })
    await open()
    await page.click('#sound')
    await page.waitForFunction(() => window.sent.at(-1) === 220)
    await page.locator('#graph .gnode').filter({ hasText: 'wood' }).first().click()
    await adjust([20])
    await readyAt(2)
    assert.equal(wood().freq, 400)
    await page.waitForFunction(() => window.sent.at(-1) === 400)
    await page.click('#undo')
    await readyAt(3)
    assert.equal(wood().freq, 220)
    await page.waitForFunction(() => window.sent.at(-1) === 220)
    await page.locator('#graph .gnode').filter({ hasText: 'wood' }).first().click()
    if (!await page.locator('#inspector input[type=range]').count()) await page.locator('#graph .gnode').filter({ hasText: 'wood' }).first().click()
    // A fast undo must wait for the edit in the current throttle window.
    await page.locator('#inspector input[type=range]').first().evaluate(s => {
      s.value = '25'
      s.dispatchEvent(new Event('input', { bubbles: true }))
      document.querySelector('#undo').click()
    })
    await readyAt(5)
    assert.equal(wood().freq, 220)
    await page.waitForFunction(() => window.sent.at(-1) === 220)
    await page.click('#sound')
  })
} finally { await browser.close() }
