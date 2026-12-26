import * as THREE from 'three';
import { getAssetLoader } from './AssetLoader.js';
import { stylizeGLBMaterials } from './ToonShaderSystem.js';
import { freezeStaticSubtree } from './MeshOptimizer.js';

/**
 * LasAraucariasSystem — Architectural population of Calle Las Araucarias, Mulchén
 * Populates Calle Las Araucarias from Psj. Los Robles (North) to the southern urban
 * edge past Los Nogales (South) using GPU InstancedMesh for the two authentic
 * Street-View archetypes:
 *   1. casa_tipo_pareada_2p_estandar.glb (2-story paired Villa La Granja house + carport)
 *   2. casa_tipo_pareada_mansarda.glb (2-story paired mansard-roof house + solar heater)
 *
 * Automatically avoids cross-street intersections, all landmarks (Minimarket CJB,
 * Colegio Villa La Granja, Casa Balcón 839, Almacén Sur 953), and the eastern
 * Villa La Granja frontage already populated by VillaLaGranjaSystem.
 */

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pointToSegmentDistSq(px, pz, ax, az, bx, bz) {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz || 1;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / lenSq));
  const cx = ax + dx * t;
  const cz = az + dz * t;
  return (px - cx) * (px - cx) + (pz - cz) * (pz - cz);
}

export class LasAraucariasSystem {
  constructor(scene, world) {
    this.scene = scene;
    this.world = world;
    this.root = new THREE.Group();
    this.root.name = 'CalleLasAraucariasArchitecture';
    this.scene.add(this.root);
    this.houseCount = 0;
  }

  _collectCrossRoadSegments() {
    const segs = [];
    for (const r of this.world.mapData?.roads || []) {
      const name = (r.name || '').toLowerCase();
      if (name.includes('araucaria')) continue;
      if (['footway', 'path', 'cycleway'].includes(r.type)) continue;
      const pts = r.pts || [];
      for (let i = 0; i < pts.length - 1; i++) {
        const ax = pts[i][0], az = pts[i][1];
        const bx = pts[i + 1][0], bz = pts[i + 1][1];
        if (Math.max(ax, bx) < 620 || Math.min(ax, bx) > 760) continue;
        if (Math.max(az, bz) < 660 || Math.min(az, bz) > 1650) continue;
        segs.push([ax, az, bx, bz]);
      }
    }
    return segs;
  }

  _isBlocked(x, z, crossSegs, placed) {
    // 1. Check landmark exclusion zones
    for (const lm of this.world.landmarks || []) {
      if (
        lm.isLasAraucarias ||
        lm.isVillaLaGranja ||
        lm.id === 'poblacion_villa_la_granja_completa'
      ) {
        continue;
      }
      const exclRadius = Math.max(16, (lm.radius || 18) + 4);
      if (Math.hypot(x - lm.x, z - lm.z) < exclRadius) {
        return true;
      }
    }

    // 2. Check cross-street intersections (keep 11.5m clear of intersecting road centerlines)
    const minRoadSq = 11.5 * 11.5;
    for (let i = 0; i < crossSegs.length; i++) {
      const s = crossSegs[i];
      if (pointToSegmentDistSq(x, z, s[0], s[1], s[2], s[3]) < minRoadSq) {
        return true;
      }
    }

    // 3. Avoid overlapping an already placed house
    for (let i = 0; i < placed.length; i++) {
      if (Math.hypot(placed[i].x - x, placed[i].z - z) < 10.6) {
        return true;
      }
    }
    return false;
  }

