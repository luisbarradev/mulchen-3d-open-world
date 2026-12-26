import * as THREE from 'three';
import { getAssetLoader } from './AssetLoader.js';
import { stylizeGLBMaterials } from './ToonShaderSystem.js';
import { freezeStaticSubtree } from './MeshOptimizer.js';

/**
 * VillaLaGranjaSystem — Full 1:1 Recreation of Población Villa La Granja (Mulchén)
 * Populates ALL blocks bounded by Las Araucarias (W), Pasaje Los Acacios (E),
 * Condell / north cul-de-sacs (N), and Los Alerces (S) using the authentic
 * Villa La Granja 2-story paired duplex (casa_pareada_game.glb) in varied real
 * southern-Chilean colors via GPU InstancedMesh (only 12 draw calls for ~240+ homes!).
 *
 * The hero block (Los Acacios / Las Palmeras / Los Sauces / Los Raulíes, which includes
 * the ONLY detached house at Los Acacios 727, the Multi Cancha, Parque & pine-log walls)
 * is rendered by the dedicated villa_la_granja_manzana.glb landmark, so this system
 * cleanly skips that footprint to avoid any overlap.
 */

// Authentic Villa La Granja exterior color palette (sampled from Mulchén Street View)
const VLG_PALETTE = [
  '#9A3E34', // Terracotta / brick red (original Villa La Granja red)
  '#D4C8AE', // Warm cream
  '#DCDBD3', // Off-white / light grey-cream
  '#C7AF91', // Warm beige / tan
  '#D2CA9E', // Pale yellow-cream
  '#93989C', // Cool grey
  '#9E6638', // Varnished pine wood
  '#7F96A8', // Soft slate blue-grey
  '#8FA385', // Muted sage green
  '#BF683B', // Warm terracotta orange
  '#B0A2B8', // Soft lavender-grey
  '#C9B69E', // Sand / ochre
];

// Deterministic PRNG so colors stay consistent across reloads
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

export class VillaLaGranjaSystem {
  constructor(scene, world) {
    this.scene = scene;
    this.world = world;
    this.root = new THREE.Group();
    this.scene.add(this.root);

    this.centerX = 795.0;
    this.centerZ = 1135.0;
    this.duplexCount = 0;
    this.unitCount = 0;
  }

  /**
   * Check whether a candidate duplex center (x, z) overlaps the hero manzana landmark
   * (Los Acacios / Las Palmeras / Los Sauces / Los Raulíes, centered at 883, 1134).
   */
  _isInsideHeroManzana(x, z) {
    return x >= 844.0 && x <= 926.0 && z >= 1082.0 && z <= 1184.0;
  }

