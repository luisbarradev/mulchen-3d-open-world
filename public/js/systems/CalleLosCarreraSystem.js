import * as THREE from 'three';
import { getAssetLoader } from './AssetLoader.js';
import { stylizeGLBMaterials } from './ToonShaderSystem.js';
import { mergeStaticModel, freezeStaticSubtree } from './MeshOptimizer.js';

/**
 * CalleLosCarreraSystem — Populates Calle José Miguel Carrera ("Calle Los Carrera", Mulchén)
 * from Calle Eckers (north, continuation of Saavedra) south through Pasaje La Granja, Condell,
 * and Los Olivos down to Calle Los Alerces / Colegio Villa La Granja.
 *
 * Uses 2 modular Blender CLI archetypes (GPU InstancedMesh with authentic Street View color
 * palettes) and 4 surveyed hero landmarks:
 *   1. Provisiones y Panadería M&S (#5)
 *   2. Depósito de Maderas Cepilladas / PVC y Frutas y Verduras San Agustín
 *   3. Edificio Comercial / Residencial Rojo de 2 Pisos con Bow-Windows y Terraza (#70)
 *   4. Gimnasio / Pabellón Principal Colegio Villa La Granja (esq. Los Alerces)
 *
 * All GLBs use 1:1 metric scale with pivot (0,0,0) at center base of front facade (+Z forward).
 */

const ARCHETYPE_1P_PALETTE = [
  '#E3C978', // Butter yellow (#8 José Miguel Carrera)
  '#5C3D2E', // Dark varnished timber (#15 & #345)
  '#9E4A42', // Terracotta / oxide red (#345)
  '#4C8C8C', // Southern turquoise (#697 esq. Los Olivos)
  '#D9CEB8', // Warm beige / cream (#171)
  '#B87A4B', // Cedar / natural pine
  '#7D91A3', // Soft Biobío slate blue
  '#8C9E82', // Muted sage green
];

