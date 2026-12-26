import * as THREE from 'three';
import { WalkableCollider } from './WalkableCollider.js';
import { CannonSystem } from './CannonSystem.js';
import { mergeStaticModel, freezeStaticSubtree } from './MeshOptimizer.js';
import { stylizeGLBMaterials, makeToonMaterial } from './ToonShaderSystem.js';
import { applyConventoMaterials } from './ConventoMaterials.js';

/**
 * CerroConventoSystem — Convento San Francisco de Mulchén (Cerro Convento).
 *
 * The 133 m DEM grid is far too coarse to contain the ~7 m escarpment between
 * Calle Misión (arriba) and Calle Salvo (abajo), so the GLB used to sit on a flat
 * lot and its stairs / terraces floated. This system:
 *
 *  1. Sculpts the real hill into world.getElevation() (single source of truth for
 *     roads, sidewalks, cars, NPCs, camera…) in the model's local frame:
 *       - plateau at +6.9 m on Calle Misión and around the church,
 *       - slope down to Calle Salvo following the escalinata profile,
 *       - stair corridor carved below the stair geometry.
 *  2. Renders a high-res (1.5 m) terrain patch aligned with the model.
 *  3. Builds a triangle collider so the stairs, landings, monument terrace and
 *     church portico are physically walkable (walls/railings block).
 *  4. Spawns the two historic cannons as interactive, aimable, firing cannons.
 *  5. Animates the pileta (juegos de agua) and lights the faroles at night.
 *
 * Model frame (glTF, metres): +Z = downhill toward Calle Salvo, X = across the
 * stairs (stair axis = eje Aníbal Pinto at x=0), Y=0 = foot of the stairs.
 */

const TOP = 6.9;          // Calle Misión / plateau height above the stairs foot
const CREST_Z = -1.0;     // plateau edge (model z)
const FOOT_Z = 52.5;      // foot of the slope (Calle Salvo sidewalk)

// Lower envelope of the real stair geometry (inner step corners), model z -> y
const STAIR_ENV = [
  [0.2, 7.4], [1.2, 5.94], [14.7, 5.94], [20.0, 3.96], [30.4, 3.96],
  [36.6, 1.65], [47.0, 1.65], [51.0, 0.45], [53.0, 0.5],
];

const COLLIDER_EXCLUDE = ['canopy', 'leaves', 'ivy', 'bushes', 'steplights', 'water', 'lattice_cross_tower', 'cross_h', 'cross_v', 'glass', 'salvo_bollard'];

const smooth = (t) => {
  const x = Math.max(0, Math.min(1, t));
  return x * x * (3 - 2 * x);
};
const smoother = (t) => {
  const x = Math.max(0, Math.min(1, t));
  return x * x * x * (x * (x * 6 - 15) + 10);
};
const lerp = (a, b, t) => a + (b - a) * t;

function stairEnv(mz) {
  if (mz <= STAIR_ENV[0][0]) return STAIR_ENV[0][1];
  for (let i = 1; i < STAIR_ENV.length; i++) {
    const [z1, y1] = STAIR_ENV[i];
    if (mz <= z1) {
      const [z0, y0] = STAIR_ENV[i - 1];
      return lerp(y0, y1, (mz - z0) / (z1 - z0));
    }
  }
  return STAIR_ENV[STAIR_ENV.length - 1][1];
}

/** Box weight: 1 inside [a,b], smooth fade to 0 over `fade` metres outside. */
function boxWeight(v, a, b, fade) {
  if (v < a) return smooth(1 - (a - v) / fade);
  if (v > b) return smooth(1 - (v - b) / fade);
  return 1;
}

export class CerroConventoSystem {
  constructor(world, lm) {
    this.world = world;
    this.lm = lm;
    this.ox = lm.x;
    this.oz = lm.z;
    this.rot = THREE.MathUtils.degToRad(lm.rotYDeg || 0);
    this.cos = Math.cos(this.rot);
    this.sin = Math.sin(this.rot);
    // Patch extents (model frame)
    this.patch = { x0: -135, x1: 186, z0: -178, z1: 78 };
    this.collider = null;
    this.cannons = null;
    this.root = null;
    this.baseY = 0;
    this._lampMats = [];
    this._fountain = null;
    this._lastNight = null;
  }

