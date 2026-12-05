import * as THREE from 'three';
import { DroneModel } from '../droneModel.js';
import { VEHICLES } from '../physics/vehicles.js';
import { fmtTime } from '../ui/hud.js';

const SEND_HZ = 30;
const MAX_EXTRAP = 0.25; // s: how far ahead a silent peer is predicted
const $ = (id) => document.getElementById(id);
const _dq = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _old = new THREE.Vector3();
const _oldQ = new THREE.Quaternion();
const r3 = (v) => Math.round(v * 1000) / 1000;

// Collision shape of each vehicle, built once
const SHAPES = {};
for (const [type, v] of Object.entries(VEHICLES)) {
  const hull = v.hull.map((h) => ({ pos: new THREE.Vector3().fromArray(h.pos), r: h.r, part: h.part, motor: h.motor }));
  SHAPES[type] = { hull, mass: v.mass, boundRadius: Math.max(...hull.map((h) => h.pos.length() + h.r)) };
}

const hex = (c) => '#' + c.toString(16).padStart(6, '0');
const escape = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// Another player's drone. `pos/quat/vel/omega` is the dead-reckoned current
// estimate used for collisions; `rpos/rquat` is the smoothed pose that's drawn.
class Peer {
  constructor(info, scene) {
    this.id = info.id;
    this.pos = new THREE.Vector3();
    this.vel = new THREE.Vector3();
    this.quat = new THREE.Quaternion();
    this.omega = new THREE.Vector3(); // world frame
    this.sPos = new THREE.Vector3(); // last received state
    this.sQuat = new THREE.Quaternion();
    this.rpos = new THREE.Vector3();
    this.rquat = new THREE.Quaternion();
    this.offset = new THREE.Vector3(); // render error, decays to zero
    this.motor = 0;
    this.armed = false;
    this.crashed = false;
    this.recvAt = 0;
    this.have = false;
    this.model = new DroneModel();
    this.model.group.visible = false;
    scene.add(this.model.group);
    this.tag = document.createElement('div');
    this.tag.className = 'mp-tag';
    $('o-tags').appendChild(this.tag);
    this.setInfo(info);
  }

  setInfo(info) {
    this.name = info.name;
    this.color = info.color;
    this.slot = info.slot;
    this.best = info.best ?? null;
    if (this.vehicle !== info.vehicle) {
      this.vehicle = info.vehicle;
      Object.assign(this, SHAPES[this.vehicle] || SHAPES.quad);
      this.model.setVehicle(this.vehicle);
    }
    this.model.setColor(this.color);
    this.tag.style.setProperty('--c', hex(this.color));
    this.tag.innerHTML = `<b>${escape(this.name)}</b><span></span>`;
    this.tagDist = this.tag.querySelector('span');
  }

  predict(now, outPos, outQuat) {
    const age = Math.min(Math.max((now - this.recvAt) / 1000, 0), MAX_EXTRAP);
    outPos.copy(this.sPos).addScaledVector(this.vel, age);
    if (outPos.y < 0) outPos.y = 0;
    const w = this.omega.length();
    outQuat.copy(this.sQuat);
    if (w > 1e-6) outQuat.premultiply(_dq.setFromAxisAngle(_v.copy(this.omega).divideScalar(w), w * age));
  }

  receive(d, now) {
    if (this.have) this.predict(now, _old, _oldQ);
    this.sPos.set(d[0], d[1], d[2]);
    this.sQuat.set(d[3], d[4], d[5], d[6]).normalize();
    this.vel.set(d[7], d[8], d[9]);
    this.omega.set(d[10], d[11], d[12]);
    this.motor = d[13];
    this.armed = !!(d[14] & 1);
    const wasCrashed = this.crashed;
    this.crashed = !!(d[14] & 2);
    if (this.have && this.crashed && !wasCrashed) this.justCrashed = true;
    this.recvAt = now;
    if (!this.have) {
      this.have = true;
      this.predict(now, this.pos, this.quat);
      this.rpos.copy(this.pos);
      this.rquat.copy(this.quat);
      return;
    }
    // Blend away the jump between the old prediction and the new one
    this.predict(now, this.pos, this.quat);
    this.offset.add(_old.sub(this.pos));
    if (this.offset.length() > 3) this.offset.set(0, 0, 0);
  }

