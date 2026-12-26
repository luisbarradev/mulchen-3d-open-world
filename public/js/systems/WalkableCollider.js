import * as THREE from 'three';

/**
 * WalkableCollider — triangle-soup collider for walkable Blender landmarks
 * (escalinatas, descansos, terrazas, muros, barandas).
 *
 * - Triangles stored in world space and bucketed in a 2D XZ grid (cellSize m).
 * - groundHeight(): highest upward-facing surface under (x,z) below maxY
 *   (lets the player climb real stair geometry step by step).
 * - pushOutSpheres(): horizontal push-out against walls / risers / railings
 *   using closest-point-on-triangle tests (natural sliding along walls).
 */
export class WalkableCollider {
  constructor(cellSize = 2.0) {
    this.cellSize = cellSize;
    this._tris = [];          // flat numbers while building
    this._ny = [];            // normal.y per triangle
    this.cells = new Map();
    this.triCount = 0;
    this.minX = Infinity; this.maxX = -Infinity;
    this.minZ = Infinity; this.maxZ = -Infinity;
    this._stamp = 1;
    this._a = new THREE.Vector3();
    this._b = new THREE.Vector3();
    this._c = new THREE.Vector3();
  }

  addMesh(mesh) {
    const geo = mesh.geometry;
    const pos = geo?.attributes?.position;
    if (!pos) return;
    mesh.updateWorldMatrix(true, false);
    const m = mesh.matrixWorld;
    const idx = geo.index;
    const count = idx ? idx.count : pos.count;
    const a = this._a, b = this._b, c = this._c;
    for (let i = 0; i + 2 < count; i += 3) {
      const i0 = idx ? idx.getX(i) : i;
      const i1 = idx ? idx.getX(i + 1) : i + 1;
      const i2 = idx ? idx.getX(i + 2) : i + 2;
      a.fromBufferAttribute(pos, i0).applyMatrix4(m);
      b.fromBufferAttribute(pos, i1).applyMatrix4(m);
      c.fromBufferAttribute(pos, i2).applyMatrix4(m);
      this._addTri(a, b, c);
    }
  }

  _addTri(a, b, c) {
    const ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z;
    const vx = c.x - a.x, vy = c.y - a.y, vz = c.z - a.z;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-8) return; // degenerate
    ny /= len;
    const id = this.triCount++;
    this._tris.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    this._ny.push(ny);

