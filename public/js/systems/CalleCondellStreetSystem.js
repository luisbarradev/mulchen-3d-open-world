import * as THREE from 'three';
import { getAssetLoader } from './AssetLoader.js';
import { stylizeGLBMaterials } from './ToonShaderSystem.js';
import { mergeStaticModel, freezeStaticSubtree } from './MeshOptimizer.js';

/**
 * CalleCondellStreetSystem — Populates Calle Condell (Mulchén, Región del Biobío, Chile)
 * from José Miguel Carrera to the eastern Villa La Granja hillside using:
 * - 2 modular Blender CLI archetypes (GPU InstancedMesh with authentic Villa La Granja palettes):
 *   1) casa_villa_pareada_2p_condell.glb (2-story Villa La Granja home with stone curb, black fence & solar heater)
 *   2) casa_tradicional_1p_teja_condell.glb (1-story hipped clay-tile home with pandereta + zinc fence)
 * - 4 street-surveyed hero landmarks:
 *   1) Panadería Matías (Condell esq. Psj. Los Canelos)
 *   2) Minimercado Leoncita (1263 Condell)
 *   3) Casa Esquina Durazno/Salmón de 2 Pisos (Condell esq. Las Araucarias)
 *   4) Casa Esquina Amarilla y Terracota con Galería Enrejada (1377 Condell)
 *
 * All GLBs use 1:1 metric scale with pivot (0,0,0) at center base of front property line (+Z forward).
 */

const CONDELL_VILLA_2P_PALETTE = [
  '#D2CEC4', // Warm off-white / light stone (1322 Condell reference)
  '#C98A6B', // Terracotta / salmon
  '#D8B884', // Warm ochre / sand
  '#BCC8D0', // Soft pale blue-grey
  '#DFD6C5', // Cream stucco
  '#B87464', // Brick-terracotta
  '#C6CEBF', // Pale sage
  '#D4A288', // Peach-clay
];