  update(dt, now) {
    if (!this.have) return;
    this.predict(now, this.pos, this.quat);
    this.offset.multiplyScalar(Math.exp(-dt * 10));
    this.rpos.copy(this.pos).add(this.offset);
    this.rquat.slerp(this.quat, 1 - Math.exp(-dt * 25));
    this.model.update(this.rpos, this.rquat, this.motor, dt, true);
  }

  dispose(scene) {
    scene.remove(this.model.group);
    this.model.dispose();
    this.tag.remove();
  }
}

// Client side of the shared map. Owns the socket, the other players' drones,
// their name tags and the player list on the OSD.
export class Multiplayer {
  constructor(scene) {
    this.scene = scene;
    this.ws = null;
    this.status = 'off'; // off | connecting | online | error | full
    this.peers = new Map();
    this.physicsPeers = [];
    this.id = null;
    this.slot = null;
    this.color = null;
    this.name = '';
    this.vehicle = 'quad';
    this.best = null;
    this.lastSend = 0;
    this.want = false;
    this.retry = null;
    this.listEl = $('o-players');
    this.listDirty = true;
    // Callbacks set by the game
    this.onWelcome = null;
    this.onHit = null;
    this.onEvent = null;
    this.onPeerCrash = null;
  }

  get active() {
    return this.status === 'online';
  }

  connect(name, vehicle) {
    this.name = name;
    this.vehicle = vehicle;
    this.want = true;
    this.open();
  }

  open() {
    clearTimeout(this.retry);
    if (this.ws) return;
    this.setStatus('connecting');
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    let ws;
    try {
      ws = new WebSocket(`${proto}://${location.host}/mp`);
    } catch {
      this.setStatus('error');
      return;
    }
    this.ws = ws;
    ws.onopen = () => ws.send(JSON.stringify({ t: 'hello', name: this.name, vehicle: this.vehicle }));
    ws.onmessage = (e) => {
      let m;
      try {
        m = JSON.parse(e.data);
      } catch {
        return;
      }
      this.handle(m);
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.clearPeers();
      if (this.status !== 'full') this.setStatus(this.want ? 'error' : 'off');
      // Server restarted or the network blinked: try again
      if (this.want && this.status !== 'full') this.retry = setTimeout(() => this.open(), 2000);
    };
  }

  disconnect() {
    this.want = false;
    clearTimeout(this.retry);
    const ws = this.ws;
    this.ws = null;
    if (ws) ws.close();
    this.clearPeers();
    this.id = this.slot = null;
    this.setStatus('off');
  }

  setStatus(s) {
    this.status = s;
    this.listDirty = true;
  }

  clearPeers() {
    for (const p of this.peers.values()) p.dispose(this.scene);
    this.peers.clear();
    this.physicsPeers = [];
    this.listDirty = true;
  }

  rebuildPhysics() {
    this.physicsPeers = [...this.peers.values()].filter((p) => p.have);
  }

