'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { scheduledCalls, phoneOf, signIntake } = require('./scheduled-calls');
const { emergencyContacts } = require('./emergency');

const T0 = Date.parse('2030-01-01T10:00:00Z');
function fakeCal(bookings, bolnaCalls) {
  return async (url, opts) => {
    const ok = data => ({ ok: true, status: 200, json: async () => data });
    if (url.startsWith('https://api.bolna.ai/call')) { bolnaCalls.push(JSON.parse(opts.body)); return ok({ execution_id: 'ex1', status: 'queued' }); }
    if (url.includes('/bookings?')) return ok({ status: 'success', data: bookings });
    const m = url.match(/\/bookings\/([\w-]+)$/);
    if (m) return ok({ status: 'success', data: bookings.find(b => b.uid === m[1]) });
    throw new Error('unexpected ' + url);
  };
}

test('poll arms a timer at the slot and dials Bolna with chat context', async () => {
  const bookings = [{ uid: 'u1', status: 'accepted', start: '2030-01-01T10:30:00Z',
    attendees: [{ name: 'Asha', phoneNumber: '+919900000001' }], metadata: { intakeId: 'in1', intakeSig: signIntake('s', 'in1') } }];
  const bolna = [], timers = [];
  const sc = scheduledCalls({
    env: { CAL_API_KEY: 'k', CAL_CALLBACK_EVENT_ID: '7', VOICE_MODE: 'live', BOLNA_API_KEY: 'b', BOLNA_AGENT_ID: 'a', VOICE_TOOLS_SECRET: 's' },
    fetcher: fakeCal(bookings, bolna), now: () => T0, log: () => {},
    schedule: (fn, ms) => { timers.push({ fn, ms }); return null; },
    contextFor: async id => ({ summary: 'Right knee pain for ' + id }),
  });
  await sc.poll(); await sc.poll();
  assert.equal(timers.length, 1, 'same booking is not armed twice');
  assert.equal(timers[0].ms, 30 * 60000);
  await timers[0].fn();
  assert.equal(bolna.length, 1);
  assert.equal(bolna[0].recipient_phone_number, '+919900000001');
  assert.equal(bolna[0].user_data.details, 'Right knee pain for in1');
  assert.equal(bolna[0].user_data.intake_id, 'in1');
  assert.equal(sc.calls.get('u1').state, 'queued');
});

test('cancelled booking is not dialled', async () => {
  const bookings = [{ uid: 'u2', status: 'accepted', start: '2030-01-01T10:05:00Z', attendees: [{ phoneNumber: '+919900000002' }] }];
  const bolna = [], timers = [];
  const sc = scheduledCalls({ env: { CAL_API_KEY: 'k', CAL_CALLBACK_EVENT_ID: '7', VOICE_MODE: 'live', VOICE_TOOLS_SECRET: 's' },
    fetcher: fakeCal(bookings, bolna), now: () => T0, log: () => {}, schedule: (fn, ms) => { timers.push(fn); } });
  await sc.poll();
  bookings[0].status = 'cancelled';
  await timers[0]();
  assert.equal(bolna.length, 0);
  assert.equal(sc.calls.get('u2').state, 'cancelled');
});

test('CALL_ONLY_TO blocks unlisted numbers; phone read from booking fields', async () => {
  assert.equal(phoneOf({ bookingFieldsResponses: { attendeePhoneNumber: '+919900000003' } }), '+919900000003');
  const bookings = [{ uid: 'u3', status: 'accepted', start: '2030-01-01T11:00:00Z', attendees: [{ phoneNumber: '+919900000003' }] }];
  const sc = scheduledCalls({ env: { CAL_API_KEY: 'k', CAL_CALLBACK_EVENT_ID: '7', CALL_ONLY_TO: '+919900000009' },
    fetcher: fakeCal(bookings, []), now: () => T0, log: () => {}, schedule: () => assert.fail('should not arm') });
  await sc.poll();
  assert.equal(sc.calls.get('u3').error, 'number_not_in_CALL_ONLY_TO');
});

