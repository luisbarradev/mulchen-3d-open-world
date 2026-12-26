import * as THREE from 'three';
import { getAssetLoader } from './AssetLoader.js';
import { stylizeGLBMaterials } from './ToonShaderSystem.js';
import { freezeStaticSubtree } from './MeshOptimizer.js';

/**
 * CalleSalvoSystem — Populates Calle Salvo (Mulchén, Biobío, Chile) with
 * authentic modular 1-storey timber-clad houses (casa_madera_1p_salvo.glb) and
 * 2-storey attached row houses (casa_pareada_2p_salvo.glb) via GPU InstancedMesh.
 *
 * Reads the exact 'Salvo' road geometry from world.mapData.roads and automatically
 * skips intersections, cross streets, and all existing landmarks along the corridor.
 */

const SALVO_WALL_PALETTE_1P = [
  '#D8BD7A', // Warm ochre (1034 Salvo)
  '#EAE2C8', // Warm cream
  '#C9B69E', // Sand / beige
  '#B8C4B2', // Pale sage green
  '#D9C7A7', // Light tan
  '#C48E6A', // Warm terracotta-ochre
  '#B5C2CC', // Soft dusty blue-grey
  '#D4B895', // Honey timber
  '#C8C4BA', // Warm light grey
];

const SALVO_WALL_PALETTE_2P = [
  '#D9D5C9', // Warm cream (690 Salvo)
  '#BEB296', // Warm tan
  '#C9D1CA', // Pale sage
  '#D4C5A9', // Soft sand
  '#B8C0C8', // Cool grey-blue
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

export class CalleSalvoSystem {
  constructor(scene, world) {
    this.scene = scene;
    this.world = world;
    this.root = new THREE.Group();
    this.root.name = 'CalleSalvoCorridor';
    this.scene.add(this.root);

    this.house1PCount = 0;
    this.house2PCount = 0;
  }

  _collectExclusionZones() {
    const zones = [];
    for (const lm of this.world.landmarks || []) {
      if (lm.isCalleSalvo || lm.isVillaLaGranja || lm.isCondominio) continue;
      if (typeof lm.x !== 'number' || typeof lm.z !== 'number') continue;
      // Reserve generous clearance around landmarks (including our 3 new Salvo landmarks)
      const r = Math.max((lm.radius || 16) + 8.0, 20.0);
      zones.push({ x: lm.x, z: lm.z, r });
    }
    return zones;
  }

  _collectOtherRoadEndpoints() {
    // Collect intersection nodes along Salvo so we never block cross streets
    const junctions = [];
    const roads = this.world.mapData?.roads || [];
    for (const road of roads) {
      if (road.name !== 'Salvo') continue;
      const pts = road.pts || [];
      const trims = road.trims || [];
      for (let i = 0; i < pts.length; i++) {
        if ((trims[i] || 0) > 1.0) {
          junctions.push({ x: pts[i][0], z: pts[i][1] });
        }
      }
    }
    return junctions;
  }

  _buildLots() {
    const lots1P = [];
    const lots2P = [];
    const placed = [];
    const rand = mulberry32(20260825);

    const exclusions = this._collectExclusionZones();
    const junctions = this._collectOtherRoadEndpoints();
    const roads = (this.world.mapData?.roads || []).filter((r) => r.name === 'Salvo');

    const isBlocked = (x, z, halfWidth, rotY = 0) => {
      for (const zEx of exclusions) {
        if (Math.hypot(x - zEx.x, z - zEx.z) < zEx.r) return true;
      }
      for (const j of junctions) {
        if (Math.hypot(x - j.x, z - j.z) < 13.5 + halfWidth) return true;
      }
      for (const p of placed) {
        if (Math.hypot(x - p.x, z - p.z) < p.halfWidth + halfWidth + 1.4) return true;
      }
      if (this.world.isFootprintOnDrivableRoad?.(x, z, halfWidth, 4.5, rotY, 0.7)) return true;
      return false;
    };

    for (const seg of roads) {
      const pts = seg.pts || [];
      if (pts.length < 2) continue;
      const halfRoad = (seg.width || 9.4) * 0.5;
      const sidewalk = seg.sidewalk || 2.8;
      const propLine = halfRoad + sidewalk; // ~7.5 m from centerline

      for (let i = 0; i < pts.length - 1; i++) {
        const [ax, az] = pts[i];
        const [bx, bz] = pts[i + 1];
        const dx = bx - ax;
        const dz = bz - az;
        const len = Math.hypot(dx, dz);
        if (len < 16.0) continue;

        const ux = dx / len;
        const uz = dz / len;
        // East normal (+1 right of S->N): (-uz, ux)
        const nxE = -uz;
        const nzE = ux;

        for (const side of [-1, 1]) {
          const nx = nxE * side;
          const nz = nzE * side;
          // Front of GLB faces +Z at rotY=0; rotate so front faces toward street (-nx, -nz)
          const rotY = Math.atan2(-nx, -nz);

          // Decide whether this sub-block gets a 2-storey row-house cluster (like 690 Salvo)
          const midZ = (az + bz) * 0.5;
          const allowRowCluster = side === 1 && midZ > -260 && midZ < 40 && len >= 34;

          let d = 11.0;
          while (d <= len - 11.0) {
            // Occasionally place a 3-unit or 4-unit 2-storey attached row cluster
            if (allowRowCluster && d + 24.0 <= len - 11.0 && rand() < 0.35) {
              const units = rand() < 0.5 ? 3 : 4;
              const unitW = 6.52;
              const setback2P = propLine + 2.85; // 2.8 m antejardín -> reja at property line
              let clusterOk = true;
              const cand = [];
              for (let u = 0; u < units; u++) {
                const du = d + u * unitW;
                const x = ax + ux * du + nx * setback2P;
                const z = az + uz * du + nz * setback2P;
                if (isBlocked(x, z, 3.3, rotY)) {
                  clusterOk = false;
                  break;
                }
                cand.push({
                  x,
                  z,
                  rotY,
                  color: SALVO_WALL_PALETTE_2P[Math.floor(rand() * SALVO_WALL_PALETTE_2P.length)],
                });
              }
              if (clusterOk && cand.length === units) {
                for (const c of cand) {
                  lots2P.push(c);
                  placed.push({ x: c.x, z: c.z, halfWidth: 3.2 });
                }
                d += units * unitW + 4.5;
                continue;
              }
            }

            // Default: Archetype 1 (1-storey timber-clad house with antejardín & reja)
            const setback1P = propLine + 2.1; // 2.0 m antejardín -> reja at property line
            const x = ax + ux * d + nx * setback1P;
            const z = az + uz * d + nz * setback1P;
            if (!isBlocked(x, z, 4.4, rotY)) {
              lots1P.push({
                x,
                z,
                rotY,
                color: SALVO_WALL_PALETTE_1P[Math.floor(rand() * SALVO_WALL_PALETTE_1P.length)],
              });
              placed.push({ x, z, halfWidth: 4.35 });
              d += 10.6 + rand() * 1.8;
            } else {
              d += 5.0;
            }
          }
        }
      }
    }

    return { lots1P, lots2P };
  }

  async _instantiateTemplate(loader, glbUrl, lots, tintKeyword) {
    if (!lots.length) return 0;
    const gltf = await loader.loadAsync(glbUrl);
    const tpl = gltf.scene;
    stylizeGLBMaterials(tpl);
    tpl.updateMatrixWorld(true);

    const parts = [];
    tpl.traverse((child) => {
      if (!child.isMesh) return;
      const n = (child.name || '').toLowerCase();
      const isTintable = tintKeyword && n.includes(tintKeyword);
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

    const count = lots.length;
    const dummy = new THREE.Object3D();
    const mat4 = new THREE.Matrix4();
    const tmpColor = new THREE.Color();

    for (const part of parts) {
      const im = new THREE.InstancedMesh(part.geo, part.mat, count);
      im.castShadow = false;
      im.receiveShadow = true;

      for (let i = 0; i < count; i++) {
        const lot = lots[i];
        const groundY = this.world.getElevation(lot.x, lot.z);
        dummy.position.set(lot.x, groundY + 0.02, lot.z);
        dummy.rotation.set(0, lot.rotY, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        mat4.multiplyMatrices(dummy.matrix, part.localMatrix);
        im.setMatrixAt(i, mat4);

        if (part.isTintable) {
          tmpColor.set(lot.color);
          im.setColorAt(i, tmpColor);
        }
      }
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      im.computeBoundingSphere();
      this.root.add(im);
    }

    return count;
  }

  async load() {
    const loader = getAssetLoader();
    const { lots1P, lots2P } = this._buildLots();

    const [c1, c2] = await Promise.all([
      this._instantiateTemplate(loader, '/models/casa_madera_1p_salvo.glb', lots1P, 'walltint'),
      this._instantiateTemplate(loader, '/models/casa_pareada_2p_salvo.glb', lots2P, 'walltint'),
    ]);

    this.house1PCount = c1;
    this.house2PCount = c2;
    freezeStaticSubtree(this.root);
    this._bounds = new THREE.Box3().setFromObject(this.root);

    console.info(
      `[CalleSalvoSystem] Populated Calle Salvo with ${c1} 1-storey timber houses and ${c2} 2-storey row units`
    );
  }

  update(focusPos) {
    if (!focusPos || !this._bounds || this._bounds.isEmpty()) return;
    const dx = Math.max(this._bounds.min.x - focusPos.x, 0, focusPos.x - this._bounds.max.x);
    const dz = Math.max(this._bounds.min.z - focusPos.z, 0, focusPos.z - this._bounds.max.z);
    this.root.visible = dx * dx + dz * dz <= 480 * 480;
  }
}
