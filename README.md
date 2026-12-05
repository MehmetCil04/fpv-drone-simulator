# fpv-drone-simulator

**A browser-based FPV drone and tail-sitter VTOL simulator with ArduPilot-style flight modes and a real MAVLink link to Mission Planner / QGroundControl.**

[English](#english) · [Türkçe](#türkçe)

| 5" FPV quad on the race track | 1.3 m tail-sitter VTOL in wing flight |
| --- | --- |
| ![5" FPV quad flying past a race gate](docs/images/quad.jpg) | ![Tail-sitter VTOL flying on its wing over the freestyle area](docs/images/vtol-wing-flight.jpg) |

---

## English

### What it is

A three.js flight simulator that runs in the browser. You can fly a 5" FPV racing quad or one of three tail-sitter VTOLs, which take off standing on their tail and pitch over to fly on their wing. The physics, the flight controller and the autopilot are written from scratch in plain JavaScript; there is no game engine.

### Features

- **Vehicles:** 5" FPV quad, a 1.3 m tail-sitter VTOL, a 0.5 m mini VTOL and a 0.6 m swept-wing VTOL.
- **Flight physics:** motor spool-up, prop thrust falling off with airspeed, blade flapping, battery sag (internal resistance), wing lift and drag with aspect ratio, control surfaces, static stability, wind and gusts, collisions and prop damage.
- **Flight controller:** rate PID with feedforward, gyro and D-term low-pass filters, sensor noise, motor vibration and gyro bias, plus an attitude estimate (GNSS-aided for the VTOLs).
- **Autopilot (ArduPilot-style):**
  - quad: ACRO, STABILIZE, ALT HOLD, LOITER, RTL, LAND, AUTO;
  - VTOL: QSTABILIZE, QHOVER, QLOITER, QLAND, FBWA, FBWB, CRUISE, RTL, AUTO.
  It includes tail-sitter forward and back transitions, a TECS energy controller for wing flight, and missions with DO_JUMP, DO_CHANGE_SPEED and LOITER_TURNS.
- **MAVLink:** a small Node bridge relays the game's MAVLink over UDP 14550 and TCP 5760, like ArduPilot SITL. Mission Planner and QGroundControl connect to it, show telemetry, upload missions and tune parameters live.
- **Real radio:** a DJI remote can be read over USB, either directly or through a phone page (`rc.html`, served over HTTPS so the phone can use WebUSB).
- **Maps:** race track, city course, target hunt in the city, freestyle area, and a multiplayer arena (WebSocket relay; other computers on the LAN can join).

### Run

Requires Node.js 20.19+ or 22.12+.

```bash
npm install
npm run dev      # opens the simulator at http://localhost:5173
npm test         # physics, MAVLink and DJI-remote tests (no browser needed)
```

To connect a ground station, start the game and point Mission Planner at UDP 14550, or at TCP 127.0.0.1:5760.

### Tests

80 tests run in Node. They cover hover, glide and top speed for each vehicle, VTOL transitions, every autopilot mode including RTL and AUTO missions, flight in gusty wind, the MAVLink protocol and parameters, and DJI-remote packet decoding.

### Project layout

```
src/physics     vehicle definitions, rigid-body and aerodynamic model, wind, collisions
src/autopilot   attitude, position and TECS controllers, modes, missions
src/mavlink     MAVLink protocol, vehicle state, parameters
src/input       keyboard, DJI remote (DUML)
src/world       maps and scenery
server          MAVLink bridge, multiplayer relay, phone HTTPS relay
tests           Node test scripts
```

### Status and roadmap

This project is still being developed. Planned work is tracked in [issues](https://github.com/MehmetCil04/fpv-drone-simulator/issues):

- [#1](https://github.com/MehmetCil04/fpv-drone-simulator/issues/1) CI: run npm test and vite build
- [#2](https://github.com/MehmetCil04/fpv-drone-simulator/issues/2) Visually check the new generic tail-sitter VTOL in the browser (done)
- [#3](https://github.com/MehmetCil04/fpv-drone-simulator/issues/3) Add a screenshot or GIF to the README (done)

The in-game menus are in Turkish.

---

## Türkçe

Tarayıcıda çalışan bir FPV dron ve tail-sitter VTOL simülatörü. ArduPilot tarzı uçuş modları var ve Mission Planner / QGroundControl'e gerçek MAVLink bağlantısı kuruyor.

- **Araçlar:** 5" FPV quad, 1,3 m kuyruk üstü VTOL, 0,5 m mini VTOL ve 0,6 m ok kanatlı VTOL.
- **Fizik:** motor gecikmesi, hızla düşen pervane itkisi, batarya gerilim düşümü, kanat kaldırma ve sürüklemesi, kontrol yüzeyleri, rüzgar ve türbülans, çarpışma ve pervane hasarı.
- **Otopilot:** quad için ACRO, STABILIZE, ALT HOLD, LOITER, RTL, LAND ve AUTO; VTOL için QHOVER, QLOITER, FBWA, FBWB, CRUISE, RTL ve AUTO. Kalkış ve iniş geçişleri ile kanatla uçuşta TECS enerji kontrolcüsü var.
- **MAVLink:** Node köprüsü oyunun MAVLink trafiğini UDP 14550 ve TCP 5760'tan dışarı verir. Mission Planner bağlanır, görev yükler ve parametreleri canlı ayarlar.
- **Gerçek kumanda:** DJI kumanda USB'den doğrudan ya da telefon sayfası (`rc.html`) üzerinden okunur.
- **Haritalar:** yarış parkuru, şehir parkuru, şehirde hedef avı, freestyle alanı ve çok oyunculu arena.

Çalıştırmak için `npm install`, ardından `npm run dev`. Testler: `npm test` (80 test, tarayıcı gerekmez).
