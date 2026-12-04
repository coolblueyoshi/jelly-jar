// Real rigid-body physics for the jar. Beans are poured in through the neck one layer at a time and fall, tumble and
// pile up on each other and on the glass (Rapier physics engine). Returns the settled position and rotation of every bean.
import RAPIER from '@dimforge/rapier3d-compat';

export function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
export function rng(seed) { return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let x = Math.imul(seed ^ seed >>> 15, 1 | seed); x = x + Math.imul(x ^ x >>> 7, 61 | x) ^ x; return ((x ^ x >>> 14) >>> 0) / 4294967296; }; }

// Jar profile as [radius, height] pairs, bottom to top.
export const BASE_PROFILE = [[0, 0], [1.2, 0], [1.5, .12], [1.65, .5], [1.68, 1.2], [1.68, 3], [1.62, 3.6], [1.35, 4.05], [1, 4.3], [.96, 4.5], [.96, 4.75]];
export const profileFor = rs => BASE_PROFILE.map(([r, y]) => [r * rs, y]);

// Settled capsules fill about 69% of the volume they occupy (measured). Used for the first bean-size guess; a retry corrects any miss.
const phiFor = () => 0.69;
const TARGET_TOP = 3.3; // we want beans to fill the jar to about this height
const SLICES = 48;

function matToQuat(c0, c1, c2) { // columns of a rotation matrix -> quaternion
  const m00 = c0[0], m10 = c0[1], m20 = c0[2], m01 = c1[0], m11 = c1[1], m21 = c1[2], m02 = c2[0], m12 = c2[1], m22 = c2[2];
  const tr = m00 + m11 + m22; let w, x, y, z;
  if (tr > 0) { const s = Math.sqrt(tr + 1) * 2; w = s / 4; x = (m21 - m12) / s; y = (m02 - m20) / s; z = (m10 - m01) / s; }
  else if (m00 > m11 && m00 > m22) { const s = Math.sqrt(1 + m00 - m11 - m22) * 2; w = (m21 - m12) / s; x = s / 4; y = (m01 + m10) / s; z = (m02 + m20) / s; }
  else if (m11 > m22) { const s = Math.sqrt(1 + m11 - m00 - m22) * 2; w = (m02 - m20) / s; x = (m01 + m10) / s; y = s / 4; z = (m12 + m21) / s; }
  else { const s = Math.sqrt(1 + m22 - m00 - m11) * 2; w = (m10 - m01) / s; x = (m02 + m20) / s; y = (m12 + m21) / s; z = s / 4; }
  return { x, y, z, w };
}
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

function buildJar(world, prof) {
  const T = 0.5; // wall thickness: thick, so fast beans can't tunnel through
  world.createCollider(RAPIER.ColliderDesc.cylinder(0.5, prof[1][0] + 0.05).setTranslation(0, -0.5, 0).setFriction(0.6));
  for (let i = 2; i < prof.length; i++) {
    const [r0, y0] = prof[i - 1], [r1, y1] = prof[i];
    const dr = r1 - r0, dy = y1 - y0, len = Math.hypot(dr, dy);
    const tr = dr / len, ty = dy / len, nr = dy / len, ny = -dr / len; // tangent and outward normal in the (r, y) plane
    const rm = (r0 + r1) / 2 + nr * T / 2, ym = (y0 + y1) / 2 + ny * T / 2;
    const halfC = Math.max(r0, r1) * 1.03 * Math.tan(Math.PI / SLICES) + 0.06;
    for (let k = 0; k < SLICES; k++) {
      const th = (k + 0.5) / SLICES * Math.PI * 2;
      const er = [Math.cos(th), 0, Math.sin(th)], ec = [-Math.sin(th), 0, Math.cos(th)];
      const T3 = [tr * er[0], ty, tr * er[2]], N3 = [nr * er[0], ny, nr * er[2]];
      let c2 = ec; if (dot(cross(T3, N3), c2) < 0) c2 = [-ec[0], 0, -ec[2]];
      const q = matToQuat(T3, N3, c2);
      world.createCollider(RAPIER.ColliderDesc.cuboid(len / 2 + 0.06, T / 2, halfC).setTranslation(rm * er[0], ym, rm * er[2]).setRotation(q).setFriction(0.5));
    }
  }
}

function volumeUpTo(prof, Y) { // volume of the jar interior below height Y
  let v = 0;
  for (let i = 1; i < prof.length; i++) {
    const [r0, y0] = prof[i - 1], [r1, y1] = prof[i]; if (y0 >= Y) break;
    const yy = Math.min(y1, Y), r = r0 + (r1 - r0) * (yy - y0) / ((y1 - y0) || 1);
    v += Math.PI * (yy - y0) * (r0 * r0 + r0 * r + r * r) / 3;
  }
  return v;
}

