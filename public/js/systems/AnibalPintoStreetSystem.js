import * as THREE from 'three';
import { getAssetLoader } from './AssetLoader.js';
import { stylizeGLBMaterials } from './ToonShaderSystem.js';
import { mergeStaticModel, freezeStaticSubtree } from './MeshOptimizer.js';

/**
 * AnibalPintoStreetSystem — Populates Calle Aníbal Pinto (Mulchén) from Valdivia to Salvo
 * using 2 modular Blender CLI archetypes (GPU InstancedMesh with authentic color variations)
 * and 4 street-surveyed hero landmarks (Casa Grande Residencial, Casa Tradicional de Madera
 * esquina Soto, Edificio Comercial Espacio Venus / La Matagueña, and Funeraria Campo Santo La Paz).
 *
 * All GLBs use 1:1 metric scale with pivot (0,0,0) at center base of front facade (+Z forward).
 */

// Authentic southern-Chilean palettes sampled from Calle Aníbal Pinto Street View
const ARCHETYPE_RESIDENTIAL_PALETTE = [
  '#9E4A42', // Terracotta red (reference house #78)
  '#8F5C38', // Natural varnished pine siding
  '#C9B69E', // Warm sand / cream
  '#7D91A3', // Soft Biobío slate blue
  '#8C9E82', // Muted sage green
  '#D6CEBE', // Off-white stucco/siding
  '#B87449', // Warm ochre / cedar
  '#9AA1A8', // Cool light grey
];

const ARCHETYPE_CONTINUOUS_PALETTE = [
  '#F2F4F7', // Classic white stucco (reference #317)
  '#E4DEC9', // Warm cream stucco
  '#D9D4C8', // Light beige-grey
  '#C7C4BC', // Granulated warm grey
  '#E8DDD0', // Soft pale sand
  '#CFD6DC', // Cool pale blue-grey
  '#DFD0C0', // Pale salmon-beige
];

// Deterministic PRNG for consistent lot colors across reloads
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

// Block centerline segments along Calle Aníbal Pinto (West -> East) from mulchen_map.json
const ANIBAL_PINTO_BLOCKS = [
  // West residential blocks (Valdivia -> Prat -> Av. Matta -> Amunátegui -> Soto)
  { ax: -665.99, az: -163.84, bx: -574.55, bz: -132.28, zone: 'residential' },
  { ax: -574.55, az: -132.28, bx: -477.50, bz: -98.79,  zone: 'residential' },
  { ax: -443.22, az: -87.06,  bx: -345.73, bz: -54.52,  zone: 'residential' },
  { ax: -345.73, az: -54.52,  bx: -251.73, bz: -23.12,  zone: 'residential' },
  // Central continuous-facade blocks (Soto -> Fuenzalida -> Gana -> Sotomayor -> Arriagada -> Villagra -> San Martín -> Pantoja)
  { ax: -251.73, az: -23.12,  bx: -156.20, bz: 8.81,    zone: 'continuous' },
  { ax: -156.20, az: 8.81,    bx: -62.38,  bz: 39.39,   zone: 'continuous' },
  { ax: -62.38,  az: 39.39,   bx: 34.94,   bz: 72.66,   zone: 'continuous' }, // Plaza de Armas (N) & Municipalidad (S)
  { ax: 34.94,   az: 72.66,   bx: 129.94,  bz: 104.40,  zone: 'continuous' },
  { ax: 129.94,  az: 104.40,  bx: 224.22,  bz: 135.89,  zone: 'continuous' },
  { ax: 224.22,  az: 135.89,  bx: 319.30,  bz: 167.65,  zone: 'continuous' },
  // East transition block (Pantoja -> Salvo)
  { ax: 319.30,  az: 167.65,  bx: 414.12,  bz: 199.32,  zone: 'residential' },
];

// 4 surveyed Hero Landmarks on Calle Aníbal Pinto (snapped to exact sidewalk edges, 7.8 m from centerline)
// Unit street dir u = (0.9485, 0.3168), North normal = (0.3168, -0.9485), South normal = (-0.3168, 0.9485)
const HERO_LANDMARKS = [
  {
    id: 'casa_grande_residencial',
    name: 'Casa Grande Residencial',
    glb: '/models/casa_grande_residencial.glb',
    x: -357.96,
    z: -66.83,
    rotYDeg: -18.47, // North side facing South toward Aníbal Pinto
    clearRadius: 15.0,
    halfW: 8.2,
    halfD: 9.0,
  },
  {
    id: 'casa_madera_esquina_soto',
    name: 'Casa Tradicional de Madera (Esquina Soto)',
    glb: '/models/casa_madera_esquina_soto.glb',
    x: -239.03,
    z: -10.65,
    rotYDeg: 161.53, // South side facing North toward Aníbal Pinto
    clearRadius: 14.0,
    halfW: 8.8,
    halfD: 4.8,
  },
  {
    id: 'edificio_comercial_espacio_venus_mataguena',
    name: 'Edificio Comercial Espacio Venus / Pastelería La Matagueña',
    glb: '/models/edificio_comercial_espacio_venus_mataguena.glb',
    x: 200.88,
    z: 136.32,
    rotYDeg: 161.53, // South side facing North toward Aníbal Pinto
    clearRadius: 18.0,
    halfW: 13.0,
    halfD: 5.8,
  },
  {
    id: 'funeraria_campo_santo_la_paz',
    name: 'Funeraria Campo Santo La Paz',
    glb: '/models/funeraria_campo_santo_la_paz.glb',
    x: 293.32,
    z: 150.75,
    rotYDeg: -18.47, // North side facing South toward Aníbal Pinto
    clearRadius: 13.0,
    halfW: 7.3,
    halfD: 8.0,
  },
];