  toLocal(x, z) {
    const dx = x - this.ox;
    const dz = z - this.oz;
    return [dx * this.cos - dz * this.sin, dx * this.sin + dz * this.cos];
  }

  toWorld(mx, mz) {
    return [this.ox + mx * this.cos + mz * this.sin, this.oz - mx * this.sin + mz * this.cos];
  }

  insidePatch(x, z, shrink = 0) {
    const [mx, mz] = this.toLocal(x, z);
    const p = this.patch;
    return mx > p.x0 + shrink && mx < p.x1 - shrink && mz > p.z0 + shrink && mz < p.z1 - shrink;
  }

  /** Hill weight (lateral & back fade). */
  _weight(mx, mz) {
    const wl = boxWeight(mx, -62, 113, 70);
    const wb = mz < -105 ? smooth(1 - (-105 - mz) / 70) : 1;
    return wl * wb;
  }

  /** Elevation offset to add to the coarse DEM elevation `base` at world (x,z). */
  delta(x, z, base) {
    const [mx, mz] = this.toLocal(x, z);
    const p = this.patch;
    if (mx < p.x0 || mx > p.x1 || mz < p.z0 || mz > FOOT_Z + 1.0) return 0;
    const w = this._weight(mx, mz);
    if (w <= 0) return 0;

    // Local foot of the slope for this cross-section (keeps Calle Salvo continuous)
    const [fx, fz] = this.toWorld(mx, FOOT_Z);
    const foot = this.world.getBaseElevation(fx, fz);

    let h;
    if (mz >= FOOT_Z) h = 0;
    else if (mz <= CREST_Z) h = TOP;
    else h = TOP * smoother((FOOT_Z - mz) / (FOOT_Z - CREST_Z));

    // Stair corridor: carve terrain below the stair geometry
    const ax = Math.abs(mx);
    let corridor = 0;
    if (ax < 7.65 && mz > 0.2 && mz < 53.0) {
      corridor = ax <= 7.0 ? 1 : 1 - (ax - 7.0) / 0.65;
      h = lerp(h, Math.min(h, stairEnv(mz) - 0.5), corridor);
    }

    let bump = foot + h - base;
    // Flatten exactly to the model datum around the church terrace & Calle Misión
    const flat = boxWeight(mx, -45, 30, 14) * boxWeight(mz, -66, CREST_Z, 12);
    const free = corridor > 0 ? bump : Math.max(0, bump);
    bump = lerp(free, bump, flat);
    return bump * w;
  }

