import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/**
 * OSMCitySystem — Real 1:1 OpenStreetMap Mulchén city generator inspired by
 * Spawn's earth-modded visual pipeline:
 *  - Batched extruded real OSM building footprints with pitched/flat roofs (2 draw calls total)
 *  - Procedural facade texture + emissive night-window map (lights up warmly at dusk/night)
 *  - Instanced sidewalk streetlamps with bloom-ready luminaires + pooled dynamic PointLights
 *  - Real OSM trees + instanced roadside grass tufts along curbs & slopes
 *  - Automatic deduplication against custom Blender landmarks & handcrafted street corridors
 */

const CUSTOM_STREET_RE =
  /an[ií]bal pinto|los carrera|jos[eé] miguel carrera|eckers|jos[eé] joaqu[ií]n p[eé]rez|j\.?\s*j\.?\s*p[eé]rez|condell|salvo|matta|araucarias|los acacios|las palmeras|los sauces|los raul[ií]es|los lingues|los laureles|los coihues|los coig[uü]es|los tilos|los alerces|neruda|andr[eé]s bello|ruk[aá]n/i;

// Authentic Biobío / Mulchén southern-Chilean architectural palettes
const WALL_PALETTE_RES = [
  0xe6dfd3, // Warm off-white stucco
  0xd9ccb8, // Sand cream
  0xc9b8a1, // Warm beige
  0x9aa8b4, // Soft slate blue-grey
  0xa4b09b, // Muted Biobío sage
  0xc48b78, // Soft terracotta
  0xb99d7c, // Weathered pine / ochre
  0xd1d4d8, // Cool light concrete
  0xdfcfc2, // Pale salmon stucco
  0x8f9aa3, // Timber blue-grey
];

const WALL_PALETTE_COM = [
  0xdce0e5, // Light plaster
  0xcfd4d9, // Cool urban grey
  0xe5d8c5, // Commercial cream
  0xb7c2cc, // Slate commercial
  0xc9bba8, // Warm stone
];

const ROOF_PALETTE_RES = [
  0x4f565e, // Dark zinc / charcoal
  0x6b737c, // Galvanized zinc
  0x7c4a3a, // Terracotta / colonial tile
  0x3d4d47, // Deep forest zinc
  0x5a4c45, // Weathered brown-grey
];

const ROOF_PALETTE_FLAT = [
  0x686e75,
  0x575d64,
  0x7a7d80,
];

function hashInt(n) {
  let x = (n | 0) ^ 0x9e3779b9;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967295;
}

function signedArea(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, z1] = pts[i];
    const [x2, z2] = pts[(i + 1) % pts.length];
    a += x1 * z2 - x2 * z1;
  }
  return a * 0.5;
}

export class OSMCitySystem {
  constructor(scene, world) {
    this.scene = scene;
    this.world = world;
    this.data = null;
    this.renderedBuildings = []; // Kept for 2D map rendering
    this.buildingChunks = []; // 250x250m spatial chunks for frustum + shadow culling
    this.wallMat = null;
    this.roofMat = null;
    this.lampBulbMat = null;
    this.lampPositions = [];
    this.dynamicLights = [];
    this._nightBlend = 0;
    this._customSegments = [];
  }

  async loadData() {
    try {
      const res = await fetch('/data/osm_city.json');
      if (!res.ok) return;
      this.data = await res.json();
    } catch (err) {
      console.warn('OSMCitySystem: could not load /data/osm_city.json:', err);
    }
  }

  /**
   * Builds 3D OSM backdrop AFTER all custom Blender landmarks & handcrafted street
   * corridors have loaded, guaranteeing 100% priority and zero overlap with custom models.
   */
  build3D(customModelBoxes = []) {
    if (!this.data) return;
    this.customModelBoxes = customModelBoxes;
    this._buildCustomStreetIndex();
    this._buildProceduralMaterials();
    this._buildOSMBuildings();
    this._buildOSMGreenAndParking();
    this._buildOSMTrees();
    this._buildStreetlamps();
    this._buildRoadsideGrass();
  }

  _buildCustomStreetIndex() {
    this._customSegments = [];
    for (const r of this.world.mapData?.roads || []) {
      if (!r.name || !CUSTOM_STREET_RE.test(r.name) || !r.pts || r.pts.length < 2) continue;
      for (let i = 0; i < r.pts.length - 1; i++) {
        this._customSegments.push([
          r.pts[i][0],
          r.pts[i][1],
          r.pts[i + 1][0],
          r.pts[i + 1][1],
        ]);
      }
    }
  }

