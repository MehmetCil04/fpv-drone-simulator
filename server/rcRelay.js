import { WebSocketServer } from 'ws';

// DJI remote through a phone: the phone page (/rc.html, role=remote) reads
// the remote over USB and sends its sticks here; we pass them on to every
// open game (role=sim). Messages are tiny JSON: { t: 's', a: [rh, rv, lv, lh, cam] }.

export const RC_PATH = '/rc';

// One relay, attachable to several servers (the game's http port and the
// phone's https port share it).
export function createRcRelay({ log = console.log } = {}) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  const sims = new Set();
  const remotes = new Set();

  const attach = (server) =>
    server.on('upgrade', (req, socket, head) => {
      let url;
      try {
        url = new URL(req.url, 'http://x');
      } catch {
        return;
      }
      if (url.pathname !== RC_PATH) return;
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, url.searchParams.get('role')));
    });

  const send = (ws, data) => {
    if (ws.readyState === 1) ws.send(data);
  };
  // Tell each side whether the other one is there
  const announce = () => {
    const toSims = JSON.stringify({ t: 'phone', on: remotes.size > 0 });
    for (const s of sims) send(s, toSims);
    const toRemotes = JSON.stringify({ t: 'sims', n: sims.size });
    for (const r of remotes) send(r, toRemotes);
  };

  wss.on('connection', (ws, role) => {
    const group = role === 'remote' ? remotes : sims;
    group.add(ws);
    if (role === 'remote') log('[rc] telefon kumandası bağlandı');
    announce();

    ws.on('message', (raw) => {
      if (role !== 'remote') return;
      const data = raw.toString();
      for (const s of sims) send(s, data);
    });
    ws.on('close', () => {
      group.delete(ws);
      if (role === 'remote') log('[rc] telefon kumandası ayrıldı');
      announce();
    });
  });
  return { attach };
}
