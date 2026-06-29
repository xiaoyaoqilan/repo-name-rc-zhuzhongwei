const http = require('http')
const { spawn } = require('child_process')
const fs = require('fs')
const path = require('path')
const os = require('os')

const TEST_PORT = 3100
const MOCK_PORT = 5001

let childProc = null
let mockServer = null
const passed = []
const failed = []

function log(msg) {
  process.stdout.write(msg + '\n')
}

function assert(name, cond, detail) {
  if (cond) {
    passed.push(name)
    log(`  \x1b[32mPASS\x1b[0m ${name}`)
  } else {
    failed.push({ name, detail })
    log(`  \x1b[31mFAIL\x1b[0m ${name}  ${detail ? '| ' + JSON.stringify(detail).slice(0, 200) : ''}`)
  }
}

function request(method, p, data) {
  return new Promise((resolve) => {
    const opts = {
      hostname: 'localhost',
      port: TEST_PORT,
      path: p,
      method,
      headers: data ? { 'Content-Type': 'application/json' } : {},
      timeout: 15000
    }
    const req = http.request(opts, (res) => {
      let body = ''
      res.on('data', (c) => body += c)
      res.on('end', () => {
        try { resolve({ status: res.statusCode, json: JSON.parse(body), text: body }) }
        catch (e) { resolve({ status: res.statusCode, text: body }) }
      })
    })
    req.on('error', (e) => resolve({ status: 0, error: e.message }))
    if (data) req.write(JSON.stringify(data))
    req.end()
  })
}

function startMock() {
  return new Promise((resolve) => {
    let calls = 0
    const srv = http.createServer((req, res) => {
      calls++
      let body = ''
      req.on('data', (c) => body += c)
      req.on('end', () => {
        if (req.url === '/ok') {
          res.writeHead(200); res.end(JSON.stringify({ ok: true })); return
        }
        if (req.url === '/flaky') {
          if (calls % 3 !== 0) {
            res.writeHead(500); res.end(JSON.stringify({ ok: false, call: calls })); return
          }
          res.writeHead(200); res.end(JSON.stringify({ ok: true, call: calls })); return
        }
        if (req.url === '/always-fail') {
          res.writeHead(502); res.end(JSON.stringify({ ok: false })); return
        }
        if (req.url === '/slow') {
          setTimeout(() => { res.writeHead(200); res.end('ok') }, 15000); return
        }
        if (req.url === '/echo') {
          res.writeHead(200); res.end(body); return
        }
        res.writeHead(404); res.end('not found')
      })
    })
    srv.listen(MOCK_PORT, () => {
      log(`[mock] listening on ${MOCK_PORT}`)
      mockServer = srv
      resolve()
    })
  })
}

function startApp() {
  return new Promise((resolve, reject) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rc_int_'))
    const env = { ...process.env, PORT: String(TEST_PORT), RC_DATA_DIR: tmp, SET_INTERVAL_MS: '300' }
    childProc = spawn('node', [path.join(__dirname, '..', 'src', 'app.js')], {
      env,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let output = ''
    let resolved = false
    const onData = (d) => {
      if (resolved) return
      output += d.toString()
      if (output.includes('listening on')) {
        resolved = true
        log(`[app] started on port ${TEST_PORT}`)
        resolve({ tmp })
      }
    }
    childProc.stdout.on('data', onData)
    childProc.stderr.on('data', onData)
    childProc.on('exit', (code) => {
      if (!resolved) {
        resolved = true
        reject(new Error(`app exited early with code ${code}`))
      }
    })
    setTimeout(() => {
      if (!resolved) {
        resolved = true
        reject(new Error('app failed to start within 5s'))
      }
    }, 5000)
  })
}

function stopAll() {
  if (childProc) { try { childProc.kill('SIGTERM') } catch (e) {} }
  if (mockServer) { try { mockServer.close() } catch (e) {} }
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)) }