  /**
   * Place paired duplexes along one side of a straight street segment (a -> b).
   * sideSign: +1 = right of direction a->b, -1 = left of direction a->b.
   * For a street running North->South (dz > 0), right is West (-X) and left is East (+X).
   */
  _buildLots() {
    const lots = [];
    const rand = mulberry32(7272026);
    const pickColor = () => VLG_PALETTE[Math.floor(rand() * VLG_PALETTE.length)];

    const addAlongSegment = (ax, az, bx, bz, sideSign, setback, spacing = 11.4, marginStart = 9.5, marginEnd = 9.5) => {
      const dx = bx - ax;
      const dz = bz - az;
      const len = Math.hypot(dx, dz);
      if (len < marginStart + marginEnd + 2.0) return;
      const ux = dx / len;
      const uz = dz / len;
      // Right-hand perpendicular in XZ plane (for N->S u=(0,1): nx=-1, nz=0 -> West)
      const nx = -uz * sideSign;
      const nz = ux * sideSign;
      // Front of GLB duplex faces +Z when rotY=0; we want front to face TOWARD the street (-nx, -nz)
      const rotY = Math.atan2(-nx, -nz);

      const usable = len - marginStart - marginEnd;
      const count = Math.max(1, Math.floor(usable / spacing) + 1);
      const step = count > 1 ? usable / (count - 1) : 0;

      for (let i = 0; i < count; i++) {
        const d = marginStart + i * step;
        const x = ax + ux * d + nx * setback;
        const z = az + uz * d + nz * setback;
        if (this._isInsideHeroManzana(x, z)) continue;
        if (this.world.isBoxOnDrivableRoad?.(x - 4.0, x + 4.0, z - 4.0, z + 4.0, 0.5)) continue;

        // Avoid placing a house right on top of a nearby already-placed duplex
        let tooClose = false;
        for (const existing of lots) {
          if (Math.hypot(existing.x - x, existing.z - z) < 8.4) {
            tooClose = true;
            break;
          }
        }
        if (tooClose) continue;

        const colorL = pickColor();
        let colorR = pickColor();
        if (rand() < 0.72 && colorR === colorL) {
          colorR = pickColor();
        }
        lots.push({ x, z, rotY, colorL, colorR });
      }
    };

    // Exact OSM street segments from mulchen_map.json (covering the entire Población Villa La Granja):
    // 1. Las Araucarias (West boundary, N->S): East side only (sideSign = -1 -> +X)
    addAlongSegment(680.44, 957.63, 685.00, 1079.80, -1, 10.6, 11.4, 9.5, 10.5);
    addAlongSegment(685.00, 1079.80, 688.28, 1174.91, -1, 10.6, 11.4, 10.5, 10.5);
    addAlongSegment(688.28, 1174.91, 691.28, 1275.66, -1, 10.6, 11.4, 10.5, 10.5);

    // 2. Pasaje Los Lingues (N->S): Both West (+1) & East (-1) sides across all 3 blocks
    for (const s of [1, -1]) {
      addAlongSegment(719.37, 945.70, 725.23, 1075.67, s, 9.2, 11.2, 11.0, 10.0);
      addAlongSegment(725.23, 1075.67, 729.00, 1173.73, s, 9.2, 11.2, 10.0, 10.0);
      addAlongSegment(729.00, 1173.73, 732.85, 1273.90, s, 9.2, 11.2, 10.0, 10.0);
    }

    // 3. Pasaje Los Laureles (N->S): Both West (+1) & East (-1) sides across all 3 blocks
    for (const s of [1, -1]) {
      addAlongSegment(751.72, 954.97, 758.35, 1074.95, s, 9.6, 11.2, 11.0, 10.0);
      addAlongSegment(758.35, 1074.95, 762.06, 1172.76, s, 9.6, 11.2, 10.0, 10.0);
      addAlongSegment(762.06, 1172.76, 765.86, 1273.05, s, 9.6, 11.2, 10.0, 10.0);
    }

    // 4. Los Coihues / Los Coigües (N->S): Both West (+1) & East (-1) sides
    for (const s of [1, -1]) {
      addAlongSegment(789.14, 966.07, 793.46, 1074.52, s, 9.6, 11.2, 11.0, 9.0);
      addAlongSegment(793.46, 1074.52, 796.98, 1171.75, s, 9.6, 11.2, 9.0, 10.0);
      addAlongSegment(796.98, 1171.75, 800.00, 1272.19, s, 9.6, 11.2, 10.0, 10.0);
    }

    // 5. Pasaje Los Tilos (N->S): Both West (+1) & East (-1) sides
    for (const s of [1, -1]) {
      addAlongSegment(824.33, 976.42, 831.08, 1170.76, s, 9.2, 11.2, 11.0, 10.0);
      addAlongSegment(831.08, 1170.76, 834.55, 1271.23, s, 9.2, 11.2, 10.0, 10.0);
    }

    // 6. Las Palmeras (N->S):
    //    North of Los Sauces (West side only, east is hillside) + South of Los Raulíes (both sides)
    addAlongSegment(858.00, 995.00, 860.98, 1081.53, 1, 9.6, 11.2, 8.0, 8.0);
    for (const s of [1, -1]) {
      addAlongSegment(863.13, 1169.83, 865.60, 1270.51, s, 9.6, 11.4, 15.0, 10.0);
    }

    // 7. Pasaje Los Acacios (South of Los Raulíes, N->S): Both West (+1) & East (-1) sides
    //    (North of Los Raulíes is already covered by villa_la_granja_manzana.glb with 727 detached!)
    for (const s of [1, -1]) {
      addAlongSegment(900.90, 1168.72, 903.32, 1269.54, s, 9.4, 11.4, 18.0, 10.0);
    }

    // 8. South side of Los Alerces (E->W from Los Acacios to Las Araucarias, facing North)
    //    For E->W (dx < 0, dz ≈ 0), right-hand side is North (-Z) and left-hand side (sideSign = -1) is South (+Z)!
    addAlongSegment(912.00, 1269.40, 694.00, 1275.50, -1, 10.2, 11.2, 8.0, 8.0);

    return lots;
  }

