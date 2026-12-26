import * as THREE from 'three';
import { getAssetLoader } from './AssetLoader.js';
import { stylizeGLBMaterials } from './ToonShaderSystem.js';
import { freezeStaticSubtree } from './MeshOptimizer.js';

/**
 * AvenidaMattaSystem — Architectural population of Avenida Matta, Mulchén
 * Populates both outer sides (Calzada Poniente & Calzada Oriente) of Avenida Matta
 * from Manera to Isabel La Católica using GPU InstancedMesh for the two authentic
 * Street-View archetypes:
 *   1. casa_tipo_madera_tablas_zinc.glb (traditional vertical wood siding + zinc roof)
 *   2. casa_tipo_albanileria_estuco_teja.glb (stucco/horizontal siding + dark tile roof + vehicular gate)
 *
 * Automatically avoids all cross-street intersections and existing/new landmarks
 * (Estadio Fiscal, Parque Quinta Venecia, Multi Repuestos Mulchén, Tricauco Boulder,
 * Escuela Lenguaje Adonay, Colegio Borderío, Escuela Ignacio Verdugo Cavada).
 */

const WOOD_FACADE_PALETTE = [
  '#7B242A', // Burgundy / maroon (signature Av. Matta wood house)
  '#3E2F28', // Aged dark brown timber
  '#8C5A34', // Warm varnished pine
  '#6B806B', // Muted southern sage green
  '#4B637A', // Slate blue-grey
  '#9A3E34', // Terracotta red
  '#B08448', // Warm ochre
];

const STUCCO_FACADE_PALETTE = [
  '#EFECE6', // Warm off-white (signature Av. Matta stucco house)
  '#D8CCB8', // Warm cream / beige
  '#B85341', // Terracotta / salmon
  '#1F3466', // Deep marine blue
  '#C7B299', // Sand
  '#9AA0A6', // Soft concrete grey
  '#D4C8AE', // Pale yellow-cream
];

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

export class AvenidaMattaSystem {
  constructor(scene, world) {
    this.scene = scene;
    this.world = world;
    this.root = new THREE.Group();
    this.root.name = 'AvenidaMattaArchitecture';
    this.scene.add(this.root);
    this.houseCount = 0;
  }

  _collectCrossRoadSegments() {
    const segs = [];
    for (const r of this.world.mapData?.roads || []) {
      const name = (r.name || '').toLowerCase();
      if (name.includes('matta')) continue;
      if (['footway', 'path', 'cycleway'].includes(r.type)) continue;
      const pts = r.pts || [];
      for (let i = 0; i < pts.length - 1; i++) {
        const ax = pts[i][0], az = pts[i][1];
        const bx = pts[i + 1][0], bz = pts[i + 1][1];
        // Quick bounding filter around Avenida Matta corridor
        if (Math.max(ax, bx) < -680 || Math.min(ax, bx) > -180) continue;
        if (Math.max(az, bz) < -740 || Math.min(az, bz) > 260) continue;
        segs.push([ax, az, bx, bz]);
      }
    }
    return segs;
  }

  _isBlocked(x, z, crossSegs, placed) {
    // 1. Check landmark exclusion zones (excluding the central park median & this corridor entry)
    for (const lm of this.world.landmarks || []) {
      if (
        lm.isAvenidaMatta ||
        lm.id === 'parque_central_av_matta'
      ) {
        continue;
      }
      const exclRadius = Math.max(18, (lm.radius || 20) + 6);
      if (Math.hypot(x - lm.x, z - lm.z) < exclRadius) {
        return true;
      }
    }

    // 2. Check cross-street intersections (keep 13m clear of intersecting road centerlines)
    const minRoadSq = 13.0 * 13.0;
    for (let i = 0; i < crossSegs.length; i++) {
      const s = crossSegs[i];
      if (pointToSegmentDistSq(x, z, s[0], s[1], s[2], s[3]) < minRoadSq) {
        return true;
      }
    }

    // 3. Avoid overlapping an already placed house
    for (let i = 0; i < placed.length; i++) {
      if (Math.hypot(placed[i].x - x, placed[i].z - z) < 10.5) {
        return true;
      }
    }
    return false;
  }

