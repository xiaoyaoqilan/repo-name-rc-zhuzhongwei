const http = require('http')
const https = require('https')

const MOCK_PORT = 5001
const TEST_PORT = 3000

let callCounter = 0

const mockServer = http.createServer((req, res) => {
  const body = req.method === 'POST'
    ? (() => {
        return new Promise((resolve) => {
          let d = ''
          req.on('data', (c) => d += c)
          req.on('end', () => resolve(d))
        })
      })()
    : Promise.resolve('')

  body.then((payload) => {
    callCounter++
    const url = req.url
    console.log(`[mock] ${req.method} ${url} | calls=${callCounter} | body=${payload.slice(0, 80)}`)

    if (url === '/flaky') {
      if (callCounter % 3 !== 0) {
        res.writeHead(500, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: false, msg: '模拟失败', call: callCounter }))
        return
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true, msg: '终于成功', call: callCounter }))
      return
    }

    if (url === '/always-fail') {
      res.writeHead(502)
      res.end(JSON.stringify({ ok: false }))
      return
    }

    if (url === '/ok') {
      res.writeHead(200)
      res.end(JSON.stringify({ ok: true }))
      return
    }

    res.writeHead(404)
    res.end('not found')
  })
})

function request(method, path, data) {
  return new Promise((resolve, reject) => {
    const opts = {
      hostname: 'localhost',
      port: TEST_PORT,
      path,
      method,
      headers: { 'Content-Type': 'application/json' }
    }
    const req = http.request(opts, (res) => {
      let body = ''
      res.on('data', (c) => body += c)
      res.on('end', () => {
        try { resolve({ status: res.statusCode, json: JSON.parse(body), text: body }) }
        catch (e) { resolve({ status: res.statusCode, text: body }) }
      })
    })
    req.on('error', reject)
    if (data) req.write(JSON.stringify(data))
    req.end()
  })
}

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

async function run() {
  await new Promise((r) => mockServer.listen(MOCK_PORT, r))
  console.log(`[mock] listening on ${MOCK_PORT}`)

  await sleep(500)

  const cases = [
    { name: 'success-case', url: `http://localhost:${MOCK_PORT}/ok`, body: { scene: '广告回调', userId: 'u-1' } },
    { name: 'flaky-case', url: `http://localhost:${MOCK_PORT}/flaky`, body: { scene: 'CRM更新', contactId: 'c-42' } },
    { name: 'dead-case', url: `http://localhost:${MOCK_PORT}/always-fail`, body: { scene: '库存扣减', sku: 'sku-7' } }
  ]

  const created = []
  for (const c of cases) {
    const r = await request('POST', '/api/notifications', {
      targetUrl: c.url,
      body: c.body,
      businessId: c.name
    })
    console.log(`[submit] ${c.name} -> ${r.status} ${r.json?.data?.jobId}`)
    created.push({ ...c, jobId: r.json.data.jobId })
  }

  const deadline = Date.now() + 30000
  while (Date.now() < deadline) {
    const all = await request('GET', '/api/notifications')
    const statuses = created.map(c => {
      const j = all.json.data.find(x => x.id === c.jobId)
      return `${c.name}=${j?.status ?? '?'}${j?.retryCount ? `(r${j.retryCount})` : ''}`
    }).join(', ')
    console.log(`[poll] ${statuses}`)
    const done = created.every(c => {
      const j = all.json.data.find(x => x.id === c.jobId)
      return j && (j.status === 'succeeded' || j.status === 'dead')
    })
    if (done) break
    await sleep(2000)
  }

  console.log('\n[final] jobs:')
  const all = await request('GET', '/api/notifications')
  for (const j of all.json.data) {
    console.log(`  ${j.id} | ${j.status} | retries=${j.retryCount} | err=${j.lastError?.message || '-'}`)
  }

  console.log('\n[healthz]')
  const hz = await request('GET', '/healthz')
  console.log(hz.json)

  mockServer.close()
}

run().catch((e) => { console.error(e); process.exit(1) })