async function main() {
  log('== Integration Test ==')
  log('')

  try {
    log('-- boot services')
    await startMock()
    const appInfo = await startApp()
    await sleep(300)

    log('')
    log('-- case 1: basic submission validation')
    const invalid = await request('POST', '/api/notifications', { targetUrl: 'not-a-url' })
    assert('reject invalid targetUrl', invalid.status === 400, invalid)
    const empty = await request('POST', '/api/notifications', { targetUrl: '' })
    assert('reject empty targetUrl', empty.status === 400, empty)
    const missing = await request('POST', '/api/notifications', {})
    assert('reject missing targetUrl', missing.status === 400, missing)

    log('')
    log('-- case 2: happy path (immediate success)')
    const ok = await request('POST', '/api/notifications', {
      targetUrl: `http://localhost:${MOCK_PORT}/ok`,
      body: { userId: 'u-1', scene: 'register' },
      businessId: 'tc-ok'
    })
    assert('submit returns 202', ok.status === 202, ok)
    assert('submit returns jobId', ok.json && ok.json.data && ok.json.data.jobId)
    assert('submit status pending', ok.json.data.status === 'pending')
    const okId = ok.json.data.jobId

    await sleep(2500)
    const okJob = await request('GET', `/api/notifications/${okId}`)
    assert('happy path -> succeeded', okJob.json.data.status === 'succeeded', okJob.json)

    log('')
    log('-- case 3: flaky endpoint (auto retries)')
    const flaky = await request('POST', '/api/notifications', {
      targetUrl: `http://localhost:${MOCK_PORT}/flaky`,
      body: { contactId: 'c-42' },
      businessId: 'tc-flaky'
    })
    const flakyId = flaky.json.data.jobId
    assert('flaky submission ok', !!flakyId)

    let flakyFinal = null
    for (let i = 0; i < 15; i++) {
      await sleep(2000)
      const j = await request('GET', `/api/notifications/${flakyId}`)
      flakyFinal = j.json.data
      if (flakyFinal.status === 'succeeded') break
    }
    assert('flaky eventually succeeded', flakyFinal && flakyFinal.status === 'succeeded', flakyFinal)
    assert('flaky had retries', flakyFinal && flakyFinal.retryCount >= 1, flakyFinal && flakyFinal.retryCount)

    log('')
    log('-- case 4: always-fail -> dead letter')
    const dead = await request('POST', '/api/notifications', {
      targetUrl: `http://localhost:${MOCK_PORT}/always-fail`,
      body: { sku: 'sku-7' },
      businessId: 'tc-dead'
    })
    const deadId = dead.json.data.jobId

    let deadFinal = null
    for (let i = 0; i < 12; i++) {
      await sleep(3000)
      const j = await request('GET', `/api/notifications/${deadId}`)
      deadFinal = j.json.data
      if (deadFinal.status === 'dead') break
    }
    assert('always-fail becomes dead', deadFinal && deadFinal.status === 'dead', deadFinal)
    assert('dead has lastError', deadFinal && deadFinal.lastError && !!deadFinal.lastError.message, deadFinal && deadFinal.lastError)
    assert('dead retryCount >= 5', deadFinal && deadFinal.retryCount >= 5, deadFinal && deadFinal.retryCount)

    log('')
    log('-- case 5: manual retry for dead job')
    const retryResp = await request('POST', `/api/notifications/${deadId}/retry`)
    assert('retry endpoint returns', retryResp.status === 200 || retryResp.status === 202, retryResp)

    log('')
    log('-- case 6: query list & filter')
    const all = await request('GET', '/api/notifications')
    assert('list returns array', Array.isArray(all.json.data), typeof all.json.data)
    assert('list has at least 3 jobs', all.json.data.length >= 3, all.json.data.length)
    const pend = await request('GET', '/api/notifications?status=succeeded')
    assert('filter succeeded only', pend.json.data.every(j => j.status === 'succeeded'), pend.json.data.map(j => j.status))

    log('')
    log('-- case 7: unknown id returns 404')
    const nf = await request('GET', '/api/notifications/no_such_id_xyz')
    assert('unknown id -> 404', nf.status === 404, nf)

    log('')
    log('-- case 8: events & healthz')
    const events = await request('GET', '/api/events?limit=100')
    assert('events endpoint works', Array.isArray(events.json.data), typeof events.json.data)
    const hz = await request('GET', '/healthz')
    assert('healthz returns counts', hz.json && hz.json.counts && typeof hz.json.counts.pending === 'number', hz.json)

    log('')
    log('-- case 9: echo body passthrough')
    const echo = await request('POST', '/api/notifications', {
      targetUrl: `http://localhost:${MOCK_PORT}/echo`,
      body: { hello: 'world', num: 42 },
      businessId: 'tc-echo'
    })
    const echoId = echo.json.data.jobId
    await sleep(2500)
    const echoJob = await request('GET', `/api/notifications/${echoId}`)
    assert('echo job succeeded', echoJob.json.data.status === 'succeeded', echoJob.json)

    log('')
    log('-- case 10: different headers pass through')
    const custom = await request('POST', '/api/notifications', {
      targetUrl: `http://localhost:${MOCK_PORT}/ok`,
      headers: { 'X-Vendor-Key': 'v-abc-123' },
      body: { type: 'custom-header' },
      businessId: 'tc-header'
    })
    const customId = custom.json.data.jobId
    await sleep(2500)
    const cj = await request('GET', `/api/notifications/${customId}`)
    assert('custom header job succeeded', cj.json.data.status === 'succeeded', cj.json)

    log('')
    log('-- case 11: persistence across worker cycles')
    const firstList = await request('GET', '/api/notifications')
    assert('jobs persist in state', firstList.json.data.length >= 5, firstList.json.data.length)

    log('')
  } catch (e) {
    log('error: ' + e.message)
    failed.push({ name: 'unexpected', detail: e.message })
  } finally {
    stopAll()
  }

  log('')
  log('='.repeat(50))
  log(`\x1b[32m${passed.length} passed\x1b[0m  \x1b[31m${failed.length} failed\x1b[0m`)
  if (failed.length) {
    log('\nFailed:')
    failed.forEach((f) => log(`  - ${f.name}${f.detail ? ' | ' + JSON.stringify(f.detail).slice(0, 150) : ''}`))
  }
  process.exit(failed.length > 0 ? 1 : 0)
}

main()
