import * as THREE from 'three';
import { getAssetLoader } from './AssetLoader.js';

/**
 * TreeSystem — Unified GPU-Instanced Realistic Tree Renderer for Mulchén 3D
 *
 * Loads 8 realistic tree species exported from arboles/treepack1 & treepack5
 * (normalized to 10.0m height with trunk base at Y=0), organizes placements into
 * 240m spatial chunks with per-chunk InstancedMesh pools, and automatically
 * replaces embedded low-poly trees inside streamed Blender landmark GLBs.
 */

const TREE_CATALOG = [
  // Wide / broadleaf / park & plaza shade trees
  { id: 'tree_01', url: '/models/trees/tree_01.glb', kind: 'broadleaf', baseHeight: 10.0 },
  { id: 'tree_02', url: '/models/trees/tree_02.glb', kind: 'broadleaf', baseHeight: 10.0 },
  { id: 'tree_06', url: '/models/trees/tree_06.glb', kind: 'broadleaf', baseHeight: 10.0 },
  { id: 'tree_08', url: '/models/trees/tree_08.glb', kind: 'broadleaf', baseHeight: 10.0 },
  // Tall / slender / riparian / conifer / poplar trees
  { id: 'tree_03', url: '/models/trees/tree_03.glb', kind: 'tall', baseHeight: 10.0 },
  { id: 'tree_04', url: '/models/trees/tree_04.glb', kind: 'tall', baseHeight: 10.0 },
  { id: 'tree_05', url: '/models/trees/tree_05.glb', kind: 'tall', baseHeight: 10.0 },
  { id: 'tree_07', url: '/models/trees/tree_07.glb', kind: 'tall', baseHeight: 10.0 },
];

const CHUNK_SIZE = 200;
const MAX_RENDER_DIST = 520;
const MAX_SHADOW_DIST = 125;

// Subtle natural color variation tints (multiplied against realistic leaf textures)
const NATURAL_TINTS = [
  new THREE.Color('#ffffff'),
  new THREE.Color('#f4fae8'),
  new THREE.Color('#e8f2dc'),
  new THREE.Color('#fbf5e2'),
  new THREE.Color('#e2eed8'),
];

const BLOSSOM_TINT = new THREE.Color('#ffd6ea');

// Embedded low-poly tree detection inside Blender landmark GLBs
const EMBEDDED_TREE_RE = /(?:^|_)(?:tree[a-z0-9]*|plazatree|arbol|poplar|conifer)(?:_|\d|$)/i;
const EMBEDDED_EXCLUDE_RE =
  /marquesina|entry_?canopy|porch_?canopy|door_?leaf|cloverleaf|streetprop|sidewalk|asphalt|road|street_|sign|logo|palm/i;
const PART_SUFFIX_RE = /(?:_?(?:canopy|crown\d*|copa\d*|foliage|trunk|tronco|leaves|leaf)(?:_\d+|\d+)?)+$/i;

