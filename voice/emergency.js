'use strict';
// Emergency contacts for chat, Telegram and the web UI. These are real public
// numbers plus one optional partner line from .env. Nothing here books an
// ambulance: there is no public India ambulance-booking API we can call.

function emergencyContacts(env = process.env) {
  const contacts = [
    { id: 'ambulance', label: 'Ambulance (108)', tel: '108', note: 'Free government ambulance in most states' },
    { id: 'emergency', label: 'Emergency (112)', tel: '112', note: 'National emergency line: police, fire, ambulance' },
  ];
  const num = env.EMERGENCY_PARTNER_NUMBER;
  if (typeof num === 'string' && /^\+?\d{3,15}$/.test(num)) {
    contacts.push({ id: 'partner', label: (env.EMERGENCY_PARTNER_NAME || 'Private ambulance').slice(0, 60), tel: num,
      note: 'Private ambulance partner (paid)' });
  }
  return {
    message: 'This could be an emergency. Call an ambulance now. MediMitra cannot dispatch one for you.',
    contacts: contacts.map(c => ({ ...c, href: 'tel:' + c.tel })),
  };
}

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function emergencyRoutes(app) {
  app.get('/emergency', (_, res) => res.json(emergencyContacts()));
  app.get('/emergency/page', (_, res) => {
    const { message, contacts } = emergencyContacts();
    res.set('Cache-Control', 'no-store').type('html').send(`<!doctype html><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Emergency</title>
<style>body{font:18px system-ui;margin:0;padding:24px;background:#fff5f5;color:#111}
h1{color:#b00020;font-size:22px}a{display:block;margin:12px 0;padding:18px;border-radius:12px;background:#b00020;
color:#fff;text-decoration:none;font-weight:700;font-size:20px}a small{display:block;font-weight:400;font-size:14px;opacity:.9}</style>
<h1>${esc(message)}</h1>${contacts.map(c => `<a href="${esc(c.href)}">${esc(c.label)}<small>${esc(c.note)}</small></a>`).join('')}`);
  });
}

module.exports = { emergencyContacts, emergencyRoutes };