  send(msg) {
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(msg));
  }

  handle(m) {
    const now = performance.now();
    switch (m.t) {
      case 'welcome':
        this.id = m.id;
        this.slot = m.slot;
        this.color = m.color;
        this.name = m.name;
        this.setStatus('online');
        for (const info of m.players) this.peers.set(info.id, new Peer(info, this.scene));
        if (this.best) this.send({ t: 'info', best: this.best });
        this.onWelcome?.(m);
        break;
      case 'full':
        this.setStatus('full');
        this.want = false;
        break;
      case 'join':
        this.peers.set(m.id, new Peer(m, this.scene));
        this.listDirty = true;
        this.onEvent?.({ kind: 'join', name: m.name });
        break;
      case 'leave': {
        const p = this.peers.get(m.id);
        if (!p) break;
        p.dispose(this.scene);
        this.peers.delete(m.id);
        this.rebuildPhysics();
        this.listDirty = true;
        this.onEvent?.({ kind: 'leave', name: p.name });
        break;
      }
      case 'info':
        this.peers.get(m.id)?.setInfo(m);
        this.listDirty = true;
        break;
      case 's': {
        const p = this.peers.get(m.id);
        if (!p || !Array.isArray(m.d)) break;
        const fresh = !p.have;
        p.receive(m.d, now);
        if (fresh) {
          this.rebuildPhysics();
          this.listDirty = true;
        }
        break;
      }
      case 'hit':
        if (Array.isArray(m.j) && Array.isArray(m.r)) this.onHit?.(m);
        break;
      case 'ev':
        if (m.kind === 'crash') {
          this.onEvent?.({
            kind: 'crash',
            name: this.peers.get(m.id)?.name ?? '?',
            by: m.by == null ? null : m.by === this.id ? 'SEN' : this.peers.get(m.by)?.name ?? '?',
          });
        }
        break;
    }
  }

  nameOf(id) {
    return this.peers.get(id)?.name ?? '?';
  }

  // Our drone's state, ~30 times a second
  sendState(drone, now) {
    if (!this.active || now - this.lastSend < 1000 / SEND_HZ) return;
    this.lastSend = now;
    const q = drone.quat;
    _v.copy(drone.omega).applyQuaternion(q);
    const flags = (drone.armed ? 1 : 0) | (drone.crashed ? 2 : 0);
    this.send({
      t: 's',
      d: [
        r3(drone.pos.x), r3(drone.pos.y), r3(drone.pos.z),
        r3(q.x), r3(q.y), r3(q.z), r3(q.w),
        r3(drone.vel.x), r3(drone.vel.y), r3(drone.vel.z),
        r3(_v.x), r3(_v.y), r3(_v.z),
        r3(drone.motor), flags,
      ],
    });
  }

  sendHit(ev) {
    this.send({ t: 'hit', to: ev.id, j: ev.impulse.map(r3), r: ev.r.map(r3), hull: ev.hull, spd: r3(ev.speed) });
  }

  sendCrash(by) {
    this.send({ t: 'ev', kind: 'crash', by: by ?? null });
  }

  setBest(t) {
    if (t == null || (this.best != null && t >= this.best)) return;
    this.best = t;
    this.send({ t: 'info', best: t });
    this.listDirty = true;
  }

  update(dt, now) {
    for (const p of this.peers.values()) {
      p.update(dt, now);
      if (p.justCrashed) {
        p.justCrashed = false;
        this.onPeerCrash?.(p);
      }
    }
  }

  // Name tags over the other drones. project(worldPos) -> { x, y, onScreen, dist }
  updateTags(show, project) {
    for (const p of this.peers.values()) {
      if (!show || !p.have) {
        p.tag.style.display = 'none';
        continue;
      }
      _v.copy(p.rpos);
      _v.y += 0.45;
      const s = project(_v);
      if (!s.onScreen || s.dist > 600) {
        p.tag.style.display = 'none';
        continue;
      }
      p.tag.style.display = 'block';
      p.tag.style.transform = `translate(${s.x}px, ${s.y}px) translate(-50%, -100%)`;
      p.tag.style.opacity = s.dist > 250 ? 0.6 : 1;
      p.tag.classList.toggle('down', p.crashed);
      const txt = p.crashed ? 'DÜŞTÜ' : `${Math.round(s.dist)}m`;
      if (p.tagDist.textContent !== txt) p.tagDist.textContent = txt;
    }
  }

  // Player list on the OSD
  updateList(show) {
    this.listEl.classList.toggle('hidden', !show);
    if (!show || !this.listDirty) return;
    this.listDirty = false;
    const statusText = {
      connecting: 'SUNUCUYA BAGLANIYOR…',
      error: 'SUNUCU YOK — TEKRAR DENENIYOR',
      full: 'SUNUCU DOLU',
      off: 'CEVRIMDISI',
    };
    if (this.status !== 'online') {
      this.listEl.innerHTML = `<div class="bad">${statusText[this.status]}</div>`;
      return;
    }
    const rows = [{ name: this.name + ' (SEN)', color: this.color, best: this.best, me: true }];
    for (const p of this.peers.values()) rows.push({ name: p.name, color: p.color, best: p.best });
    this.listEl.innerHTML =
      `<div class="mp-head">PILOTLAR ${rows.length}</div>` +
      rows
        .map(
          (r) =>
            `<div class="mp-row${r.me ? ' me' : ''}"><i style="background:${hex(r.color ?? 0xffffff)}"></i>` +
            `<span>${escape(r.name)}</span><em>${r.best ? fmtTime(r.best) : ''}</em></div>`,
        )
        .join('');
  }
}
