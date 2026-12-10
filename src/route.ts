/**
 * Route geometry from real airport data.
 *
 * A twin-engine flight needs ETOPS approval when any point on its route is
 * more than 60 minutes from an adequate airport at the one-engine-inoperative
 * cruise speed (14 CFR 121.161); beyond 120 minutes it needs the higher
 * approval. DeferGraph works this out from the great-circle route and the
 * adequate airports in data/airports.json (OurAirports, public domain), so a
 * flight's ETOPS requirement comes from the map instead of a hand-typed list.
 *
 * This is still-air geometry with one illustrative speed per type. It does not
 * replace an operator's approved area of operation, alternates or weather.
 */

export interface Airport {
  icao: string;
  iata: string | null;
  name: string;
  city: string;
  country: string;
  lat: number;
  lon: number;
  elevationFt: number | null;
  longestRunwayFt: number;
}

export interface EtopsRules {
  thresholdMinutes: number;
  beyondMinutes: number;
  maxMinutes: number;
  oneEngineInopSpeedKt: Record<string, number>;
  sampleStepNm: number;
}

export interface LatLon {
  lat: number;
  lon: number;
}

/** An airport that is the nearest adequate airport for some stretch of the route. */
export interface EnrouteAlternate {
  icao: string;
  name: string;
  /** Closest the route gets to this airport while it is the nearest one. */
  closestNm: number;
  closestMinutes: number;
  /** Distance along the route where that happens. */
  alongNm: number;
}

export interface RouteCheck {
  from: string;
  to: string;
  typeId: string;
  distanceNm: number;
  speedKt: number;
  /** The point on the route farthest from any adequate airport. */
  farthest: LatLon & { alongNm: number; nm: number; minutes: number; nearest: string[] };
  alternates: EnrouteAlternate[];
  /** Capabilities the geometry alone requires (ETOPS, ETOPS_BEYOND_120). */
  requires: string[];
  /** True when even the higher approval (maxMinutes) is not enough. */
  beyondMax: boolean;
}

export const EARTH_RADIUS_NM = 3440.065;
const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

type Vec = [number, number, number];

function toVec(p: LatLon): Vec {
  const la = rad(p.lat);
  const lo = rad(p.lon);
  return [Math.cos(la) * Math.cos(lo), Math.cos(la) * Math.sin(lo), Math.sin(la)];
}

function toLatLon(v: Vec): LatLon {
  const [x, y, z] = v;
  return { lat: deg(Math.atan2(z, Math.hypot(x, y))), lon: deg(Math.atan2(y, x)) };
}

const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Central angle between two unit vectors, stable for tiny and large angles. */
function angle(a: Vec, b: Vec): number {
  const cx = a[1] * b[2] - a[2] * b[1];
  const cy = a[2] * b[0] - a[0] * b[2];
  const cz = a[0] * b[1] - a[1] * b[0];
  return Math.atan2(Math.hypot(cx, cy, cz), dot(a, b));
}

/** Great-circle distance in nautical miles. */
export function distanceNm(a: LatLon, b: LatLon): number {
  return angle(toVec(a), toVec(b)) * EARTH_RADIUS_NM;
}

/** The point a fraction `f` of the way along the great circle from a to b. */
export function pointAlong(a: LatLon, b: LatLon, f: number): LatLon {
  const va = toVec(a);
  const vb = toVec(b);
  const omega = angle(va, vb);
  if (omega < 1e-12) return { ...a };
  const s = Math.sin(omega);
  const ka = Math.sin((1 - f) * omega) / s;
  const kb = Math.sin(f * omega) / s;
  return toLatLon([ka * va[0] + kb * vb[0], ka * va[1] + kb * vb[1], ka * va[2] + kb * vb[2]]);
}

const vecCache = new WeakMap<readonly Airport[], Vec[]>();
function vectors(airports: readonly Airport[]): Vec[] {
  let v = vecCache.get(airports);
  if (!v) {
    v = airports.map(toVec);
    vecCache.set(airports, v);
  }
  return v;
}

const round = (n: number) => Math.round(n);

/**
 * Walk the great-circle route in small steps and, at each point, find the
 * nearest adequate airport. The largest of those distances decides the ETOPS
 * requirement; the airports met along the way are the en-route alternates.
 */
export function checkRoute(
  from: Airport,
  to: Airport,
  airports: readonly Airport[],
  typeId: string,
  rules: EtopsRules,
): RouteCheck {
  const speedKt = rules.oneEngineInopSpeedKt[typeId];
  if (!speedKt) throw new Error(`No one-engine-inoperative speed for aircraft type ${typeId} in reference.json etops`);
  if (airports.length === 0) throw new Error("No adequate airports loaded");
  const vecs = vectors(airports);
  const total = distanceNm(from, to);
  const steps = Math.max(1, Math.ceil(total / rules.sampleStepNm));
  const minutes = (nm: number) => (nm / speedKt) * 60;

  let farthest = { point: { ...from } as LatLon, alongNm: 0, nm: -1, nearest: [] as string[] };
  const seen = new Map<number, { closestNm: number; alongNm: number }>();

  for (let i = 0; i <= steps; i++) {
    const f = i / steps;
    const p = pointAlong(from, to, f);
    const pv = toVec(p);
    let best = -1;
    let bestDot = -2;
    let second = -1;
    let secondDot = -2;
    for (let j = 0; j < vecs.length; j++) {
      const d = dot(pv, vecs[j]!);
      if (d > bestDot) {
        second = best;
        secondDot = bestDot;
        best = j;
        bestDot = d;
      } else if (d > secondDot) {
        second = j;
        secondDot = d;
      }
    }
    const nm = angle(pv, vecs[best]!) * EARTH_RADIUS_NM;
    const alongNm = total * f;
    const prev = seen.get(best);
    if (!prev || nm < prev.closestNm) seen.set(best, { closestNm: nm, alongNm });
    if (nm > farthest.nm) {
      farthest = {
        point: p,
        alongNm,
        nm,
        nearest: [airports[best]!.icao, ...(second >= 0 ? [airports[second]!.icao] : [])],
      };
    }
  }

  const farthestMinutes = minutes(farthest.nm);
  const requires: string[] = [];
  if (farthestMinutes > rules.thresholdMinutes) requires.push("ETOPS");
  if (farthestMinutes > rules.beyondMinutes) requires.push("ETOPS_BEYOND_120");

  const alternates = [...seen.entries()]
    .map(([j, s]) => ({
      icao: airports[j]!.icao,
      name: airports[j]!.name,
      closestNm: round(s.closestNm),
      closestMinutes: round(minutes(s.closestNm)),
      alongNm: round(s.alongNm),
    }))
    .sort((a, b) => a.alongNm - b.alongNm || a.icao.localeCompare(b.icao));

  return {
    from: from.icao,
    to: to.icao,
    typeId,
    distanceNm: round(total),
    speedKt,
    farthest: {
      lat: Math.round(farthest.point.lat * 1e3) / 1e3,
      lon: Math.round(farthest.point.lon * 1e3) / 1e3,
      alongNm: round(farthest.alongNm),
      nm: round(farthest.nm),
      minutes: round(farthestMinutes),
      nearest: farthest.nearest,
    },
    alternates,
    requires,
    beyondMax: farthestMinutes > rules.maxMinutes,
  };
}
