import * as THREE from 'three';
import { getAssetLoader } from './systems/AssetLoader.js';
import { GeographicCoordinateSystem } from './systems/GeographicCoordinateSystem.js';
import { LandmarkRegistry, CATEGORY_COLORS } from './systems/LandmarkRegistry.js';
import { CondominioRukanSystem } from './systems/CondominioRukanSystem.js';
import { VillaLaGranjaSystem } from './systems/VillaLaGranjaSystem.js';
import { AvenidaMattaSystem } from './systems/AvenidaMattaSystem.js';
import { LasAraucariasSystem } from './systems/LasAraucariasSystem.js';
import { AnibalPintoStreetSystem } from './systems/AnibalPintoStreetSystem.js';
import { CalleSalvoSystem } from './systems/CalleSalvoSystem.js';
import { CalleLosCarreraSystem } from './systems/CalleLosCarreraSystem.js';
import { CalleEckersStreetSystem } from './systems/CalleEckersStreetSystem.js';
import { CalleJJPerezStreetSystem } from './systems/CalleJJPerezStreetSystem.js';
import { CalleCondellStreetSystem } from './systems/CalleCondellStreetSystem.js';
import { CerroConventoSystem } from './systems/CerroConventoSystem.js';
import { OSMCitySystem } from './systems/OSMCitySystem.js';
import { TreeSystem } from './systems/TreeSystem.js';
import { updateBuildingWindowGlow } from './systems/PBRRenderPipeline.js';
import {
  makeToonMaterial,
  stylizeGLBMaterials,
  createStylizedWaterMaterial,
} from './systems/ToonShaderSystem.js';
import { mergeStaticModel, freezeStaticSubtree } from './systems/MeshOptimizer.js';

export { CATEGORY_COLORS };

export class MulchenWorld {
  constructor(scene) {
    this.scene = scene;
    this.geo = new GeographicCoordinateSystem(-37.720033, -72.244289);
    this.registry = new LandmarkRegistry(this.geo);

    this.mapData = null;
    this.elevData = null;
    this.landmarks = [];
    this.loadedCount = 0;
    this.colliders = new Map();
    this.cellSize = 40;
    this.roadGrid = new Map();
    this.roadCellSize = 40;
    this.namedRoadSegments = [];
    this.landmarkGroups = new Map();
    this._beaconInst = null;
    this._beaconMeta = [];
    this._beaconDummy = new THREE.Object3D();
    this.waterMaterial = createStylizedWaterMaterial();
    this.swayCrowns = null;
    this.condominioRukan = null;
    this.villaLaGranja = null;
    this.avenidaMatta = null;
    this.lasAraucarias = null;
    this.cerroConvento = null;
    this.osmCity = null;
    this.treeSystem = new TreeSystem(scene);
    this.customModelBoxes = [];
    this.walkableColliders = [];
    this._lastFocus = null;
    this.onCerroConventoReady = null;
  }

  async init(onProgress) {
    onProgress?.(10, 'Cargando coordenadas UTM 18S, red vial 1:1, árboles realistas y relieve DEM...');
    const [mapRes, elevRes, landmarks] = await Promise.all([
      fetch('/data/mulchen_map.json').then((r) => r.json()),
      fetch('/data/elevation.json').then((r) => r.json()),
      this.registry.load('/data/landmarks.json'),
      this.treeSystem.load(),
    ]);
    this.mapData = mapRes;
    this.elevData = elevRes;
    this.landmarks = landmarks;

    const conventoLm = this.landmarks.find((l) => l.cerroConvento);
    if (conventoLm) {
      this.cerroConvento = new CerroConventoSystem(this, conventoLm);
    }

    onProgress?.(30, 'Esculpiendo relieve real cel-shaded y ríos Bureo y Mulchén...');
    this._buildTerrainAndHills();
    this._buildRivers();

    onProgress?.(55, 'Construyendo 384 calles reales con veredas, soleras y luminarias...');
    this._buildParks();
    this._buildRoads();
    this._buildRoadSpatialIndex();

    onProgress?.(78, 'Trazando 517 intersecciones y 1.772 pasos peatonales...');
    this._buildIntersectionsAndCrosswalks();
    // Plaza de Armas now loads as full 1:1 Blender GLB (plaza_de_armas_mulchen.glb)
    this._addCollider(-4.8, 4.8, -4.8, 4.8);

    onProgress?.(86, 'Cargando mapa real de OpenStreetMap (huellas y áreas verdes)...');
    this.osmCity = new OSMCitySystem(this.scene, this);
    await this.osmCity.loadData();

    onProgress?.(92, 'Preparando 34 modelos 3D emblemáticos de Mulchén (incl. parques y plazas)...');
    this._buildLandmarkMarkers();
  }

  gpsFromXZ(x, z) {
    return this.geo.worldXZToGPS(x, z);
  }

  utmFromXZ(x, z) {
    return this.geo.worldXZToUTM(x, z);
  }

  getBaseElevation(x, z) {
    if (!this.elevData) return 0;
    const { gridN, halfSpan, step, heights } = this.elevData;
    const fx = (x + halfSpan) / step;
    const fz = (z + halfSpan) / step;
    const ix = Math.max(0, Math.min(gridN - 2, Math.floor(fx)));
    const iz = Math.max(0, Math.min(gridN - 2, Math.floor(fz)));
    const tx = Math.max(0, Math.min(1, fx - ix));
    const tz = Math.max(0, Math.min(1, fz - iz));

    const h00 = heights[iz * gridN + ix];
    const h10 = heights[iz * gridN + ix + 1];
    const h01 = heights[(iz + 1) * gridN + ix];
    const h11 = heights[(iz + 1) * gridN + ix + 1];

    const h0 = h00 + (h10 - h00) * tx;
    const h1 = h01 + (h11 - h01) * tx;
    return h0 + (h1 - h0) * tz;
  }

  getElevation(x, z) {
    const base = this.getBaseElevation(x, z);
    if (!this.cerroConvento) return base;
    return base + this.cerroConvento.delta(x, z, base);
  }

  getWalkableHeight(x, z, maxY) {
    let best = -Infinity;
    for (let i = 0; i < this.walkableColliders.length; i++) {
      const h = this.walkableColliders[i].groundHeight(x, z, maxY);
      if (h > best) best = h;
    }
    return best;
  }

  resolveWalkableCollision(x, feetY, z, radius, heights = [0.9, 1.38]) {
    let rx = x;
    let rz = z;
    let collided = false;
    for (let i = 0; i < this.walkableColliders.length; i++) {
      const r = this.walkableColliders[i].pushOut(rx, feetY, rz, radius, heights);
      rx = r.x;
      rz = r.z;
      if (r.collided) collided = true;
    }
    return { x: rx, z: rz, collided };
  }

  getAltitudeASL(x, z) {
    const base = this.elevData?.baseElevationASL ?? 130;
    return base + this.getElevation(x, z);
  }

  getTerrainNormal(x, z, target = null) {
    const eps = 2.0;
    const hL = this.getElevation(x - eps, z);
    const hR = this.getElevation(x + eps, z);
    const hD = this.getElevation(x, z - eps);
    const hU = this.getElevation(x, z + eps);
    const out = target || new THREE.Vector3();
    return out.set(hL - hR, 2 * eps, hD - hU).normalize();
  }

  _buildRoadSpatialIndex() {
    this.roadGrid.clear();
    const DRIVABLE = new Set([
      'motorway',
      'secondary',
      'tertiary',
      'residential',
      'living_street',
      'unclassified',
      'service',
    ]);
    const cs = this.roadCellSize;
    for (const r of this.mapData?.roads || []) {
      if (!DRIVABLE.has(r.type) || !r.pts || r.pts.length < 2) continue;
      const halfW = (r.width || 7.5) * 0.5;
      for (let i = 0; i < r.pts.length - 1; i++) {
        const ax = r.pts[i][0], az = r.pts[i][1];
        const bx = r.pts[i + 1][0], bz = r.pts[i + 1][1];
        const seg = { ax, az, bx, bz, halfW, name: r.name || r.type };
        const pad = halfW + 4;
        const cx0 = Math.floor((Math.min(ax, bx) - pad) / cs);
        const cx1 = Math.floor((Math.max(ax, bx) + pad) / cs);
        const cz0 = Math.floor((Math.min(az, bz) - pad) / cs);
        const cz1 = Math.floor((Math.max(az, bz) + pad) / cs);
        for (let cx = cx0; cx <= cx1; cx++) {
          for (let cz = cz0; cz <= cz1; cz++) {
            const key = `${cx},${cz}`;
            let arr = this.roadGrid.get(key);
            if (!arr) {
              arr = [];
              this.roadGrid.set(key, arr);
            }
            arr.push(seg);
          }
        }
      }
    }
  }

