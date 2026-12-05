import * as THREE from 'three';
import './style.css';
import { settings } from './settings.js';
import { Controls } from './input/controls.js';
import { Drone } from './physics/drone.js';
import { CollisionWorld } from './physics/collision.js';
import { Builder, disposeGroup } from './world/common.js';
import { createEnvironment } from './world/env.js';
import { createGrass } from './world/nature.js';
import { buildCityRace, buildCityTargets } from './world/city.js';
import { buildRaceTrack } from './world/raceTrack.js';
import { buildFreestyle } from './world/freestyle.js';
import { CameraRig } from './camera.js';
import { DroneModel } from './droneModel.js';
import { Hud, fmtTime } from './ui/hud.js';
import { Menu } from './ui/menu.js';
import { MotorAudio } from './audio/motor.js';
import { FisheyeLens } from './lens.js';
import { Wind } from './physics/wind.js';
import { Windsock } from './world/windsock.js';
import { buildShelter } from './physics/wind.js';
import { VideoLink, videoEffects } from './video/link.js';
import { bestKey } from './world/gates.js';
import { buildArena } from './world/arena.js';
import { Multiplayer } from './net/multiplayer.js';
import { Explosions } from './fx/explosions.js';
import { Minimap } from './ui/minimap.js';
import { MODES, modeList, transitionPair } from './autopilot/autopilot.js';
import { MavlinkVehicle } from './mavlink/vehicle.js';
import { isNavCmd } from './autopilot/mission.js';
import { MavlinkSocket } from './mavlink/link.js';

const STEP = 1 / 240;
const MAPS = { race: buildRaceTrack, freestyle: buildFreestyle, city: buildCityRace, hunt: buildCityTargets, arena: buildArena };
// Graphics quality presets
const QUALITY = {
  low: { pixelRatio: 1, shadow: 1024, grass: false, cube: 768 },
  medium: { pixelRatio: 1.25, shadow: 2048, grass: true, cube: 1024 },
  high: { pixelRatio: 1.5, shadow: 4096, grass: true, cube: 1536 },
};
const RAD = 180 / Math.PI;

// ---------- Setup ----------
const canvas = document.getElementById('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
// Shadows are updated once per frame (the fisheye lens renders the scene 6 times)
renderer.shadowMap.autoUpdate = false;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.62;

const lens = new FisheyeLens(renderer);
const scene = new THREE.Scene();
const env = createEnvironment(scene, renderer);
const grass = createGrass(scene);
const collision = new CollisionWorld();
const drone = new Drone();
const wind = new Wind();
const windsock = new Windsock();
scene.add(windsock.group);
const model = new DroneModel();
scene.add(model.group);
const rig = new CameraRig();
const controls = new Controls(canvas, settings);
const hud = new Hud();
const audio = new MotorAudio();
const lockHint = document.getElementById('lock-hint');
const mp = new Multiplayer(scene);
const feedEl = document.getElementById('o-feed');
const fx = new Explosions(scene);
const minimap = new Minimap(document.getElementById('o-map'));
const EXPLOSION_SCALE = { quad: 1, vtol: 1.8, minivtol: 1.1, xvtol: 1.15 };
const flightIn = { roll: 0, pitch: 0, yaw: 0, throttle: 0, climb: 0, cut: false };
let lastStyle = null; // throttle style of the last frame (autopilot mode)

// Ground station (Mission Planner / QGroundControl) over MAVLink
const mav = new MavlinkVehicle({
  drone,
  settings,
  canCommand: () => state === 'flying',
  arm: () => {
    const why = armBlock(true);
    if (!why) arm();
    return why;
  },
  disarm: (force) => {
    if (!drone.armed) return null;
    if (!force && !drone.onGround) return 'HAVADA: DISARM ICIN FORCE GEREKIR';
    drone.armed = false;
    hud.flash('DISARMED (GCS)', 1);
    return null;
  },
  setMode: (id) => {
    setMode(id, true);
    return null;
  },
  flash: (text, cls) => hud.flash(text, 2, cls),
});
new MavlinkSocket(mav).connect();

let world = null;
let state = 'menu'; // 'menu' | 'flying' | 'paused'
let simTime = 0;
let acc = 0;
let pausedAt = 0;
let orbitAngle = 0;
let devFreeze = false;

const menu = new Menu({
  start: startGame,
  resume,
  reset: () => {
    resetDrone();
    resume();
  },
  mainMenu: toMainMenu,
  preview: (id) => {
    loadMap(id);
    resetDrone();
  },
});

// ---------- Settings ----------
function applySettings() {
  const s = settings.values;
  rig.setFov(s.fov);
  lens.setLens(s.fov, s.lens);
  if (drone.type !== s.vehicle) applyVehicle();
  if (drone.type === 'quad') drone.twr = s.twr;
  audio.setVolume(s.volume);
  env.sun.castShadow = s.shadows;
  const q = QUALITY[s.quality] || QUALITY.high;
  if (renderer.getPixelRatio() !== Math.min(window.devicePixelRatio, q.pixelRatio)) {
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, q.pixelRatio));
    resize();
  }
  env.setShadowSize(q.shadow);
  lens.setMaxSize(q.cube);
  wind.configure(s.windSpeed, s.windDir, s.turbulence);
  if (world && shelterDir !== s.windDir) rebuildShelter();
}