const OPT = { dt: +(process.env.SIM_DT || 1 / 60), g: +(process.env.SIM_G || 15), fall: +(process.env.SIM_FALL || 6), ccd: process.env.SIM_CCD !== '0' };

async function runOnce(count, w, prof, rand, log) {
  const world = new RAPIER.World({ x: 0, y: -OPT.g, z: 0 });
  world.integrationParameters.dt = OPT.dt;
  buildJar(world, prof);
  const L = 1.5 * w, hh = L - w;                       // capsule: radius w, half-height hh, total half-length 1.5 w
  // Beans are released in thin layers just above the growing pile, across the full width of the jar, and fall onto it.
  // (Pouring everything through the narrow neck gives the same settled pile but takes several times longer to simulate.)
  const cell = 3.3 * w;
  const radiusAt = y => { for (let i = 1; i < prof.length; i++) if (y <= prof[i][1]) { const [r0, y0] = prof[i - 1], [r1, y1] = prof[i]; return r0 + (r1 - r0) * (y - y0) / ((y1 - y0) || 1); } return prof[prof.length - 1][0]; };
  const period = Math.ceil(Math.sqrt(2 * 3.6 * w / OPT.g) / OPT.dt) + 2;
  const bodies = [];
  let step = 0, since = period, settle = 0, prevLayerEnd = 0, layerEnd = 0;
  const settleSteps = Math.ceil(5 / OPT.dt);
  while (bodies.length < count || settle < settleSteps) {
    if (bodies.length < count && since >= period) {
      since = 0;
      // release just above the real top of the pile (measured from beans that have already landed)
      let pileTop = 0; for (let i = 0; i < prevLayerEnd; i++) pileTop = Math.max(pileTop, bodies[i].translation().y);
      prevLayerEnd = layerEnd; layerEnd = bodies.length;
      const y0 = Math.min(pileTop + OPT.fall * w + 2 * w, 4.4);
      const R = radiusAt(y0) - 1.7 * w, ox = rand() * cell, oz = rand() * cell;
      for (let x = -R + ox; x <= R; x += cell) for (let z = -R + oz; z <= R; z += cell) {
        if (x * x + z * z > R * R || bodies.length >= count) continue;
        const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic()
          .setTranslation(x + (rand() - .5) * cell * .25, y0 + rand() * w, z + (rand() - .5) * cell * .25)
          .setRotation(normQ({ x: rand() - .5, y: rand() - .5, z: rand() - .5, w: rand() - .5 }))
          .setLinearDamping(0.4).setAngularDamping(0.8).setCanSleep(true).setSoftCcdPrediction(OPT.ccd ? 2 * w : 0));
        world.createCollider(RAPIER.ColliderDesc.capsule(hh, w).setFriction(0.55).setRestitution(0.05), body);
        bodies.push(body);
      }
    }
    world.step(); step++; since++;
    if (bodies.length >= count) settle++;
    if (log && step % 200 === 0) log(`  step ${step}: ${bodies.length}/${count} beans poured`);
    if (step > 20000) break;
  }
  const out = new Float32Array(count * 7); let top = []; let escaped = 0;
  bodies.forEach((b, i) => {
    const p = b.translation(), q = b.rotation();
    out.set([p.x, p.y, p.z, q.x, q.y, q.z, q.w], i * 7);
    top.push(p.y);
    if (p.y < -0.2 || Math.hypot(p.x, p.z) > prof[4][0] + 0.1) escaped++;
  });
  top.sort((a, b) => a - b);
  world.free();
  return { data: out, top: top[Math.floor(top.length * 0.98)], escaped, steps: step };
}
function normQ(q) { const n = Math.hypot(q.x, q.y, q.z, q.w) || 1; return { x: q.x / n, y: q.y / n, z: q.z / n, w: q.w / n }; }

export async function simulate(count, seedKey, rs = 1, log = null) {
  await RAPIER.init();
  const prof = profileFor(rs), rand = rng(hash('sim:' + seedKey));
  let w = Math.cbrt(phiFor(count) * volumeUpTo(prof, TARGET_TOP) / (count * (7 / 3) * Math.PI));
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await runOnce(count, w, prof, rng(hash('sim:' + seedKey) + attempt), log);
    if (log) log(`  attempt ${attempt + 1}: bean radius ${w.toFixed(4)}, fill height ${r.top.toFixed(2)}, escaped ${r.escaped}, steps ${r.steps}`);
    if (r.escaped === 0 && Math.abs(r.top - TARGET_TOP) < 0.3) return { w, beans: r.data, top: r.top };
    if (attempt === 2) { if (r.escaped === 0 && r.top < 3.9) return { w, beans: r.data, top: r.top }; throw new Error('Could not settle ' + count + ' beans inside the jar'); }
    w *= Math.cbrt(TARGET_TOP / r.top);
  }
}
