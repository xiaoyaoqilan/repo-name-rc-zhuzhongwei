const https = require('https')
const http = require('http')
const { URL } = require('url')
const storage = require('./storage')

const MAX_RETRIES = 5
const BASE_BACKOFF_MS = 2000
const MAX_BACKOFF_MS = 5 * 60 * 1000
const REQUEST_TIMEOUT_MS = 10000

function generateId() {
  return 'nj_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8)
}

function now() {
  return Date.now()
}

function computeNextRetry(retryCount) {
  const delay = Math.min(BASE_BACKOFF_MS * Math.pow(2, retryCount), MAX_BACKOFF_MS)
  return now() + delay
}

function createJob(input) {
  const id = generateId()
  const job = {
    id,
    targetUrl: input.targetUrl,
    method: (input.method || 'POST').toUpperCase(),
    headers: input.headers || { 'Content-Type': 'application/json' },
    body: input.body || null,
    businessId: input.businessId || null,
    createdAt: new Date().toISOString(),
    status: 'pending',
    retryCount: 0,
    nextRetryAt: now(),
    lastError: null,
    finalResponse: null
  }
  storage.upsertJob(job)
  return job
}

function pickClient(parsedUrl) {
  return parsedUrl.protocol === 'https:' ? https : http
}

function send(job) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(job.targetUrl)
    const client = pickClient(parsed)
    const payload = job.body ? JSON.stringify(job.body) : null
    const headers = { ...job.headers }
    if (payload && !headers['Content-Type'] && !headers['content-type']) {
      headers['Content-Type'] = 'application/json'
    }
    if (payload) headers['Content-Length'] = Buffer.byteLength(payload)

    const req = client.request({
      hostname: parsed.hostname,
      port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
      path: parsed.pathname + parsed.search,
      method: job.method,
      headers,
      timeout: REQUEST_TIMEOUT_MS
    }, (res) => {
      let data = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => { data += chunk })
      res.on('end', () => {
        const bodyPreview = data.slice(0, 2000)
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve({ statusCode: res.statusCode, body: bodyPreview })
        } else {
          reject(new Error(`HTTP ${res.statusCode}: ${bodyPreview}`))
        }
      })
    })
    req.on('timeout', () => { req.destroy(new Error('timeout')) })
    req.on('error', (err) => reject(err))
    if (payload) req.write(payload)
    req.end()
  })
}

async function attemptDeliver(jobId) {
  const job = storage.getJob(jobId)
  if (!job) return { ok: false, reason: 'not_found' }
  if (job.status === 'succeeded') return { ok: true, already: true }

  const updated = { ...job, status: 'delivering', lastAttemptAt: new Date().toISOString() }
  storage.upsertJob(updated)

  try {
    const result = await send(updated)
    const next = {
      ...updated,
      status: 'succeeded',
      finalResponse: result,
      deliveredAt: new Date().toISOString(),
      lastError: null
    }
    storage.upsertJob(next)
    return { ok: true, result }
  } catch (err) {
    const nextRetry = updated.retryCount + 1
    if (nextRetry >= MAX_RETRIES) {
      const dead = {
        ...updated,
        status: 'dead',
        retryCount: nextRetry,
        lastError: { message: err.message, at: new Date().toISOString() },
        nextRetryAt: null
      }
      storage.upsertJob(dead)
      return { ok: false, final: true, error: err.message }
    }
    const backoff = computeNextRetry(updated.retryCount)
    const failed = {
      ...updated,
      status: 'pending',
      retryCount: nextRetry,
      lastError: { message: err.message, at: new Date().toISOString() },
      nextRetryAt: backoff
    }
    storage.upsertJob(failed)
    return { ok: false, retryScheduled: true, error: err.message }
  }
}

function markRetryNow(jobId) {
  const job = storage.getJob(jobId)
  if (!job) return null
  const updated = { ...job, nextRetryAt: now(), status: 'pending', retryCount: job.retryCount }
  storage.upsertJob(updated)
  return updated
}

module.exports = {
  createJob,
  attemptDeliver,
  markRetryNow,
  computeNextRetry,
  MAX_RETRIES
}
