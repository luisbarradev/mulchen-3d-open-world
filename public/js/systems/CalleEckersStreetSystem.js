import * as THREE from 'three';
import { getAssetLoader } from './AssetLoader.js';
import { stylizeGLBMaterials } from './ToonShaderSystem.js';
import { mergeStaticModel, freezeStaticSubtree } from './MeshOptimizer.js';

/**
 * CalleEckersStreetSystem — Populates Calle C. Eckers (Mulchén, Región del Biobío, Chile)
 * from José Joaquín Pérez to O'Higgins using:
 * - 2 modular Blender CLI archetypes (GPU InstancedMesh with authentic southern-Chilean palettes)
 * - 4 street-surveyed hero landmarks:
 *   1) Flexibles Hidráulicos e Insumos Forestales (591 C. Eckers)
 *   2) Casa Chalet Blanca de Techo Empinado (775 C. Eckers)
 *   3) Casa Esquina Tradicional con Chimenea Monumental (898 C. Eckers esq. Pantoja)
 *   4) Edificio Institucional / Educacional de 3 pisos sobre muro de contención (1507 C. Eckers)
 *
 * All GLBs use 1:1 metric scale with pivot (0,0,0) at center base of front property line (+Z forward).
 */

const ECKERS_HORIZONTAL_PALETTE = [
  '#8A6242', // Warm honey-brown varnished timber (reference 901 C. Eckers)
  '#9E6B47', // Cedar / light amber wood
  '#7B543A', // Deep walnut timber
  '#B89E7A', // Warm sand siding
  '#A65E4A', // Terracotta-stained wood
  '#7F8F7D', // Muted sage timber
  '#C8BCAA', // Off-white / cream clapboard
  '#7D8C99', // Soft Biobío slate blue
];

