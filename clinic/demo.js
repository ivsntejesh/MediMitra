import { once } from 'node:events'
import express from 'express'
import { clinic } from './clinic.js'

// A local stand-in for B that follows the frozen briefing contract.
const voice = express()
voice.use(express.json())
const briefings = new Map()
voice.post('/briefings', (req, res) => {
  const { bookingId, intakeId, brief } = req.body
  if (!bookingId || !intakeId || !brief) {
    return res.status(400).json({ error: 'invalid_briefing' })
  }
  if (!briefings.has(bookingId)) {
    briefings.set(bookingId, brief)
    console.log(`Simulated doctor call for ${bookingId}: ${brief}`)
  }
  res.status(202).json({ bookingId, status: 'simulated', mode: 'mock' })
})
const voiceServer = voice.listen(0, '127.0.0.1')
await once(voiceServer, 'listening')

const app = express()
app.use(clinic({ voice: `http://127.0.0.1:${voiceServer.address().port}` }))
const server = app.listen(Number(process.env.DEMO_PORT ?? 3002), '127.0.0.1')
try {
  await once(server, 'listening')
  const base = `http://127.0.0.1:${server.address().port}`
  const { slots } = await fetch(`${base}/slots?language=en`).then(r => r.json())
  const request = {
    intakeId: 'demo-knee-1',
    slotId: slots[0].slotId,
    language: 'en',
    summary: 'Right knee pain since Saturday after a long walk. Stairs hurt. Walking to work is manageable. Rest has not changed symptoms.',
    unknowns: ['Previous knee injuries', 'Medicines']
  }
  const result = await fetch(`${base}/bookings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request)
  })
  if (result.status !== 201) throw new Error(`Booking failed (${result.status})`)
  console.log('Synthetic appointment confirmed:', await result.json())
  console.log(`Open ${base}/doctor and choose Brief now to simulate the doctor's call.`)
} catch (error) {
  server.close()
  voiceServer.close()
  throw error
}
