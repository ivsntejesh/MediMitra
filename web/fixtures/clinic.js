'use strict';
// Local stand-in for C (clinic/) following contract v1. Two fictional doctors,
// future IST slots generated at startup, atomic booking, replay -> 200,
// competing patient -> 409.
const express = require('express');

module.exports = function clinicFixture() {
  const r = express.Router();
  r.use(express.json());

  const slots = seedSlots();
  const bookings = new Map(); // slotId -> booking
  let seq = 0;

  r.get('/health', (req, res) => res.json({ ok: true }));

  r.get('/slots', (req, res) => {
    const lang = req.query.language;
    const open = slots.filter((s) => !bookings.has(s.slotId) && (!lang || s.languages.includes(lang)));
    res.json({
      slots: open.map((s) => ({ slotId: s.slotId, doctor: s.doctor, language: lang || s.languages[0], startsAt: s.startsAt })),
    });
  });

  r.post('/bookings', (req, res) => {
    const { intakeId, slotId, language, summary, unknowns } = req.body || {};
    req.intakeId = intakeId;
    if (!intakeId || !slotId || !language || !summary || !Array.isArray(unknowns)) {
      return res.status(400).json({ error: 'invalid_input' });
    }
    if (!slots.find((s) => s.slotId === slotId)) return res.status(404).json({ error: 'slot_not_found' });
    const taken = bookings.get(slotId);
    if (taken) {
      if (taken.intakeId === intakeId) return res.status(200).json(view(taken));
      return res.status(409).json({ error: 'slot_taken' });
    }
    const b = { bookingId: 'b' + (++seq), intakeId, slotId, language, summary, unknowns, status: 'confirmed' };
    bookings.set(slotId, b);
    console.log(`[clinic-fixture] booked ${b.bookingId} slot=${slotId} intakeId=${intakeId} summary="${summary}"`);
    res.status(201).json(view(b));
  });

  return r;
};

function view(b) {
  return { bookingId: b.bookingId, intakeId: b.intakeId, slotId: b.slotId, status: b.status };
}

function seedSlots() {
  // Tomorrow 17:00 and 18:00 IST, plus a day-after slot, all synthetic.
  const ist = (dayOffset, hour) => {
    const now = new Date(Date.now() + 5.5 * 3600e3);
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + dayOffset, hour, 0));
    return d.toISOString().slice(0, 16) + ':00+05:30';
  };
  return [
    { slotId: 's1', doctor: 'Dr A', languages: ['en', 'hi', 'kn'], startsAt: ist(1, 17) },
    { slotId: 's2', doctor: 'Dr B', languages: ['en', 'ta', 'te'], startsAt: ist(1, 18) },
    { slotId: 's3', doctor: 'Dr A', languages: ['en', 'hi', 'kn'], startsAt: ist(2, 10) },
  ];
}