function hash2D(x, z) {
  let h = (Math.imul(Math.round(x * 10), 374761393) + Math.imul(Math.round(z * 10), 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export class TreeSystem {
  constructor(scene) {
    this.scene = scene;
    this.root = new THREE.Group();
    this.root.name = 'realistic_trees_root';
    this.scene.add(this.root);

    this.species = []; // { id, kind, baseHeight, parts: [{ geometry, material, isFoliage }] }
    this.broadleafIndices = [];
    this.tallIndices = [];
    this.loaded = false;
    this._loadPromise = null;

    // Spatial chunks: key "cx,cz" -> { cx, cz, centerX, centerZ, entries: [], meshes: [], dirty: bool }
    this.chunks = new Map();
    this.totalTrees = 0;

    this._dummy = new THREE.Object3D();
    this._lastUpdateX = Infinity;
    this._lastUpdateZ = Infinity;
  }

  async load() {
    if (this.loaded) return this.species;
    if (this._loadPromise) return this._loadPromise;

    const loader = getAssetLoader();
    this._loadPromise = Promise.all(
      TREE_CATALOG.map(async (entry) => {
        try {
          const gltf = await loader.loadAsync(entry.url);
          const parts = [];
          gltf.scene.updateMatrixWorld(true);

          gltf.scene.traverse((child) => {
            if (!child.isMesh || !child.geometry) return;
            const geo = child.geometry.clone();
            geo.applyMatrix4(child.matrixWorld);
            geo.computeBoundingSphere();

            const rawMat = Array.isArray(child.material) ? child.material[0] : child.material;
            if (!rawMat) return;

            const matName = (rawMat.name || '').toLowerCase();
            const isFoliage =
              matName.includes('foliage') ||
              rawMat.alphaTest > 0 ||
              rawMat.transparent === true;

            const mat = rawMat.clone();
            if (mat.map) {
              mat.map.colorSpace = THREE.SRGBColorSpace;
              mat.map.anisotropy = 4;
              mat.map.needsUpdate = true;
            }
            if (mat.normalMap) {
              mat.normalMap.colorSpace = THREE.NoColorSpace;
            }

            if (isFoliage) {
              mat.transparent = false;
              mat.alphaTest = 0.42;
              mat.side = THREE.DoubleSide;
              mat.depthWrite = true;
              mat.roughness = 0.85;
              mat.metalness = 0.0;
              mat.envMapIntensity = 0.72;
            } else {
              mat.transparent = false;
              mat.alphaTest = 0;
              mat.side = THREE.FrontSide;
              mat.depthWrite = true;
              mat.roughness = 0.92;
              mat.metalness = 0.0;
              mat.envMapIntensity = 0.62;
            }
            mat.userData = { ...mat.userData, pbrAudited: true, pbrColorTuned: true, pbrRoughnessTuned: true };
            mat.needsUpdate = true;

            parts.push({ geometry: geo, material: mat, isFoliage });
          });

          if (!parts.length) return null;
          return {
            id: entry.id,
            kind: entry.kind,
            baseHeight: entry.baseHeight,
            parts,
          };
        } catch (err) {
          console.warn(`TreeSystem: failed to load ${entry.url}:`, err);
          return null;
        }
      })
    ).then((results) => {
      this.species = results.filter(Boolean);
      this.broadleafIndices = [];
      this.tallIndices = [];
      this.species.forEach((sp, idx) => {
        if (sp.kind === 'broadleaf') this.broadleafIndices.push(idx);
        else this.tallIndices.push(idx);
      });
      this.loaded = this.species.length > 0;
      if (this.loaded) {
        this.flush();
      }
      return this.species;
    });

    return this._loadPromise;
  }

  _pickSpecies(x, z, kind = 'any') {
    if (!this.species.length) return 0;
    const h = hash2D(x, z);
    if (kind === 'broadleaf' && this.broadleafIndices.length) {
      return this.broadleafIndices[Math.floor(h * this.broadleafIndices.length) % this.broadleafIndices.length];
    }
    if (kind === 'tall' && this.tallIndices.length) {
      return this.tallIndices[Math.floor(h * this.tallIndices.length) % this.tallIndices.length];
    }
    return Math.floor(h * this.species.length) % this.species.length;
  }

  /**
   * Registers a single realistic tree placement. Call `flush()` after adding a batch.
   */
  addTree(x, y, z, opts = {}) {
    if (!isFinite(x) || !isFinite(y) || !isFinite(z)) return;
    const kind = opts.kind || 'any';
    const speciesIdx =
      typeof opts.speciesIdx === 'number'
        ? opts.speciesIdx
        : this.loaded
          ? this._pickSpecies(x, z, kind)
          : null;
    const height = Math.max(2.5, Math.min(28.0, opts.height ?? 9.5));
    const scaleXZ = opts.scaleXZ ?? 1.0;
    const rotY = opts.rotY ?? hash2D(x + 17.3, z - 9.1) * Math.PI * 2;
    const tint = opts.blossom
      ? BLOSSOM_TINT
      : opts.tint || NATURAL_TINTS[Math.floor(hash2D(x - 5.1, z + 13.7) * NATURAL_TINTS.length)];

    const cx = Math.floor(x / CHUNK_SIZE);
    const cz = Math.floor(z / CHUNK_SIZE);
    const key = `${cx},${cz}`;
    let chunk = this.chunks.get(key);
    if (!chunk) {
      chunk = {
        cx,
        cz,
        centerX: (cx + 0.5) * CHUNK_SIZE,
        centerZ: (cz + 0.5) * CHUNK_SIZE,
        entries: [],
        meshes: [],
        dirty: true,
      };
      this.chunks.set(key, chunk);
    }

    chunk.entries.push({ x, y, z, height, scaleXZ, rotY, kind, speciesIdx, tint });
    chunk.dirty = true;
    this.totalTrees++;
  }

  /**
   * Scans a loaded landmark GLB scene, extracts every embedded low-poly tree
   * (trunk + canopy/crown/copa meshes), hides the old low-poly meshes, and
   * registers matching realistic instanced trees at their exact world coordinates.
   *
   * Call BEFORE `mergeStaticModel(model)`!
   */
  replaceEmbeddedTreesInModel(model, transform = null) {
    if (!model) return 0;

    // Build world matrix for the model (either already positioned on `model` or passed via `transform`)
    let parentMatrix = null;
    if (transform) {
      const dummy = new THREE.Object3D();
      dummy.position.set(transform.x ?? 0, transform.y ?? 0, transform.z ?? 0);
      dummy.rotation.y = transform.rotY ?? 0;
      dummy.scale.setScalar(transform.scale ?? 1.0);
      dummy.updateMatrix();
      parentMatrix = dummy.matrix;
    }

    model.updateMatrixWorld(true);

    // Group candidate tree meshes by their tree base prefix
    const groups = new Map();
    model.traverse((child) => {
      if (!child.isMesh || !child.visible) return;
      const name = child.name || '';
      if (!EMBEDDED_TREE_RE.test(name)) return;
      if (EMBEDDED_EXCLUDE_RE.test(name)) return;

      const baseKey = name.replace(PART_SUFFIX_RE, '') || name;
      let grp = groups.get(baseKey);
      if (!grp) {
        grp = { key: baseKey, meshes: [], trunkMeshes: [] };
        groups.set(baseKey, grp);
      }
      grp.meshes.push(child);
      if (/trunk|tronco/i.test(name)) {
        grp.trunkMeshes.push(child);
      }
    });

    let replaced = 0;
    const box = new THREE.Box3();
    const tmpBox = new THREE.Box3();
    const trunkBox = new THREE.Box3();
    const mat4 = new THREE.Matrix4();

    for (const grp of groups.values()) {
      box.makeEmpty();
      trunkBox.makeEmpty();

      for (const m of grp.meshes) {
        if (!m.geometry) continue;
        if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
        if (!m.geometry.boundingBox) continue;

        if (parentMatrix) {
          mat4.multiplyMatrices(parentMatrix, m.matrixWorld);
        } else {
          mat4.copy(m.matrixWorld);
        }

        tmpBox.copy(m.geometry.boundingBox).applyMatrix4(mat4);
        box.union(tmpBox);
        if (grp.trunkMeshes.includes(m)) {
          trunkBox.union(tmpBox);
        }
      }

      if (box.isEmpty()) continue;

      const sizeX = box.max.x - box.min.x;
      const sizeY = box.max.y - box.min.y;
      const sizeZ = box.max.z - box.min.z;
      const spanXZ = Math.max(sizeX, sizeZ);

      // Skip degenerate tiny props or mega-merged multi-tree meshes
      if (sizeY < 1.8 || sizeY > 32.0) continue;
      if (spanXZ > Math.max(16.0, sizeY * 2.2)) continue;

      // Hide original low-poly meshes so mergeStaticModel skips them
      for (const m of grp.meshes) {
        m.visible = false;
      }

      // Anchor X/Z on trunk center when available, otherwise full tree center
      const anchorBox = !trunkBox.isEmpty() ? trunkBox : box;
      const wx = (anchorBox.min.x + anchorBox.max.x) * 0.5;
      const wz = (anchorBox.min.z + anchorBox.max.z) * 0.5;
      const wy = box.min.y;

      const isTall = /conifer|poplar|araucaria|pino|cypress|cipres/i.test(grp.key);
      // Realistic trees look best slightly fuller than minimal low-poly primitives
      const targetHeight = Math.max(4.5, Math.min(22.0, sizeY * 1.12));

      this.addTree(wx, wy, wz, {
        height: targetHeight,
        kind: isTall ? 'tall' : 'broadleaf',
      });
      replaced++;
    }

    if (replaced > 0 && this.loaded) {
      this.flush();
    }
    return replaced;
  }

  /**
   * Rebuilds InstancedMesh pools for any spatial chunks that received new trees.
   */
  flush() {
    if (!this.loaded || !this.species.length) return;

    const dummy = this._dummy;
    const sphereCenter = new THREE.Vector3();

    for (const chunk of this.chunks.values()) {
      if (!chunk.dirty) continue;
      chunk.dirty = false;

      // Remove old chunk meshes
      for (const m of chunk.meshes) {
        this.root.remove(m);
        m.dispose();
      }
      chunk.meshes.length = 0;

      if (!chunk.entries.length) continue;

      // Bucket entries by species index
      const bySpecies = new Map();
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

      for (const e of chunk.entries) {
        if (e.speciesIdx === null || e.speciesIdx === undefined) {
          e.speciesIdx = this._pickSpecies(e.x, e.z, e.kind);
        }
        const idx = e.speciesIdx % this.species.length;
        let arr = bySpecies.get(idx);
        if (!arr) {
          arr = [];
          bySpecies.set(idx, arr);
        }
        arr.push(e);

        if (e.x - 8 < minX) minX = e.x - 8;
        if (e.x + 8 > maxX) maxX = e.x + 8;
        if (e.y - 1 < minY) minY = e.y - 1;
        if (e.y + e.height + 2 > maxY) maxY = e.y + e.height + 2;
        if (e.z - 8 < minZ) minZ = e.z - 8;
        if (e.z + 8 > maxZ) maxZ = e.z + 8;
      }

      sphereCenter.set((minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5);
      const radius = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) * 0.5;
      const chunkSphere = new THREE.Sphere(sphereCenter.clone(), Math.max(15, radius));

      for (const [spIdx, list] of bySpecies.entries()) {
        const sp = this.species[spIdx];
        for (const part of sp.parts) {
          const inst = new THREE.InstancedMesh(part.geometry, part.material, list.length);
          inst.name = `tree_chunk_${chunk.cx}_${chunk.cz}_${sp.id}`;
          inst.userData.skipPBRAudit = true;
          inst.castShadow = true;
          inst.receiveShadow = !part.isFoliage; // bark receives shadows; alpha foliage avoids self-shadow acne
          inst.frustumCulled = true;
          inst.boundingSphere = chunkSphere.clone();

          for (let i = 0; i < list.length; i++) {
            const e = list[i];
            const sy = e.height / sp.baseHeight;
            const sxz = sy * e.scaleXZ;
            dummy.position.set(e.x, e.y - 0.35 * sy, e.z);
            dummy.rotation.set(0, e.rotY, 0);
            dummy.scale.set(sxz, sy, sxz);
            dummy.updateMatrix();
            inst.setMatrixAt(i, dummy.matrix);
            if (part.isFoliage) {
              inst.setColorAt(i, e.tint);
            }
          }

          inst.instanceMatrix.needsUpdate = true;
          if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
          inst.matrixAutoUpdate = false;
          inst.updateMatrix();

          this.root.add(inst);
          chunk.meshes.push(inst);
        }
      }
    }

    // Force next update() to refresh distance visibility
    this._lastUpdateX = Infinity;
    this._lastUpdateZ = Infinity;
  }

  /**
   * Distance-culls far chunks and disables shadow casting on chunks outside the shadow frustum.
   */
  update(cameraPos) {
    if (!cameraPos || !this.chunks.size) return;
    const dxMove = cameraPos.x - this._lastUpdateX;
    const dzMove = cameraPos.z - this._lastUpdateZ;
    if (dxMove * dxMove + dzMove * dzMove < 64) return; // update every ~8m of movement
    this._lastUpdateX = cameraPos.x;
    this._lastUpdateZ = cameraPos.z;

    const maxVisSq = (MAX_RENDER_DIST + CHUNK_SIZE * 0.75) ** 2;
    const maxShadSq = (MAX_SHADOW_DIST + CHUNK_SIZE * 0.75) ** 2;

    for (const chunk of this.chunks.values()) {
      const dx = chunk.centerX - cameraPos.x;
      const dz = chunk.centerZ - cameraPos.z;
      const dSq = dx * dx + dz * dz;
      const vis = dSq <= maxVisSq;
      const shad = vis && dSq <= maxShadSq;
      for (const m of chunk.meshes) {
        m.visible = vis;
        m.castShadow = shad;
      }
    }
  }
}
