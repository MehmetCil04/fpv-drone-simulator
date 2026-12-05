import { WebSocketServer } from 'ws';
import os from 'node:os';
import { attachMavlink } from './mavlink.js';
import { createRcRelay, RC_PATH } from './rcRelay.js';
import { startPhoneHttps, HTTPS_PORT_OFFSET } from './phoneHttps.js';
const VEHICLE_IDS = ['quad', 'vtol', 'minivtol', 'xvtol'];

// Multiplayer relay for the shared "Sunucu Arenası" map.
// Each client simulates its own drone and sends its pose ~30 times a second;
// the server hands out ids / spawn slots / colours and forwards poses and
// drone-to-drone hits to everyone else.

export const MP_PATH = '/mp';
const MAX_PLAYERS = 16;
const COLORS = [
  0xff5a1f, 0x2ec4ff, 0x7cff6b, 0xffd23f, 0xd65cff, 0xff4d8d, 0x3dffd8, 0xffffff,
  0xff9f1c, 0x4d7cff, 0xb6ff3d, 0xff3d3d, 0x9b5cff, 0x00b4a0, 0xc0c0c0, 0xffe0a0,
];

const clean = (s, fallback) => {
  const v = String(s ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 16);
  return v || fallback;
};

export function attachMultiplayer(httpServer, { log = console.log } = {}) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
  const players = new Map(); // id -> player
  let nextId = 1;

  httpServer.on('upgrade', (req, socket, head) => {
    let path;
    try {
      path = new URL(req.url, 'http://x').pathname;
    } catch {
      return;
    }
    // Other upgrades (Vite's HMR socket) are left alone
    if (path !== MP_PATH) return;
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  const send = (ws, msg) => {
    if (ws.readyState === 1) ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg));
  };
  const broadcast = (msg, except = null) => {
    const data = JSON.stringify(msg);
    for (const p of players.values()) if (p !== except) send(p.ws, data);
  };
  const info = (p) => ({ id: p.id, name: p.name, vehicle: p.vehicle, color: p.color, slot: p.slot, best: p.best });

  wss.on('connection', (ws, req) => {
    let me = null;
    ws.alive = true;
    ws.on('pong', () => (ws.alive = true));

    ws.on('message', (raw) => {
      let m;
      try {
        m = JSON.parse(raw);
      } catch {
        return;
      }
      if (!m || typeof m !== 'object') return;

      if (m.t === 'hello' && !me) {
        if (players.size >= MAX_PLAYERS) {
          send(ws, { t: 'full', max: MAX_PLAYERS });
          ws.close();
          return;
        }
        const used = new Set([...players.values()].map((p) => p.slot));
        let slot = 0;
        while (used.has(slot)) slot++;
        me = {
          ws,
          id: nextId++,
          slot,
          color: COLORS[slot % COLORS.length],
          name: clean(m.name, 'Pilot ' + (slot + 1)),
          vehicle: VEHICLE_IDS.includes(m.vehicle) ? m.vehicle : 'quad',
          best: null,
        };
        players.set(me.id, me);
        send(ws, { t: 'welcome', ...info(me), players: [...players.values()].filter((p) => p !== me).map(info) });
        broadcast({ t: 'join', ...info(me) }, me);
        log(`[mp] ${me.name} katıldı (${req.socket.remoteAddress}) — ${players.size} pilot`);
        return;
      }
      if (!me) return;

      switch (m.t) {
        case 's': // pose
          if (Array.isArray(m.d) && m.d.length === 15) broadcast({ t: 's', id: me.id, d: m.d }, me);
          break;
        case 'hit': {
          const to = players.get(m.to);
          if (to && to !== me) send(to.ws, { t: 'hit', from: me.id, j: m.j, r: m.r, hull: m.hull, spd: m.spd });
          break;
        }
        case 'info':
          if (VEHICLE_IDS.includes(m.vehicle)) me.vehicle = m.vehicle;
          if (typeof m.best === 'number' && m.best > 0) me.best = m.best;
          broadcast({ t: 'info', ...info(me) }, me);
          break;
        case 'ev': // crash feed
          if (m.kind === 'crash') broadcast({ t: 'ev', kind: 'crash', id: me.id, by: m.by ?? null }, me);
          break;
      }
    });

    ws.on('close', () => {
      if (!me) return;
      players.delete(me.id);
      broadcast({ t: 'leave', id: me.id });
      log(`[mp] ${me.name} ayrıldı — ${players.size} pilot`);
    });
  });

  // Drop clients whose connection died without a close
  const ping = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive) {
        ws.terminate();
        continue;
      }
      ws.alive = false;
      ws.ping();
    }
  }, 10000);
  httpServer.on('close', () => clearInterval(ping));
  return wss;
}

// Vite plugin: the same port serves the game and the multiplayer socket,
// for both `vite` (dev) and `vite preview` (built game).
// Addresses other computers on the LAN can open (Docker / VM bridges skipped)
export function lanAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    if (/^(docker|br-|veth|virbr|vmnet|lo)/i.test(name)) continue;
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) out.push(a.address);
  }
  return out;
}

export function multiplayerPlugin() {
  const hook = (server) => {
    if (!server.httpServer) return;
    attachMultiplayer(server.httpServer, { log: (s) => server.config.logger.info(s) });
    // Ground station link (Mission Planner / QGroundControl), see server/mavlink.js
    attachMavlink(server.httpServer, { log: (s) => server.config.logger.info(s) });
    // DJI remote plugged into a phone (/rc.html), see server/rcRelay.js.
    // The phone needs https for USB, so it gets its own port (phoneHttps.js).
    const log = (s) => server.config.logger.info(s);
    const relay = createRcRelay({ log });
    relay.attach(server.httpServer);
    const openPhonePort = () =>
      startPhoneHttps(server.httpServer, { ips: lanAddresses(), log, attach: relay.attach, skipUpgrade: (p) => p === RC_PATH });
    if (server.httpServer.listening) openPhonePort();
    else server.httpServer.once('listening', openPhonePort);
    server.middlewares.use('/mp-info', (req, res) => {
      const port = server.httpServer.address()?.port;
      const ips = lanAddresses();
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({
        urls: ips.map((ip) => `http://${ip}:${port}`),
        phoneUrls: ips.map((ip) => `https://${ip}:${port + HTTPS_PORT_OFFSET}/rc.html`),
      }));
    });
  };
  return { name: 'fpv-multiplayer', configureServer: hook, configurePreviewServer: hook };
}