  /**
   * Returns true if world point (x, z) is within `clearance` meters of any drivable road carriageway.
   */
  isPointOnDrivableRoad(x, z, clearance = 0.5) {
    const cs = this.roadCellSize;
    const cx0 = Math.floor((x - clearance - 6) / cs);
    const cx1 = Math.floor((x + clearance + 6) / cs);
    const cz0 = Math.floor((z - clearance - 6) / cs);
    const cz1 = Math.floor((z + clearance + 6) / cs);
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cz = cz0; cz <= cz1; cz++) {
        const list = this.roadGrid.get(`${cx},${cz}`);
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const s = list[i];
          const dx = s.bx - s.ax, dz = s.bz - s.az;
          const lenSq = dx * dx + dz * dz || 1;
          const t = Math.max(0, Math.min(1, ((x - s.ax) * dx + (z - s.az) * dz) / lenSq));
          const px = s.ax + dx * t;
          const pz = s.az + dz * t;
          const lim = s.halfW + clearance;
          if ((x - px) * (x - px) + (z - pz) * (z - pz) < lim * lim) {
            return true;
          }
        }
      }
    }
    return false;
  }

  /**
   * Exact 2D segment-to-AABB squared distance check against the road spatial grid.
   * Guarantees zero large or diagonal colliders can ever straddle a drivable street
   * between sample points.
   */
  _segmentIntersectsExpandedAABB(ax, az, bx, bz, minX, maxX, minZ, maxZ) {
    // Quick slab reject
    if (Math.max(ax, bx) < minX || Math.min(ax, bx) > maxX) return false;
    if (Math.max(az, bz) < minZ || Math.min(az, bz) > maxZ) return false;
    // Liang-Barsky parametric segment-AABB clip
    const dx = bx - ax;
    const dz = bz - az;
    let t0 = 0;
    let t1 = 1;
    const clip = (p, q) => {
      if (Math.abs(p) < 1e-9) return q >= 0;
      const r = q / p;
      if (p < 0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
      return true;
    };
    return (
      clip(-dx, ax - minX) &&
      clip(dx, maxX - ax) &&
      clip(-dz, az - minZ) &&
      clip(dz, maxZ - az)
    );
  }

  /**
   * Returns true if an axis-aligned box overlaps any drivable road carriageway (+ clearance).
   */
  isBoxOnDrivableRoad(minX, maxX, minZ, maxZ, clearance = 0.4) {
    const cs = this.roadCellSize;
    const pad = clearance + 6;
    const cx0 = Math.floor((minX - pad) / cs);
    const cx1 = Math.floor((maxX + pad) / cs);
    const cz0 = Math.floor((minZ - pad) / cs);
    const cz1 = Math.floor((maxZ + pad) / cs);
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cz = cz0; cz <= cz1; cz++) {
        const list = this.roadGrid.get(`${cx},${cz}`);
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const s = list[i];
          const lim = s.halfW + clearance;
          if (
            this._segmentIntersectsExpandedAABB(
              s.ax,
              s.az,
              s.bx,
              s.bz,
              minX - lim,
              maxX + lim,
              minZ - lim,
              maxZ + lim
            )
          ) {
            return true;
          }
        }
      }
    }
    return false;
  }

  /**
   * Returns true if an oriented building footprint (front pivot at (x,z), width 2*halfW,
   * extending -2*halfD along local -Z, rotated by rotY) overlaps any drivable road.
   */
  isFootprintOnDrivableRoad(x, z, halfW, halfD, rotY, clearance = 0.5) {
    const cosR = Math.cos(rotY);
    const sinR = Math.sin(rotY);
    const samples = [
      [0, 0],
      [-halfW, 0], [halfW, 0],
      [0, -halfD],
      [-halfW, -halfD], [halfW, -halfD],
      [-halfW, -halfD * 2], [halfW, -halfD * 2],
      [0, -halfD * 2],
    ];
    for (let i = 0; i < samples.length; i++) {
      const lx = samples[i][0];
      const lz = samples[i][1];
      const wx = x + lx * cosR + lz * sinR;
      const wz = z - lx * sinR + lz * cosR;
      if (this.isPointOnDrivableRoad(wx, wz, clearance)) return true;
    }
    return false;
  }

  _addCollider(minX, maxX, minZ, maxZ) {
    // Guard: never register an invisible obstacle inside a drivable street!
    if (this.roadGrid.size > 0) {
      const cx = (minX + maxX) * 0.5;
      const cz = (minZ + maxZ) * 0.5;
      // If the center itself sits on a drivable road, reject this collider completely
      if (this.isPointOnDrivableRoad(cx, cz, 0.2)) return;

      // Iteratively shrink edges that encroach on a drivable road (keeps sidewalks/buildings solid, streets 100% clear)
      let x0 = minX, x1 = maxX, z0 = minZ, z1 = maxZ;
      for (let iter = 0; iter < 5; iter++) {
        if (!this.isBoxOnDrivableRoad(x0, x1, z0, z1, 0.35)) break;
        const hx = (x1 - x0) * 0.5;
        const hz = (z1 - z0) * 0.5;
        if (hx < 0.8 || hz < 0.8) return;
        // Shrink only the encroaching side(s) toward center
        const midX = (x0 + x1) * 0.5;
        const midZ = (z0 + z1) * 0.5;
        const hitW = this.isPointOnDrivableRoad(x0, midZ, 0.35) || this.isPointOnDrivableRoad(x0, z0, 0.35) || this.isPointOnDrivableRoad(x0, z1, 0.35);
        const hitE = this.isPointOnDrivableRoad(x1, midZ, 0.35) || this.isPointOnDrivableRoad(x1, z0, 0.35) || this.isPointOnDrivableRoad(x1, z1, 0.35);
        const hitN = this.isPointOnDrivableRoad(midX, z0, 0.35) || this.isPointOnDrivableRoad(x0, z0, 0.35) || this.isPointOnDrivableRoad(x1, z0, 0.35);
        const hitS = this.isPointOnDrivableRoad(midX, z1, 0.35) || this.isPointOnDrivableRoad(x0, z1, 0.35) || this.isPointOnDrivableRoad(x1, z1, 0.35);
        if (hitW) x0 = Math.min(midX - 0.5, x0 + Math.max(1.2, hx * 0.35));
        if (hitE) x1 = Math.max(midX + 0.5, x1 - Math.max(1.2, hx * 0.35));
        if (hitN) z0 = Math.min(midZ - 0.5, z0 + Math.max(1.2, hz * 0.35));
        if (hitS) z1 = Math.max(midZ + 0.5, z1 - Math.max(1.2, hz * 0.35));
        if (!hitW && !hitE && !hitN && !hitS) {
          x0 += hx * 0.25; x1 -= hx * 0.25;
          z0 += hz * 0.25; z1 -= hz * 0.25;
        }
      }
      if (this.isBoxOnDrivableRoad(x0, x1, z0, z1, 0.2)) return;
      minX = x0; maxX = x1; minZ = z0; maxZ = z1;
    }

    const box = { minX, maxX, minZ, maxZ };
    const cx0 = Math.floor(minX / this.cellSize);
    const cx1 = Math.floor(maxX / this.cellSize);
    const cz0 = Math.floor(minZ / this.cellSize);
    const cz1 = Math.floor(maxZ / this.cellSize);
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cz = cz0; cz <= cz1; cz++) {
        const key = `${cx},${cz}`;
        let arr = this.colliders.get(key);
        if (!arr) {
          arr = [];
          this.colliders.set(key, arr);
        }
        arr.push(box);
      }
    }
  }

  resolveCircleCollision(x, z, radius) {
    let rx = x;
    let rz = z;
    const cx0 = Math.floor((rx - radius - 2) / this.cellSize);
    const cx1 = Math.floor((rx + radius + 2) / this.cellSize);
    const cz0 = Math.floor((rz - radius - 2) / this.cellSize);
    const cz1 = Math.floor((rz + radius + 2) / this.cellSize);
    let collided = false;

    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cz = cz0; cz <= cz1; cz++) {
        const list = this.colliders.get(`${cx},${cz}`);
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const b = list[i];
          const closestX = Math.max(b.minX, Math.min(rx, b.maxX));
          const closestZ = Math.max(b.minZ, Math.min(rz, b.maxZ));
          const dx = rx - closestX;
          const dz = rz - closestZ;
          const distSq = dx * dx + dz * dz;
          if (distSq < radius * radius) {
            collided = true;
            if (distSq > 1e-6) {
              const dist = Math.sqrt(distSq);
              const push = radius - dist;
              rx += (dx / dist) * push;
              rz += (dz / dist) * push;
            }
          }
        }
      }
    }
    return { x: rx, z: rz, collided };
  }

  getNearestStreet(x, z) {
    let bestName = 'Mulchén';
    let bestDistSq = 120 * 120;
    for (let i = 0; i < this.namedRoadSegments.length; i++) {
      const s = this.namedRoadSegments[i];
      const dx = x - s.mx;
      const dz = z - s.mz;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestName = s.name;
      }
    }
    return bestName;
  }

  getNearestRoadPoint(x, z) {
    let best = { x, z };
    let bestDistSq = Infinity;
    for (const r of this.mapData?.roads || []) {
      if (['footway', 'path', 'cycleway', 'motorway'].includes(r.type)) continue;
      for (let i = 0; i < r.pts.length - 1; i++) {
        const ax = r.pts[i][0], az = r.pts[i][1];
        const bx = r.pts[i + 1][0], bz = r.pts[i + 1][1];
        const dx = bx - ax, dz = bz - az;
        const lenSq = dx * dx + dz * dz || 1;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / lenSq));
        const px = ax + dx * t;
        const pz = az + dz * t;
        const dSq = (x - px) ** 2 + (z - pz) ** 2;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          best = { x: px, z: pz };
        }
      }
    }
    return best;
  }

  getNearestLandmark(x, z) {
    return this.registry.getNearest(x, z);
  }

  _isUrbanBlock(x, z) {
    const mask = this.mapData?.urbanMask;
    if (!mask) return Math.hypot(x, z) < 950;
    const fx = (x + mask.halfSpan) / mask.step;
    const fz = (z + mask.halfSpan) / mask.step;
    const ix = Math.max(0, Math.min(mask.gridN - 1, Math.round(fx)));
    const iz = Math.max(0, Math.min(mask.gridN - 1, Math.round(fz)));
    return mask.cells[iz * mask.gridN + ix] === 1;
  }

  _buildTerrainAndHills() {
    const size = 3400;
    const segs = 136;
    const geo = new THREE.PlaneGeometry(size, size, segs, segs);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position;
    const colors = new Float32Array(pos.count * 3);
    // Google Maps Satellite calibrated: paved/concrete urban blocks inside Mulchén,
    // lush green along riverbanks, parks, and outer Biobío agricultural valley
    const colUrbanLot = new THREE.Color('#c2bdb5'); // Warm concrete/paved urban block ground
    const colValley = new THREE.Color('#5a944d');   // Lush Biobío green grass
    const colHill = new THREE.Color('#477a45');     // Slopes & hills
    const colCrest = new THREE.Color('#ba6c33');    // Warm ochre high ridges
    const tmp = new THREE.Color();

    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const y = this.getElevation(x, z);
      // Keep terrain 55cm below road datum; depress further inside the high-res Cerro Convento patch
      const drop = this.cerroConvento?.insidePatch(x, z, 6) ? 2.4 : 0.55;
      pos.setY(i, y - drop);

      if (this._isUrbanBlock(x, z)) {
        tmp.copy(colUrbanLot);
      } else if (y > 22) {
        tmp.copy(colHill).lerp(colCrest, Math.min(0.45, (y - 22) / 55));
      } else if (y > 6) {
        tmp.copy(colValley).lerp(colHill, Math.min(1, (y - 6) / 18));
      } else {
        tmp.copy(colValley);
      }
      colors[i * 3] = tmp.r;
      colors[i * 3 + 1] = tmp.g;
      colors[i * 3 + 2] = tmp.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();

    const mat = makeToonMaterial({
      vertexColors: true,
      bands: 4,
      polygonOffset: true,
      polygonOffsetFactor: 2,
    });
    const terrain = new THREE.Mesh(geo, mat);
    terrain.name = 'terrain_ground';
    terrain.userData.isGround = true;
    terrain.castShadow = false;
    terrain.receiveShadow = true;
    this.scene.add(terrain);

    if (this.cerroConvento) {
      this.cerroConvento.buildTerrainPatch();
    }

    // Distant Biobío mountain ridges (no shadow casting)
    const hillMat = makeToonMaterial({ color: '#4c7651', roughness: 0.94 });
    const hillGeo = new THREE.ConeGeometry(460, 175, 7);
    const hillCount = 36;
    const hills = new THREE.InstancedMesh(hillGeo, hillMat, hillCount);
    hills.userData.noShadow = true;
    hills.castShadow = false;
    hills.receiveShadow = false;
    const dummy = new THREE.Object3D();
    for (let i = 0; i < hillCount; i++) {
      const angle = (i / hillCount) * Math.PI * 2;
      const dist = 2300 + (i % 3) * 320;
      const hx = Math.cos(angle) * dist;
      const hz = Math.sin(angle) * dist;
      const baseH = this.getElevation(hx, hz);
      dummy.position.set(hx, baseH + 42 + (i % 4) * 18, hz);
      dummy.scale.set(1.3 + (i % 3) * 0.4, 0.8 + (i % 5) * 0.25, 1.3 + (i % 2) * 0.4);
      dummy.rotation.y = angle;
      dummy.updateMatrix();
      hills.setMatrixAt(i, dummy.matrix);
    }
    this.scene.add(hills);
  }

  _subdividePts(pts, maxStep = 14) {
    const out = [pts[0]];
    for (let i = 1; i < pts.length; i++) {
      const p0 = pts[i - 1];
      const p1 = pts[i];
      const dist = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
      const steps = Math.max(1, Math.ceil(dist / maxStep));
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        out.push([p0[0] + (p1[0] - p0[0]) * t, p0[1] + (p1[1] - p0[1]) * t]);
      }
    }
    return out;
  }

  _buildRibbonGeometry(polylines, yOffsetDefault, uvTile = 12, addSkirts = false) {
    const positions = [];
    const normals = [];
    const uvs = [];
    const indices = [];
    let vOffset = 0;

    for (const line of polylines) {
      if (!line.pts || line.pts.length < 2) continue;
      // Extend endpoints slightly (+0.30m) so consecutive OSM ways overlap seamlessly with ZERO cracks
      const rawPts = line.pts.map((p) => [p[0], p[1]]);
      if (rawPts.length >= 2 && addSkirts) {
        const dx0 = rawPts[1][0] - rawPts[0][0];
        const dz0 = rawPts[1][1] - rawPts[0][1];
        const l0 = Math.hypot(dx0, dz0);
        if (l0 > 0.5) {
          rawPts[0] = [rawPts[0][0] - (dx0 / l0) * 0.3, rawPts[0][1] - (dz0 / l0) * 0.3];
        }
        const n = rawPts.length - 1;
        const dx1 = rawPts[n][0] - rawPts[n - 1][0];
        const dz1 = rawPts[n][1] - rawPts[n - 1][1];
        const l1 = Math.hypot(dx1, dz1);
        if (l1 > 0.5) {
          rawPts[n] = [rawPts[n][0] + (dx1 / l1) * 0.3, rawPts[n][1] + (dz1 / l1) * 0.3];
        }
      }

      const pts = this._subdividePts(rawPts, 6);
      const halfW = line.width * 0.5;
      const yOff = line.yOffset !== undefined ? line.yOffset : yOffsetDefault;

      let distAcc = 0;
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        let dx = 0, dz = 0;
        if (i === 0) {
          dx = pts[1][0] - p[0];
          dz = pts[1][1] - p[1];
        } else if (i === pts.length - 1) {
          dx = p[0] - pts[i - 1][0];
          dz = p[1] - pts[i - 1][1];
        } else {
          const dx1 = p[0] - pts[i - 1][0];
          const dz1 = p[1] - pts[i - 1][1];
          const len1 = Math.hypot(dx1, dz1) || 1;
          const dx2 = pts[i + 1][0] - p[0];
          const dz2 = pts[i + 1][1] - p[1];
          const len2 = Math.hypot(dx2, dz2) || 1;
          dx = dx1 / len1 + dx2 / len2;
          dz = dz1 / len1 + dz2 / len2;
        }
        const len = Math.hypot(dx, dz) || 1;
        const nx = -dz / len;
        const nz = dx / len;

        if (i > 0) distAcc += Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]);

        const lx = p[0] - nx * halfW;
        const lz = p[1] - nz * halfW;
        const rx = p[0] + nx * halfW;
        const rz = p[1] + nz * halfW;

        // Sample exact left & right terrain elevations so sloped roads NEVER dip below uphill terrain!
        const ly = this.getElevation(lx, lz) + yOff;
        const ry = this.getElevation(rx, rz) + yOff;

        positions.push(lx, ly, lz, rx, ry, rz);
        normals.push(0, 1, 0, 0, 1, 0);
        uvs.push(0, distAcc / uvTile, 1, distAcc / uvTile);

        if (i < pts.length - 1) {
          const a = vOffset + i * 2;
          // Correct CCW winding facing +Y UP!
          indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
        }
      }
      vOffset += pts.length * 2;

      // Add vertical side skirts down to terrain (-0.70m) so sloped roads never float
      if (addSkirts) {
        const skirtDrop = 0.72;
        for (const sideSign of [-1, 1]) {
          for (let i = 0; i < pts.length; i++) {
            const p = pts[i];
            let dx = 0, dz = 0;
            if (i === 0) { dx = pts[1][0] - p[0]; dz = pts[1][1] - p[1]; }
            else if (i === pts.length - 1) { dx = p[0] - pts[i - 1][0]; dz = p[1] - pts[i - 1][1]; }
            else { dx = pts[i + 1][0] - pts[i - 1][0]; dz = pts[i + 1][1] - pts[i - 1][1]; }
            const len = Math.hypot(dx, dz) || 1;
            const nx = -dz / len;
            const nz = dx / len;
            const ex = p[0] + sideSign * nx * halfW;
            const ez = p[1] + sideSign * nz * halfW;
            const ey = this.getElevation(ex, ez) + yOff;
            positions.push(ex, ey, ez, ex, ey - skirtDrop, ez);
            normals.push(sideSign * nx, 0, sideSign * nz, sideSign * nx, 0, sideSign * nz);
            uvs.push(0, 0, 0, 1);
            if (i < pts.length - 1) {
              const a = vOffset + i * 2;
              if (sideSign > 0) indices.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
              else indices.push(a, a + 2, a + 1, a + 2, a + 3, a + 1);
            }
          }
          vOffset += pts.length * 2;
        }
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    // Keep explicit upward (0,1,0) road/sidewalk normals & outward skirt/curb normals
    return geo;
  }

  /**
   * Builds real 3D raised concrete sidewalks (veredas + 15cm vertical soleras/curbs)
   * on BOTH sides of each urban road segment, trimmed cleanly at intersections so
   * sidewalks NEVER cross perpendicular streets!
   */
  _buildRaisedSidewalks(roads) {
    const positions = [];
    const normals = [];
    const uvs = [];
    const indices = [];
    let vOffset = 0;

    const topYOff = 0.21;   // 15cm above the +0.06 calzada (exact Street View solera height!)
    const botYOff = -0.42;  // Extends safely into terrain

    for (const r of roads) {
      if (!r.sidewalk || r.sidewalk <= 0 || r.pts.length < 2) continue;
      const halfRoad = r.width * 0.5;
      const swW = r.sidewalk;
      const trims = r.trims || [];

      // Process each segment between consecutive OSM nodes independently with intersection trimming
      for (let seg = 0; seg < r.pts.length - 1; seg++) {
        const p0 = r.pts[seg];
        const p1 = r.pts[seg + 1];
        const dx = p1[0] - p0[0];
        const dz = p1[1] - p0[1];
        const segLen = Math.hypot(dx, dz);
        const tStart = trims[seg] || 0;
        const tEnd = trims[seg + 1] || 0;
        if (segLen <= tStart + tEnd + 1.5) continue;

        const ux = dx / segLen;
        const uz = dz / segLen;
        const nx = -uz;
        const nz = ux;

        const sp0 = [p0[0] + ux * tStart, p0[1] + uz * tStart];
        const sp1 = [p1[0] - ux * tEnd, p1[1] - uz * tEnd];
        const sub = this._subdividePts([sp0, sp1], 6);

        for (const side of [-1, 1]) {
          const innerOff = halfRoad;
          const outerOff = halfRoad + swW;
          let dAcc = 0;

          // 1. Top surface of raised sidewalk (exact edge elevations so curbs hug cross-slopes!)
          for (let i = 0; i < sub.length; i++) {
            const p = sub[i];
            if (i > 0) dAcc += Math.hypot(p[0] - sub[i - 1][0], p[1] - sub[i - 1][1]);
            const ix = p[0] + side * nx * innerOff;
            const iz = p[1] + side * nz * innerOff;
            const ox = p[0] + side * nx * outerOff;
            const oz = p[1] + side * nz * outerOff;
            const iy = this.getElevation(ix, iz) + topYOff;
            const oy = this.getElevation(ox, oz) + topYOff;

            if (side > 0) {
              positions.push(ix, iy, iz, ox, oy, oz);
              uvs.push(0, dAcc / 4, 1, dAcc / 4);
            } else {
              positions.push(ox, oy, oz, ix, iy, iz);
              uvs.push(1, dAcc / 4, 0, dAcc / 4);
            }
            normals.push(0, 1, 0, 0, 1, 0);
            if (i < sub.length - 1) {
              const a = vOffset + i * 2;
              // Correct CCW winding facing +Y UP!
              indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
            }
          }
          vOffset += sub.length * 2;

          // 2. Vertical inner curb wall (solera facing the street)
          for (let i = 0; i < sub.length; i++) {
            const p = sub[i];
            const ix = p[0] + side * nx * innerOff;
            const iz = p[1] + side * nz * innerOff;
            const baseE = this.getElevation(ix, iz);
            positions.push(ix, baseE + topYOff, iz, ix, baseE + 0.03, iz);
            normals.push(-side * nx, 0, -side * nz, -side * nx, 0, -side * nz);
            uvs.push(0, 0, 0, 0.25);
            if (i < sub.length - 1) {
              const a = vOffset + i * 2;
              if (side > 0) indices.push(a, a + 2, a + 1, a + 2, a + 3, a + 1);
              else indices.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
            }
          }
          vOffset += sub.length * 2;

          // 3. Outer skirt wall down to terrain (-0.65m)
          for (let i = 0; i < sub.length; i++) {
            const p = sub[i];
            const ox = p[0] + side * nx * outerOff;
            const oz = p[1] + side * nz * outerOff;
            const baseE = this.getElevation(ox, oz);
            positions.push(ox, baseE + topYOff, oz, ox, baseE - 0.65, oz);
            normals.push(side * nx, 0, side * nz, side * nx, 0, side * nz);
            uvs.push(1, 0, 1, 1);
            if (i < sub.length - 1) {
              const a = vOffset + i * 2;
              if (side > 0) indices.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
              else indices.push(a, a + 2, a + 1, a + 2, a + 3, a + 1);
            }
          }
          vOffset += sub.length * 2;
        }
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    // Keep explicit upward (0,1,0) road/sidewalk normals & outward skirt/curb normals
    return geo;
  }

  _buildRivers() {
    if (!this.mapData.rivers?.length) return;

    // 1. Lush green riparian grass corridor along both banks (safely below gravel & water!)
    const greenBanks = this.mapData.rivers.map((r) => ({ ...r, width: r.width + 58, yOffset: -0.36 }));
    const bankMesh = new THREE.Mesh(
      this._buildRibbonGeometry(greenBanks, -0.36, 24),
      makeToonMaterial({ color: '#4c8f4b', roughness: 0.92 })
    );
    bankMesh.userData.isGround = true;
    bankMesh.castShadow = false;
    bankMesh.receiveShadow = true;
    this.scene.add(bankMesh);

    // 2. Sandy / gravelly riverbar edges
    const gravelBars = this.mapData.rivers.map((r) => ({ ...r, width: r.width + 16, yOffset: -0.28 }));
    const gravelMesh = new THREE.Mesh(
      this._buildRibbonGeometry(gravelBars, -0.28, 16),
      makeToonMaterial({ color: '#d9c4a9', roughness: 0.92 })
    );
    gravelMesh.userData.isGround = true;
    gravelMesh.castShadow = false;
    gravelMesh.receiveShadow = true;
    this.scene.add(gravelMesh);

    // 3. Animated water surface (Río Bureo 42m & Río Mulchén 22m) well above banks!
    const riverGeo = this._buildRibbonGeometry(this.mapData.rivers, -0.06, 24);
    this.waterMaterial.polygonOffset = true;
    this.waterMaterial.polygonOffsetFactor = -1;
    const riverMesh = new THREE.Mesh(riverGeo, this.waterMaterial);
    riverMesh.userData.noShadow = true;
    this.scene.add(riverMesh);

    // 4. Instanced realistic riparian tree belts along Río Bureo & Río Mulchén
    const trees = this.mapData.riparianTrees || [];
    if (trees.length && this.treeSystem) {
      for (let i = 0; i < trees.length; i++) {
        const [tx, tz] = trees[i];
        const ty = this.getElevation(tx, tz);
        const s = 0.85 + ((i * 13) % 10) * 0.06;
        const height = 9.0 * s;
        this.treeSystem.addTree(tx, ty, tz, {
          height,
          rotY: (i * 1.7) % 6.28,
          kind: i % 3 === 0 ? 'broadleaf' : 'tall',
        });
      }
      this.treeSystem.flush();
    }
  }

  _buildParks() {
    const grassMat = makeToonMaterial({ color: '#4d9650', bands: 3 });
    const pitchMat = makeToonMaterial({ color: '#3ea357', bands: 3 });

    for (const park of this.mapData.parks || []) {
      if (park.pts.length < 3) continue;
      const shape = new THREE.Shape();
      shape.moveTo(park.pts[0][0], -park.pts[0][1]);
      for (let i = 1; i < park.pts.length; i++) {
        shape.lineTo(park.pts[i][0], -park.pts[i][1]);
      }
      shape.closePath();
      const geo = new THREE.ShapeGeometry(shape);
      geo.rotateX(-Math.PI / 2);

      const pos = geo.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        // Safely below road elevation (+0.06) so parks NEVER poke through adjacent streets!
        pos.setY(i, this.getElevation(pos.getX(i), pos.getZ(i)) - 0.08);
      }
      geo.computeVertexNormals();

      const mesh = new THREE.Mesh(geo, park.type === 'pitch' ? pitchMat : grassMat);
      mesh.userData.isGround = true;
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      this.scene.add(mesh);
    }
  }

  _buildRoads() {
    const asphaltRoads = [];
    const concreteRoads = [];
    const unpavedRoads = [];
    const footways = [];
    const sidewalks = [];

    for (const r of this.mapData.roads) {
      if (r.name) {
        for (let i = 0; i < r.pts.length - 1; i++) {
          this.namedRoadSegments.push({
            name: r.name,
            mx: (r.pts[i][0] + r.pts[i + 1][0]) * 0.5,
            mz: (r.pts[i][1] + r.pts[i + 1][1]) * 0.5,
          });
        }
      }

      const bridgeBoost = r.bridge ? 0.28 : 0.0;
      if (r.type === 'pedestrian') {
        // Pedestrian promenades (e.g. Aníbal Pinto -> Plaza P. Manera -> Misión) sit flush with paved streets
        concreteRoads.push({ ...r, yOffset: 0.058 + bridgeBoost });
      } else if (['footway', 'path', 'cycleway'].includes(r.type)) {
        // Keep Plaza footways below road level (+0.035 vs +0.06) so they NEVER draw over street intersections!
        footways.push({ ...r, yOffset: 0.035 + bridgeBoost });
      } else if (r.surface === 'unpaved') {
        unpavedRoads.push({ ...r, yOffset: 0.04 + bridgeBoost });
      } else if (r.surface === 'concrete') {
        concreteRoads.push({ ...r, yOffset: 0.06 + bridgeBoost });
      } else {
        asphaltRoads.push({ ...r, yOffset: 0.065 + bridgeBoost });
      }
    }

    // 1. Real 3D Raised Concrete Sidewalks (veredas + 15cm soleras) trimmed cleanly at intersections!
    const swGeo = this._buildRaisedSidewalks(this.mapData.roads);
    const swMat = makeToonMaterial({ map: this._makeSidewalkTexture(), roughness: 0.88 });
    const swMesh = new THREE.Mesh(swGeo, swMat);
    swMesh.userData.isGround = true;
    swMesh.castShadow = false;
    swMesh.receiveShadow = true;
    this.scene.add(swMesh);

    // 2. Asphalt avenues (Ruta 5, Bypass, Camino a Mulchén) with skirts
    if (asphaltRoads.length) {
      const mGeo = this._buildRibbonGeometry(asphaltRoads, 0.065, 14, true);
      const mMat = makeToonMaterial({ map: this._makeRoadTexture('asphalt'), roughness: 0.84 });
      const mMesh = new THREE.Mesh(mGeo, mMat);
      mMesh.userData.isGround = true;
      mMesh.castShadow = false;
      mMesh.receiveShadow = true;
      this.scene.add(mMesh);
    }

    // 3. Street View-calibrated Mulchén concrete slab roads (hormigón) with skirts
    if (concreteRoads.length) {
      const cGeo = this._buildRibbonGeometry(concreteRoads, 0.06, 9, true);
      const cMat = makeToonMaterial({ map: this._makeRoadTexture('concrete'), roughness: 0.88 });
      const cMesh = new THREE.Mesh(cGeo, cMat);
      cMesh.userData.isGround = true;
      cMesh.castShadow = false;
      cMesh.receiveShadow = true;
      this.scene.add(cMesh);
    }

    // 4. Unpaved rural tracks
    if (unpavedRoads.length) {
      const uGeo = this._buildRibbonGeometry(unpavedRoads, 0.04, 10, true);
      const uMat = makeToonMaterial({ map: this._makeRoadTexture('unpaved'), roughness: 0.94 });
      const uMesh = new THREE.Mesh(uGeo, uMat);
      uMesh.userData.isGround = true;
      uMesh.castShadow = false;
      uMesh.receiveShadow = true;
      this.scene.add(uMesh);
    }

    if (footways.length) {
      const fGeo = this._buildRibbonGeometry(footways, 0.035, 4, false);
      const fMat = makeToonMaterial({ color: '#e6dfd4', roughness: 0.9 });
      const fMesh = new THREE.Mesh(fGeo, fMat);
      fMesh.userData.isGround = true;
      fMesh.castShadow = false;
      fMesh.receiveShadow = true;
      this.scene.add(fMesh);
    }
  }

  _buildIntersectionsAndCrosswalks() {
    // Seamless concrete & asphalt caps at EVERY intersection (536) AND every bend (165) -> ZERO cuts!
    const allCaps = [...(this.mapData.intersections || []), ...(this.mapData.joints || [])];
    const concreteCaps = allCaps.filter((c) => c.surface !== 'asphalt');
    const asphaltCaps = allCaps.filter((c) => c.surface === 'asphalt');

    const buildCaps = (list, colorHex, yOff) => {
      if (!list.length) return;
      // Flat CircleGeometry (zero vertical lip shadow!) blended flush with the road surface
      const padGeo = new THREE.CircleGeometry(1, 20);
      padGeo.rotateX(-Math.PI / 2);
      const padMat = makeToonMaterial({
        color: colorHex,
        bands: 3,
        polygonOffset: true,
        polygonOffsetFactor: -1,
      });
      const padInst = new THREE.InstancedMesh(padGeo, padMat, list.length);
      padInst.userData.isGround = true;
      padInst.castShadow = false;
      padInst.receiveShadow = true;

      const dummy = new THREE.Object3D();
      const up = new THREE.Vector3(0, 1, 0);
      const quat = new THREE.Quaternion();

      for (let i = 0; i < list.length; i++) {
        const it = list[i];
        const y = this.getElevation(it.x, it.z) + yOff;
        quat.setFromUnitVectors(up, this.getTerrainNormal(it.x, it.z));
        dummy.position.set(it.x, y, it.z);
        dummy.quaternion.copy(quat);
        dummy.scale.set(it.r, 1, it.r);
        dummy.updateMatrix();
        padInst.setMatrixAt(i, dummy.matrix);
      }
      padInst.instanceMatrix.needsUpdate = true;
      this.scene.add(padInst);
    };

    // Exact sRGB-matched concrete tone so intersection caps blend seamlessly into concrete slab roads
    buildCaps(concreteCaps, '#686e77', 0.056);
    buildCaps(asphaltCaps, '#262b33', 0.062);

    const cws = this.mapData.crosswalks || [];
    if (cws.length) {
      const cwGeo = new THREE.PlaneGeometry(1, 1);
      cwGeo.rotateX(-Math.PI / 2);
      const cwMat = makeToonMaterial({
        map: this._makeCrosswalkTexture(),
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -4,
      });
      const cwInst = new THREE.InstancedMesh(cwGeo, cwMat, cws.length);
      cwInst.userData.isGround = true;
      cwInst.castShadow = false;
      cwInst.receiveShadow = true;

      const dummy = new THREE.Object3D();
      const up = new THREE.Vector3(0, 1, 0);
      const slopeQ = new THREE.Quaternion();
      const yawQ = new THREE.Quaternion();

      for (let i = 0; i < cws.length; i++) {
        const c = cws[i];
        const y = this.getElevation(c.x, c.z) + 0.115;
        slopeQ.setFromUnitVectors(up, this.getTerrainNormal(c.x, c.z));
        yawQ.setFromAxisAngle(up, Math.atan2(c.dx, c.dz));
        dummy.position.set(c.x, y, c.z);
        dummy.quaternion.copy(slopeQ).multiply(yawQ);
        dummy.scale.set(c.width, 1, c.depth + 1.6);
        dummy.updateMatrix();
        cwInst.setMatrixAt(i, dummy.matrix);
      }
      cwInst.instanceMatrix.needsUpdate = true;
      this.scene.add(cwInst);
    }
  }

  _makeRoadTexture(surfaceType) {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 256;
    const ctx = c.getContext('2d');

    if (surfaceType === 'unpaved') {
      // Compacted Chilean dirt / gravel track
      ctx.fillStyle = '#9c7853';
      ctx.fillRect(0, 0, 256, 256);
      ctx.fillStyle = '#856343';
      ctx.fillRect(38, 0, 44, 256);
      ctx.fillRect(174, 0, 44, 256);
      for (let i = 0; i < 600; i++) {
        ctx.fillStyle = i % 2 ? 'rgba(253,227,208,0.18)' : 'rgba(62,36,17,0.2)';
        ctx.fillRect(Math.random() * 256, Math.random() * 256, 3, 3);
      }
    } else if (surfaceType === 'concrete') {
      // Street View-calibrated Mulchén concrete slabs (medium-slate hormigón for crisp white crosswalk contrast!)
      ctx.fillStyle = '#686e77';
      ctx.fillRect(0, 0, 256, 256);
      for (let i = 0; i < 650; i++) {
        ctx.fillStyle = i % 2 ? 'rgba(255,255,255,0.06)' : 'rgba(19,22,26,0.08)';
        ctx.fillRect(Math.random() * 256, Math.random() * 256, 4, 4);
      }
      // Crisp longitudinal & transverse slab expansion joints
      ctx.fillStyle = 'rgba(19, 22, 26, 0.45)';
      ctx.fillRect(0, 126, 256, 3);
      ctx.fillRect(126, 0, 3, 256);
      // Curb gutter shading
      ctx.fillStyle = '#484d55';
      ctx.fillRect(0, 0, 8, 256);
      ctx.fillRect(248, 0, 8, 256);
      // Crisp white dashed lane divider
      ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
      ctx.fillRect(124, 18, 8, 96);
    } else {
      // Main asphalt avenues
      ctx.fillStyle = '#262b33';
      ctx.fillRect(0, 0, 256, 256);
      ctx.fillStyle = '#13161a';
      ctx.fillRect(0, 0, 9, 256);
      ctx.fillRect(247, 0, 9, 256);
      ctx.fillStyle = 'rgba(213, 217, 223, 0.58)';
      ctx.fillRect(11, 0, 4, 256);
      ctx.fillRect(241, 0, 4, 256);
      ctx.fillStyle = '#faac72';
      ctx.fillRect(125, 16, 6, 112);
    }

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = 8;
    return tex;
  }

  _makeSidewalkTexture() {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 256;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#d5d9df'; // GitHits Neutral light concrete
    ctx.fillRect(0, 0, 256, 256);

    ctx.strokeStyle = 'rgba(74, 78, 86, 0.25)';
    ctx.lineWidth = 2;
    for (let y = 0; y < 256; y += 64) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(256, y);
      ctx.stroke();
    }
    ctx.fillStyle = '#abb2bf';
    ctx.fillRect(0, 0, 10, 256);
    ctx.fillRect(246, 0, 10, 256);

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = 4;
    return tex;
  }

  _makeCrosswalkTexture() {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 256;
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, 256, 256);

    ctx.fillStyle = '#ffffff';
    const stripes = 7;
    const margin = 12;
    const usable = 256 - margin * 2;
    const step = usable / stripes;
    const barW = step * 0.56;
    for (let i = 0; i < stripes; i++) {
      ctx.fillRect(margin + i * step + (step - barW) * 0.5, 18, barW, 154);
    }
    ctx.fillStyle = '#fde3d0';
    ctx.fillRect(10, 212, 236, 18);

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    return tex;
  }

  _buildPlazaDeArmasDetail() {
    const g = new THREE.Group();
    const baseY = this.getElevation(0, 0);

    // Google Maps Satellite reference: Plaza de Armas has diagonal & orthogonal concrete walkways
    // meeting at the central paved circle across the ~110m green square
    const walkMat = makeToonMaterial({ color: '#e6dfd4', bands: 3 });
    const gridAngle = THREE.MathUtils.degToRad(-17);
    for (let i = 0; i < 4; i++) {
      const a = gridAngle + (i * Math.PI) / 4;
      // Sized cleanly inside the Plaza de Armas square & below road level (+0.03)
      const len = i % 2 === 0 ? 78 : 96;
      const pathMesh = new THREE.Mesh(new THREE.BoxGeometry(3.8, 0.10, len), walkMat);
      pathMesh.position.set(0, baseY + 0.01, 0);
      pathMesh.rotation.y = a;
      pathMesh.userData.isGround = true;
      pathMesh.castShadow = false;
      pathMesh.receiveShadow = true;
      g.add(pathMesh);
    }

    const plazaPad = new THREE.Mesh(
      new THREE.CylinderGeometry(14, 14.5, 0.24, 32),
      makeToonMaterial({ color: '#fde3d0', roughness: 0.88 })
    );
    plazaPad.position.y = baseY + 0.08;
    plazaPad.userData.isGround = true;
    plazaPad.castShadow = false;
    plazaPad.receiveShadow = true;
    g.add(plazaPad);

    const fountainRim = new THREE.Mesh(
      new THREE.CylinderGeometry(4.6, 5.0, 0.75, 24),
      makeToonMaterial({ color: '#d5d9df', bands: 3 })
    );
    fountainRim.position.y = baseY + 0.45;
    fountainRim.castShadow = true;
    g.add(fountainRim);

    const fountainWater = new THREE.Mesh(
      new THREE.CylinderGeometry(4.1, 4.1, 0.12, 24),
      this.waterMaterial
    );
    fountainWater.position.y = baseY + 0.80;
    g.add(fountainWater);

    const fountainPillar = new THREE.Mesh(
      new THREE.CylinderGeometry(0.45, 0.9, 2.8, 16),
      makeToonMaterial({ color: '#fcc8a1', bands: 3 })
    );
    fountainPillar.position.y = baseY + 1.6;
    fountainPillar.castShadow = true;
    g.add(fountainPillar);

    // Realistic trees around Plaza de Armas (fallback if procedural plaza is ever called)
    if (this.treeSystem) {
      let idx = 0;
      for (let r = 20; r <= 38; r += 16) {
        const count = r < 30 ? 8 : 14;
        for (let i = 0; i < count; i++, idx++) {
          const a = (i / count) * Math.PI * 2 + 0.28;
          const tx = Math.cos(a) * r;
          const tz = Math.sin(a) * r;
          const ty = this.getElevation(tx, tz);
          const scale = 0.85 + ((idx * 17) % 10) * 0.04;
          this.treeSystem.addTree(tx, ty, tz, {
            height: 8.5 * scale,
            kind: 'broadleaf',
            blossom: idx % 6 === 0,
          });
        }
      }
      this.treeSystem.flush();
    }

    // Plaza lampposts & benches
    const poleMat = makeToonMaterial({ color: '#21262d' });
    const bulbMat = makeToonMaterial({
      color: '#fde3d0',
      emissive: '#ff872f',
      emissiveIntensity: 0.35,
    });
    const benchMat = makeToonMaterial({ color: '#ba6c33' });
    this.lampBulbMat = bulbMat;

    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const lx = Math.cos(a) * 16;
      const lz = Math.sin(a) * 16;
      const ly = this.getElevation(lx, lz);
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.12, 4.4, 8), poleMat);
      pole.position.set(lx, ly + 2.2, lz);
      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.28, 8, 8), bulbMat);
      bulb.position.set(lx, ly + 4.5, lz);
      g.add(pole, bulb);

      // Stylized park bench
      const bx = Math.cos(a + 0.39) * 15;
      const bz = Math.sin(a + 0.39) * 15;
      const by = this.getElevation(bx, bz);
      const bench = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.45, 0.6), benchMat);
      bench.position.set(bx, by + 0.32, bz);
      bench.rotation.y = -a - 0.39 + Math.PI / 2;
      bench.castShadow = true;
      g.add(bench);
    }

    this._addCollider(-5.2, 5.2, -5.2, 5.2);
    this.scene.add(g);
  }

  _buildLandmarkMarkers() {
    const count = this.landmarks.length;
    if (!count) return;

    const beaconGeo = new THREE.OctahedronGeometry(1.4, 0);
    const beaconMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const beaconInst = new THREE.InstancedMesh(beaconGeo, beaconMat, count);
    beaconInst.name = 'landmark_beacons_instanced';
    beaconInst.frustumCulled = false;
    beaconInst.userData.noShadow = true;

    const stemGeo = new THREE.CylinderGeometry(0.09, 0.09, 12, 6);
    const stemMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.38,
      depthWrite: false,
    });
    const stemInst = new THREE.InstancedMesh(stemGeo, stemMat, count);
    stemInst.name = 'landmark_stems_instanced';
    stemInst.frustumCulled = false;
    stemInst.userData.noShadow = true;

    const dummy = this._beaconDummy;
    const col = new THREE.Color();
    this._beaconMeta = [];

    for (let i = 0; i < count; i++) {
      const lm = this.landmarks[i];
      col.set(CATEGORY_COLORS[lm.category] || '#ff72be');
      const baseY = this.getElevation(lm.x, lm.z);

      this._beaconMeta.push({ x: lm.x, baseY, z: lm.z });

      dummy.position.set(lm.x, baseY + 26, lm.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      beaconInst.setMatrixAt(i, dummy.matrix);
      beaconInst.setColorAt(i, col);

      dummy.position.set(lm.x, baseY + 20, lm.z);
      dummy.updateMatrix();
      stemInst.setMatrixAt(i, dummy.matrix);
      stemInst.setColorAt(i, col);
    }

    beaconInst.instanceMatrix.needsUpdate = true;
    if (beaconInst.instanceColor) beaconInst.instanceColor.needsUpdate = true;
    stemInst.instanceMatrix.needsUpdate = true;
    if (stemInst.instanceColor) stemInst.instanceColor.needsUpdate = true;
    stemInst.matrixAutoUpdate = false;
    stemInst.updateMatrix();

    this._beaconInst = beaconInst;
    this.scene.add(beaconInst, stemInst);
  }

  async streamLandmarks(onUpdate) {
    const loader = getAssetLoader();
    const ordered = [...this.landmarks].sort(
      (a, b) => a.priority - b.priority || Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z)
    );

    const concurrency = 3;
    let index = 0;

    const worker = async () => {
      while (index < ordered.length) {
        const lm = ordered[index++];
        if (lm.isCondominio) {
          try {
            this.condominioRukan = new CondominioRukanSystem(this.scene, this);
            await this.condominioRukan.load();
            lm.loaded = true;
            this.loadedCount++;
            onUpdate?.(this.loadedCount, this.landmarks.length, lm.name);
          } catch (err) {
            console.warn('Failed to load Condominio Altos de Rukán:', err);
          }
          continue;
        }
        if (lm.isVillaLaGranja) {
          try {
            this.villaLaGranja = new VillaLaGranjaSystem(this.scene, this);
            await this.villaLaGranja.load();
            lm.loaded = true;
            this.loadedCount++;
            onUpdate?.(this.loadedCount, this.landmarks.length, lm.name);
          } catch (err) {
            console.warn('Failed to load Población Villa La Granja:', err);
          }
          continue;
        }
        if (lm.isCalleSalvo) {
          try {
            this.calleSalvo = new CalleSalvoSystem(this.scene, this);
            await this.calleSalvo.load();
            lm.loaded = true;
            this.loadedCount++;
            onUpdate?.(this.loadedCount, this.landmarks.length, lm.name);
          } catch (err) {
            console.warn('Failed to load Calle Salvo corridor:', err);
          }
          continue;
        }
        if (lm.isAvenidaMatta) {
          try {
            this.avenidaMatta = new AvenidaMattaSystem(this.scene, this);
            await this.avenidaMatta.load();
            lm.loaded = true;
            this.loadedCount++;
            onUpdate?.(this.loadedCount, this.landmarks.length, lm.name);
          } catch (err) {
            console.warn('Failed to load Avenida Matta corridor:', err);
          }
          continue;
        }
        if (lm.isLasAraucarias) {
          try {
            this.lasAraucarias = new LasAraucariasSystem(this.scene, this);
            await this.lasAraucarias.load();
            lm.loaded = true;
            this.loadedCount++;
            onUpdate?.(this.loadedCount, this.landmarks.length, lm.name);
          } catch (err) {
            console.warn('Failed to load Calle Las Araucarias corridor:', err);
          }
          continue;
        }
        if (lm.id === 'plaza_p_manera' && this.cerroConvento) {
          // Plaza P. Manera mirador & Monumento a Fray Alejandro Manera are integrated into convento_mulchen.glb
          lm.loaded = true;
          this.loadedCount++;
          onUpdate?.(this.loadedCount, this.landmarks.length, lm.name);
          continue;
        }
        if (lm.cerroConvento && this.cerroConvento) {
          try {
            const gltf = await loader.loadAsync(lm.glb);
            const root = this.cerroConvento.setupModel(gltf);
            if (this.cerroConvento.collider) {
              this.walkableColliders.push(this.cerroConvento.collider);
            }
            lm.loaded = true;
            lm.meshRoot = root;
            lm._shadowsEnabled = true;
            this.onCerroConventoReady?.(this.cerroConvento);
            this.loadedCount++;
            onUpdate?.(this.loadedCount, this.landmarks.length, lm.name);
          } catch (err) {
            console.warn('Failed to load Cerro Convento:', err);
          }
          continue;
        }
        try {
          const gltf = await loader.loadAsync(lm.glb);
          const model = gltf.scene;

          // Gently cel-shade materials without altering original Blender geometry or proportions!
          stylizeGLBMaterials(model);

          model.traverse((child) => {
            if (!child.isMesh) return;
            const n = (child.name || '').toLowerCase();
            if (
              lm.stripGround &&
              (n.includes('entorno_') ||
                n.includes('terreno_patio_escolar') ||
                n.includes('site_base') ||
                n.includes('site_ground') ||
                n.includes('site_terrain') ||
                n.includes('site_lotpad') ||
                n.includes('upper_plateau_ground') ||
                n.includes('hill_') ||
                n.includes('calle_') ||
                n.includes('east_promenade') ||
                n.includes('front_sidewalk') ||
                n.includes('sidewalk_main') ||
                n.includes('unico_east_row') ||
                n.includes('pole_parking') ||
                n.includes('tree_east_') ||
                n.startsWith('sidewalk_') ||
                n.startsWith('street_') ||
                n.startsWith('pa_street_') ||
                n.startsWith('pb_street_') ||
                n.startsWith('pm_street_') ||
                n.startsWith('am_road_') ||
                n.startsWith('am_cross_') ||
                n.startsWith('am_sidewalk_') ||
                n.startsWith('am_zebra_') ||
                n.includes('qv_avmatta_road') ||
                n.includes('qv_rio_bureo_water') ||
                n.includes('qv_north_shore') ||
                n.includes('lc_accessroad_') ||
                n.includes('lc_rio_bureo') ||
                n.includes('pa_perimeter_sidewalk') ||
                n.includes('pb_sidewalk') ||
                n.includes('parking_') ||
                n.includes('crosswalk_') ||
                n.includes('street_asphalt'))
            ) {
              child.visible = false;
              return;
            }
            child.castShadow = true;
            child.receiveShadow = true;
          });

          const groundY = this.getElevation(lm.x, lm.z);
          const worldY = groundY + (lm.yOffset ?? 0.05);
          const rotY = THREE.MathUtils.degToRad(lm.rotYDeg || 0);
          const modelScale = lm.scale || 1.0;

          // Replace embedded low-poly trees inside this Blender GLB with realistic GPU-instanced trees
          if (this.treeSystem) {
            this.treeSystem.replaceEmbeddedTreesInModel(model, {
              x: lm.x,
              y: worldY,
              z: lm.z,
              rotY,
              scale: modelScale,
            });
          }

          // Merge static meshes by material (collapses hundreds/thousands of Blender draw calls to ~15-35!)
          const optimizedModel = mergeStaticModel(model, {
            castShadow: true,
            receiveShadow: true,
            freezeMatrices: true,
          });

          optimizedModel.position.set(lm.x, worldY, lm.z);
          optimizedModel.rotation.y = rotY;
          optimizedModel.scale.setScalar(modelScale);
          freezeStaticSubtree(optimizedModel);
          this.scene.add(optimizedModel);

          lm.loaded = true;
          lm.meshRoot = optimizedModel;
          lm._shadowsEnabled = true;

          if (lm.category !== 'parque') {
            // Derive collider from actual rendered model bounds (shrunk slightly & road-clipped by _addCollider)
            optimizedModel.updateMatrixWorld(true);
            const b = new THREE.Box3().setFromObject(optimizedModel);
            const sx = (b.max.x - b.min.x) * 0.5;
            const sz = (b.max.z - b.min.z) * 0.5;
            if (isFinite(sx) && isFinite(sz) && sx > 1 && sz > 1) {
              this.customModelBoxes.push({
                minX: b.min.x,
                maxX: b.max.x,
                minZ: b.min.z,
                maxZ: b.max.z,
              });
              const cx = (b.min.x + b.max.x) * 0.5;
              const cz = (b.min.z + b.max.z) * 0.5;
              const rx = Math.min(sx * 0.85, 22);
              const rz = Math.min(sz * 0.85, 22);
              this._addCollider(cx - rx, cx + rx, cz - rz, cz + rz);
            } else {
              const colR = Math.min(lm.radius * 0.36, 16);
              this._addCollider(lm.x - colR, lm.x + colR, lm.z - colR, lm.z + colR);
            }
          } else {
            optimizedModel.updateMatrixWorld(true);
            const b = new THREE.Box3().setFromObject(optimizedModel);
            if (isFinite(b.min.x) && isFinite(b.max.x)) {
              this.customModelBoxes.push({
                minX: b.min.x,
                maxX: b.max.x,
                minZ: b.min.z,
                maxZ: b.max.z,
              });
            }
          }

          this.loadedCount++;
          onUpdate?.(this.loadedCount, this.landmarks.length, lm.name);
        } catch (err) {
          console.warn('Failed to load landmark GLB:', lm.id, err);
        }
      }
    };

    await Promise.all(Array.from({ length: concurrency }, worker));

    // Populate Calle Aníbal Pinto (4 surveyed hero landmarks + modular instanced archetypes)
    try {
      this.anibalPintoStreet = new AnibalPintoStreetSystem(this.scene, this);
      await this.anibalPintoStreet.load();
    } catch (err) {
      console.warn('Failed to load AnibalPintoStreetSystem:', err);
    }

    // Populate Calle Los Carrera / José Miguel Carrera (4 surveyed hero landmarks + modular instanced archetypes)
    try {
      this.calleLosCarrera = new CalleLosCarreraSystem(this.scene, this);
      await this.calleLosCarrera.load();
    } catch (err) {
      console.warn('Failed to load CalleLosCarreraSystem:', err);
    }

    // Populate Calle C. Eckers (4 surveyed hero landmarks + modular instanced archetypes)
    try {
      this.calleEckers = new CalleEckersStreetSystem(this.scene, this);
      await this.calleEckers.load();
    } catch (err) {
      console.warn('Failed to load CalleEckersStreetSystem:', err);
    }

    // Populate Calle José Joaquín Pérez (4 surveyed hero landmarks + 2 modular instanced archetypes)
    try {
      this.calleJJPerez = new CalleJJPerezStreetSystem(this.scene, this);
      await this.calleJJPerez.load();
    } catch (err) {
      console.warn('Failed to load CalleJJPerezStreetSystem:', err);
    }

    // Populate Calle Condell (4 surveyed hero landmarks + 2 modular instanced archetypes)
    try {
      this.calleCondell = new CalleCondellStreetSystem(this.scene, this);
      await this.calleCondell.load();
    } catch (err) {
      console.warn('Failed to load CalleCondellStreetSystem:', err);
    }

    // Build 3D OpenStreetMap background city ONLY AFTER all custom Blender models & streets are placed
    // so our handcrafted Blender models ALWAYS have 100% priority with zero overlap!
    if (this.osmCity) {
      this.osmCity.build3D(this.customModelBoxes);
    }
  }

  update(dt, elapsed, isNight, focusPos) {
    this._lastFocus = focusPos;
    if (this.cerroConvento) {
      this.cerroConvento.update(dt, elapsed, isNight, focusPos);
    }
    if (this._beaconInst && this._beaconMeta.length) {
      const rotY = elapsed * 1.6;
      const bobY = 26 + Math.sin(elapsed * 2.2) * 1.2;
      const dummy = this._beaconDummy;
      dummy.rotation.set(0, rotY, 0);
      dummy.scale.set(1, 1, 1);
      for (let i = 0; i < this._beaconMeta.length; i++) {
        const m = this._beaconMeta[i];
        dummy.position.set(m.x, m.baseY + bobY, m.z);
        dummy.updateMatrix();
        this._beaconInst.setMatrixAt(i, dummy.matrix);
      }
      this._beaconInst.instanceMatrix.needsUpdate = true;
    }

    for (const lm of this.landmarks) {
      // Distance-based LOD visibility & shadow culling for landmarks
      if (lm.meshRoot && focusPos) {
        const d = Math.hypot(focusPos.x - lm.x, focusPos.z - lm.z);
        const maxDist = Math.min(lm.lodDistance || 650, lm.priority === 1 ? 760 : 540);
        const visible = d <= maxDist;
        lm.meshRoot.visible = visible;

        // Only cast shadows when within tight sun shadow frustum (+ building radius margin)
        if (visible) {
          const wantShadow = d <= 72 + Math.min(lm.radius || 30, 48);
          if (lm._shadowsEnabled !== wantShadow) {
            lm._shadowsEnabled = wantShadow;
            for (const child of lm.meshRoot.children) {
              if (child.isMesh) child.castShadow = wantShadow;
            }
          }
        }
      }
    }
    if (this.condominioRukan) {
      this.condominioRukan.update(focusPos);
    }
    if (this.villaLaGranja) {
      this.villaLaGranja.update(focusPos);
    }
    if (this.anibalPintoStreet) {
      this.anibalPintoStreet.update(focusPos);
    }
    if (this.calleLosCarrera) {
      this.calleLosCarrera.update(focusPos);
    }
    if (this.calleEckers) {
      this.calleEckers.update(focusPos);
    }
    if (this.calleJJPerez) {
      this.calleJJPerez.update(focusPos);
    }
    if (this.calleCondell) {
      this.calleCondell.update(focusPos);
    }
    if (this.avenidaMatta) {
      this.avenidaMatta.update(focusPos);
    }
    if (this.calleSalvo) {
      this.calleSalvo.update(focusPos);
    }
    if (this.lasAraucarias) {
      this.lasAraucarias.update(focusPos);
    }
    if (this.lampBulbMat) {
      this.lampBulbMat.emissiveIntensity = isNight ? 3.6 : 0.25;
    }
    if (this.treeSystem && focusPos) {
      this.treeSystem.update(focusPos);
    }
    if (this.treeSystem && focusPos) {
      this.treeSystem.update(focusPos);
    }
    if (this.osmCity) {
      this.osmCity.update(dt, isNight, focusPos);
      updateBuildingWindowGlow(this.osmCity._nightBlend);
    } else {
      updateBuildingWindowGlow(isNight ? 1.0 : 0.0);
    }
  }
}