  _buildLots() {
    const crossSegs = this._collectCrossRoadSegments();
    const rand = mulberry32(20260825);
    const woodLots = [];
    const stuccoLots = [];
    const placed = [];

    const addAlongSegment = (ax, az, bx, bz, sideSign, setback, spacing = 12.2, marginStart = 12.0, marginEnd = 12.0) => {
      const dx = bx - ax;
      const dz = bz - az;
      const len = Math.hypot(dx, dz);
      if (len < marginStart + marginEnd + 2.0) return;
      const ux = dx / len;
      const uz = dz / len;
      // Right-hand perpendicular in XZ plane
      const nx = -uz * sideSign;
      const nz = ux * sideSign;
      // Front of GLB faces +Z when rotY=0; face TOWARD the street (-nx, -nz)
      const rotY = Math.atan2(-nx, -nz);

      const usable = len - marginStart - marginEnd;
      const count = Math.max(1, Math.floor(usable / spacing) + 1);
      const step = count > 1 ? usable / (count - 1) : 0;

      for (let i = 0; i < count; i++) {
        const d = marginStart + i * step;
        // Front facade pivot (Y=0 in Blender -> Z=0 in Three.js) sits at sidewalk setback
        const fx = ax + ux * d + nx * setback;
        const fz = az + uz * d + nz * setback;
        // Center of building footprint (~5.5m behind facade) for collision/exclusion test
        const cx = fx + nx * 5.5;
        const cz = fz + nz * 5.5;

        if (this._isBlocked(fx, fz, crossSegs, placed)) continue;
        if (this._isBlocked(cx, cz, crossSegs, placed)) continue;

        const isWood = rand() < 0.46;
        const palette = isWood ? WOOD_FACADE_PALETTE : STUCCO_FACADE_PALETTE;
        const color = palette[Math.floor(rand() * palette.length)];
        const entry = { x: fx, z: fz, cx, cz, rotY, color };
        placed.push(entry);
        if (isWood) woodLots.push(entry);
        else stuccoLots.push(entry);
      }
    };

    // Exact OSM Avenida Matta outer carriageways from mulchen_map.json:
    // 1. Calzada Poniente (West carriageway, N->S): outer West side (sideSign = +1 -> -X, facing East toward boulevard)
    addAlongSegment(-322.39, -570.38, -539.92, 91.04, 1, 9.2, 12.2, 16.0, 12.0);
    addAlongSegment(-539.92, 91.04, -585.68, 230.18, 1, 9.2, 12.2, 12.0, 14.0);

    // 2. Calzada Oriente (East carriageway, S->N): outer East side (sideSign = +1 -> +X, facing West toward boulevard)
    addAlongSegment(-548.19, 213.61, -509.24, 101.94, 1, 9.2, 12.2, 14.0, 12.0);
    addAlongSegment(-505.15, 103.31, -443.22, -87.06, 1, 9.2, 12.2, 12.0, 12.0);
    addAlongSegment(-443.22, -87.06, -233.76, -722.99, 1, 9.2, 12.2, 12.0, 18.0);

    return { woodLots, stuccoLots };
  }

  _buildInstancedArchetype(tpl, lots) {
    if (!lots.length) return;
    stylizeGLBMaterials(tpl);
    tpl.updateMatrixWorld(true);

    const parts = [];
    tpl.traverse((child) => {
      if (!child.isMesh) return;
      const n = (child.name || '').toLowerCase();
      const isTintable = n.includes('facadewall');
      let mat = child.material;
      if (isTintable) {
        mat = mat.clone();
        if (mat.color) mat.color.set('#ffffff');
      }
      parts.push({
        geo: child.geometry,
        mat,
        localMatrix: child.matrixWorld.clone(),
        isTintable,
      });
    });

    const dummy = new THREE.Object3D();
    const tmpMatrix = new THREE.Matrix4();
    const tmpColor = new THREE.Color();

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

        if (part.isTintable) {
          tmpColor.set(lot.color);
          imesh.setColorAt(i, tmpColor);
        }
      }

      imesh.instanceMatrix.needsUpdate = true;
      if (imesh.instanceColor) imesh.instanceColor.needsUpdate = true;
      imesh.computeBoundingSphere();
      this.root.add(imesh);
    }

    // Register static AABB colliders for each house footprint
    for (const lot of lots) {
      this.world._addCollider(lot.cx - 4.6, lot.cx + 4.6, lot.cz - 4.6, lot.cz + 4.6);
    }
  }

  async load() {
    const loader = getAssetLoader();
    const [woodGltf, stuccoGltf] = await Promise.all([
      loader.loadAsync('/models/casa_tipo_madera_tablas_zinc.glb'),
      loader.loadAsync('/models/casa_tipo_albanileria_estuco_teja.glb'),
    ]);

    const { woodLots, stuccoLots } = this._buildLots();
    this._buildInstancedArchetype(woodGltf.scene, woodLots);
    this._buildInstancedArchetype(stuccoGltf.scene, stuccoLots);
    freezeStaticSubtree(this.root);
    this._bounds = new THREE.Box3().setFromObject(this.root);

    this.houseCount = woodLots.length + stuccoLots.length;
    console.info(
      `[AvenidaMattaSystem] Populated Avenida Matta with ${this.houseCount} instanced homes (${woodLots.length} wood/zinc + ${stuccoLots.length} stucco/tile).`
    );
  }

  update(focusPos) {
    if (!focusPos || !this._bounds || this._bounds.isEmpty()) return;
    const dx = Math.max(this._bounds.min.x - focusPos.x, 0, focusPos.x - this._bounds.max.x);
    const dz = Math.max(this._bounds.min.z - focusPos.z, 0, focusPos.z - this._bounds.max.z);
    this.root.visible = dx * dx + dz * dz <= 480 * 480;
  }
}
