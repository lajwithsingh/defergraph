// Fleet display models in metres, based on Boeing's 737-800 and Airbus's A320-200
// airport-planning outlines. Coordinates are shared with the system anchors:
// positive x is toward the nose, positive y is up, positive z is starboard.
import { boxPanels } from "./mesh-primitives.js";

const TAU = Math.PI * 2;
const mix = (a, b, t) => a.map((value, i) => value + (b[i] - value) * t);

function normalOf([a, b, c], outward) {
  const [ux, uy, uz] = b.map((v, i) => v - a[i]);
  const [vx, vy, vz] = c.map((v, i) => v - a[i]);
  const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
  const length = Math.hypot(...n);
  const sign = n.reduce((sum, v, i) => sum + v * outward[i], 0) < 0 ? -1 : 1;
  return n.map((v) => v * sign / length);
}

function buildAircraft(boeing, gearDown) {
  const faces = [];
  const face = (points, material, outward) => {
    const panel = { points, material, normal: normalOf(points, outward), details: [] };
    faces.push(panel);
    return panel;
  };

  // Apply markings on the skin panel itself, so nearer geometry can cover them as the aircraft turns.
  function detail(panel, material, corners) {
    const [a, b, c, d] = panel.points;
    panel.details.push({ material, points: corners.map(([u, v]) => mix(mix(a, b, u), mix(d, c, u), v)) });
  }

  function tube(sections, sides, material, skin, flattenBelly = false) {
    const ring = ([x, y, z, ry, rz]) => Array.from({ length: sides }, (_, i) => {
      const angle = TAU * i / sides;
      const vertical = Math.cos(angle);
      return [x, y + ry * (flattenBelly ? Math.max(-.8, vertical) : vertical), z + rz * Math.sin(angle)];
    });
    const rings = sections.map(ring);
    for (let i = 0; i < rings.length - 1; i++) {
      for (let j = 0; j < sides; j++) {
        const next = (j + 1) % sides;
        const angle = TAU * (j + 0.5) / sides;
        const panel = face([rings[i][j], rings[i + 1][j], rings[i + 1][next], rings[i][next]], material,
          [0, Math.cos(angle), Math.sin(angle)]);
        skin?.(panel, i, j);
      }
    }
    face([...rings[0]].reverse(), material, [-1, 0, 0]);
    return rings.at(-1);
  }

  const radius = boeing ? 1.88 : 1.975;
  const cabin = Array.from({ length: 24 }, (_, i) => [-11.4 + i * 1.08, 0, 0, 2.00, radius]);
  const forebody = boeing ? [
    [14.5, -.03, 0, 1.95, 1.85], [15.9, -.12, 0, 1.67, 1.7], [17.25, -.29, 0, 1.26, 1.38],
    [18.35, -.43, 0, .84, .99], [19.25, -.51, 0, .38, .50], [19.75, -.53, 0, .04, .06],
  ] : [
    [14.5, -.02, 0, 1.96, 1.93], [15.8, -.11, 0, 1.77, 1.82], [16.95, -.28, 0, 1.35, 1.52],
    [17.85, -.39, 0, 1.01, 1.17], [18.48, -.44, 0, .57, .71], [18.75, -.45, 0, .06, .09],
  ];
  const body = [
    [boeing ? -19.75 : -18.82, .72, 0, .09, .12], [-18.1, .55, 0, .48, .47], [-17.1, .38, 0, .89, .84],
    [-15, 0.17, 0, 1.43, 1.33], [-13.3, 0.06, 0, 1.82, 1.74], ...cabin,
    ...forebody,
  ];
  const roundWindow = [[.25, .24], [.73, .24], [.81, .38], [.81, .68], [.73, .83], [.25, .83], [.17, .68], [.17, .38]];
  const nose = tube(body, 24, "body", (panel, i, j) => {
    const x = body[i][0];
    if (x >= -11.4 && x < 13.4 && (j === 4 || j === 19)) {
      if (i === 6 || i === 16 || i === 26) {
        detail(panel, "seam", [[.24, 0], [.3, 0], [.3, 1], [.24, 1]]);
        detail(panel, "seam", [[.81, 0], [.87, 0], [.87, 1], [.81, 1]]);
      } else {
        detail(panel, "window", roundWindow);
      }
    }
    const sidePane = j === 4 || j === 19;
    const frontPane = j === 3 || j === 20;
    if (x >= 14.5 && x < forebody[2][0] && (sidePane || (frontPane && x >= forebody[1][0]))) {
      const pane = boeing ? [[.04, .12], [.84, .02], [.98, .86], [.08, .94]]
        : [[.06, .06], [.96, .2], [.89, .95], [.04, .86]];
      detail(panel, "glass", j < 12 ? pane : pane.map(([u, v]) => [u, 1 - v]));
    }
    if ((j === 7 || j === 16) && x >= -13.3 && x < 15.1) {
      detail(panel, "stripe", [[0, .34], [1, .34], [1, .67], [0, .67]]);
    }
  });
  face(nose, "body", [1, 0, 0]);

  // A tapered airfoil, built in chord bands to keep intersections with the fuselage and pylons local.
  function airfoil(sections, topNormal = [0, 1, 0]) {
    const chords = [0, .2, .48, .77, 1];
    const profile = [.12, 1, .82, .46, .06];
    const surface = (side) => sections.map(([leading, trailing, thickness]) =>
      chords.map((t, i) => mix(leading, trailing, t).map((v, axis) => v + topNormal[axis] * thickness * side * profile[i])));
    const top = surface(1);
    const bottom = surface(-.55);
    const opposite = topNormal.map((v) => -v);
    for (let i = 0; i < sections.length - 1; i++) {
      for (let j = 0; j < chords.length - 1; j++) {
        const corners = (strip) => [strip[i][j], strip[i][j + 1], strip[i + 1][j + 1], strip[i + 1][j]];
        face(corners(top), j === 3 ? "control" : "wing", topNormal);
        face(corners(bottom), "wing", opposite);
      }
      for (const j of [0, chords.length - 1]) {
        face([top[i][j], top[i + 1][j], bottom[i + 1][j], bottom[i][j]], "edge", [j === 0 ? 1 : -1, 0, 0]);
      }
    }
    const end = sections.length - 1;
    const tipDirection = sections[end][0].map((v, i) => v - sections[end - 1][0][i]);
    for (let j = 0; j < chords.length - 1; j++) {
      face([top[end][j], top[end][j + 1], bottom[end][j + 1], bottom[end][j]], "edge", tipDirection);
    }
  }

  function block(center, size, material) {
    for (const { points, normal } of boxPanels(center, size)) face(points, material, normal);
  }

  function wheel(x, y, z, radius) {
    const ring = (offset, r) => Array.from({ length: 12 }, (_, i) => {
      const a = TAU * i / 12;
      return [x + r * Math.cos(a), y + r * Math.sin(a), z + offset];
    });
    const left = ring(-.2, radius);
    const right = ring(.2, radius);
    for (let i = 0; i < left.length; i++) {
      const next = (i + 1) % left.length;
      face([left[i], left[next], right[next], right[i]], "rubber", [left[i][0] - x, left[i][1] - y, 0]);
    }
    for (const s of [-1, 1]) {
      face(ring(s * .2, radius), "rubber", [0, 0, s]);
      face(ring(s * .208, radius * .47), "metal", [0, 0, s]);
    }
  }

  for (const s of [-1, 1]) {
    const span = (rows) => rows.map(([z, y, front, rear, thickness]) => [[front, y, z * s], [rear, y, z * s], thickness]);
    const tip = boeing ? [
      [16.0, .38, -5.8, -8.21, .12], [16.8, .67, -6.18, -8.26, .1],
      [17.28, 1.1, -6.55, -8.38, .09], [17.57, 1.75, -7.0, -8.47, .065],
      [17.9, 2.98, -7.83, -8.56, .04],
    ] : [
      [16.3, .32, -5.75, -8.12, .12], [16.85, .55, -6.0, -8.15, .1],
      [17.2, 1.13, -6.31, -8.15, .08], [17.9, 2.96, -7.65, -8.27, .04],
    ];
    airfoil(span([
      [1.1, -1.04, 4.6, -5.8, .5], [3.8, -1.03, 2.4, -6.2, .48],
      [6.2, -.86, 1, -6.85, .36], [9.7, -.56, -1.45, -7.4, .25],
      [13.7, -.02, -4.05, -7.85, .16], ...tip,
    ]));
    const tailTip = boeing ? [7.17, 1.52, -17.55, -19.17, .09] : [6.23, 1.23, -16.72, -18.35, .09];
    airfoil(span([[.6, .4, -13.0, -17.55, .25], [3.3, .77, -14.9, -17.84, .18], tailTip]));

    // The long belly fairing blends the wing root into the lower fuselage.
    tube([[-8.3, -1.25, 1.27 * s, .07, .08], [-5.3, -1.22, 1.44 * s, .46, .75],
      [.4, -1.19, 1.47 * s, .54, .81], [3.8, -1.12, 1.4 * s, .28, .47],
      [5.1, -1.07, 1.24 * s, .06, .07]], 12, "fairing");
    // Slender flap-track housings are visible behind the trailing edge in plan view.
    for (const [station, trailing, level] of [[6.9, -6.95, -.91], [11.1, -7.55, -.49]]) {
      tube([[trailing - 1.15, level, station * s, .04, .04], [trailing, level, station * s, .21, .18],
        [trailing + 1.6, level, station * s, .23, .19], [trailing + 2.1, level, station * s, .05, .05]], 8, "fairing");
    }
    const z = (boeing ? 4.83 : 5.59) * s;
    const y = boeing ? -2.13 : -2.48;
    block([1.4, -1.43, z], [2.2, 1.02, .64], "metal");
    face(tube([[-1.35, y, z, .44, .48], [-.8, y, z, .61, .65], [.05, y, z, .65, .7]], 20, "metal"), "metal", [1, 0, 0]);
    const inlet = tube([
      [-.55, y, z, .74, .79], [.52, y, z, .99, 1.12], [2.35, y, z, 1.12, 1.24],
      [3.68, y, z, 1.13, 1.24], [4.47, y, z, 1.02, 1.13], [4.63, y, z, .88, .99],
    ], 24, "nacelle", (panel, i, j) => {
      if (i === 2) detail(panel, "seam", [[.09, 0], [.13, 0], [.13, 1], [.09, 1]]);
      if (i === 4) panel.material = j >= 6 && j < 18 ? "metal" : "lip";
    }, boeing);
    face(inlet.map((p) => mix(p, [4.63, y, z], .05)), "intake", [1, 0, 0]);
    for (let i = 0; i < 12; i++) {
      const a = TAU * i / 12;
      const blade = (r, offset) => [4.638, y + Math.cos(a + offset) * r * .83, z + Math.sin(a + offset) * r * .94];
      face([blade(.24, .28), blade(.86, 0), blade(.88, .16), blade(.27, .59)], "fan", [1, 0, 0]);
    }
    face(inlet.map((p) => mix([4.646, p[1], p[2]], [4.646, y, z], .76)), "metal", [1, 0, 0]);

    if (gearDown) {
      block([-2.3, -2.92, 2.25 * s], [.25, 1.72, .25], "metal");
      for (const offset of [-.32, .32]) wheel(-2.3, -4.02, 2.25 * s + offset, .58);
    }
  }
  airfoil([
    [[boeing ? -10.3 : -12.5, 1.55, 0], [-18.3, 1.55, 0], .36],
    [[-13.75, boeing ? 2.25 : 3.1, 0], [-18.5, 3.1, 0], .26],
    [[boeing ? -17.3 : -16.65, boeing ? 7.9 : 7.16, 0], [boeing ? -19.4 : -18.76, boeing ? 7.9 : 7.16, 0], .12],
  ], [0, 0, 1]);
  if (gearDown) {
    block([13.8, -2.83, 0], [.22, 2.05, .22], "metal");
    for (const z of [-.24, .24]) wheel(13.8, -4.15, z, .45);
  }
  return faces;
}

const fleetModels = new Map();
export function aircraftMesh(model, gearDown = false) {
  const boeing = /737|B738/i.test(model);
  const key = (boeing ? "737" : "320") + (gearDown ? "-ground" : "-flight");
  if (!fleetModels.has(key)) fleetModels.set(key, buildAircraft(boeing, gearDown));
  return fleetModels.get(key);
}