const ECKERS_VERTICAL_PALETTE = [
  '#8A959E', // Pale blue-grey vertical boards (reference 600 C. Eckers)
  '#A3ADB5', // Light silver-blue
  '#9BA69B', // Pale eucalyptus green
  '#C9C2B4', // Warm light stone
  '#B8C2C9', // Cool mist grey
  '#D4C8B4', // Soft cream-tan
  '#8E99A2', // Slate grey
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

// 4 surveyed Hero Landmarks on Calle C. Eckers (snapped to exact sidewalk edges, 7.1 m from centerline)
const HERO_LANDMARKS = [
  {
    id: 'flexibles_hidraulicos_eckers_591',
    name: 'Flexibles Hidráulicos e Insumos Forestales (591 C. Eckers)',
    glb: '/models/flexibles_hidraulicos_eckers_591.glb',
    x: 8.84,
    z: 371.53,
    rotYDeg: -18.38, // North side facing South toward C. Eckers
    clearRadius: 12.5,
    halfW: 8.25,
    halfD: 4.75,
  },
  {
    id: 'casa_chalet_blanca_eckers_775',
    name: 'Casa Chalet Blanca (775 C. Eckers)',
    glb: '/models/casa_chalet_blanca_eckers_775.glb',
    x: 191.03,
    z: 446.87,
    rotYDeg: 161.84, // South side facing North toward C. Eckers
    clearRadius: 12.0,
    halfW: 7.25,
    halfD: 6.75,
  },
  {
    id: 'casa_esquina_chimenea_eckers_898',
    name: 'Casa Esquina Tradicional con Chimenea (898 C. Eckers)',
    glb: '/models/casa_esquina_chimenea_eckers_898.glb',
    x: 307.5,
    z: 485.1,
    rotYDeg: 161.84, // South side facing North toward C. Eckers (SW corner, clear of Pantoja)
    clearRadius: 11.5,
    halfW: 6.25,
    halfD: 6.75,
  },
  {
    id: 'edificio_educacional_eckers_1507',
    name: 'Edificio Educacional 3 Pisos (1507 C. Eckers)',
    glb: '/models/edificio_educacional_eckers_1507.glb',
    x: 935.70,
    z: 690.67,
    rotYDeg: 162.27, // South side facing North toward C. Eckers
    clearRadius: 20.0,
    halfW: 15.0,
    halfD: 7.5,
  },
];

export class CalleEckersStreetSystem {
  constructor(scene, world) {
    this.scene = scene;
    this.world = world;
    this.root = new THREE.Group();
    this.root.name = 'CalleEckersStreetSystem';
    this.scene.add(this.root);

    this.heroRoots = [];
    this.horizontalCount = 0;
    this.verticalCount = 0;
  }

  _isBlocked(x, z, lotHalfWidth, placed) {
    for (const h of HERO_LANDMARKS) {
      if (Math.hypot(x - h.x, z - h.z) < h.clearRadius + lotHalfWidth) {
        return true;
      }
    }
    const existing = this.world?.landmarks || [];
    for (const lm of existing) {
      if (typeof lm.x !== 'number' || typeof lm.z !== 'number') continue;
      const r = (lm.radius || 22) + lotHalfWidth + 4.0;
      if (Math.hypot(x - lm.x, z - lm.z) < r) {
        return true;
      }
    }
    for (const p of placed) {
      if (Math.hypot(x - p.x, z - p.z) < p.halfW + lotHalfWidth + 1.2) {
        return true;
      }
    }
    return false;
  }

  _buildArchetypeLots() {
    const horizLots = [];
    const vertLots = [];
    const placed = [];
    const rand = mulberry32(20261226);

    const pickHoriz = () =>
      ECKERS_HORIZONTAL_PALETTE[Math.floor(rand() * ECKERS_HORIZONTAL_PALETTE.length)];
    const pickVert = () =>
      ECKERS_VERTICAL_PALETTE[Math.floor(rand() * ECKERS_VERTICAL_PALETTE.length)];

    const roads = (this.world.mapData?.roads || []).filter((r) => r.name === 'Eckers');
    const SIDEWALK_OFFSET = 7.1; // half road (4.3 m) + sidewalk (2.6 m) + 0.2 m margin
    const CORNER_MARGIN = 11.5;

    for (const seg of roads) {
      const pts = seg.pts || [];
      if (pts.length < 2) continue;

      for (let i = 0; i < pts.length - 1; i++) {
        let [ax, az] = pts[i];
        let [bx, bz] = pts[i + 1];
        // Normalize direction West -> East
        if (ax > bx) {
          [ax, az, bx, bz] = [bx, bz, ax, az];
        }
        const dx = bx - ax;
        const dz = bz - az;
        const len = Math.hypot(dx, dz);
        if (len < 24.0) continue;

        const ux = dx / len;
        const uz = dz / len;

        // sideSign = -1 -> North side (normal points North, front faces South)
        // sideSign = +1 -> South side (normal points South, front faces North)
        for (const sideSign of [-1, 1]) {
          const nx = -uz * sideSign;
          const nz = ux * sideSign;
          const rotY = Math.atan2(-nx, -nz);

          let d = CORNER_MARGIN;
          while (d <= len - CORNER_MARGIN) {
            const useHoriz = rand() < 0.56;
            const halfW = useHoriz ? 5.3 : 4.6;
            const depthMid = useHoriz ? 6.5 : 5.8;
            const cx = ax + ux * d + nx * SIDEWALK_OFFSET;
            const cz = az + uz * d + nz * SIDEWALK_OFFSET;
            const mx = cx + nx * depthMid;
            const mz = cz + nz * depthMid;

            if (
              !this._isBlocked(cx, cz, halfW, placed) &&
              !this._isBlocked(mx, mz, halfW, placed) &&
              !this.world.isFootprintOnDrivableRoad(cx, cz, halfW, depthMid, rotY, 0.7)
            ) {
              const lot = {
                x: cx,
                z: cz,
                mx,
                mz,
                rotY,
                color: useHoriz ? pickHoriz() : pickVert(),
              };
              if (useHoriz) {
                horizLots.push(lot);
              } else {
                vertLots.push(lot);
              }
              placed.push({ x: cx, z: cz, halfW });
              d += (useHoriz ? 11.8 : 10.4) + rand() * 1.4;
            } else {
              d += 5.5;
            }
          }
        }
      }
    }

    return { horizLots, vertLots };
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
      if (isTintable && mat) {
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
          const r = Math.min(Math.max(hero.halfW, hero.halfD) * 0.72, 14);
          this.world._addCollider(cx - r, cx + r, cz - r, cz + r);
        } catch (err) {
          console.warn(`[CalleEckersStreetSystem] Failed to load hero ${hero.id}:`, err);
        }
      })
    );
  }

  async load() {
    const loader = getAssetLoader();
    const { horizLots, vertLots } = this._buildArchetypeLots();

    await Promise.all([
      this._loadHeroLandmarks(loader),
      this._buildInstancedArchetype(
        loader,
        '/models/casa_madera_horizontal_eckers.glb',
        horizLots,
        4.6
      ),
      this._buildInstancedArchetype(
        loader,
        '/models/casa_madera_vertical_eckers.glb',
        vertLots,
        4.1
      ),
    ]);

    this.horizontalCount = horizLots.length;
    this.verticalCount = vertLots.length;
    freezeStaticSubtree(this.root);
    console.info(
      `[CalleEckersStreetSystem] Populated Calle C. Eckers: ${this.heroRoots.length} hero landmarks, ${this.horizontalCount} horizontal-siding homes, ${this.verticalCount} vertical-siding homes`
    );
  }

  update(focusPos) {
    if (!focusPos) return;
    // Keep corridor visible whenever player is within ~1.6 km of C. Eckers center
    const distToCorridor = Math.hypot(focusPos.x - 250, focusPos.z - 460);
    this.root.visible = distToCorridor <= 1800;
  }
}