  _isNearCustomStreet(x, z, maxDist = 17.5) {
    const limSq = maxDist * maxDist;
    for (let i = 0; i < this._customSegments.length; i++) {
      const [ax, az, bx, bz] = this._customSegments[i];
      const dx = bx - ax;
      const dz = bz - az;
      const lenSq = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / lenSq));
      const px = ax + dx * t;
      const pz = az + dz * t;
      const dSq = (x - px) * (x - px) + (z - pz) * (z - pz);
      if (dSq < limSq) return true;
    }
    return false;
  }

  _overlapsLandmark(cx, cz) {
    // Skip handcrafted Villa La Granja neighborhood (populated by VillaLaGranjaSystem + hero manzana GLB)
    if (cx >= 682 && cx <= 930 && cz >= 942 && cz <= 1288) return true;
    // Skip Condominio Altos de Rukán Etapa 1 & Etapa 2 (100 handcrafted houses + panderetas)
    if (cx >= -382 && cx <= -212 && cz >= 1136 && cz <= 1238) return true;
    if (cx >= -298 && cx <= -142 && cz >= 956 && cz <= 1112) return true;

    for (const lm of this.world.landmarks || []) {
      const pad = Math.max(22, (lm.radius || 20) + 10);
      const dx = cx - lm.x;
      const dz = cz - lm.z;
      if (dx * dx + dz * dz < pad * pad) return true;
    }
    return false;
  }

  _polygonEncroachesRoad(poly, clearance = 0.45) {
    for (let i = 0; i < poly.length; i++) {
      const [ax, az] = poly[i];
      if (this.world.isPointOnDrivableRoad(ax, az, clearance)) return true;
      const [bx, bz] = poly[(i + 1) % poly.length];
      if (Math.hypot(bx - ax, bz - az) > 8.0) {
        if (this.world.isPointOnDrivableRoad((ax + bx) * 0.5, (az + bz) * 0.5, clearance)) {
          return true;
        }
      }
    }
    return false;
  }

  _overlapsCustomModelOrCollider(minX, maxX, minZ, maxZ, pad = 2.5) {
    // 1. Check against exact Box3 footprints of all loaded Blender landmarks
    for (let i = 0; i < (this.customModelBoxes?.length || 0); i++) {
      const b = this.customModelBoxes[i];
      if (maxX >= b.minX - pad && minX <= b.maxX + pad && maxZ >= b.minZ - pad && minZ <= b.maxZ + pad) {
        return true;
      }
    }
    // 2. Check against every collider already registered by custom Blender landmarks & custom streets
    const cs = this.world.cellSize || 40;
    const cx0 = Math.floor((minX - pad) / cs);
    const cx1 = Math.floor((maxX + pad) / cs);
    const cz0 = Math.floor((minZ - pad) / cs);
    const cz1 = Math.floor((maxZ + pad) / cs);
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cz = cz0; cz <= cz1; cz++) {
        const list = this.world.colliders.get(`${cx},${cz}`);
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const b = list[i];
          if (maxX >= b.minX - pad && minX <= b.maxX + pad && maxZ >= b.minZ - pad && minZ <= b.maxZ + pad) {
            return true;
          }
        }
      }
    }
    return false;
  }

  _makeFacadeTextures() {
    const W = 512;
    const H = 512;
    const diffCanvas = document.createElement('canvas');
    diffCanvas.width = W;
    diffCanvas.height = H;
    const ctx = diffCanvas.getContext('2d');

    const emCanvas = document.createElement('canvas');
    emCanvas.width = W;
    emCanvas.height = H;
    const ectx = emCanvas.getContext('2d');

    // Neutral light base so vertex colors tint cleanly
    ctx.fillStyle = '#eceae4';
    ctx.fillRect(0, 0, W, H);
    ectx.fillStyle = '#000000';
    ectx.fillRect(0, 0, W, H);

    // Subtle horizontal siding / stucco bands
    for (let y = 0; y < H; y += 8) {
      ctx.fillStyle = y % 16 === 0 ? 'rgba(0,0,0,0.035)' : 'rgba(255,255,255,0.03)';
      ctx.fillRect(0, y, W, 2);
    }

    // Subtle fine architectural grain
    for (let i = 0; i < 1600; i++) {
      const gx = (i * 73) % W;
      const gy = (i * 137) % H;
      ctx.fillStyle = i % 2 ? 'rgba(0,0,0,0.035)' : 'rgba(255,255,255,0.035)';
      ctx.fillRect(gx, gy, 3, 2);
    }

    // 4 stories x 4 window bays grid (128px per story, 128px per bay)
    const rows = 4;
    const cols = 4;
    const cellW = W / cols;
    const cellH = H / rows;

    for (let r = 0; r < rows; r++) {
      // Subtle floor slab shadow line
      ctx.fillStyle = 'rgba(20, 24, 30, 0.14)';
      ctx.fillRect(0, r * cellH, W, 4);

      for (let c = 0; c < cols; c++) {
        const seed = hashInt(r * 31 + c * 17 + 7);
        const wx = c * cellW + 28;
        const wy = r * cellH + 26;
        const ww = cellW - 56;
        const wh = cellH - 52;

        // Exterior window frame / trim
        ctx.fillStyle = '#d6d4ce';
        ctx.fillRect(wx - 5, wy - 5, ww + 10, wh + 10);

        // Dark reflective glass interior
        const grad = ctx.createLinearGradient(wx, wy, wx, wy + wh);
        grad.addColorStop(0, '#2a3642');
        grad.addColorStop(0.55, '#3b4a59');
        grad.addColorStop(1, '#202933');
        ctx.fillStyle = grad;
        ctx.fillRect(wx, wy, ww, wh);

        // Window mullions (crossbar)
        ctx.fillStyle = '#cfd1cc';
        ctx.fillRect(wx + ww * 0.5 - 2, wy, 4, wh);
        ctx.fillRect(wx, wy + wh * 0.48 - 2, ww, 4);

        // Window sill
        ctx.fillStyle = '#b4b1aa';
        ctx.fillRect(wx - 7, wy + wh + 3, ww + 14, 6);

        // Emissive warm interior window glow (around 62% of windows lit at night, varied warmth)
        if (seed > 0.38) {
          const warmth = seed > 0.75 ? '#ffd48a' : seed > 0.55 ? '#ffbe6b' : '#ffe8be';
          const alpha = 0.55 + (seed - 0.38) * 0.72;
          ectx.save();
          ectx.globalAlpha = Math.min(1.0, alpha);
          ectx.fillStyle = warmth;
          ectx.fillRect(wx + 2, wy + 2, ww - 4, wh - 4);
          // Darken mullions in emissive map so window panes stay crisp!
          ectx.fillStyle = '#000000';
          ectx.fillRect(wx + ww * 0.5 - 2, wy, 4, wh);
          ectx.fillRect(wx, wy + wh * 0.48 - 2, ww, 4);
          ectx.restore();
        }
      }
    }

    // Bottom foundation plinth darkening
    const baseGrad = ctx.createLinearGradient(0, H - 24, 0, H);
    baseGrad.addColorStop(0, 'rgba(30, 32, 36, 0)');
    baseGrad.addColorStop(1, 'rgba(30, 32, 36, 0.28)');
    ctx.fillStyle = baseGrad;
    ctx.fillRect(0, H - 24, W, 24);

    const map = new THREE.CanvasTexture(diffCanvas);
    map.colorSpace = THREE.SRGBColorSpace;
    map.wrapS = THREE.RepeatWrapping;
    map.wrapT = THREE.RepeatWrapping;
    map.anisotropy = 8;

    const emissiveMap = new THREE.CanvasTexture(emCanvas);
    emissiveMap.colorSpace = THREE.SRGBColorSpace;
    emissiveMap.wrapS = THREE.RepeatWrapping;
    emissiveMap.wrapT = THREE.RepeatWrapping;
    emissiveMap.anisotropy = 4;

    return { map, emissiveMap };
  }

  _makeRoofTexture() {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 256;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#e8e8e8';
    ctx.fillRect(0, 0, 256, 256);
    // Corrugated zinc / ribbed roof lines (iconic in southern Chile)
    for (let x = 0; x < 256; x += 8) {
      ctx.fillStyle = 'rgba(0,0,0,0.12)';
      ctx.fillRect(x, 0, 2, 256);
      ctx.fillStyle = 'rgba(255,255,255,0.08)';
      ctx.fillRect(x + 2, 0, 2, 256);
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = 4;
    return tex;
  }

  _buildProceduralMaterials() {
    const { map, emissiveMap } = this._makeFacadeTextures();
    this.wallMat = new THREE.MeshStandardMaterial({
      map,
      emissive: new THREE.Color('#ffcf86'),
      emissiveMap,
      emissiveIntensity: 0.0,
      vertexColors: true,
      roughness: 0.86,
      metalness: 0.02,
      envMapIntensity: 0.85,
    });

    this.roofMat = new THREE.MeshStandardMaterial({
      map: this._makeRoofTexture(),
      vertexColors: true,
      roughness: 0.78,
      metalness: 0.14,
      envMapIntensity: 0.9,
    });
  }

  _buildOSMBuildings() {
    const buildings = this.data?.buildings || [];
    if (!buildings.length) return;

    const CHUNK_SIZE = 250;
    const chunkMap = new Map();
    const getChunk = (x, z) => {
      const cx = Math.floor(x / CHUNK_SIZE);
      const cz = Math.floor(z / CHUNK_SIZE);
      const key = `${cx}_${cz}`;
      let ch = chunkMap.get(key);
      if (!ch) {
        ch = {
          cx,
          cz,
          centerX: (cx + 0.5) * CHUNK_SIZE,
          centerZ: (cz + 0.5) * CHUNK_SIZE,
          wPos: [],
          wNorm: [],
          wUv: [],
          wCol: [],
          wIdx: [],
          wVtx: 0,
          rPos: [],
          rNorm: [],
          rUv: [],
          rCol: [],
          rIdx: [],
          rVtx: 0,
        };
        chunkMap.set(key, ch);
      }
      return ch;
    };

    const tmpColor = new THREE.Color();
    const tmpRoofCol = new THREE.Color();
    const STORY_H = 3.1;
    const BAY_W = 3.6;

    for (let bi = 0; bi < buildings.length; bi++) {
      const b = buildings[bi];
      const pts = b.pts;
      if (!pts || pts.length < 3) continue;

      if (this._overlapsLandmark(b.cx, b.cz)) continue;
      if (this._isNearCustomStreet(b.cx, b.cz, 24.0)) continue;
      if (this.world.isPointOnDrivableRoad(b.cx, b.cz, 1.0)) continue;
      if (this._polygonEncroachesRoad(pts, 0.45)) continue;

      // Ensure consistent winding (counter-clockwise in XZ -> outward normals)
      const area = signedArea(pts);
      const poly = area < 0 ? [...pts].reverse() : pts;

      // Compute ground elevation & bounding box
      let minElev = Infinity;
      let maxElev = -Infinity;
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      let hitsProtected = false;
      for (let i = 0; i < poly.length; i++) {
        const [px, pz] = poly[i];
        if (this._overlapsLandmark(px, pz) || this.world.isPointOnDrivableRoad(px, pz, 0.4)) {
          hitsProtected = true;
          break;
        }
        const e = this.world.getElevation(px, pz);
        if (e < minElev) minElev = e;
        if (e > maxElev) maxElev = e;
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (pz < minZ) minZ = pz;
        if (pz > maxZ) maxZ = pz;
      }
      if (hitsProtected) continue;
      if (this._overlapsCustomModelOrCollider(minX, maxX, minZ, maxZ, 3.0)) continue;

      const ch = getChunk(b.cx, b.cz);
      const { wPos, wNorm, wUv, wCol, wIdx, rPos, rNorm, rUv, rCol, rIdx } = ch;

      const seed = hashInt(b.id || bi * 97 + 13);
      const levels = Math.max(1, b.l || 1);
      const wallH = levels * STORY_H + (seed - 0.5) * 0.45;
      const baseY = minElev - 1.5; // Foundation skirt so sloped lots never float
      const eaveY = maxElev + wallH;

      const isRes = b.k === 'r';
      const wallPalette = isRes ? WALL_PALETTE_RES : WALL_PALETTE_COM;
      const roofPalette = isRes ? ROOF_PALETTE_RES : ROOF_PALETTE_FLAT;

      tmpColor.setHex(wallPalette[Math.floor(seed * wallPalette.length) % wallPalette.length]);
      // Subtle per-building brightness variation so adjacent houses feel distinct
      const shade = 0.92 + hashInt((b.id || bi) * 13 + 5) * 0.14;
      tmpColor.multiplyScalar(shade);

      tmpRoofCol.setHex(roofPalette[Math.floor(hashInt((b.id || bi) * 29 + 3) * roofPalette.length) % roofPalette.length]);

      const uOffset = Math.floor(seed * 4) * 0.25;
      const vRepeat = Math.max(0.25, Math.min(2.0, levels * 0.25));

      // 1. Extruded perimeter walls
      let perimAcc = 0;
      for (let i = 0; i < poly.length; i++) {
        const [ax, az] = poly[i];
        const [bx, bz] = poly[(i + 1) % poly.length];
        const dx = bx - ax;
        const dz = bz - az;
        const segLen = Math.hypot(dx, dz);
        if (segLen < 0.15) continue;

        // Outward normal for CCW polygon in (x, z) where +Y is up
        const nx = dz / segLen;
        const nz = -dx / segLen;

        const u0 = uOffset + perimAcc / (BAY_W * 4);
        const u1 = uOffset + (perimAcc + segLen) / (BAY_W * 4);
        perimAcc += segLen;

        // 4 vertices per wall quad (bottom-A, bottom-B, top-B, top-A)
        wPos.push(
          ax, baseY, az,
          bx, baseY, bz,
          bx, eaveY, bz,
          ax, eaveY, az
        );
        for (let k = 0; k < 4; k++) {
          wNorm.push(nx, 0, nz);
          wCol.push(tmpColor.r, tmpColor.g, tmpColor.b);
        }
        wUv.push(
          u0, 0,
          u1, 0,
          u1, vRepeat,
          u0, vRepeat
        );
        // Outward-facing CCW triangles
        const wVtx = ch.wVtx;
        wIdx.push(wVtx, wVtx + 2, wVtx + 1, wVtx, wVtx + 3, wVtx + 2);
        ch.wVtx += 4;
      }

      // 2. Roof geometry (hipped/pitched for residential homes, flat for commercial/large)
      const spanX = maxX - minX;
      const spanZ = maxZ - minZ;
      const smallSpan = Math.min(spanX, spanZ);
      const usePitched = isRes && poly.length <= 8 && smallSpan >= 3.0 && smallSpan <= 22.0;

      if (usePitched) {
        // Pitched hipped roof converging to building centroid
        const roofRise = Math.min(3.4, Math.max(1.1, smallSpan * 0.22));
        const apexY = eaveY + roofRise;
        const cx = b.cx;
        const cz = b.cz;

        for (let i = 0; i < poly.length; i++) {
          const [ax, az] = poly[i];
          const [bx, bz] = poly[(i + 1) % poly.length];
          // Compute face normal pointing upward & outward
          const ux = bx - ax, uy = 0, uz = bz - az;
          const vx = cx - ax, vy = apexY - eaveY, vz = cz - az;
          let fnx = uy * vz - uz * vy;
          let fny = uz * vx - ux * vz;
          let fnz = ux * vy - uy * vx;
          if (fny < 0) {
            fnx = -fnx; fny = -fny; fnz = -fnz;
          }
          const fl = Math.hypot(fnx, fny, fnz) || 1;
          fnx /= fl; fny /= fl; fnz /= fl;

          rPos.push(ax, eaveY, az, bx, eaveY, bz, cx, apexY, cz);
          for (let k = 0; k < 3; k++) {
            rNorm.push(fnx, fny, fnz);
            rCol.push(tmpRoofCol.r, tmpRoofCol.g, tmpRoofCol.b);
          }
          rUv.push(ax * 0.12, az * 0.12, bx * 0.12, bz * 0.12, cx * 0.12, cz * 0.12);
          const rVtx = ch.rVtx;
          rIdx.push(rVtx, rVtx + 2, rVtx + 1);
          ch.rVtx += 3;
        }
      } else {
        // Triangulated flat roof via THREE.ShapeUtils
        const contour = poly.map(([x, z]) => new THREE.Vector2(x, z));
        const tris = THREE.ShapeUtils.triangulateShape(contour, []);
        const baseR = ch.rVtx;
        for (let i = 0; i < poly.length; i++) {
          const [px, pz] = poly[i];
          rPos.push(px, eaveY + 0.04, pz);
          rNorm.push(0, 1, 0);
          rUv.push(px * 0.1, pz * 0.1);
          rCol.push(tmpRoofCol.r, tmpRoofCol.g, tmpRoofCol.b);
        }
        for (let i = 0; i < tris.length; i++) {
          const [i0, i1, i2] = tris[i];
          rIdx.push(baseR + i0, baseR + i2, baseR + i1);
        }
        ch.rVtx += poly.length;
      }

      // Register lightweight collider for buildings within urban core
      if (Math.abs(b.cx) < 1350 && Math.abs(b.cz) < 1350) {
        this.world._addCollider(minX + 0.35, maxX - 0.35, minZ + 0.35, maxZ - 0.35);
      }

      this.renderedBuildings.push(b);
    }

    this.buildingChunks = [];
    for (const ch of chunkMap.values()) {
      let wallMesh = null;
      let roofMesh = null;

      if (ch.wIdx.length > 0) {
        const wallGeo = new THREE.BufferGeometry();
        wallGeo.setAttribute('position', new THREE.Float32BufferAttribute(ch.wPos, 3));
        wallGeo.setAttribute('normal', new THREE.Float32BufferAttribute(ch.wNorm, 3));
        wallGeo.setAttribute('uv', new THREE.Float32BufferAttribute(ch.wUv, 2));
        wallGeo.setAttribute('color', new THREE.Float32BufferAttribute(ch.wCol, 3));
        wallGeo.setIndex(ch.wIdx);
        wallGeo.computeBoundingSphere();

        wallMesh = new THREE.Mesh(wallGeo, this.wallMat);
        wallMesh.name = `osm_walls_${ch.cx}_${ch.cz}`;
        wallMesh.castShadow = true;
        wallMesh.receiveShadow = true;
        wallMesh.matrixAutoUpdate = false;
        wallMesh.updateMatrix();
        this.scene.add(wallMesh);
      }

      if (ch.rIdx.length > 0) {
        const roofGeo = new THREE.BufferGeometry();
        roofGeo.setAttribute('position', new THREE.Float32BufferAttribute(ch.rPos, 3));
        roofGeo.setAttribute('normal', new THREE.Float32BufferAttribute(ch.rNorm, 3));
        roofGeo.setAttribute('uv', new THREE.Float32BufferAttribute(ch.rUv, 2));
        roofGeo.setAttribute('color', new THREE.Float32BufferAttribute(ch.rCol, 3));
        roofGeo.setIndex(ch.rIdx);
        roofGeo.computeBoundingSphere();

        roofMesh = new THREE.Mesh(roofGeo, this.roofMat);
        roofMesh.name = `osm_roofs_${ch.cx}_${ch.cz}`;
        roofMesh.castShadow = true;
        roofMesh.receiveShadow = true;
        roofMesh.matrixAutoUpdate = false;
        roofMesh.updateMatrix();
        this.scene.add(roofMesh);
      }

      if (wallMesh || roofMesh) {
        this.buildingChunks.push({
          centerX: ch.centerX,
          centerZ: ch.centerZ,
          wallMesh,
          roofMesh,
          visible: true,
          castShadow: true,
        });
      }
    }

    console.log(
      `OSMCitySystem: rendered ${this.renderedBuildings.length} real OpenStreetMap buildings across ${this.buildingChunks.length} spatial chunks (250m).`
    );
  }

  _buildOSMGreenAndParking() {
    const greenAreas = this.data?.greenAreas || [];
    if (!greenAreas.length) return;
    const greenMat = new THREE.MeshStandardMaterial({
      color: '#4c7e47',
      roughness: 0.94,
      metalness: 0.0,
      polygonOffset: true,
      polygonOffsetFactor: 1,
    });
    const geos = [];
    for (const area of greenAreas) {
      if (!area.pts || area.pts.length < 3) continue;
      const shape = new THREE.Shape();
      shape.moveTo(area.pts[0][0], -area.pts[0][1]);
      for (let i = 1; i < area.pts.length; i++) {
        shape.lineTo(area.pts[i][0], -area.pts[i][1]);
      }
      shape.closePath();
      const geo = new THREE.ShapeGeometry(shape);
      geo.rotateX(-Math.PI / 2);
      const pos = geo.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        pos.setY(i, this.world.getElevation(pos.getX(i), pos.getZ(i)) - 0.14);
      }
      geo.computeVertexNormals();
      geos.push(geo);
    }
    if (!geos.length) return;
    const mergedGreen = mergeGeometries(geos, false);
    for (const g of geos) g.dispose();
    if (!mergedGreen) return;
    mergedGreen.computeBoundingSphere();
    const mesh = new THREE.Mesh(mergedGreen, greenMat);
    mesh.name = 'osm_green_areas_merged';
    mesh.userData.isGround = true;
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.scene.add(mesh);
  }

  _buildOSMTrees() {
    const rawTrees = this.data?.trees || [];
    const treePts = [];
    for (const [x, z] of rawTrees) {
      if (this.world.isPointOnDrivableRoad(x, z, 1.5)) continue;
      treePts.push([x, z]);
    }

    // Add organic street trees along secondary/tertiary avenues where sidewalks are wide
    const roads = this.world.mapData?.roads || [];
    for (let ri = 0; ri < roads.length; ri++) {
      const r = roads[ri];
      if (!r.sidewalk || r.sidewalk < 2.1 || r.pts.length < 2) continue;
      if (!['secondary', 'tertiary', 'residential'].includes(r.type)) continue;
      const trims = r.trims || [];
      for (let seg = 0; seg < r.pts.length - 1; seg++) {
        const p0 = r.pts[seg];
        const p1 = r.pts[seg + 1];
        const dx = p1[0] - p0[0];
        const dz = p1[1] - p0[1];
        const segLen = Math.hypot(dx, dz);
        const t0 = (trims[seg] || 0) + 10;
        const t1 = (trims[seg + 1] || 0) + 10;
        if (segLen <= t0 + t1 + 12) continue;

        const ux = dx / segLen;
        const uz = dz / segLen;
        const nx = -uz;
        const nz = ux;
        const off = r.width * 0.5 + r.sidewalk * 0.72;

        for (let d = t0; d < segLen - t1; d += 34) {
          const seed = hashInt(ri * 131 + seg * 23 + Math.floor(d));
          if (seed < 0.52) continue;
          const side = seed > 0.76 ? 1 : -1;
          const tx = p0[0] + ux * d + side * nx * off;
          const tz = p0[1] + uz * d + side * nz * off;
          if (Math.abs(tx) > 1250 || Math.abs(tz) > 1250) continue;
          if (this._overlapsLandmark(tx, tz)) continue;
          if (this.world.isPointOnDrivableRoad(tx, tz, 1.2)) continue;
          treePts.push([tx, tz]);
          if (treePts.length >= 650) break;
        }
        if (treePts.length >= 650) break;
      }
      if (treePts.length >= 650) break;
    }

    if (!treePts.length || !this.world.treeSystem) return;

    for (let i = 0; i < treePts.length; i++) {
      const [tx, tz] = treePts[i];
      const ty = this.world.getElevation(tx, tz);
      const s = 0.78 + hashInt(i * 19 + 3) * 0.48;
      const rot = hashInt(i * 41 + 7) * Math.PI * 2;
      this.world.treeSystem.addTree(tx, ty, tz, {
        height: 7.4 * s,
        rotY: rot,
        kind: i % 4 === 0 ? 'tall' : 'broadleaf',
      });
    }
    this.world.treeSystem.flush();
  }

  _buildStreetlamps() {
    const roads = this.world.mapData?.roads || [];
    const placements = [];
    const MIN_SPACING_SQ = 26 * 26;

    for (let ri = 0; ri < roads.length; ri++) {
      const r = roads[ri];
      if (!r.sidewalk || r.sidewalk < 1.5 || r.pts.length < 2) continue;
      if (!['secondary', 'tertiary', 'residential', 'living_street'].includes(r.type)) continue;
      const trims = r.trims || [];

      for (let seg = 0; seg < r.pts.length - 1; seg++) {
        const p0 = r.pts[seg];
        const p1 = r.pts[seg + 1];
        const dx = p1[0] - p0[0];
        const dz = p1[1] - p0[1];
        const segLen = Math.hypot(dx, dz);
        const t0 = (trims[seg] || 0) + 6;
        const t1 = (trims[seg + 1] || 0) + 6;
        if (segLen <= t0 + t1 + 8) continue;

        const ux = dx / segLen;
        const uz = dz / segLen;
        const nx = -uz;
        const nz = ux;
        const off = r.width * 0.5 + 0.55;

        for (let d = t0; d < segLen - t1; d += 36) {
          const side = (Math.floor(d / 36) + ri) % 2 === 0 ? 1 : -1;
          const lx = p0[0] + ux * d + side * nx * off;
          const lz = p0[1] + uz * d + side * nz * off;
          if (Math.abs(lx) > 1050 || Math.abs(lz) > 1050) continue;
          if (this.world.isPointOnDrivableRoad(lx, lz, 0.35)) continue;

          // Avoid clustering too tightly near intersections
          let tooClose = false;
          for (let j = Math.max(0, placements.length - 30); j < placements.length; j++) {
            const dx2 = lx - placements[j].x;
            const dz2 = lz - placements[j].z;
            if (dx2 * dx2 + dz2 * dz2 < MIN_SPACING_SQ) {
              tooClose = true;
              break;
            }
          }
          if (tooClose) continue;

          const yaw = Math.atan2(-side * nx, -side * nz);
          placements.push({ x: lx, z: lz, yaw, nx: -side * nx, nz: -side * nz });
          if (placements.length >= 420) break;
        }
        if (placements.length >= 420) break;
      }
      if (placements.length >= 420) break;
    }

    if (!placements.length) return;

    const poleGeo = new THREE.CylinderGeometry(0.065, 0.11, 5.8, 6);
    const armGeo = new THREE.BoxGeometry(0.09, 0.09, 1.35);
    const poleMat = new THREE.MeshStandardMaterial({
      color: '#2c3138',
      roughness: 0.55,
      metalness: 0.72,
    });

    const bulbGeo = new THREE.SphereGeometry(0.24, 8, 6);
    this.lampBulbMat = new THREE.MeshStandardMaterial({
      color: '#fff4dc',
      emissive: new THREE.Color('#ffbe66'),
      emissiveIntensity: 0.15,
      roughness: 0.2,
      metalness: 0.0,
    });

    const poles = new THREE.InstancedMesh(poleGeo, poleMat, placements.length);
    const arms = new THREE.InstancedMesh(armGeo, poleMat, placements.length);
    const bulbs = new THREE.InstancedMesh(bulbGeo, this.lampBulbMat, placements.length);
    poles.castShadow = false;
    arms.castShadow = false;
    bulbs.userData.noShadow = true;

    const dummy = new THREE.Object3D();
    for (let i = 0; i < placements.length; i++) {
      const p = placements[i];
      const y = this.world.getElevation(p.x, p.z) + 0.2;

      dummy.position.set(p.x, y + 2.9, p.z);
      dummy.rotation.set(0, p.yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      poles.setMatrixAt(i, dummy.matrix);

      dummy.position.set(p.x + p.nx * 0.62, y + 5.75, p.z + p.nz * 0.62);
      dummy.rotation.set(0, p.yaw, 0);
      dummy.updateMatrix();
      arms.setMatrixAt(i, dummy.matrix);

      const bx = p.x + p.nx * 1.2;
      const by = y + 5.62;
      const bz = p.z + p.nz * 1.2;
      dummy.position.set(bx, by, bz);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1.15, 0.72, 1.15);
      dummy.updateMatrix();
      bulbs.setMatrixAt(i, dummy.matrix);

      this.lampPositions.push({ x: bx, y: by - 0.3, z: bz });
    }
    poles.instanceMatrix.needsUpdate = true;
    arms.instanceMatrix.needsUpdate = true;
    bulbs.instanceMatrix.needsUpdate = true;
    this.scene.add(poles, arms, bulbs);

    // Dynamic pool of 6 warm streetlamp PointLights that follow the player at night
    for (let i = 0; i < 6; i++) {
      const light = new THREE.PointLight('#ffbe6b', 0, 26, 1.6);
      light.castShadow = false;
      light.visible = false;
      this.scene.add(light);
      this.dynamicLights.push(light);
    }
  }

  _buildRoadsideGrass() {
    // Instanced crossed grass tufts along sidewalks & slopes (signature Spawn earth-modded detail)
    const tuftPts = [];
    const roads = this.world.mapData?.roads || [];
    for (let ri = 0; ri < roads.length; ri++) {
      const r = roads[ri];
      if (!r.sidewalk || r.pts.length < 2) continue;
      for (let seg = 0; seg < r.pts.length - 1; seg++) {
        const p0 = r.pts[seg];
        const p1 = r.pts[seg + 1];
        const dx = p1[0] - p0[0];
        const dz = p1[1] - p0[1];
        const segLen = Math.hypot(dx, dz);
        if (segLen < 14) continue;
        const ux = dx / segLen;
        const uz = dz / segLen;
        const nx = -uz;
        const nz = ux;
        const off = r.width * 0.5 + r.sidewalk + 0.35;

        for (let d = 8; d < segLen - 8; d += 11) {
          const s = hashInt(ri * 79 + seg * 17 + Math.floor(d));
          if (s < 0.58) continue;
          const side = s > 0.79 ? 1 : -1;
          const gx = p0[0] + ux * d + side * nx * off;
          const gz = p0[1] + uz * d + side * nz * off;
          if (Math.abs(gx) > 950 || Math.abs(gz) > 950) continue;
          if (this.world.isPointOnDrivableRoad(gx, gz, 0.8)) continue;
          tuftPts.push([gx, gz]);
          if (tuftPts.length >= 1100) break;
        }
        if (tuftPts.length >= 1100) break;
      }
      if (tuftPts.length >= 1100) break;
    }

    if (!tuftPts.length) return;

    // Create crossed 2-plane tuft geometry (4 triangles per tuft)
    const gPos = [
      -0.38, 0, 0,  0.38, 0, 0,  0.22, 0.55, 0,  -0.22, 0.55, 0,
      0, 0, -0.38,  0, 0, 0.38,  0, 0.55, 0.22,  0, 0.55, -0.22,
    ];
    const gNorm = [
      0, 1, 0,  0, 1, 0,  0, 1, 0,  0, 1, 0,
      0, 1, 0,  0, 1, 0,  0, 1, 0,  0, 1, 0,
    ];
    const gIdx = [0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7];
    const grassGeo = new THREE.BufferGeometry();
    grassGeo.setAttribute('position', new THREE.Float32BufferAttribute(gPos, 3));
    grassGeo.setAttribute('normal', new THREE.Float32BufferAttribute(gNorm, 3));
    grassGeo.setIndex(gIdx);

    const grassMat = new THREE.MeshStandardMaterial({
      color: '#ffffff',
      roughness: 0.92,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });

    const mesh = new THREE.InstancedMesh(grassGeo, grassMat, tuftPts.length);
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.userData.noShadow = true;

    const palette = [
      new THREE.Color('#5b7a44'),
      new THREE.Color('#6b874b'),
      new THREE.Color('#8a8c54'), // Dry Biobío straw-green accent
      new THREE.Color('#4d6b3c'),
    ];
    const dummy = new THREE.Object3D();
    for (let i = 0; i < tuftPts.length; i++) {
      const [gx, gz] = tuftPts[i];
      const gy = this.world.getElevation(gx, gz);
      const sc = 0.65 + hashInt(i * 37 + 11) * 0.75;
      dummy.position.set(gx, gy + 0.05, gz);
      dummy.rotation.set(0, hashInt(i * 13 + 2) * Math.PI, 0);
      dummy.scale.set(sc, sc * (0.8 + hashInt(i * 23) * 0.5), sc);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      mesh.setColorAt(i, palette[i % palette.length]);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    this.scene.add(mesh);
  }

  update(dt, isNight, focusPos) {
    // Distance + shadow culling across 250m OSM building chunks
    if (focusPos && this.buildingChunks.length) {
      for (let i = 0; i < this.buildingChunks.length; i++) {
        const ch = this.buildingChunks[i];
        const dx = focusPos.x - ch.centerX;
        const dz = focusPos.z - ch.centerZ;
        const dSq = dx * dx + dz * dz;
        const vis = dSq <= 860 * 860;
        const shd = vis && dSq <= 245 * 245;

        if (ch.visible !== vis) {
          ch.visible = vis;
          if (ch.wallMesh) ch.wallMesh.visible = vis;
          if (ch.roofMesh) ch.roofMesh.visible = vis;
        }
        if (ch.castShadow !== shd) {
          ch.castShadow = shd;
          if (ch.wallMesh) ch.wallMesh.castShadow = shd;
          if (ch.roofMesh) ch.roofMesh.castShadow = shd;
        }
      }
    }

    const targetNight = isNight ? 1.0 : 0.0;
    this._nightBlend += (targetNight - this._nightBlend) * Math.min(1, dt * 4.0);

    if (this.wallMat) {
      this.wallMat.emissiveIntensity = this._nightBlend * 1.25;
    }
    if (this.lampBulbMat) {
      this.lampBulbMat.emissiveIntensity = 0.15 + this._nightBlend * 4.6;
    }

    // Reposition pooled warm streetlamp PointLights to the 6 nearest lamps around player at night
    const showLights = this._nightBlend > 0.05 && focusPos && this.lampPositions.length > 0;
    if (!showLights) {
      for (let i = 0; i < this.dynamicLights.length; i++) {
        this.dynamicLights[i].visible = false;
      }
      return;
    }

    const best = [];
    for (let i = 0; i < this.lampPositions.length; i++) {
      const lp = this.lampPositions[i];
      const dx = lp.x - focusPos.x;
      const dz = lp.z - focusPos.z;
      const dSq = dx * dx + dz * dz;
      if (dSq > 110 * 110) continue;
      if (best.length < this.dynamicLights.length) {
        best.push({ lp, dSq });
        best.sort((a, b) => a.dSq - b.dSq);
      } else if (dSq < best[best.length - 1].dSq) {
        best[best.length - 1] = { lp, dSq };
        best.sort((a, b) => a.dSq - b.dSq);
      }
    }

    for (let i = 0; i < this.dynamicLights.length; i++) {
      const light = this.dynamicLights[i];
      if (i < best.length) {
        const { lp } = best[i];
        light.position.set(lp.x, lp.y, lp.z);
        light.intensity = 18.0 * this._nightBlend;
        light.visible = true;
      } else {
        light.visible = false;
      }
    }
  }
}
