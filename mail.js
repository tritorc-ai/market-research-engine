// Sends mail through the normal Outlook mailbox: SMTP with the mailbox address and password, always encrypted (STARTTLS). No dependencies.
// Settings come from /etc/mre/mail.env, written by `sudo mre-mail-password` (deploy/mre-mail-password):
//   SMTP_USER       the mailbox, also the From address
//   SMTP_PASS_B64   its password in base64, so that any character is safe in the settings file
//   SMTP_HOST, SMTP_PORT   optional; smtp.office365.com and 587 (465 = encrypted from the start)
// `node mail.js` signs in and leaves again without sending anything.
'use strict';
const net = require('net'), tls = require('tls');
const E = process.env, HOST = E.SMTP_HOST || 'smtp.office365.com', PORT = +E.SMTP_PORT || 587, USER = String(E.SMTP_USER || '').trim();
const pass = () => Buffer.from(E.SMTP_PASS_B64 || '', 'base64').toString('utf8');
const b64 = s => Buffer.from(s, 'utf8').toString('base64'), wrap = s => s.replace(/(.{76})(?=.)/g, '$1\r\n');
const ready = () => /^[^\s@<>]+@[^\s@<>]+$/.test(USER) && !!pass();

function mime(to, m) {
  const bd = 'mre' + Date.now().toString(36), part = (type, s) => ['--' + bd, `Content-Type: ${type}; charset=UTF-8`, 'Content-Transfer-Encoding: base64', '', wrap(b64(s))];
  return [`From: TRITORC <${USER}>`, `To: ${to}`, `Subject: =?UTF-8?B?${b64(m.subject)}?=`, 'Date: ' + new Date().toUTCString(), 'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${bd}"`, '', ...part('text/plain', m.text), ...part('text/html', m.html), `--${bd}--`, ''].join('\r\n');
}

/** Signs in and, when `to` is given, sends one message. */
async function talk(to, m) {
  if (!ready()) throw new Error('mail is not set up');
  if (to && /[\s<>]/.test(to)) throw new Error('bad address');
  let sock, buf = '', failed = null, wake = null;
  const poke = () => { const w = wake; wake = null; if (w) w(); };
  const use = s => { sock = s; buf = ''; s.on('data', d => { buf += d; poke(); }); s.on('error', e => { failed = failed || e; poke(); }); s.on('close', () => { failed = failed || new Error('the mail server closed the connection'); poke(); }); };
  const reply = async () => {
    const until = Date.now() + 25000;
    for (;;) {
      const done = buf.match(/^(?:\d{3}-.*\r\n)*(\d{3}) .*\r\n/); if (done) { buf = buf.slice(done[0].length); return done; }
      if (failed) throw failed;
      const left = until - Date.now(); if (left <= 0) throw new Error('the mail server did not answer');
      await new Promise(r => { const t = setTimeout(r, left); wake = () => { clearTimeout(t); r(); }; });
    }
  };
  const cmd = async (line, want, what) => {
    if (line != null) sock.write(line + '\r\n');
    const r = await reply(); if (r[1] !== want) throw new Error(what + ' refused: ' + r[0].trim().split('\r\n').pop().slice(0, 160));
  };
  try {
    use(PORT === 465 ? tls.connect({ host: HOST, port: PORT, servername: HOST }) : net.connect({ host: HOST, port: PORT }));
    await cmd(null, '220', 'connection'); await cmd('EHLO market-research', '250', 'greeting');
    if (PORT !== 465) {
      await cmd('STARTTLS', '220', 'encryption');
      const plain = sock; plain.removeAllListeners('data'); plain.removeAllListeners('close');
      use(tls.connect({ socket: plain, servername: HOST })); await cmd('EHLO market-research', '250', 'greeting');
    }
    await cmd('AUTH LOGIN', '334', 'sign-in'); await cmd(b64(USER), '334', 'sign-in'); await cmd(b64(pass()), '235', 'sign-in');
    if (to) {
      await cmd(`MAIL FROM:<${USER}>`, '250', 'sender'); await cmd(`RCPT TO:<${to}>`, '250', 'recipient');
      await cmd('DATA', '354', 'message'); await cmd(mime(to, m).replace(/^\./gm, '..') + '\r\n.', '250', 'message');
    }
    sock.write('QUIT\r\n');
  } finally { if (sock) { sock.removeAllListeners('close'); sock.end(); setTimeout(() => sock.destroy(), 500).unref(); } }
}
module.exports = { ready, send: (to, m) => talk(to, m) };
if (require.main === module) talk().then(() => { console.log('Signed in to ' + USER + '.'); process.exit(0); }, e => { console.error('Not signed in: ' + e.message); process.exit(1); });