  /** Called once the GLB is loaded. Returns the scene root of the convento. */
  setupModel(gltf) {
    const world = this.world;
    const model = gltf.scene;
    applyConventoMaterials(model);
    stylizeGLBMaterials(model);

    const [fx, fz] = this.toWorld(0, 51.4);
    this.baseY = world.getBaseElevation(fx, fz);
    model.position.set(this.ox, this.baseY, this.oz);
    model.rotation.y = this.rot;
    model.updateMatrixWorld(true);

    // Replace embedded low-poly trees on Cerro Convento with realistic instanced trees
    if (world.treeSystem) {
      world.treeSystem.replaceEmbeddedTreesInModel(model);
    }

    // --- Walkable collider from the real stair / terrace geometry
    const collider = new WalkableCollider(2.0);
    const cannonParts = { Left: { cheeks: [], barrel: null }, Right: { cheeks: [], barrel: null } };
    let fountainJet = null;

    model.traverse((child) => {
      if (!child.isMesh || !child.visible) return;
      const n = (child.name || '').toLowerCase();
      child.castShadow = true;
      child.receiveShadow = true;
      if (!COLLIDER_EXCLUDE.some((k) => n.includes(k))) collider.addMesh(child);

      const m = /^Cannon_(Left|Right)_(Barrel|Cheek)/.exec(child.name || '');
      if (m) {
        if (m[2] === 'Barrel') cannonParts[m[1]].barrel = child;
        else cannonParts[m[1]].cheeks.push(child);
      }
      if (n === 'fountain_bronze_jet') fountainJet = child;

      const mats = Array.isArray(child.material) ? child.material : [child.material];
      for (const mat of mats) {
        const mn = (mat?.name || '').toLowerCase();
        if ((mn.includes('lamp_glass') || mn.includes('step_light')) && !this._lampMats.includes(mat)) {
          this._lampMats.push(mat);
        }
      }
    });
    collider.build();
    this.collider = collider;
    console.info(`[CerroConvento] collider: ${collider.triCount} tris`);

    // --- Merge everything static (cannon barrels & carriages stay dynamic)
    const dynamicSet = new Set();
    for (const side of Object.values(cannonParts)) {
      if (side.barrel) dynamicSet.add(side.barrel);
      side.cheeks.forEach((c) => dynamicSet.add(c));
    }
    const merged = mergeStaticModel(model, {
      castShadow: true,
      receiveShadow: true,
      freezeMatrices: true,
      filter: (c) => !dynamicSet.has(c),
    });
    merged.position.copy(model.position);
    merged.rotation.copy(model.rotation);
    freezeStaticSubtree(merged);
    world.scene.add(merged);
    this.root = merged;

    // --- Interactive cannons
    this.cannons = new CannonSystem(world, this, merged, cannonParts);

    // --- Pileta: animated water jets
    if (fountainJet) this._buildFountain(fountainJet, model);

    return merged;
  }

  _buildFountain(jet, model) {
    jet.geometry.computeBoundingBox();
    const bb = jet.geometry.boundingBox.clone().applyMatrix4(jet.matrixWorld);
    const top = new THREE.Vector3((bb.min.x + bb.max.x) / 2, bb.max.y, (bb.min.z + bb.max.z) / 2);
    const COUNT = 420;
    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array(COUNT * 3);
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const mat = new THREE.PointsMaterial({
      color: 0xd8ecff,
      size: 0.07,
      transparent: true,
      opacity: 0.75,
      depthWrite: false,
    });
    const pts = new THREE.Points(geo, mat);
    pts.frustumCulled = false;
    pts.userData.noShadow = true;
    this.world.scene.add(pts);
    const seeds = new Float32Array(COUNT * 4);
    for (let i = 0; i < COUNT; i++) {
      const ring = i % 3 === 0 ? 0 : 1; // central jet + ring of arcing jets
      const ang = Math.random() * Math.PI * 2;
      seeds[i * 4] = Math.random();              // phase
      seeds[i * 4 + 1] = ang;
      seeds[i * 4 + 2] = ring;
      seeds[i * 4 + 3] = 0.85 + Math.random() * 0.3;
    }
    this._fountain = { pts, pos, seeds, top, count: COUNT, basin: top.y - 0.25 };
  }

  _updateFountain(elapsed, focusPos) {
    const f = this._fountain;
    if (!f) return;
    const near = Math.hypot(focusPos.x - f.top.x, focusPos.z - f.top.z) < 160;
    f.pts.visible = near && this.root?.visible !== false;
    if (!f.pts.visible) return;
    const g = 9.81;
    for (let i = 0; i < f.count; i++) {
      const phase = f.seeds[i * 4], ang = f.seeds[i * 4 + 1], ring = f.seeds[i * 4 + 2], k = f.seeds[i * 4 + 3];
      const life = ring === 0 ? 1.05 : 0.9;
      const t = ((elapsed / life + phase) % 1) * life;
      let vx = 0, vz = 0, vy;
      if (ring === 0) {
        vy = 5.0 * k; // ~1.3 m central plume
        vx = Math.cos(ang) * 0.12;
        vz = Math.sin(ang) * 0.12;
      } else {
        vy = 3.0 * k;
        vx = Math.cos(ang) * 0.75;
        vz = Math.sin(ang) * 0.75;
      }
      const y = f.top.y + vy * t - 0.5 * g * t * t;
      f.pos[i * 3] = f.top.x + vx * t;
      f.pos[i * 3 + 1] = Math.max(f.basin, y);
      f.pos[i * 3 + 2] = f.top.z + vz * t;
    }
    f.pts.geometry.attributes.position.needsUpdate = true;
  }

