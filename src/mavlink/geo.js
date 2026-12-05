// Where the simulator's world sits on the globe for the ground station.
// The origin (world x = 0, z = 0, y = 0) is placed at CMAC, the model flying
// field ArduPilot's own SITL starts at; change it to fly over another map.
// World axes: -Z = north, +X = east, +Y = up.

export const ORIGIN = { lat: -35.363261, lon: 149.16523, alt: 584 }; // alt: ground, m AMSL

const R = 6378137; // WGS-84 equator radius (m)
const RAD = Math.PI / 180;
const cosLat = Math.cos(ORIGIN.lat * RAD);

// World metres -> degrees (flat earth around the origin: plenty for a few km)
export function toGeo(x, z, out = {}) {
  out.lat = ORIGIN.lat + (-z / R) / RAD;
  out.lon = ORIGIN.lon + (x / (R * cosLat)) / RAD;
  return out;
}

export function toLocal(lat, lon, out = {}) {
  out.z = -(lat - ORIGIN.lat) * RAD * R;
  out.x = (lon - ORIGIN.lon) * RAD * R * cosLat;
  return out;
}

// World height <-> metres above mean sea level
export const toAmsl = (y) => ORIGIN.alt + y;
export const fromAmsl = (alt) => alt - ORIGIN.alt;
