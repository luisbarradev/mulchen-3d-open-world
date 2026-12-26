import * as THREE from 'three';
import { getAssetLoader } from './AssetLoader.js';
import { stylizeGLBMaterials } from './ToonShaderSystem.js';
import { mergeStaticModel, freezeStaticSubtree } from './MeshOptimizer.js';

/**
 * CalleJJPerezStreetSystem — Populates Calle José Joaquín Pérez (Mulchén) from the
 * northern Condell/Barros Arana blocks down through Rehuen and Andrés Bello using:
 * - 2 modular Blender CLI archetypes (GPU InstancedMesh with authentic southern-Chilean palettes):
 *     1) casa_tipo_madera_vertical_jj_perez.glb (northern timber-siding blocks)
 *     2) casa_tipo_estuco_reja_jj_perez.glb (central/southern stucco + antejardín blocks)
 * - 4 street-surveyed hero landmarks:
 *     1) galpon_taller_condell_jj_perez.glb
 *     2) templo_parapeto_escalonado_jj_perez.glb
 *     3) provisiones_javiera_jj_perez.glb
 *     4) minimarket_vivi_jj_perez.glb
 *
 * All GLBs use 1:1 metric scale with pivot (0,0,0) at center base of front facade (+Z forward).
 */

const ARCHETYPE_TIMBER_PALETTE = [
  '#B88B3B', // Muted ochre yellow (reference ~183 J.J. Pérez)
  '#A9B8CC', // Soft blue-grey
  '#A4523A', // Terracotta / rust red
  '#6E7B6D', // Muted sage-olive timber
  '#C9B69E', // Warm sand / cream
  '#8F5C38', // Natural varnished pine
  '#7D8B99', // Cool slate blue
  '#B58E6D', // Warm weathered cedar
];

