import https from 'node:https';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

// HTTPS door for the phone page (rc.html). Chrome only lets a page use USB on
// a secure (https) address, and the game itself runs on plain http. So next
// to the game's port we open port+270 (5173 → 5443) with a self-signed
// certificate and pass everything through to the game's server. The phone
// shows a "not private" warning once; Advanced → Proceed.

export const HTTPS_PORT_OFFSET = 270;
const CERT_DIR = path.resolve('node_modules/.cache/fpv-phone-cert');

// Self-signed certificate, made once with openssl and kept
function loadCert(ips, log) {
  const key = path.join(CERT_DIR, 'key.pem');
  const crt = path.join(CERT_DIR, 'cert.pem');
  if (!fs.existsSync(key) || !fs.existsSync(crt)) {
    fs.mkdirSync(CERT_DIR, { recursive: true });
    const san = ['DNS:localhost', 'IP:127.0.0.1', ...ips.map((ip) => 'IP:' + ip)].join(',');
    try {
      execFileSync('openssl', [
        'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '3650',
        '-keyout', key, '-out', crt, '-subj', '/CN=FPV Simulator', '-addext', 'subjectAltName=' + san,
      ], { stdio: 'ignore' });
    } catch {
      log('[rc] openssl bulunamadı — telefon için https kapalı');
      return null;
    }
  }
  return { key: fs.readFileSync(key), cert: fs.readFileSync(crt) };
}

// skipUpgrade(path): upgrades handled on the https server itself (the relay)
export function startPhoneHttps(httpServer, { ips, log = console.log, attach, skipUpgrade }) {
  const port = httpServer.address()?.port;
  if (!port) return null;
  const tls = loadCert(ips, log);
  if (!tls) return null;
  const target = { host: '127.0.0.1', port };

  const server = https.createServer(tls, (req, res) => {
    const p = http.request({ ...target, method: req.method, path: req.url, headers: req.headers }, (pr) => {
      res.writeHead(pr.statusCode, pr.headers);
      pr.pipe(res);
    });
    p.on('error', () => {
      res.statusCode = 502;
      res.end();
    });
    req.pipe(p);
  });

  attach(server);
  // Other sockets (Vite's live reload, multiplayer) go straight through
  server.on('upgrade', (req, socket, head) => {
    let p;
    try {
      p = new URL(req.url, 'http://x').pathname;
    } catch {
      return socket.destroy();
    }
    if (skipUpgrade(p)) return;
    const up = net.connect(target.port, target.host, () => {
      let raw = `${req.method} ${req.url} HTTP/1.1\r\n`;
      for (let i = 0; i < req.rawHeaders.length; i += 2) raw += `${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}\r\n`;
      up.write(raw + '\r\n');
      if (head?.length) up.write(head);
      socket.pipe(up).pipe(socket);
    });
    up.on('error', () => socket.destroy());
    socket.on('error', () => up.destroy());
  });

  const httpsPort = port + HTTPS_PORT_OFFSET;
  server.on('error', (e) => log(`[rc] telefon https portu ${httpsPort} açılamadı: ${e.message}`));
  server.listen(httpsPort, () => {
    for (const ip of ips) log(`  ➜  Telefon kumandası: https://${ip}:${httpsPort}/rc.html`);
  });
  httpServer.on('close', () => server.close());
  return server;
}
