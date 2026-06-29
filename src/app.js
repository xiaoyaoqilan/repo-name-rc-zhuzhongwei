const express = require('express')
const storage = require('./storage')
const delivery = require('./delivery')
const worker = require('./worker')

const app = express()
const port = process.env.PORT || 3000

app.use(express.json({ limit: '256kb' }))

function validateTargetUrl(url) {
  if (typeof url !== 'string') return 'targetUrl required as string'
  if (!/^https?:\/\//i.test(url)) return 'targetUrl must start with http:// or https://'
  return null
}

app.post('/api/notifications', (req, res) => {
  const { targetUrl, method, headers, body, businessId } = req.body || {}
  const err = validateTargetUrl(targetUrl)
  if (err) return res.status(400).json({ code: 400, msg: err })

  const job = delivery.createJob({ targetUrl, method, headers, body, businessId })
  console.log(`[api] accepted ${job.id} -> ${targetUrl}`)
  res.status(202).json({
    code: 202,
    msg: 'accepted for async delivery',
    data: {
      jobId: job.id,
      status: job.status
    }
  })
})

app.get('/api/notifications', (req, res) => {
  const status = req.query.status
  const list = storage.listJobs(status ? { status } : null)
  res.json({ code: 200, data: list })
})

app.get('/api/notifications/:id', (req, res) => {
  const job = storage.getJob(req.params.id)
  if (!job) return res.status(404).json({ code: 404, msg: 'not found' })
  res.json({ code: 200, data: job })
})

app.post('/api/notifications/:id/retry', async (req, res) => {
  const job = storage.getJob(req.params.id)
  if (!job) return res.status(404).json({ code: 404, msg: 'not found' })
  delivery.markRetryNow(req.params.id)
  const result = await delivery.attemptDeliver(req.params.id)
  res.json({ code: 200, data: result })
})

app.get('/api/events', (req, res) => {
  const events = storage.loadAll()
  const limit = parseInt(req.query.limit) || 200
  res.json({ code: 200, data: events.slice(-limit) })
})

app.get('/healthz', (req, res) => {
  const state = storage.loadState()
  const counts = { pending: 0, delivering: 0, succeeded: 0, dead: 0 }
  if (state.jobs) {
    Object.values(state.jobs).forEach(j => {
      if (counts[j.status] !== undefined) counts[j.status]++
    })
  }
  res.json({ code: 200, counts })
})

app.use((err, req, res, next) => {
  console.error('[api] unhandled:', err)
  res.status(500).json({ code: 500, msg: 'internal error' })
})

worker.start()

app.listen(port, () => {
  console.log(`notification-center listening on http://localhost:${port}`)
})