  async load() {
    const loader = getAssetLoader();
    const gltf = await loader.loadAsync('/models/casa_pareada_game.glb?v=2');
    const tpl = gltf.scene;
    stylizeGLBMaterials(tpl);

    const lots = this._buildLots();
    const count = lots.length;
    if (count === 0) return;

    // Collect every mesh from the single casa_pareada_game.glb template and build 1 InstancedMesh per part!
    tpl.updateMatrixWorld(true);
    const parts = [];
    tpl.traverse((child) => {
      if (!child.isMesh) return;
      const n = (child.name || '').toLowerCase();
      const isLeft = n.includes('unitleft');
      const isRight = n.includes('unitright');
      let mat = child.material;
      if (isLeft || isRight) {
        // Clone material with pure white base color so InstancedMesh.setColorAt tints it accurately!
        mat = mat.clone();
        if (mat.color) mat.color.set('#ffffff');
      }
      parts.push({
        geo: child.geometry,
        mat,
        localMatrix: child.matrixWorld.clone(),
        isLeft,
        isRight,
      });
    });

    const dummy = new THREE.Object3D();
    const instanceMat = new THREE.Matrix4();
    const tmpColor = new THREE.Color();

    for (const part of parts) {
      const inst = new THREE.InstancedMesh(part.geo, part.mat, count);
      inst.castShadow = false;
      inst.receiveShadow = true;

      for (let i = 0; i < count; i++) {
        const lot = lots[i];
        const gy = this.world.getElevation(lot.x, lot.z);
        dummy.position.set(lot.x, gy + 0.05, lot.z);
        dummy.rotation.set(0, lot.rotY, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();

        instanceMat.multiplyMatrices(dummy.matrix, part.localMatrix);
        inst.setMatrixAt(i, instanceMat);

        if (part.isLeft) {
          tmpColor.set(lot.colorL);
          inst.setColorAt(i, tmpColor);
        } else if (part.isRight) {
          tmpColor.set(lot.colorR);
          inst.setColorAt(i, tmpColor);
        }
      }
      inst.instanceMatrix.needsUpdate = true;
      if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
      inst.computeBoundingSphere();
      this.root.add(inst);
    }

    // Add lightweight AABB colliders for all duplexes
    for (const lot of lots) {
      this.world._addCollider(lot.x - 4.2, lot.x + 4.2, lot.z - 4.2, lot.z + 4.2);
    }

    this.duplexCount = count;
    this.unitCount = count * 2;
    freezeStaticSubtree(this.root);
    console.info(`[VillaLaGranjaSystem] Populated ${this.duplexCount} paired duplexes (${this.unitCount} homes) across Villa La Granja`);
  }

  update(focusPos) {
    if (!focusPos) return;
    const d = Math.hypot(focusPos.x - this.centerX, focusPos.z - this.centerZ);
    this.root.visible = d <= 560;
  }
}