  _buildLots() {
    const crossSegs = this._collectCrossRoadSegments();
    const rand = mulberry32(20261226);
    const standardLots = [];
    const mansardLots = [];
    const placed = [];

    const addAlongSegment = (
      ax,
      az,
      bx,
      bz,
      sideSign,
      setback,
      spacing = 12.0,
      mansardProb = 0.0,
      marginStart = 11.0,
      marginEnd = 11.0
    ) => {
      const dx = bx - ax;
      const dz = bz - az;
      const len = Math.hypot(dx, dz);
      if (len < marginStart + marginEnd + 2.0) return;
      const ux = dx / len;
      const uz = dz / len;
      // Right-hand perpendicular in XZ plane:
      // For N->S (ux ~ 0, uz ~ +1): sideSign = +1 -> West (-X), sideSign = -1 -> East (+X)
      const nx = -uz * sideSign;
      const nz = ux * sideSign;
      // Front of GLB faces +Z when rotY=0; face TOWARD the street (-nx, -nz)
      const rotY = Math.atan2(-nx, -nz);

      const usable = len - marginStart - marginEnd;
      const count = Math.max(1, Math.floor(usable / spacing) + 1);
      const step = count > 1 ? usable / (count - 1) : 0;

      for (let i = 0; i < count; i++) {
        const d = marginStart + i * step;
        const fx = ax + ux * d + nx * setback;
        const fz = az + uz * d + nz * setback;
        // Center of building footprint (~4.0m behind facade)
        const cx = fx + nx * 4.0;
        const cz = fz + nz * 4.0;

        if (this._isBlocked(fx, fz, crossSegs, placed)) continue;
        if (this._isBlocked(cx, cz, crossSegs, placed)) continue;

        const isMansard = rand() < mansardProb;
        const entry = { x: fx, z: fz, cx, cz, rotY };
        placed.push(entry);
        if (isMansard) mansardLots.push(entry);
        else standardLots.push(entry);
      }
    };

    // Exact OSM Calle Las Araucarias centerline segments from mulchen_map.json:
    // 1. Tramo Norte (Psj. Los Robles -> Condell): East side residential (West side is linear park)
    addAlongSegment(673.26, 698.40, 680.08, 934.81, -1, 10.2, 12.2, 0.0, 12.0, 12.0);

    // 2. Tramo Centro-Norte (Condell -> Colegio Villa La Granja): West side residential
    //    (East side z=957..1275 is already populated by VillaLaGranjaSystem)
    addAlongSegment(680.08, 934.81, 685.60, 1105.00, 1, 10.2, 12.2, 0.0, 12.0, 10.0);

    // 3. Tramo Sur (Los Alerces -> Los Nogales -> Término Sur): Both sides, mansard-dominant
    addAlongSegment(691.28, 1275.66, 689.41, 1581.71, 1, 10.0, 11.8, 0.65, 12.0, 14.0);
    addAlongSegment(691.28, 1275.66, 689.41, 1581.71, -1, 10.0, 11.8, 0.55, 12.0, 14.0);

    return { standardLots, mansardLots };
  }

  _buildInstancedArchetype(tpl, lots) {
    if (!lots.length) return;
    stylizeGLBMaterials(tpl);
    tpl.updateMatrixWorld(true);

    const parts = [];
    tpl.traverse((child) => {
      if (!child.isMesh) return;
      parts.push({
        geo: child.geometry,
        mat: child.material,
        localMatrix: child.matrixWorld.clone(),
      });
    });

    const dummy = new THREE.Object3D();
    const tmpMatrix = new THREE.Matrix4();

    for (const part of parts) {
      const imesh = new THREE.InstancedMesh(part.geo, part.mat, lots.length);
      imesh.castShadow = false;
      imesh.receiveShadow = true;

      for (let i = 0; i < lots.length; i++) {
        const lot = lots[i];
        const y = this.world.getElevation(lot.x, lot.z) - 0.12;
        dummy.position.set(lot.x, y, lot.z);
        dummy.rotation.set(0, lot.rotY, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        tmpMatrix.multiplyMatrices(dummy.matrix, part.localMatrix);
        imesh.setMatrixAt(i, tmpMatrix);
      }

      imesh.instanceMatrix.needsUpdate = true;
      imesh.computeBoundingSphere();
      this.root.add(imesh);
    }

    // Register static AABB colliders for each paired house footprint
    for (const lot of lots) {
      this.world._addCollider(lot.cx - 4.8, lot.cx + 4.8, lot.cz - 4.8, lot.cz + 4.8);
    }
  }

  async load() {
    const loader = getAssetLoader();
    const [standardGltf, mansardGltf] = await Promise.all([
      loader.loadAsync('/models/casa_tipo_pareada_2p_estandar.glb'),
      loader.loadAsync('/models/casa_tipo_pareada_mansarda.glb'),
    ]);

    const { standardLots, mansardLots } = this._buildLots();
    this._buildInstancedArchetype(standardGltf.scene, standardLots);
    this._buildInstancedArchetype(mansardGltf.scene, mansardLots);
    freezeStaticSubtree(this.root);
    this._bounds = new THREE.Box3().setFromObject(this.root);

    this.houseCount = standardLots.length + mansardLots.length;
    console.info(
      `[LasAraucariasSystem] Populated Calle Las Araucarias with ${this.houseCount} instanced paired homes (${standardLots.length} standard 2P + ${mansardLots.length} mansard).`
    );
  }

  update(focusPos) {
    if (!focusPos || !this._bounds || this._bounds.isEmpty()) return;
    const dx = Math.max(this._bounds.min.x - focusPos.x, 0, focusPos.x - this._bounds.max.x);
    const dz = Math.max(this._bounds.min.z - focusPos.z, 0, focusPos.z - this._bounds.max.z);
    this.root.visible = dx * dx + dz * dz <= 480 * 480;
  }
}