// Lee of buildings / trees for the current wind direction
let shelterDir = null;
function rebuildShelter() {
  shelterDir = settings.values.windDir;
  wind.setShelter(buildShelter(collision.colliders, shelterDir));
}
settings.onChange(applySettings);

function applyVehicle() {
  const type = settings.values.vehicle;
  drone.setVehicle(type);
  if (drone.type === 'quad') drone.twr = settings.values.twr;
  model.setVehicle(drone.type);
  world?.course?.setBestKey(bestKey(world.id, drone.type));
  world?.targets?.setBestKey(bestKey(world.id + '-targets', drone.type));
  if (world && state === 'menu') resetDrone();
}

function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  rig.resize(w / h);
  lens.setSize(w, h);
}
window.addEventListener('resize', resize);
resize();
applySettings();

// ---------- Maps & game state ----------
function loadMap(id) {
  if (id !== 'arena') mp.disconnect();
  if (world?.id === id) return;
  if (world) {
    scene.remove(world.group);
    disposeGroup(world.group);
  }
  collision.clear();
  const group = new THREE.Group();
  scene.add(group);
  const builder = new Builder(group, collision);
  const info = MAPS[id](builder);
  builder.finish();
  grass.setMask(builder.noGrass);
  world = { id, group, ...info };
  world.course?.setBestKey(bestKey(id, drone.type));
  world.targets?.setBestKey(bestKey(id + '-targets', drone.type));
  minimap.setWorld(collision.colliders);
  fx.clear();
  // Windsock beside the take-off spot
  const ws = world.windsock || { x: world.spawn.pos.x + 6, z: world.spawn.pos.z + 4 };
  windsock.place(ws.x, ws.z, collision);
  // The pilot (goggles' video receiver) stands just behind the start
  pilotPos.set(world.spawn.pos.x, 1.6, world.spawn.pos.z + 5);
  rebuildShelter();
}

// In the arena every pilot has their own pad (slot from the server)
function currentSpawn() {
  if (world.spawns && mp.slot != null) return world.spawns[mp.slot % world.spawns.length];
  return world.spawn;
}

function resetDrone() {
  const sp = currentSpawn();
  drone.reset(sp.pos, sp.yaw);
  controls.resetSticks();
  lastStyle = null;
  world.course?.reset();
  world.targets?.reset();
  acc = 0;
  rig.snap = true;
}

function requestLock() {
  // Drop focus from menu buttons so Space doesn't click them again
  document.activeElement?.blur?.();
  try {
    const p = canvas.requestPointerLock();
    if (p && p.catch) p.catch(() => {});
  } catch {
    // pointer lock unavailable: keyboard still works
  }
}

function startGame(id) {
  loadMap(id);
  applyVehicle();
  if (world.multiplayer) mp.connect(menu.pilotName, drone.type);
  resetDrone();
  audio.init();
  audio.mute(false);
  menu.showMain(false);
  menu.showPause(false);
  hud.show(true);
  state = 'flying';
  controls.enabled = true;
  requestLock();
  hud.flash(drone.v.wing ? 'VTOL: QHOVER ILE KALK · T = UCAK / HOVER GECISI' : 'SPACE ILE ARM ET', 3);
}