const ARCHETYPE_2P_PALETTE = [
  '#E3D9C6', // Cream / light beige siding (reference next to #70)
  '#D6CEBE', // Warm off-white
  '#C9B69E', // Light sand
  '#D2D8DC', // Pale cool grey
  '#DFD0C0', // Pale salmon-cream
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

// Road segments along Calle José Miguel Carrera (North -> South) from mulchen_map.json
// sides: 'W' (west sidewalk, facing East), 'E' (east sidewalk, facing West), or 'BOTH'
const LOS_CARRERA_SEGMENTS = [
  // North approach (just north of Eckers)
  { ax: 607.70, az: 473.13, bx: 579.33, bz: 569.05, sides: 'BOTH' },
  // Dual carriageway — West carriageway (Eckers -> Psj. La Granja -> Condell)
  { ax: 573.11, az: 578.17, bx: 547.57, bz: 655.59, sides: 'W' },
  { ax: 547.57, az: 655.59, bx: 486.65, bz: 840.43, sides: 'W' },
  // Dual carriageway — East carriageway (Eckers -> Psj. La Granja -> Condell)
  { ax: 580.25, az: 580.92, bx: 555.47, bz: 658.26, sides: 'E' },
  { ax: 555.47, az: 658.26, bx: 492.88, bz: 854.30, sides: 'E' },
  // Single carriageway south of Condell (Condell -> Los Olivos -> Los Alerces)
  // East side is continuous residential; West side opens to rural pasture/fields
  { ax: 491.06, az: 857.72, bx: 431.66, bz: 1043.74, sides: 'E' },
  { ax: 431.66, az: 1043.74, bx: 369.68, bz: 1237.89, sides: 'E' },
  { ax: 369.68, az: 1237.89, bx: 337.41, bz: 1338.97, sides: 'E' },
];

// 4 surveyed Hero Landmarks snapped to exact sidewalk lines
const HERO_LANDMARKS = [
  {
    id: 'panaderia_provisiones_ms',
    name: 'Provisiones y Panadería M&S',
    glb: '/models/panaderia_provisiones_ms.glb',
    x: 554.37,
    z: 610.72,
    rotYDeg: 71.74, // West side facing East toward Calle José Miguel Carrera
    clearRadius: 11.5,
    halfW: 6.75,
    halfD: 5.0,
  },
  {
    id: 'maderas_y_verduleria_san_agustin',
    name: 'Depósito de Maderas Cepilladas / PVC y Frutas y Verduras San Agustín',
    glb: '/models/maderas_y_verduleria_san_agustin.glb',
    x: 571.08,
    z: 637.73,
    rotYDeg: -107.77, // East side facing West (+1.0 m setback for projecting green awning)
    clearRadius: 13.0,
    halfW: 8.1,
    halfD: 5.5,
  },
  {
    id: 'edificio_rojo_balcon_70',
    name: 'Edificio Comercial / Residencial Rojo (#70)',
    glb: '/models/edificio_rojo_balcon_70.glb',
    x: 541.48,
    z: 649.79,
    rotYDeg: 71.74, // West side facing East toward Calle José Miguel Carrera
    clearRadius: 10.5,
    halfW: 5.85,
    halfD: 4.9,
  },
  {
    id: 'gimnasio_colegio_villa_la_granja',
    name: 'Gimnasio Colegio Villa La Granja',
    glb: '/models/gimnasio_colegio_villa_la_granja.glb',
    x: 379.65,
    z: 1231.65,
    rotYDeg: -107.71, // East side facing West toward Calle José Miguel Carrera
    clearRadius: 17.5,
    halfW: 12.0,
    halfD: 8.0,
  },
];

export class CalleLosCarreraSystem {
  constructor(scene, world) {
    this.scene = scene;
    this.world = world;
    this.root = new THREE.Group();
    this.root.name = 'CalleLosCarreraSystem';
    this.scene.add(this.root);

    this.heroRoots = [];
    this.house1pCount = 0;
    this.house2pCount = 0;
  }

  _isBlockedByLandmarkOrHero(x, z, lotHalfWidth) {
    for (const h of HERO_LANDMARKS) {
      if (Math.hypot(x - h.x, z - h.z) < h.clearRadius + lotHalfWidth) {
        return true;
      }
    }
    const existing = this.world?.landmarks || [];
    for (const lm of existing) {
      const r = (lm.radius || 24) + lotHalfWidth + 4.0;
      if (Math.hypot(x - lm.x, z - lm.z) < r) {
        return true;
      }
    }
    return false;
  }

  _buildArchetypeLots() {
    const lots1p = [];
    const lots2p = [];
    const rand = mulberry32(20261226);

    const pick1p = () =>
      ARCHETYPE_1P_PALETTE[Math.floor(rand() * ARCHETYPE_1P_PALETTE.length)];
    const pick2p = () =>
      ARCHETYPE_2P_PALETTE[Math.floor(rand() * ARCHETYPE_2P_PALETTE.length)];

    const SIDEWALK_OFFSET = 7.6; // half road (4.3 m) + sidewalk (3.0 m) + curb margin (0.3 m)
    const CORNER_MARGIN = 10.0;
    const LOT_SPACING = 10.2;

    for (const seg of LOS_CARRERA_SEGMENTS) {
      const dx = seg.bx - seg.ax;
      const dz = seg.bz - seg.az;
      const len = Math.hypot(dx, dz);
      if (len < 18) continue;

      const ux = dx / len;
      const uz = dz / len;
      // East normal for N->S segment: (uz, -ux)
      const ex = uz;
      const ez = -ux;

      const usable = len - 2 * CORNER_MARGIN;
      if (usable < LOT_SPACING * 0.7) continue;

      const count = Math.max(1, Math.floor(usable / LOT_SPACING));
      const step = usable / count;

      const sidesToBuild = seg.sides === 'BOTH' ? ['W', 'E'] : [seg.sides];

      for (const side of sidesToBuild) {
        // Outward normal away from road center into the lot
        const nx = side === 'E' ? ex : -ex;
        const nz = side === 'E' ? ez : -ez;
        // Facade faces -normal (toward the street)
        const rotY = Math.atan2(-nx, -nz);

        for (let i = 0; i < count; i++) {
          const dist = CORNER_MARGIN + (i + 0.5) * step;
          const cx = seg.ax + ux * dist + nx * SIDEWALK_OFFSET;
          const cz = seg.az + uz * dist + nz * SIDEWALK_OFFSET;

          const isTwoStorey = rand() < 0.24;
          const halfW = isTwoStorey ? 4.6 : 4.35;
          const depthMid = isTwoStorey ? 5.25 : 4.5;
          const mx = cx + nx * depthMid;
          const mz = cz + nz * depthMid;

          if (
            this._isBlockedByLandmarkOrHero(cx, cz, halfW) ||
            this._isBlockedByLandmarkOrHero(mx, mz, halfW) ||
            this.world.isFootprintOnDrivableRoad(cx, cz, halfW, depthMid, rotY, 0.7)
          ) {
            continue;
          }

          if (isTwoStorey) {
            lots2p.push({ x: cx, z: cz, mx, mz, rotY, color: pick2p() });
          } else {
            lots1p.push({ x: cx, z: cz, mx, mz, rotY, color: pick1p() });
          }
        }
      }
    }

    return { lots1p, lots2p };
  }

  async _buildInstancedArchetype(loader, url, lots, colliderHalfSize) {
    if (!lots.length) return;
    const gltf = await loader.loadAsync(url);
    const tpl = gltf.scene;
    stylizeGLBMaterials(tpl);
    tpl.updateMatrixWorld(true);

    const parts = [];
    tpl.traverse((child) => {
      if (!child.isMesh) return;
      const n = (child.name || '').toLowerCase();
      const isTintable = n.includes('mainwall_tintable');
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
    const instanceMat = new THREE.Matrix4();
    const tmpColor = new THREE.Color();

    for (const part of parts) {
      const inst = new THREE.InstancedMesh(part.geo, part.mat, lots.length);
      inst.castShadow = false;
      inst.receiveShadow = true;

      for (let i = 0; i < lots.length; i++) {
        const lot = lots[i];
        const gy = this.world.getElevation(lot.x, lot.z);
        dummy.position.set(lot.x, gy + 0.04, lot.z);
        dummy.rotation.set(0, lot.rotY, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();

        instanceMat.multiplyMatrices(dummy.matrix, part.localMatrix);
        inst.setMatrixAt(i, instanceMat);

        if (part.isTintable) {
          tmpColor.set(lot.color);
          inst.setColorAt(i, tmpColor);
        }
      }
      inst.instanceMatrix.needsUpdate = true;
      if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
      inst.computeBoundingSphere();
      this.root.add(inst);
    }

    for (const lot of lots) {
      this.world._addCollider(
        lot.mx - colliderHalfSize,
        lot.mx + colliderHalfSize,
        lot.mz - colliderHalfSize,
        lot.mz + colliderHalfSize
      );
    }
  }

  async _loadHeroLandmarks(loader) {
    await Promise.all(
      HERO_LANDMARKS.map(async (hero) => {
        try {
          const gltf = await loader.loadAsync(hero.glb);
          const model = gltf.scene;
          stylizeGLBMaterials(model);
          model.traverse((c) => {
            if (c.isMesh) {
              c.castShadow = true;
              c.receiveShadow = true;
            }
          });
          const optimized = mergeStaticModel(model, {
            castShadow: true,
            receiveShadow: true,
            freezeMatrices: true,
          });
          const gy = this.world.getElevation(hero.x, hero.z);
          optimized.position.set(hero.x, gy + 0.04, hero.z);
          optimized.rotation.y = THREE.MathUtils.degToRad(hero.rotYDeg);
          freezeStaticSubtree(optimized);
          this.root.add(optimized);
          this.heroRoots.push({ hero, root: optimized });

          const rad = THREE.MathUtils.degToRad(hero.rotYDeg);
          const backX = -Math.sin(rad) * hero.halfD;
          const backZ = -Math.cos(rad) * hero.halfD;
          const cx = hero.x + backX;
          const cz = hero.z + backZ;
          const r = Math.min(Math.max(hero.halfW, hero.halfD) * 0.72, 12);
          this.world._addCollider(cx - r, cx + r, cz - r, cz + r);
        } catch (err) {
          console.warn(`[CalleLosCarreraSystem] Failed to load hero ${hero.id}:`, err);
        }
      })
    );
  }

  async load() {
    const loader = getAssetLoader();
    const { lots1p, lots2p } = this._buildArchetypeLots();

    await Promise.all([
      this._loadHeroLandmarks(loader),
      this._buildInstancedArchetype(
        loader,
        '/models/casa_un_piso_madera_chilena.glb',
        lots1p,
        4.2
      ),
      this._buildInstancedArchetype(
        loader,
        '/models/casa_dos_pisos_mixta_chalet.glb',
        lots2p,
        4.6
      ),
    ]);

    this.house1pCount = lots1p.length;
    this.house2pCount = lots2p.length;
    freezeStaticSubtree(this.root);
    console.info(
      `[CalleLosCarreraSystem] Populated Calle Los Carrera (José Miguel Carrera): ${this.heroRoots.length} hero landmarks, ${this.house1pCount} 1-storey timber houses, ${this.house2pCount} 2-storey chalet houses`
    );
  }

  update(focusPos) {
    if (!focusPos) return;
    // Keep street visible whenever player is within 1.6 km of José Miguel Carrera corridor
    const distToCorridor = Math.hypot(focusPos.x - 480, focusPos.z - 880);
    this.root.visible = distToCorridor <= 1600;
  }
}
