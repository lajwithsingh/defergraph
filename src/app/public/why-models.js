import { aircraftMesh } from "./aircraft-mesh.js";
import { boxPanels } from "./mesh-primitives.js";

// Local coordinates match the shared aircraft mesh: x along the fuselage, y up, z across.
function face(points, material, normal, details = [], outline = true) {
  const center = points.reduce((c, p) => c.map((v, i) => v + p[i] / points.length), [0, 0, 0]);
  return { points, material, normal, center, details, outline };
}

function box(x, y, z, w, h, d, material = "shell") {
  return boxPanels([x, y + h / 2, z], [w, h, d]).map(({ points, normal }) => face(points, material, normal));
}

// A barrel with an end cap, used for the turbine case, pipe fittings and drive shafts.
function barrel(x, y, z, length, radius, material = "shell") {
  const faces = [], rings = [];
  const count = 18;
  for (const end of [-1, 1]) {
    const ring = Array.from({ length: count }, (_, i) => {
      const a = 2 * Math.PI * i / count;
      return [x + end * length / 2, y + radius * Math.cos(a), z + radius * Math.sin(a)];
    });
    rings.push(ring);
    faces.push(face(ring, material, [end, 0, 0]));
  }
  for (let i = 0; i < count; i++) {
    const j = (i + 1) % count, a = (i + .5) * 2 * Math.PI / count;
    faces.push(face([rings[0][i], rings[1][i], rings[1][j], rings[0][j]], material, [0, Math.cos(a), Math.sin(a)], [], false));
  }
  return faces;
}

function turbine() {
  const faces = [...box(0, 0, 0, 44, 6, 29, "metal"), ...barrel(0, 22, 0, 43, 18),
    ...barrel(-25, 22, 0, 10, 12, "metal"), ...barrel(22, 22, 0, 5, 19), ...barrel(25, 22, 0, 1, 15, "intake")];
  for (let i = 0; i < 12; i++) {
    const a = i * Math.PI / 6;
    const blade = (r, angle) => [25.7, 22 + r * Math.cos(angle), r * Math.sin(angle)];
    faces.push(face([blade(3, a), blade(14, a + .24), blade(14, a + .43)], "metal", [1,0,0], [], false));
  }
  return faces.concat(barrel(26, 22, 0, 2, 4, "metal"));
}

function equipment(node) {
  const system = [node.id, node.title, ...(node.members ?? [])].join(" ").toUpperCase();
  if (/BLEED|XFEED|DUCT|VALVE|AIR SUPPLY/.test(system)) {
    return [
      ...barrel(0, 16, 0, 66, 8, "metal"), ...barrel(0, 16, 0, 24, 14),
      ...barrel(-31, 16, 0, 4, 12), ...barrel(31, 16, 0, 4, 12),
      ...box(0, 27, 0, 5, 9, 5, "metal"), ...box(5, 36, 0, 22, 3, 4, "ink"),
    ];
  }
  if (/IDG|GENERATOR|GEN-[12]/.test(system)) {
    const faces = [...barrel(0, 17, 0, 46, 15), ...barrel(29, 17, 0, 12, 4, "metal"),
      ...box(0, 0, 0, 47, 5, 26, "metal"), ...box(-9, 29, 0, 15, 9, 14)];
    for (const x of [-16, -8, 0, 8, 16]) faces.push(...barrel(x, 17, 0, 2, 16, "metal"));
    return faces;
  }
  if (/APU|TURBINE|REVERSER/.test(system)) return turbine();
  if (/ANTISKID|BRAKE/.test(system)) {
    return [...barrel(0, 20, 0, 16, 20, "rubber"), ...barrel(0, 20, 0, 17, 13),
      ...barrel(0, 20, 0, 20, 8, "metal"), ...barrel(0, 20, 0, 23, 3, "ink")];
  }
  if (/PUMP|HYDRAULIC|FUEL/.test(system)) return [
    ...box(0, 0, 0, 48, 5, 34, "metal"), ...barrel(2, 20, 0, 32, 17),
    ...barrel(-23, 20, 0, 18, 7, "metal"), ...barrel(26, 20, 0, 17, 7, "metal"),
    ...barrel(-32, 20, 0, 4, 10), ...barrel(35, 20, 0, 4, 10), ...box(0, 32, 0, 17, 9, 18),
  ];
  const faces = [...box(0, 0, 0, 64, 26, 38), ...box(0, 2, 20, 55, 19, 3, "metal")];
  for (let x = -25; x <= 25; x += 8) faces.push(...box(x, 26, 0, 3, 4, 33, "metal"));
  for (const x of [-15, 15]) faces.push(...box(x, 9, 22, 14, 8, 3, "intake"));
  return faces;
}