test('emergency lists 108, 112 and an optional partner, never a booking', () => {
  assert.deepEqual(emergencyContacts({}).contacts.map(c => c.tel), ['108', '112']);
  const withPartner = emergencyContacts({ EMERGENCY_PARTNER_NAME: 'City Ambulance', EMERGENCY_PARTNER_NUMBER: '+911234567890' });
  assert.equal(withPartner.contacts[2].href, 'tel:+911234567890');
});

test('after dialling, the Bolna execution result lands on the scheduled call', async () => {
  const { interpretIntake } = require('./bolna');
  const bookings = [{ uid: 'u4', status: 'accepted', start: '2030-01-01T10:00:00Z',
    attendees: [{ phoneNumber: '+919900000004' }], metadata: { intakeId: 'in4', intakeSig: signIntake('s', 'in4') } }];
  const timers = [], saved = [];
  let execution = { status: 'in-progress' };
  const bolna = { placeCall: async () => 'ex4', getExecution: async () => execution };
  const sc = scheduledCalls({
    env: { CAL_API_KEY: 'k', CAL_CALLBACK_EVENT_ID: '7', VOICE_MODE: 'live', VOICE_TOOLS_SECRET: 's' },
    fetcher: fakeCal(bookings, []), now: () => T0, log: () => {}, bolna, interpret: interpretIntake,
    schedule: fn => { timers.push(fn); }, onResult: async (rec, r) => saved.push(r.summary),
    bookingFor: id => (id === 'in4' ? { doctor: 'Dr A', startsAt: '2030-01-02T05:00:00Z' } : null),
  });
  await sc.poll();
  await timers.shift()(); // dial
  assert.equal(sc.calls.get('u4').state, 'queued');
  await timers.shift()(); // still in progress
  assert.equal(sc.calls.get('u4').state, 'queued');
  execution = { status: 'completed', extracted_data: { intake: {
    summary: { objective: 'Left knee pain since Saturday.' }, unknowns: { objective: 'Medicines' },
    possible_emergency: { objective: 'no' } } } };
  await timers.shift()();
  const routes = {}; sc.routes({ get: (p, h) => { routes[p] = h; }, post: () => {} });
  let body; routes['/scheduled-calls']({}, { json: b => { body = b; } });
  const call = body.calls[0];
  assert.equal(call.state, 'completed');
  assert.equal(call.summary, 'Left knee pain since Saturday.');
  assert.deepEqual(call.unknowns, ['Medicines']);
  assert.equal(call.possibleEmergency, false);
  assert.equal(call.booking.doctor, 'Dr A');
  assert.deepEqual(saved, ['Left knee pain since Saturday.']);
});

test('mock mode completes with a simulated summary', async () => {
  const bookings = [{ uid: 'u5', status: 'accepted', start: '2030-01-01T10:00:00Z', attendees: [{ phoneNumber: '+919900000005' }] }];
  const timers = [];
  const sc = scheduledCalls({ env: { CAL_API_KEY: 'k', CAL_CALLBACK_EVENT_ID: '7' }, fetcher: fakeCal(bookings, []),
    now: () => T0, log: () => {}, schedule: fn => { timers.push(fn); }, contextFor: async () => ({ summary: 'Knee pain' }) });
  await sc.poll(); await timers[0]();
  assert.equal(sc.calls.get('u5').state, 'completed');
  assert.match(sc.calls.get('u5').summary, /^Simulated call\. Knee pain/);
});

test('an unsigned intakeId in Cal.com metadata is not linked to a patient', async () => {
  const bookings = [{ uid: 'u9', status: 'accepted', start: '2030-01-01T10:00:00Z',
    attendees: [{ phoneNumber: '+919900000009' }], metadata: { intakeId: 'someone-else' } }];
  const sc = scheduledCalls({
    env: { CAL_API_KEY: 'k', CAL_CALLBACK_EVENT_ID: '7', VOICE_TOOLS_SECRET: 's' },
    fetcher: fakeCal(bookings, []), now: () => T0, log: () => {}, schedule: () => null,
  });
  await sc.poll();
  assert.equal(sc.calls.get('u9').intakeId, null);
});