function pause() {
  if (state !== 'flying') return;
  state = 'paused';
  pausedAt = performance.now();
  controls.enabled = false;
  controls.keys.clear();
  controls.freeLook = false;
  audio.mute(true);
  menu.showPause(true);
  if (document.pointerLockElement) document.exitPointerLock();
}

function resume() {
  if (state !== 'paused') return;
  menu.closeSettings();
  menu.showPause(false);
  state = 'flying';
  controls.enabled = true;
  audio.mute(false);
  requestLock();
}

function toMainMenu() {
  state = 'menu';
  controls.enabled = false;
  menu.closeSettings();
  menu.showPause(false);
  hud.show(false);
  audio.mute(true);
  menu.showMain(true);
  mp.disconnect();
  resetDrone();
}

// ---------- Multiplayer events ----------
function feed(text, cls = '') {
  const el = document.createElement('div');
  el.textContent = text;
  if (cls) el.className = cls;
  feedEl.appendChild(el);
  while (feedEl.children.length > 5) feedEl.firstChild.remove();
  setTimeout(() => (el.style.opacity = 0), 5000);
  setTimeout(() => el.remove(), 5700);
}

mp.onWelcome = (m) => {
  // Move to our own pad unless we already took off
  if (!drone.armed || drone.crashed) resetDrone();
  feed(`SUNUCUYA BAGLANDIN — PED ${m.slot + 1}`, 'good');
};
mp.onHit = (m) => {
  if (state === 'menu') return;
  drone.applyPeerHit(m.from, m.j, m.r, m.hull, m.spd);
};
mp.onPeerCrash = (p) => {
  if (state === 'menu') return;
  fx.explode(p.rpos, p.vel, EXPLOSION_SCALE[p.vehicle] ?? 1, p.color);
  const d = p.rpos.distanceTo(rig.active.position);
  audio.explosion(1 / (1 + d / 25));
};
mp.onEvent = (e) => {
  if (e.kind === 'join') feed(`${e.name} KATILDI`, 'good');
  else if (e.kind === 'leave') feed(`${e.name} AYRILDI`);
  else if (e.kind === 'crash') feed(e.by ? `${e.by} → ${e.name} DUSTU` : `${e.name} DUSTU`, 'bad');
};

document.addEventListener('pointerlockchange', () => {
  controls.locked = document.pointerLockElement === canvas;
  if (!controls.locked && state === 'flying') {
    // Clicking over to the ground station keeps the simulation running
    if (mav.gcsActive()) {
      controls.keys.clear();
      hud.flash('GCS BAGLI — SIMULASYON SURUYOR', 2);
    } else pause();
  }
});
canvas.addEventListener('click', () => {
  if (state === 'flying' && !controls.locked) requestLock();
});

function handleAction(a) {
  if (a === 'pause') {
    if (state === 'flying') pause();
    else if (state === 'paused' && menu.settingsOpen) menu.closeSettings();
    else if (state === 'menu' && menu.settingsOpen) menu.closeSettings();
    return;
  }
  if (state !== 'flying') return;
  switch (a) {
    case 'arm': {
      if (drone.armed && !drone.crashed) {
        drone.armed = false;
        hud.flash('DISARMED', 1);
        break;
      }
      const why = armBlock(false);
      if (why) hud.flash(why, 1.8, 'bad');
      else arm();
      break;
    }
    case 'mode': {
      const list = modeList(drone.v);
      setMode(list[(list.indexOf(drone.mode) + 1) % list.length]);
      break;
    }
    case 'transition': {
      const pair = transitionPair(drone.mode);
      if (pair) setMode(pair);
      else hud.flash(drone.v.wing ? 'GECIS: Q MODU / FBW MODU SEC' : 'GECIS SADECE VTOL', 1.5, 'bad');
      break;
    }
    case 'throttleMode': {
      const hover = settings.values.throttleMode !== 'hover';
      settings.set('throttleMode', hover ? 'hover' : 'gimbal');
      menu.buildSettings();
      if (!hover) controls.state.throttle = drone.armed ? controls.state.throttle : 0;
      hud.flash(hover ? 'GAZ: OTO HOVER' : 'GAZ: KLASIK', 1.5);
      break;
    }
    case 'camera':
      rig.toggle();
      break;
    case 'map':
      hud.flash(minimap.cycle(), 1);
      break;
    case 'reset':
      resetDrone();
      hud.flash('SIFIRLANDI', 1);
      break;
    default:
      if (a.startsWith('mode:')) {
        const id = modeList(drone.v)[+a.slice(5) - 1];
        if (id) setMode(id);
      }
  }
}