function manual() {
  const faces = [...box(0, 0, 0, 76, 3, 46, "ink")];
  for (const y of [3, 6, 9]) faces.push(...box(0, y, 0, 73, 2.5, 43, "paper"));
  for (const side of [-1, 1]) {
    const page = (x, z, lift = 0) => [side * x, 12 + x * .2 + lift, z];
    const print = [-13, -7, -1, 5, 11].map((z, i) => {
      const end = i === 4 ? 22 : 30;
      return { material: "print", points: [page(5,z),page(end,z),page(end,z+1),page(5,z+1)] };
    });
    faces.push(face([page(0,-22),page(36,-22),page(36,22),page(0,22)], "paper", [side * -.196,.981,0], print));
  }
  return faces;
}

function runway(x, z, length, width) {
  const strip = box(x, 0, z, length, 2, width, "runway");
  const top = strip.find((f) => f.normal[1] === 1);
  for (let i = -length / 2 + 4; i < length / 2 - 4; i += 9) {
    top.details.push({ material: "paper", points: [[x+i,2,z-.7],[x+i+4,2,z-.7],[x+i+4,2,z+.7],[x+i,2,z+.7]] });
  }
  return strip;
}

// The paired altitude instruments used to compare independent height readings.
function altimeters() {
  const housing = box(0, 0, 0, 72, 35, 23, "metal");
  const panel = housing.find((f) => f.normal[2] === 1);
  for (const cx of [-18, 18]) {
    const mark = (angle, radius) => [cx + radius * Math.sin(angle), 18 + radius * Math.cos(angle), 11.5];
    const dial = Array.from({ length: 28 }, (_, i) => mark(i * Math.PI / 14, 14));
    panel.details.push({ material: "ink", points: dial });
    for (let i = 0; i < 10; i++) {
      const a = i * Math.PI / 5;
      panel.details.push({ material: "paper", points: [mark(a, 10), mark(a, 13), mark(a + .09, 13), mark(a + .09, 10)] });
    }
    panel.details.push({ material: "paper", points: [mark(1.1, 11), mark(2.7, 2), mark(-.45, 2)] });
  }
  return housing;
}

function requirement(node) {
  const id = node.id.toUpperCase();
  if (id.includes("CAT_III")) {
    const faces = runway(0, 0, 80, 22);
    for (const z of [-16,16]) for (const x of [-32,-16,0,16,32]) faces.push(...box(x,0,z,2,5,2,"metal"));
    return faces;
  }
  if (id.includes("RVSM")) return altimeters();
  if (id.includes("ETOPS")) {
    const faces = [...runway(-23,-11,37,10), ...runway(23,11,37,10)];
    for (let i = 0; i <= 5; i++) {
      const f = i / 5;
      faces.push(...box(-22 + 44*f, 3 + 12*Math.sin(Math.PI*f), -11 + 22*f, 4, 2, 3, "metal"));
    }
    return faces;
  }
  if (id.includes("ICING")) {
    // An airfoil section with the protected leading edge picked out in graphite.
    const section = [[-27,7],[-20,14],[0,16],[30,8],[0,6],[-20,4]];
    return section.map(([x,y], i) => {
      const [nx,ny] = section[(i+1)%section.length];
      const length = Math.hypot(nx-x,ny-y);
      return face([[x,y,-16],[nx,ny,-16],[nx,ny,16],[x,y,16]], i===0 || i===5 ? "metal" : "shell", [(y-ny)/length,(nx-x)/length,0]);
    }).concat([-1,1].map((s) => face(section.map(([x,y])=>[x,y,16*s]), "paper", [0,0,s])));
  }
  return manual();
}

export function whyAircraftModel(model, gearDown) {
  return aircraftMesh(model, gearDown).map((panel) =>
    face(panel.points, panel.material, panel.normal, panel.details, false)
  );
}

export function whyModel(node) {
  switch (node.lane) {
    case "rule": return manual();
    case "need": return requirement(node);
    default: return equipment(node);
  }
}
