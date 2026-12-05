import { WebSocketServer } from 'ws';
import dgram from 'node:dgram';
import net from 'node:net';

// MAVLink bridge between the game in the browser and a ground station
// (Mission Planner, QGroundControl, MAVProxy). The browser can't open UDP or
// TCP sockets, so the game sends its MAVLink bytes over a WebSocket and this
// relays them, like ArduPilot's SITL does:
//   UDP: sent to 127.0.0.1:14550 (Mission Planner / QGC listen there), and
//        answered to whoever talks to us
//   TCP: server on port 5760 ("TCP" connection in Mission Planner)
// Environment: MAVLINK_UDP="host:port,host:port", MAVLINK_TCP=5760 (0 = off)
//              MAVLINK_REMOTE=1 lets a game on another computer use the link.

export const MAV_PATH = '/mavlink';

const isLoopback = (a = '') => a === '::1' || a.startsWith('127.') || a.startsWith('::ffff:127.');

export function attachMavlink(httpServer, { log = console.log } = {}) {
  const env = globalThis.process?.env || {};
  const targets = (env.MAVLINK_UDP ?? '127.0.0.1:14550')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const i = s.lastIndexOf(':');
      return { address: s.slice(0, i), port: +s.slice(i + 1) };
    });
  const tcpPort = +(env.MAVLINK_TCP ?? 5760);
  const allowRemote = env.MAVLINK_REMOTE === '1';

  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  let game = null; // the one browser tab acting as the vehicle

  httpServer.on('upgrade', (req, socket, head) => {
    let path;
    try {
      path = new URL(req.url, 'http://x').pathname;
    } catch {
      return;
    }
    if (path !== MAV_PATH) return;
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  // ---- UDP ----
  const udp = dgram.createSocket('udp4');
  const peers = new Map(); // "addr:port" -> { address, port, last }
  udp.on('error', (e) => log(`[mavlink] UDP: ${e.message}`));
  udp.on('message', (msg, r) => {
    peers.set(`${r.address}:${r.port}`, { address: r.address, port: r.port, last: Date.now() });
    toGame(msg);
  });
  udp.bind(0);

  // ---- TCP ----
  const tcpClients = new Set();
  let tcp = null;
  if (tcpPort > 0) {
    tcp = net.createServer((sock) => {
      tcpClients.add(sock);
      sock.setNoDelay(true);
      log(`[mavlink] TCP yer istasyonu bağlandı (${sock.remoteAddress})`);
      sock.on('data', toGame);
      sock.on('error', () => {});
      sock.on('close', () => tcpClients.delete(sock));
    });
    tcp.on('error', (e) => log(`[mavlink] TCP ${tcpPort} açılamadı: ${e.message}`));
    tcp.listen(tcpPort, '0.0.0.0');
  }

  function toGame(buf) {
    if (game?.readyState === 1) game.send(buf, { binary: true });
  }

  function toGcs(buf) {
    const now = Date.now();
    const sent = new Set();
    for (const t of targets) {
      sent.add(`${t.address}:${t.port}`);
      udp.send(buf, t.port, t.address, () => {});
    }
    for (const [key, p] of peers) {
      if (now - p.last > 15000) {
        peers.delete(key);
        continue;
      }
      if (!sent.has(key)) udp.send(buf, p.port, p.address, () => {});
    }
    for (const s of tcpClients) s.write(buf);
  }

  wss.on('connection', (ws, req) => {
    if (!allowRemote && !isLoopback(req.socket.remoteAddress)) {
      // Other players' browsers (multiplayer) must not pose as our vehicle
      ws.close(4001, 'local only');
      return;
    }
    if (game && game !== ws) game.close(4000, 'replaced');
    game = ws;
    ws.send(JSON.stringify({ udp: targets.map((t) => `${t.address}:${t.port}`), tcp: tcpPort }));
    log(`[mavlink] oyun bağlandı — UDP → ${targets.map((t) => `${t.address}:${t.port}`).join(', ')}${tcpPort ? `, TCP :${tcpPort}` : ''}`);
    ws.on('message', (data, isBinary) => {
      if (isBinary && ws === game) toGcs(data);
    });
    ws.on('close', () => {
      if (game === ws) game = null;
    });
  });

  httpServer.on('close', () => {
    try {
      udp.close();
    } catch {}
    tcp?.close();
    for (const s of tcpClients) s.destroy();
  });
  return wss;
}