const CONDELL_TRAD_1P_PALETTE = [
  '#DDD6C7', // Light warm stucco (65 Condell reference)
  '#D4C8B4', // Sand-cream
  '#C9C2B4', // Weathered light stone
  '#C7B097', // Warm beige timber
  '#D8D2C6', // Off-white clapboard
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

// 4 surveyed Hero Landmarks on Calle Condell (snapped to exact sidewalk edges, 6.9 m from centerline)
const HERO_LANDMARKS = [
  {
    id: 'panaderia_matias_condell',
    name: 'Panadería Matías (Condell esq. Psj. Los Canelos)',
    glb: '/models/panaderia_matias_condell.glb',
    x: 580.01,
    z: 908.88,
    rotYDeg: 161.5, // South side facing North toward Condell
    clearRadius: 11.5,
    halfW: 6.25,
    halfD: 4.25,
  },
  {
    id: 'minimercado_leoncita_condell',
    name: 'Minimercado Leoncita (1263 Condell)',
    glb: '/models/minimercado_leoncita_condell.glb',
    x: 635.94,
    z: 928.55,
    rotYDeg: 163.82, // South side facing North toward Condell
    clearRadius: 12.0,
    halfW: 6.75,
    halfD: 4.5,
  },
  {
    id: 'casa_esquina_durazno_araucarias',
    name: 'Casa Esquina Durazno/Salmón (Condell esq. Las Araucarias)',
    glb: '/models/casa_esquina_durazno_araucarias.glb',
    x: 692.5,
    z: 931.0,
    rotYDeg: -17.28, // North side facing South toward Condell (NE corner, clear of Las Araucarias)
    clearRadius: 10.5,
    halfW: 4.75,
    halfD: 4.25,
  },
  {
    id: 'casa_esquina_amarilla_terracota_1377',
    name: 'Casa Esquina Amarilla y Terracota (1377 Condell)',
    glb: '/models/casa_esquina_amarilla_terracota_1377.glb',
    x: 778.04,
    z: 969.97,
    rotYDeg: 163.48, // South side facing North toward Condell
    clearRadius: 11.0,
    halfW: 5.5,
    halfD: 4.5,
  },
];

export class CalleCondellStreetSystem {
  constructor(scene, world) {
    this.scene = scene;
    this.world = world;
    this.root = new THREE.Group();
    this.root.name = 'CalleCondellStreetSystem';
    this.scene.add(this.root);

    this.heroRoots = [];
    this.villa2pCount = 0;
    this.trad1pCount = 0;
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
      if (Math.hypot(x - p.x, z - p.z) < p.halfW + lotHalfWidth + 0.9) {
        return true;
      }
    }
    return false;
  }

  _buildArchetypeLots() {
    const villa2pLots = [];
    const trad1pLots = [];
    const placed = [];
    const rand = mulberry32(202612262);

    const pickVilla = () =>
      CONDELL_VILLA_2P_PALETTE[Math.floor(rand() * CONDELL_VILLA_2P_PALETTE.length)];
    const pickTrad = () =>
      CONDELL_TRAD_1P_PALETTE[Math.floor(rand() * CONDELL_TRAD_1P_PALETTE.length)];

    const roads = (this.world.mapData?.roads || []).filter((r) => r.name === 'Condell');
    const SIDEWALK_OFFSET = 6.9; // half road (4.0 m) + sidewalk (2.6 m) + 0.3 m margin
    const CORNER_MARGIN = 9.0;

    for (const seg of roads) {
      const pts = seg.pts || [];
      if (pts.length < 2) continue;

      for (let i = 0; i < pts.length - 1; i++) {
        let [ax, az] = pts[i];
        let [bx, bz] = pts[i + 1];
        if (ax > bx) {
          [ax, az, bx, bz] = [bx, bz, ax, az];
        }
        const dx = bx - ax;
        const dz = bz - az;
        const len = Math.hypot(dx, dz);
        if (len < 16.0) continue;

        const ux = dx / len;
        const uz = dz / len;

        // sideSign = -1 -> North side (faces South); sideSign = +1 -> South side (faces North)
        for (const sideSign of [-1, 1]) {
          const nx = -uz * sideSign;
          const nz = ux * sideSign;
          const rotY = Math.atan2(-nx, -nz);

          let d = CORNER_MARGIN;
          while (d <= len - CORNER_MARGIN) {
            const cx = ax + ux * d + nx * SIDEWALK_OFFSET;
            const cz = az + uz * d + nz * SIDEWALK_OFFSET;

            // West end (33-65 Condell, x < 565) favors traditional 1-story hipped-roof homes;
            // main Villa La Granja corridor (x >= 565) favors 2-story villa homes.
            const useVilla2p = cx >= 565 ? rand() < 0.82 : rand() < 0.35;
            const halfW = useVilla2p ? 3.5 : 5.1;
            const depthMid = 4.4;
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
                color: useVilla2p ? pickVilla() : pickTrad(),
              };
              if (useVilla2p) {
                villa2pLots.push(lot);
              } else {
                trad1pLots.push(lot);
              }
              placed.push({ x: cx, z: cz, halfW });
              d += (useVilla2p ? 7.8 : 11.4) + rand() * 1.2;
            } else {
              d += 4.5;
            }
          }
        }
      }
    }

    return { villa2pLots, trad1pLots };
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
          const r = Math.min(Math.max(hero.halfW, hero.halfD) * 0.72, 12);
          this.world._addCollider(cx - r, cx + r, cz - r, cz + r);
        } catch (err) {
          console.warn(`[CalleCondellStreetSystem] Failed to load hero ${hero.id}:`, err);
        }
      })
    );
  }

  async load() {
    const loader = getAssetLoader();
    const { villa2pLots, trad1pLots } = this._buildArchetypeLots();

    await Promise.all([
      this._loadHeroLandmarks(loader),
      this._buildInstancedArchetype(
        loader,
        '/models/casa_villa_pareada_2p_condell.glb',
        villa2pLots,
        3.4
      ),
      this._buildInstancedArchetype(
        loader,
        '/models/casa_tradicional_1p_teja_condell.glb',
        trad1pLots,
        4.4
      ),
    ]);

    this.villa2pCount = villa2pLots.length;
    this.trad1pCount = trad1pLots.length;
    freezeStaticSubtree(this.root);
    console.info(
      `[CalleCondellStreetSystem] Populated Calle Condell: ${this.heroRoots.length} hero landmarks, ${this.villa2pCount} 2-story villa homes, ${this.trad1pCount} traditional 1-story homes`
    );
  }

  update(focusPos) {
    if (!focusPos) return;
    const distToCorridor = Math.hypot(focusPos.x - 670, focusPos.z - 920);
    this.root.visible = distToCorridor <= 1800;
  }
}