// Why the drone can't be armed now (null = it can). Same checks for the
// keyboard and the ground station.
function armBlock(fromGcs) {
  const m = MODES[drone.mode];
  if (drone.crashed) return 'ONCE R ILE SIFIRLA';
  if (drone.armed) return fromGcs ? null : 'ZATEN ARMED';
  if (m?.thr === 'auto' && !m.armable) return 'BU MODDA ARM EDILEMEZ';
  if (drone.mode === 'auto' && drone.ap.mission.count < 2) return 'GOREV YOK';
  if (stickThrottle() && controls.state.throttle > 0.05) return 'THROTTLE YUKSEK — X ILE KES';
  if (!stickThrottle() && controls.keys.has('KeyW')) return 'W BASILI — BIRAK';
  return null;
}

function arm() {
  drone.armed = true;
  hud.flash('ARMED', 1, 'good');
  audio.beep(660, 0.1);
}

// Throttle keys move a throttle stick (manual modes) rather than asking the
// autopilot for a climb rate
function stickThrottle() {
  const st = drone.ap.throttleStyle();
  return st === 'stick' || st === 'gimbal';
}

function setMode(id, fromGcs = false) {
  if (!id || id === drone.mode) return;
  drone.mode = id;
  const n = modeList(drone.v).indexOf(id) + 1;
  hud.flash(`${n ? n + ' · ' : ''}${MODES[id].name}${fromGcs ? ' (GCS)' : ''}`, 1.2);
}

function handleCourseEvent(ev) {
  if (!ev) return;
  if (ev.type === 'start') {
    hud.flash('TUR BASLADI', 1.2, 'good');
    audio.beep(880, 0.15);
  } else if (ev.type === 'lap') {
    if (world.multiplayer) mp.setBest(world.course.best);
    hud.flash(`TUR ${fmtTime(ev.time)}${ev.best ? '  EN IYI!' : ''}`, 2.5, ev.best ? 'good' : '');
    audio.beep(ev.best ? 1320 : 1040, 0.25);
  } else {
    audio.beep(990, 0.07, 0.15);
  }
}

function handleTargetEvent(ev) {
  if (!ev) return;
  if (ev.type === 'targetsDone') {
    hud.flash(`TUM HEDEFLER ${fmtTime(ev.time)}${ev.best ? '  EN IYI!' : ''}`, 3.5, ev.best ? 'good' : '');
    audio.beep(ev.best ? 1320 : 1040, 0.3);
  } else {
    if (ev.hit === 1) hud.flash('SURE BASLADI', 1, 'good');
    else hud.flash(`HEDEF ${ev.hit}/${ev.total}`, 0.8, 'good');
    audio.smash();
  }
}

// ---------- Helpers for the HUD ----------
const rPos = new THREE.Vector3();
const rQuat = new THREE.Quaternion();
const _att = new THREE.Quaternion();
const _f = new THREE.Vector3();
const _r = new THREE.Vector3();
const _u = new THREE.Vector3();
const _p = new THREE.Vector3();
const _n = new THREE.Vector3();
const _aim = new THREE.Vector3();

function gateMarker(center, cam, useLens) {
  let x, y, behind = false;
  if (useLens) {
    [x, y] = lens.project(center, cam);
  } else {
    _p.copy(center).applyMatrix4(cam.matrixWorldInverse);
    behind = _p.z > 0;
    _n.copy(center).project(cam);
    x = behind ? -_n.x : _n.x;
    y = behind ? -_n.y : _n.y;
  }
  const onScreen = !behind && Math.abs(x) < 0.95 && Math.abs(y) < 0.95;
  if (!onScreen) {
    const m = Math.max(Math.abs(x), Math.abs(y)) || 1;
    x = (x / m) * 0.9;
    y = (y / m) * 0.9;
  }
  return {
    x: ((x + 1) / 2) * window.innerWidth,
    y: ((1 - y) / 2) * window.innerHeight,
    onScreen,
    dist: center.distanceTo(cam.position),
  };
}