  /** High-resolution terrain patch aligned to the model frame. */
  buildTerrainPatch() {
    const world = this.world;
    const p = this.patch;
    const step = 2.5;
    const mkAxis = (a, b, extra) => {
      const out = [];
      for (let v = a; v <= b + 1e-6; v += step) out.push(+v.toFixed(3));
      for (const e of extra) out.push(e);
      out.sort((m, n) => m - n);
      return out.filter((v, i) => i === 0 || v - out[i - 1] > 0.18 || extra.includes(v));
    };
    const xs = mkAxis(p.x0, p.x1, [-7.65, -7.0, 7.0, 7.65]);
    const zs = mkAxis(p.z0, p.z1, [0.2, 1.2, 51.4, 52.5, 53.0]);
    const nx = xs.length, nz = zs.length;
    const positions = new Float32Array(nx * nz * 3);
    const colors = new Float32Array(nx * nz * 3);
    const colUrban = new THREE.Color('#c2bdb5');
    const colGrass = new THREE.Color('#5d8f45');
    const colLawn = new THREE.Color('#6a9a4c');
    const colValley = new THREE.Color('#5a944d');
    const tmp = new THREE.Color();

    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        const mx = xs[i], mz = zs[j];
        const [x, z] = this.toWorld(mx, mz);
        const w = this._weight(mx, Math.min(mz, FOOT_Z));
        const edge = Math.min(mx - p.x0, p.x1 - mx, mz - p.z0, p.z1 - mz) / 12;
        const k = Math.min(w, Math.max(0, Math.min(1, edge)));
        const y = world.getElevation(x, z) + lerp(-0.5, -0.06, k);
        const o = (j * nx + i) * 3;
        positions[o] = x;
        positions[o + 1] = y;
        positions[o + 2] = z;

        tmp.copy(world._isUrbanBlock(x, z) ? colUrban : colValley);
        // Green slopes flanking the escalinata (Plaza P. Manera side & ivy side)
        const slope = boxWeight(mx, -60, 32, 10) * boxWeight(mz, -2, 54, 3);
        // Church yard lawn on the hilltop
        const yard = boxWeight(mx, -46, 24, 8) * boxWeight(mz, -82, -11, 4);
        tmp.lerp(colGrass, slope).lerp(colLawn, yard * (1 - slope));
        colors[o] = tmp.r;
        colors[o + 1] = tmp.g;
        colors[o + 2] = tmp.b;
      }
    }
    const indices = [];
    for (let j = 0; j < nz - 1; j++) {
      for (let i = 0; i < nx - 1; i++) {
        const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1;
        indices.push(a, c, b, b, c, d);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    // Ensure upward-facing winding
    const nrm = geo.attributes.normal;
    let up = 0;
    for (let i = 0; i < nrm.count; i += 97) up += nrm.getY(i);
    if (up < 0) {
      for (let i = 0; i < indices.length; i += 3) [indices[i + 1], indices[i + 2]] = [indices[i + 2], indices[i + 1]];
      geo.setIndex(indices);
      geo.computeVertexNormals();
    }
    const mat = makeToonMaterial({ vertexColors: true, roughness: 0.95, polygonOffset: true, polygonOffsetFactor: 1 });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'cerro_convento_terrain';
    mesh.userData.isGround = true;
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    world.scene.add(mesh);
    this.patchMesh = mesh;
  }

  update(dt, elapsed, isNight, focusPos) {
    if (this._lastNight !== isNight) {
      this._lastNight = isNight;
      for (const m of this._lampMats) {
        if (!m.emissive) continue;
        m.emissive.set(0xffd9a0);
        m.emissiveIntensity = isNight ? 2.6 : 0.0;
        m.needsUpdate = true;
      }
    }
    if (focusPos) this._updateFountain(elapsed, focusPos);
    this.cannons?.update(dt, elapsed);
  }
}