    const minX = Math.min(a.x, b.x, c.x), maxX = Math.max(a.x, b.x, c.x);
    const minZ = Math.min(a.z, b.z, c.z), maxZ = Math.max(a.z, b.z, c.z);
    this.minX = Math.min(this.minX, minX); this.maxX = Math.max(this.maxX, maxX);
    this.minZ = Math.min(this.minZ, minZ); this.maxZ = Math.max(this.maxZ, maxZ);
    const cs = this.cellSize;
    const cx0 = Math.floor(minX / cs), cx1 = Math.floor(maxX / cs);
    const cz0 = Math.floor(minZ / cs), cz1 = Math.floor(maxZ / cs);
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cz = cz0; cz <= cz1; cz++) {
        const key = cx * 73856093 ^ cz * 19349663;
        let arr = this.cells.get(key);
        if (!arr) { arr = []; this.cells.set(key, arr); }
        arr.push(id);
      }
    }
  }

  build() {
    this.tris = new Float32Array(this._tris);
    this.ny = new Float32Array(this._ny);
    this.marks = new Uint32Array(this.triCount);
    this._tris = null;
    this._ny = null;
    for (const [k, arr] of this.cells) this.cells.set(k, Int32Array.from(arr));
    return this;
  }

  _cell(cx, cz) {
    return this.cells.get(cx * 73856093 ^ cz * 19349663);
  }

  contains(x, z, margin = 0) {
    return x >= this.minX - margin && x <= this.maxX + margin && z >= this.minZ - margin && z <= this.maxZ + margin;
  }

  /** Highest upward-facing surface at (x,z) whose height is <= maxY. Returns -Infinity if none. */
  groundHeight(x, z, maxY) {
    if (!this.tris || !this.contains(x, z)) return -Infinity;
    const list = this._cell(Math.floor(x / this.cellSize), Math.floor(z / this.cellSize));
    if (!list) return -Infinity;
    const T = this.tris;
    let best = -Infinity;
    for (let k = 0; k < list.length; k++) {
      const t = list[k];
      if (this.ny[t] < 0.3) continue; // walls / downward faces
      const o = t * 9;
      const ax = T[o], ay = T[o + 1], az = T[o + 2];
      const bx = T[o + 3], by = T[o + 4], bz = T[o + 5];
      const cx = T[o + 6], cy = T[o + 7], cz = T[o + 8];
      // 2D barycentric in XZ
      const v0x = cx - ax, v0z = cz - az;
      const v1x = bx - ax, v1z = bz - az;
      const v2x = x - ax, v2z = z - az;
      const den = v0x * v1z - v1x * v0z;
      if (Math.abs(den) < 1e-10) continue;
      const u = (v2x * v1z - v1x * v2z) / den;
      const v = (v0x * v2z - v2x * v0z) / den;
      if (u < -1e-4 || v < -1e-4 || u + v > 1.0001) continue;
      const y = ay + u * (cy - ay) + v * (by - ay);
      if (y <= maxY && y > best) best = y;
    }
    return best;
  }

  /**
   * Pushes a vertical stack of spheres (at feetY + heights[i], radius r) out of
   * steep triangles, horizontally only. Returns {x, z, collided}.
   */
  pushOut(x, feetY, z, r, heights) {
    if (!this.tris || !this.contains(x, z, r + 0.5)) return { x, z, collided: false };
    let px = x, pz = z;
    let collided = false;
    const cs = this.cellSize;
    const T = this.tris;
    const q = { x: 0, y: 0, z: 0 };
    for (let iter = 0; iter < 2; iter++) {
      const stamp = ++this._stamp;
      if (stamp > 4e9) { this.marks.fill(0); this._stamp = 1; }
      const cx0 = Math.floor((px - r) / cs), cx1 = Math.floor((px + r) / cs);
      const cz0 = Math.floor((pz - r) / cs), cz1 = Math.floor((pz + r) / cs);
      for (let cx = cx0; cx <= cx1; cx++) {
        for (let cz = cz0; cz <= cz1; cz++) {
          const list = this._cell(cx, cz);
          if (!list) continue;
          for (let k = 0; k < list.length; k++) {
            const t = list[k];
            if (this.marks[t] === this._stamp) continue;
            this.marks[t] = this._stamp;
            if (Math.abs(this.ny[t]) > 0.72) continue; // floors & ceilings never push sideways
            const o = t * 9;
            for (let h = 0; h < heights.length; h++) {
              const sy = feetY + heights[h];
              const tminY = Math.min(T[o + 1], T[o + 4], T[o + 7]);
              const tmaxY = Math.max(T[o + 1], T[o + 4], T[o + 7]);
              if (sy + r < tminY || sy - r > tmaxY) continue;
              closestPointOnTriangle(px, sy, pz, T, o, q);
              const dx = px - q.x, dy = sy - q.y, dz = pz - q.z;
              const d2 = dx * dx + dy * dy + dz * dz;
              if (d2 >= r * r) continue;
              const hl = Math.hypot(dx, dz);
              if (hl < 1e-5) continue;
              // horizontal push so the sphere just touches the triangle
              const need = Math.sqrt(Math.max(0, r * r - dy * dy)) - hl;
              if (need <= 0) continue;
              px += (dx / hl) * need;
              pz += (dz / hl) * need;
              collided = true;
            }
          }
        }
      }
    }
    return { x: px, z: pz, collided };
  }

  /** Segment raycast (for cannonballs). Returns t in [0,1] of first hit or -1. */
  segmentHit(x0, y0, z0, x1, y1, z1) {
    if (!this.tris) return -1;
    const minX = Math.min(x0, x1), maxX = Math.max(x0, x1);
    const minZ = Math.min(z0, z1), maxZ = Math.max(z0, z1);
    if (maxX < this.minX || minX > this.maxX || maxZ < this.minZ || minZ > this.maxZ) return -1;
    const cs = this.cellSize;
    const stamp = ++this._stamp;
    const T = this.tris;
    const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
    let best = -1;
    for (let cx = Math.floor(minX / cs); cx <= Math.floor(maxX / cs); cx++) {
      for (let cz = Math.floor(minZ / cs); cz <= Math.floor(maxZ / cs); cz++) {
        const list = this._cell(cx, cz);
        if (!list) continue;
        for (let k = 0; k < list.length; k++) {
          const t = list[k];
          if (this.marks[t] === stamp) continue;
          this.marks[t] = stamp;
          const o = t * 9;
          // Möller–Trumbore
          const e1x = T[o + 3] - T[o], e1y = T[o + 4] - T[o + 1], e1z = T[o + 5] - T[o + 2];
          const e2x = T[o + 6] - T[o], e2y = T[o + 7] - T[o + 1], e2z = T[o + 8] - T[o + 2];
          const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
          const det = e1x * px + e1y * py + e1z * pz;
          if (Math.abs(det) < 1e-9) continue;
          const inv = 1 / det;
          const sx = x0 - T[o], sy = y0 - T[o + 1], sz = z0 - T[o + 2];
          const u = (sx * px + sy * py + sz * pz) * inv;
          if (u < 0 || u > 1) continue;
          const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
          const v = (dx * qx + dy * qy + dz * qz) * inv;
          if (v < 0 || u + v > 1) continue;
          const tt = (e2x * qx + e2y * qy + e2z * qz) * inv;
          if (tt >= 0 && tt <= 1 && (best < 0 || tt < best)) best = tt;
        }
      }
    }
    return best;
  }
}

// Ericson, Real-Time Collision Detection — closest point on triangle to point p
function closestPointOnTriangle(px, py, pz, T, o, out) {
  const ax = T[o], ay = T[o + 1], az = T[o + 2];
  const bx = T[o + 3], by = T[o + 4], bz = T[o + 5];
  const cx = T[o + 6], cy = T[o + 7], cz = T[o + 8];
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) { out.x = ax; out.y = ay; out.z = az; return; }
  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) { out.x = bx; out.y = by; out.z = bz; return; }
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    out.x = ax + abx * v; out.y = ay + aby * v; out.z = az + abz * v; return;
  }
  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) { out.x = cx; out.y = cy; out.z = cz; return; }
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    out.x = ax + acx * w; out.y = ay + acy * w; out.z = az + acz * w; return;
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    out.x = bx + (cx - bx) * w; out.y = by + (cy - by) * w; out.z = bz + (cz - bz) * w; return;
  }
  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  out.x = ax + abx * v + acx * w;
  out.y = ay + aby * v + acy * w;
  out.z = az + abz * v + acz * w;
}