const hudData = { course: null, marker: null };

// ---------- Minimap ----------
const mapData = { me: { x: 0, y: 0, z: 0, fx: 0, fz: -1 }, peers: [], gates: null, next: -1, targets: null, myColor: null };
const mapTargets = [];
// Mission waypoints for the minimap (rebuilt when a new mission arrives)
let routeOf = null;
let route = [];
function missionRoute() {
  const items = drone.ap.mission.items;
  if (items !== routeOf) {
    routeOf = items;
    route = items.flatMap((it, seq) => (seq > 0 && it.hasPos && isNavCmd(it.cmd) ? [{ x: it.x, z: it.z, seq }] : []));
  }
  return route;
}

function drawMinimap(targets) {
  const ap = drone.ap;
  mapData.route = missionRoute();
  mapData.routeNext = ap.mode === 'auto' && ap.active ? ap.mission.idx : -1;
  mapData.goal = ap.mode === 'guided' && ap.active ? ap.guided : null;
  drone.attitudeQuat(_att, rQuat);
  _f.set(0, 0, -1).applyQuaternion(_att);
  const me = mapData.me;
  me.x = rPos.x;
  me.y = rPos.y;
  me.z = rPos.z;
  me.fx = _f.x;
  me.fz = _f.z;
  mapData.myColor = mp.active ? mp.color : null;
  mapData.peers.length = 0;
  if (mp.active) {
    for (const p of mp.peers.values()) {
      if (!p.have) continue;
      mapData.peers.push({ x: p.rpos.x, y: p.rpos.y, z: p.rpos.z, vx: p.vel.x, vz: p.vel.z, color: p.color, name: p.name, crashed: p.crashed });
    }
  }
  const c = world.course;
  mapData.gates = c ? c.gates.map((g) => g.center) : null;
  mapData.next = c ? c.next : -1;
  mapTargets.length = 0;
  if (targets) for (let i = 0; i < targets.pos.length; i++) if (targets.alive[i]) mapTargets.push(targets.pos[i]);
  mapData.targets = targets ? mapTargets : null;
  minimap.draw(mapData);
}

// ---------- FPV video: latency and link quality ----------
const videoLink = new VideoLink();
const pilotPos = new THREE.Vector3();
const poseBuf = Array.from({ length: 128 }, () => ({ t: -1, p: new THREE.Vector3(), q: new THREE.Quaternion() }));
const shown = { p: new THREE.Vector3(), q: new THREE.Quaternion() };
let poseHead = 0;
let freezeUntil = 0;

// Shows the camera pose from `latencyMs` ago (glass-to-glass delay); a weak
// digital link freezes the picture for a moment.
function delayVideo(cam, now, latencyMs, freeze) {
  const e = poseBuf[poseHead];
  e.t = now;
  e.p.copy(cam.position);
  e.q.copy(cam.quaternion);
  poseHead = (poseHead + 1) % poseBuf.length;
  const target = now - latencyMs;
  let older = null, newer = null;
  for (const s of poseBuf) {
    if (s.t < 0) continue;
    if (s.t <= target && (!older || s.t > older.t)) older = s;
    if (s.t >= target && (!newer || s.t < newer.t)) newer = s;
  }
  older = older || newer;
  newer = newer || older;
  const span = newer.t - older.t;
  const k = span > 0 ? (target - older.t) / span : 0;
  if (freeze) {
    cam.position.copy(shown.p);
    cam.quaternion.copy(shown.q);
  } else {
    cam.position.lerpVectors(older.p, newer.p, k);
    cam.quaternion.slerpQuaternions(older.q, newer.q, k);
    shown.p.copy(cam.position);
    shown.q.copy(cam.quaternion);
  }
  cam.updateMatrixWorld();
}

