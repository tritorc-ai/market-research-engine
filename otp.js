// Email sign-in codes: a second way in next to the password. Someone types their email ID, gets a 6-digit code by email and enters it.
// Only an account whose email ID was set by an admin (Users screen) gets a code. The answer is the same for unknown addresses.
// A code works once, for 10 minutes, and is burned after 5 wrong guesses; only its hash is kept, in memory (a restart drops open codes).
'use strict';
const crypto = require('crypto');
const MINUTES = 10, TRIES = 5, GAP = 60e3, HOUR = 3600e3, PER_ACCOUNT = 5, PER_NETWORK = 30, PER_APP = 200;
const EMAIL = /^[^\s@<>()",;:\\[\]]+@[^\s@<>()",;:\\[\]]+\.[^\s@<>()",;:\\[\]]+$/;
const norm = v => String(v == null ? '' : v).trim().toLowerCase();

module.exports = function ({ app, users, active, ready, mail, now = () => Date.now() }) {
  const codes = new Map(), last = new Map(), hits = new Map();
  const count = k => (hits.get(k) || []).filter(t => now() - t < HOUR);
  const hit = k => { const l = count(k); l.push(now()); hits.set(k, l); };
  setInterval(() => { for (const k of [...hits.keys()]) if (!count(k).length) hits.delete(k); for (const [k, c] of codes) if (c.exp < now()) codes.delete(k); for (const [k, t] of last) if (now() - t > GAP) last.delete(k); }, 5 * 60e3).unref();
  const hash = (id, code) => crypto.createHash('sha256').update(id + ':' + code).digest();
  const valid = e => e.length <= 120 && EMAIL.test(e);
  // exactly one active account must own the address, otherwise nobody gets a code
  const find = e => { const l = users().filter(u => active(u) && (norm(u.email) === e || u.username === e)); return l.length === 1 ? l[0] : null; };

  /** For the Users screen: '' is allowed (no email ID). Returns { email } or { error }. */
  function check(v, selfId) {
    const e = norm(v); if (!e) return { email: '' };
    if (!valid(e)) return { error: 'That email ID does not look right.' };
    if (users().some(u => u.id !== selfId && (norm(u.email) === e || u.username === e))) return { error: 'Another user already has that email ID.' };
    return { email: e };
  }
  function send(address, ip) {
    const e = norm(address);
    if (!ready()) return { status: 503, body: { error: 'Email codes are not available right now. Sign in with your password.' } };
    if (!valid(e)) return { status: 400, body: { error: 'Enter your email ID.' } };
    if (count('ip:' + ip).length >= PER_NETWORK) return { status: 429, body: { error: 'Too many codes were asked for from this network. Try again later, or use your password.' } };
    hit('ip:' + ip);
    const u = find(e);
    if (u && !(now() - (last.get(u.id) || 0) < GAP) && count('u:' + u.id).length < PER_ACCOUNT && count('app').length < PER_APP) {
      const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
      hit('u:' + u.id); hit('app'); last.set(u.id, now()); codes.set(u.id, { hash: hash(u.id, code), exp: now() + MINUTES * 60e3, tries: 0 });
      // the page answers at once and the email goes out behind it, so the timing does not show whether the account exists
      Promise.resolve().then(() => mail(e, letter(app, code))).then(() => console.log('sign-in code emailed'), err => { console.error('sign-in code not sent: ' + err.message); last.delete(u.id); codes.delete(u.id); });
    }
    return { status: 200, body: { ok: true, minutes: MINUTES } };
  }
  function verify(address, typed, ip) {
    if (count('bad:' + ip).length >= PER_NETWORK) return { status: 429, error: 'Too many attempts. Try again later, or use your password.' };
    const u = find(norm(address)), c = u && codes.get(u.id), code = String(typed || '').replace(/\D/g, '');
    if (c && c.exp > now() && code.length === 6 && crypto.timingSafeEqual(c.hash, hash(u.id, code))) { codes.delete(u.id); return { user: u }; }
    hit('bad:' + ip); if (c && ++c.tries >= TRIES) codes.delete(u.id);
    return { status: 400, error: 'That code is not right, or it has expired. Use the newest email, or send a new code.' };
  }
  return { on: ready, check, send, verify };
};

function letter(app, code) {
  const note = 'It works once, for ' + MINUTES + ' minutes. If you did not ask for it, you can ignore this email: nobody can sign in without the code.';
  return {
    subject: code + ' is your TRITORC sign-in code',
    text: 'Your sign-in code for the ' + app + ' is ' + code + '\n\n' + note,
    html: `<!doctype html><html><body style="margin:0;background:#F4F6FB;font-family:Inter,'Segoe UI',Arial,sans-serif;color:#172033">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F4F6FB;padding:32px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:440px;background:#ffffff;border:1px solid #E2E8F0;border-radius:16px;padding:28px">
<tr><td style="font:800 24px Inter,Arial,sans-serif;letter-spacing:-.04em;color:#D42426">TRITORC</td></tr>
<tr><td style="padding-top:14px;font-size:15px">Your sign-in code for the ${app} is:</td></tr>
<tr><td style="padding:18px 0"><div style="font:700 32px ui-monospace,Consolas,monospace;letter-spacing:.3em;text-align:center;background:#F8FAFC;border:1px dashed #2563EB;border-radius:12px;padding:14px">${code}</div></td></tr>
<tr><td style="font-size:13.5px;color:#64748B">${note}</td></tr>
</table></td></tr></table></body></html>`,
  };
}