const ARCHETYPE_STUCCO_PALETTE = [
  '#3B82D6', // Bright sky-blue (reference corner Rehuen)
  '#EAE8E3', // Crisp off-white (reference 163 J.J. Pérez)
  '#DDD3C2', // Warm cream / beige
  '#94B2C9', // Soft coastal blue
  '#D6C2AE', // Warm pale sand
  '#8CA38A', // Muted sage stucco
  '#E0C8B8', // Pale terracotta cream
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

// Centerline segments along Calle José Joaquín Pérez (North -> South) from mulchen_map.json
const JJ_PEREZ_BLOCKS = [
  // Northern traditional vertical-board timber blocks (Condell -> Barros Arana -> south slope)
  { ax: -443.60, az: 234.22, bx: -446.09, bz: 282.64, zone: 'timber' },
  { ax: -446.09, az: 282.64, bx: -448.30, bz: 347.96, zone: 'timber' },
  { ax: -448.30, az: 347.96, bx: -450.57, bz: 414.94, zone: 'timber' },
  // Mid-corridor hillside stretch (mixed timber & stucco transition)
  { ax: -450.57, az: 414.94, bx: -395.25, bz: 575.89, zone: 'timber' },
  { ax: -370.86, az: 664.70, bx: -370.86, bz: 824.24, zone: 'stucco' },
  // Rehuen -> Santa Rosa -> El Morro -> Andrés Bello neighborhood residential/commercial spine
  { ax: -370.86, az: 824.24, bx: -376.47, bz: 886.24, zone: 'stucco' },
  { ax: -376.47, az: 886.24, bx: -390.32, bz: 1030.97, zone: 'stucco' },
  { ax: -390.32, az: 1030.97, bx: -399.60, bz: 1126.97, zone: 'stucco' },
  { ax: -399.60, az: 1126.97, bx: -406.52, bz: 1190.07, zone: 'stucco' },
  // Southern transition blocks toward Planeta Mieres / Q-95-R
  { ax: -432.57, az: 1263.53, bx: -543.76, bz: 1451.71, zone: 'stucco' },
];

// 4 surveyed Hero Landmarks on Calle José Joaquín Pérez (snapped to East sidewalk, 7.8 m from centerline)
const HERO_LANDMARKS = [
  {
    id: 'galpon_taller_condell_jj_perez',
    name: 'Galpón / Taller Metálico Esquina Condell',
    glb: '/models/galpon_taller_condell_jj_perez.glb',
    x: -440.90,
    z: 359.94,
    rotYDeg: -91.94,
    clearRadius: 12.5,
    halfW: 7.4,
    halfD: 4.8,
  },
  {
    id: 'templo_parapeto_escalonado_jj_perez',
    name: 'Templo Evangélico de Parapeto Escalonado',
    glb: '/models/templo_parapeto_escalonado_jj_perez.glb',
    x: -368.47,
    z: 884.38,
    rotYDeg: -95.17,
    clearRadius: 7.2,
    halfW: 3.2,
    halfD: 5.8,
  },
  {
    id: 'provisiones_javiera_jj_perez',
    name: 'Provisiones Javiera',
    glb: '/models/provisiones_javiera_jj_perez.glb',
    x: -370.12,
    z: 901.74,
    rotYDeg: -95.47,
    clearRadius: 7.8,
    halfW: 3.4,
    halfD: 5.8,
  },
  {
    id: 'minimarket_vivi_jj_perez',
    name: 'Minimarket Vivi',
    glb: '/models/minimarket_vivi_jj_perez.glb',
    x: -385.25,
    z: 1059.55,
    rotYDeg: -95.52,
    clearRadius: 11.5,
    halfW: 5.6,
    halfD: 7.0,
  },
];

export class CalleJJPerezStreetSystem {
  constructor(scene, world) {
    this.scene = scene;
    this.world = world;
    this.root = new THREE.Group();
    this.root.name = 'CalleJJPerezStreetSystem';
    this.scene.add(this.root);

    this.heroRoots = [];
    this.timberCount = 0;
    this.stuccoCount = 0;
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
    const timberLots = [];
    const stuccoLots = [];
    const rand = mulberry32(20261226);

    const pickTimber = () =>
      ARCHETYPE_TIMBER_PALETTE[Math.floor(rand() * ARCHETYPE_TIMBER_PALETTE.length)];
    const pickStucco = () =>
      ARCHETYPE_STUCCO_PALETTE[Math.floor(rand() * ARCHETYPE_STUCCO_PALETTE.length)];

    const SIDEWALK_OFFSET = 7.8; // half road (4.7 m) + sidewalk (2.8 m) + 0.3 m curb margin
    const CORNER_MARGIN = 11.0;

    for (const blk of JJ_PEREZ_BLOCKS) {
      const dx = blk.bx - blk.ax;
      const dz = blk.bz - blk.az;
      const len = Math.hypot(dx, dz);
      const ux = dx / len;
      const uz = dz / len;

      const isTimber = blk.zone === 'timber';
      const spacing = isTimber ? 10.2 : 11.4;
      const halfW = isTimber ? 4.4 : 4.8;

      const usable = len - 2 * CORNER_MARGIN;
      if (usable < spacing * 0.7) continue;

      const count = Math.max(1, Math.floor(usable / spacing));
      const step = usable / count;

      // Travel dir (ux, uz) is North -> South (uz > 0).
      // sideSign = -1 -> East side (n = (+uz, -ux), facade faces West toward road)
      // sideSign = +1 -> West side (n = (-uz, +ux), facade faces East toward road)
      for (const sideSign of [-1, 1]) {
        const nx = -uz * sideSign;
        const nz = ux * sideSign;
        const rotY = Math.atan2(-nx, -nz);

        for (let i = 0; i < count; i++) {
          const dist = CORNER_MARGIN + (i + 0.5) * step;
          const cx = blk.ax + ux * dist + nx * SIDEWALK_OFFSET;
          const cz = blk.az + uz * dist + nz * SIDEWALK_OFFSET;

          const depthMid = isTimber ? 4.5 : 6.5;
          const mx = cx + nx * depthMid;
          const mz = cz + nz * depthMid;

          if (
            this._isBlockedByLandmarkOrHero(cx, cz, halfW) ||
            this._isBlockedByLandmarkOrHero(mx, mz, halfW) ||
            this.world.isFootprintOnDrivableRoad(cx, cz, halfW, depthMid, rotY, 0.7)
          ) {
            continue;
          }

          if (isTimber) {
            timberLots.push({ x: cx, z: cz, mx, mz, rotY, color: pickTimber() });
          } else {
            stuccoLots.push({ x: cx, z: cz, mx, mz, rotY, color: pickStucco() });
          }
        }
      }
    }

    return { timberLots, stuccoLots };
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
      const matName = (child.material?.name || '').toLowerCase();
      const meshName = (child.name || '').toLowerCase();
      const isTintable =
        matName.includes('mat_wall_main') || meshName.includes('mainwall_tintable');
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

          // Add AABB collider centered at building body (behind front facade)
          const rad = THREE.MathUtils.degToRad(hero.rotYDeg);
          const backX = -Math.sin(rad) * hero.halfD;
          const backZ = -Math.cos(rad) * hero.halfD;
          const cx = hero.x + backX;
          const cz = hero.z + backZ;
          const r = Math.min(Math.max(hero.halfW, hero.halfD) * 0.72, 12);
          this.world._addCollider(cx - r, cx + r, cz - r, cz + r);
        } catch (err) {
          console.warn(`[CalleJJPerezStreetSystem] Failed to load hero ${hero.id}:`, err);
        }
      })
    );
  }

  async load() {
    const loader = getAssetLoader();
    const { timberLots, stuccoLots } = this._buildArchetypeLots();

    await Promise.all([
      this._loadHeroLandmarks(loader),
      this._buildInstancedArchetype(
        loader,
        '/models/casa_tipo_madera_vertical_jj_perez.glb',
        timberLots,
        4.2
      ),
      this._buildInstancedArchetype(
        loader,
        '/models/casa_tipo_estuco_reja_jj_perez.glb',
        stuccoLots,
        4.6
      ),
    ]);

    this.timberCount = timberLots.length;
    this.stuccoCount = stuccoLots.length;
    freezeStaticSubtree(this.root);
    console.info(
      `[CalleJJPerezStreetSystem] Populated Calle José Joaquín Pérez: ${this.heroRoots.length} hero landmarks, ${this.timberCount} timber houses, ${this.stuccoCount} stucco-yard houses`
    );
  }

  update(focusPos) {
    if (!focusPos) return;
    // Keep street visible whenever player is within 1.6 km of J.J. Pérez corridor center (-420, 840)
    const distToCorridor = Math.hypot(focusPos.x - -420, focusPos.z - 840);
    this.root.visible = distToCorridor <= 1650;
  }
}