export class AnibalPintoStreetSystem {
  constructor(scene, world) {
    this.scene = scene;
    this.world = world;
    this.root = new THREE.Group();
    this.root.name = 'AnibalPintoStreetSystem';
    this.scene.add(this.root);

    this.heroRoots = [];
    this.residentialCount = 0;
    this.continuousCount = 0;
  }

  _isBlockedByLandmarkOrHero(x, z, lotHalfWidth) {
    // Skip hero landmark footprints
    for (const h of HERO_LANDMARKS) {
      if (Math.hypot(x - h.x, z - h.z) < h.clearRadius + lotHalfWidth) {
        return true;
      }
    }
    // Skip existing Mulchén landmarks (Plaza de Armas, Municipalidad, Unimarc, Trébol, Plaza P. Manera, etc.)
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
    const residentialLots = [];
    const continuousLots = [];
    const rand = mulberry32(20261225);

    const pickRes = () =>
      ARCHETYPE_RESIDENTIAL_PALETTE[Math.floor(rand() * ARCHETYPE_RESIDENTIAL_PALETTE.length)];
    const pickCont = () =>
      ARCHETYPE_CONTINUOUS_PALETTE[Math.floor(rand() * ARCHETYPE_CONTINUOUS_PALETTE.length)];

    const SIDEWALK_OFFSET = 7.8; // half road (4.7 m) + sidewalk (2.8 m) + 0.3 m curb margin
    const CORNER_MARGIN = 11.5;  // clearance from cross-street intersection centers

    for (const blk of ANIBAL_PINTO_BLOCKS) {
      const dx = blk.bx - blk.ax;
      const dz = blk.bz - blk.az;
      const len = Math.hypot(dx, dz);
      const ux = dx / len;
      const uz = dz / len;

      const isRes = blk.zone === 'residential';
      const spacing = isRes ? 10.6 : 14.3;
      const halfW = isRes ? 4.8 : 7.1;

      const usable = len - 2 * CORNER_MARGIN;
      if (usable < spacing * 0.7) continue;

      const count = Math.max(1, Math.floor(usable / spacing));
      const step = usable / count;

      // sideSign = -1 -> North side (n = (+uz, -ux), front faces South)
      // sideSign = +1 -> South side (n = (-uz, +ux), front faces North)
      for (const sideSign of [-1, 1]) {
        const nx = -uz * sideSign;
        const nz = ux * sideSign;
        const rotY = Math.atan2(-nx, -nz);

        for (let i = 0; i < count; i++) {
          const dist = CORNER_MARGIN + (i + 0.5) * step;
          const cx = blk.ax + ux * dist + nx * SIDEWALK_OFFSET;
          const cz = blk.az + uz * dist + nz * SIDEWALK_OFFSET;

          // Center of building mass (depth/2 behind front facade) for landmark clearance check
          const depthMid = isRes ? 6.0 : 5.5;
          const mx = cx + nx * depthMid;
          const mz = cz + nz * depthMid;

          if (
            this._isBlockedByLandmarkOrHero(cx, cz, halfW) ||
            this._isBlockedByLandmarkOrHero(mx, mz, halfW) ||
            this.world.isFootprintOnDrivableRoad(cx, cz, halfW, depthMid, rotY, 0.7)
          ) {
            continue;
          }

          if (isRes) {
            residentialLots.push({ x: cx, z: cz, mx, mz, rotY, color: pickRes() });
          } else {
            continuousLots.push({ x: cx, z: cz, mx, mz, rotY, color: pickCont() });
          }
        }
      }
    }

    return { residentialLots, continuousLots };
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

          // Add AABB collider centered at building body (behind front facade)
          const rad = THREE.MathUtils.degToRad(hero.rotYDeg);
          const backX = -Math.sin(rad) * hero.halfD;
          const backZ = -Math.cos(rad) * hero.halfD;
          const cx = hero.x + backX;
          const cz = hero.z + backZ;
          const r = Math.min(Math.max(hero.halfW, hero.halfD) * 0.72, 12);
          this.world._addCollider(cx - r, cx + r, cz - r, cz + r);
        } catch (err) {
          console.warn(`[AnibalPintoStreetSystem] Failed to load hero ${hero.id}:`, err);
        }
      })
    );
  }

  async load() {
    const loader = getAssetLoader();
    const { residentialLots, continuousLots } = this._buildArchetypeLots();

    await Promise.all([
      this._loadHeroLandmarks(loader),
      this._buildInstancedArchetype(
        loader,
        '/models/casa_residencial_antejardin_1_piso.glb',
        residentialLots,
        4.4
      ),
      this._buildInstancedArchetype(
        loader,
        '/models/casa_fachada_continua_estuco_1_piso.glb',
        continuousLots,
        5.5
      ),
    ]);

    this.residentialCount = residentialLots.length;
    this.continuousCount = continuousLots.length;
    freezeStaticSubtree(this.root);
    console.info(
      `[AnibalPintoStreetSystem] Populated Calle Aníbal Pinto: ${this.heroRoots.length} hero landmarks, ${this.residentialCount} residential homes, ${this.continuousCount} continuous-facade buildings`
    );
  }

  update(focusPos) {
    if (!focusPos) return;
    // Keep street visible whenever player is within 1.4 km of Aníbal Pinto corridor
    const distToCorridor = Math.hypot(focusPos.x - 0, focusPos.z - 55);
    this.root.visible = distToCorridor <= 1600;
  }
}