// ---------- Main loop ----------
let last = performance.now();
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min((now - last) / 1000, 0.1);
  last = now;

  for (const a of controls.consumeActions()) {
    if (a === 'pause' && state === 'paused' && now - pausedAt < 400) continue;
    handleAction(a);
  }

  if (state === 'flying' && !devFreeze) {
    // Auto-hover throttle helper (manual modes, G): brake any vertical speed
    // to zero, compensate for tilt
    _u.set(0, 1, 0).applyQuaternion(drone.quat);
    const tiltMult = _u.y > 0.25 ? 1 / Math.max(_u.y, 0.5) : 1;
    const brake = Math.max(-0.9, Math.min(2, (-2.5 * drone.vel.y) / 9.81));
    // Coming back to a manual-throttle mode: start the stick where the
    // autopilot left the throttle, so nothing jumps
    const style = drone.ap.throttleStyle();
    const flying = drone.armed && !drone.crashed;
    if (style !== lastStyle && (style === 'stick' || style === 'gimbal') && lastStyle !== null) {
      controls.state.throttle = flying ? drone.ap.collective : 0;
      controls.hoverEngaged = flying && !drone.onGround;
    }
    lastStyle = style;
    controls.update(dt, drone.ap.isAcro() ? 'acro' : 'angle', {
      hover: drone.hoverThrottle((1 + brake) * tiltMult),
      armed: flying,
      onGround: drone.onGround,
      throttleStyle: style,
    });
    // What the flight controller gets
    flightIn.roll = controls.state.roll;
    flightIn.pitch = controls.state.pitch;
    flightIn.yaw = controls.state.yaw;
    flightIn.throttle = controls.state.throttle;
    flightIn.climb = controls.state.climb;
    flightIn.cut = controls.keys.has('KeyX');
    drone.peers = mp.active ? mp.physicsPeers : null;
    acc += dt;
    let steps = 0;
    while (acc >= STEP && steps < 48) {
      wind.step(STEP);
      drone.step(STEP, flightIn, settings.values, collision, wind);
      if (world.course && !drone.crashed) handleCourseEvent(world.course.check(drone.prevPos, drone.pos, simTime));
      if (world.targets && !drone.crashed) handleTargetEvent(world.targets.check(drone.prevPos, drone.pos, simTime));
      simTime += STEP;
      acc -= STEP;
      steps++;
    }
    if (steps >= 48) acc = 0;
    for (const ev of drone.events) {
      mav.onEvent(ev);
      if (ev.type === 'crash') {
        hud.flash(ev.by != null ? `${mp.nameOf(ev.by).toUpperCase()} SENI DUSURDU!` : 'CRASH!', 2.5, 'bad');
        audio.crash();
        audio.explosion(1);
        fx.explode(drone.pos, drone.vel, EXPLOSION_SCALE[drone.type] ?? 1, mp.active ? mp.color : 0x333333);
        if (mp.active) {
          mp.sendCrash(ev.by);
          feed(ev.by != null ? `${mp.nameOf(ev.by)} → SEN DUSTUN` : 'DUSTUN', 'bad');
        }
      } else if (ev.type === 'peerHit') {
        mp.sendHit(ev);
      } else if (ev.type === 'bump' && ev.by != null && ev.speed > 2) {
        audio.beep(220, 0.08, 0.3);
      } else if (ev.type === 'ap') {
        hud.flash(ev.text, 1.6, ev.cls);
      } else if (ev.type === 'damage') {
        hud.flash(`PERVANE ${ev.motor + 1} HASARLI`, 1.5, 'bad');
        audio.beep(180, 0.15, 0.3);
      }
    }
    drone.events.length = 0;
  }

  mp.update(dt, now);
  if (state !== 'menu') mp.sendState(drone, now);
  mav.update(now);

  const alpha = state === 'flying' ? acc / STEP : 1;
  rPos.lerpVectors(drone.prevPos, drone.pos, alpha);
  rQuat.slerpQuaternions(drone.prevQuat, drone.quat, alpha);

  let cam;
  if (state === 'menu') {
    orbitAngle += dt * 0.06;
    const o = world.orbit;
    cam = rig.chase;
    cam.position.set(o.center.x + Math.cos(orbitAngle) * o.radius, o.height, o.center.z + Math.sin(orbitAngle) * o.radius);
    cam.lookAt(o.center);
    model.update(rPos, rQuat, 0, dt, true);
    env.update(cam.position, o.center, dt);
  } else {
    rig.look.yaw = controls.look.yaw;
    rig.look.pitch = controls.look.pitch;
    rig.update(dt, rPos, rQuat, drone, settings.values);
    cam = rig.active;
    cam.updateMatrixWorld();
    const vs = settings.values;
    const signal = videoLink.update(dt, drone.pos, pilotPos, collision, vs.videoMode, world.linkLoss ?? 1);
    if (rig.mode === 'fpv') {
      if (vs.videoMode === 'digital' && signal < 0.2 && now > freezeUntil && Math.random() < dt * 3) freezeUntil = now + 150 + Math.random() * 300;
      delayVideo(cam, now, vs.latency, now < freezeUntil);
      lens.setVideo(videoEffects(vs.videoMode, signal), now / 1000);
    }
    model.update(rPos, rQuat, drone.motor, dt, rig.mode === 'chase');
    env.update(cam.position, rPos, dt);

    // OSD horizon: the flight controller's attitude estimate, camera frame
    drone.cameraQuat(_att, drone.qEst);
    _f.set(0, 0, -1).applyQuaternion(_att);
    _r.set(1, 0, 0).applyQuaternion(_att);
    _u.set(0, 1, 0).applyQuaternion(_att);
    const c = world.course;
    hudData.mode = drone.ap.label();
    hudData.hoverMode = settings.values.throttleMode === 'hover' && drone.ap.throttleStyle() === 'stick';
    hudData.gcs = mav.gcsActive(now);
    hudData.armed = drone.armed;
    hudData.crashed = drone.crashed;
    hudData.voltage = drone.voltage();
    hudData.cells = drone.cells;
    hudData.flightTime = drone.flightTime;
    // Collective the flight controller actually commands (autopilot modes fly it)
    hudData.throttle = drone.armed && !drone.crashed ? drone.ap.collective : stickThrottle() ? flightIn.throttle : 0;
    hudData.speed = drone.vel.length();
    hudData.speedTarget = drone.armed && state === 'flying' ? drone.ap.speedTarget() : null;
    hudData.alt = Math.max(0, drone.pos.y - drone.radius);
    hudData.roll = Math.atan2(-_r.y, _u.y) * RAD;
    hudData.pitch = Math.asin(Math.max(-1, Math.min(1, _f.y))) * RAD;
    hudData.mapName = world.name;
    hudData.wind = Math.hypot(drone.windVel.x, drone.windVel.z);
    hudData.health = drone.motors.map((m) => m.health);
    hudData.lq = Math.round(signal * 100);
    hudData.current = drone.current;
    hudData.mah = drone.mahUsed;
    hudData.sticks = flightIn;
    hudData.showSticks = settings.values.showSticks;
    hudData.course = c
      ? { next: c.next, count: c.gates.length, current: c.currentLap(simTime), laps: c.laps, best: c.best }
      : null;
    const t = world.targets;
    hudData.targets = t ? { hit: t.hit, total: t.total, time: t.elapsed(simTime), best: t.best } : null;
    const aim = c ? c.gates[c.next].center : t ? t.nearest(cam.position, simTime, _aim) : null;
    hudData.marker = aim ? gateMarker(aim, cam, rig.mode === 'fpv') : null;
    hud.update(dt, hudData);
    mp.updateTags(!!world.multiplayer, (p) => gateMarker(p, cam, rig.mode === 'fpv'));
    mp.updateList(!!world.multiplayer);
    drawMinimap(t);
    lockHint.classList.toggle('hidden', !(state === 'flying' && !controls.locked));
  }

  if (state !== 'paused') fx.update(dt);
  windsock.update(dt, wind);
  world.targets?.update(dt, simTime);
  grass.update(dt, cam.position, (QUALITY[settings.values.quality] || QUALITY.high).grass);
  audio.update(drone.motor, drone.airspeed, drone.omega.length(), state === 'flying');
  renderer.shadowMap.needsUpdate = true;
  if (state !== 'menu' && rig.mode === 'fpv') lens.render(scene, cam);
  else renderer.render(scene, cam);
}

// Start with the race map spinning behind the menu
loadMap('race');
resetDrone();
requestAnimationFrame(frame);

// Debug handle for the dev server only
if (import.meta.env.DEV) {
  window.__sim = {
    drone, controls, rig, env, renderer, scene, mp, fx, minimap, start: startGame,
    get world() { return world; },
    // Freeze the simulation at a pose (for screenshots)
    pose(x, y, z, yaw = 0) {
      drone.reset(new THREE.Vector3(x, y, z), yaw);
      devFreeze = true;
    },
  };
}
