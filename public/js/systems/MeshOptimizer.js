import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/**
 * Generates a deduplication key for PBR materials so meshes sharing identical
 * untextured materials can be merged into a single draw call.
 * Textured materials are keyed strictly by UUID to preserve UV/texture bindings.
 */
function getMaterialMergeKey(mat) {
  if (!mat) return 'null';
  const hasTexture = !!(
    mat.map ||
    mat.normalMap ||
    mat.roughnessMap ||
    mat.metalnessMap ||
    mat.aoMap ||
    mat.bumpMap ||
    mat.emissiveMap ||
    mat.alphaMap ||
    mat.displacementMap ||
    mat.clearcoatMap ||
    mat.clearcoatNormalMap ||
    mat.clearcoatRoughnessMap
  );
  if (hasTexture || (!mat.isMeshStandardMaterial && !mat.isMeshBasicMaterial)) {
    return `uuid:${mat.uuid}`;
  }

  const c = mat.color ? mat.color.getHexString() : 'ffffff';
  const e = mat.emissive ? mat.emissive.getHexString() : '000000';
  const ei = (mat.emissiveIntensity ?? 1).toFixed(2);
  const r = (mat.roughness ?? 0.85).toFixed(2);
  const m = (mat.metalness ?? 0).toFixed(2);
  const env = (mat.envMapIntensity ?? 1).toFixed(2);
  const tr = mat.transparent ? 1 : 0;
  const op = (mat.opacity ?? 1).toFixed(2);
  const vc = mat.vertexColors ? 1 : 0;
  const dw = mat.depthWrite ? 1 : 0;
  const po = mat.polygonOffset ? `${mat.polygonOffsetFactor}:${mat.polygonOffsetUnits}` : '0';
  const kind = mat.isMeshPhysicalMaterial ? 'phys' : mat.isMeshStandardMaterial ? 'std' : 'basic';

  return `${kind}|${c}|${e}|${ei}|${r}|${m}|${env}|${tr}|${op}|${mat.side}|${vc}|${dw}|${po}`;
}

/**
 * Flips triangle winding on a BufferGeometry when transformed by a negative-determinant matrix
 * (e.g. mirrored Blender objects).
 */
function flipGeometryWinding(geo) {
  const index = geo.getIndex();
  if (index) {
    const arr = index.array;
    for (let i = 0; i < arr.length; i += 3) {
      const tmp = arr[i + 1];
      arr[i + 1] = arr[i + 2];
      arr[i + 2] = tmp;
    }
    index.needsUpdate = true;
  } else {
    for (const name of Object.keys(geo.attributes)) {
      const attr = geo.attributes[name];
      const itemSize = attr.itemSize;
      const arr = attr.array;
      for (let i = 0; i < attr.count; i += 3) {
        for (let k = 0; k < itemSize; k++) {
          const idx1 = (i + 1) * itemSize + k;
          const idx2 = (i + 2) * itemSize + k;
          const tmp = arr[idx1];
          arr[idx1] = arr[idx2];
          arr[idx2] = tmp;
        }
      }
      attr.needsUpdate = true;
    }
  }
}

/**
 * Converts any InterleavedBufferAttribute, normalized integer attribute
 * (e.g. KHR_mesh_quantization Int16Array / Int8Array / Uint16Array from Meshopt),
 * or non-Float32Array vertex attribute into a plain non-normalized Float32Array.
 *
 * CRITICAL: Must run BEFORE geo.applyMatrix4() — otherwise Three.js writes
 * world-space floats back into a normalized Int16Array, causing integer wrap-around
 * and severely deforming quantized GLB models (such as traffic cars).
 */
function dequantizeGeometry(geo) {
  for (const attrName of Object.keys(geo.attributes)) {
    const attr = geo.attributes[attrName];
    if (
      attr.isInterleavedBufferAttribute ||
      attr.normalized ||
      !(attr.array instanceof Float32Array)
    ) {
      const count = attr.count;
      const itemSize = attr.itemSize;
      const buf = new Float32Array(count * itemSize);
      for (let i = 0; i < count; i++) {
        buf[i * itemSize] = attr.getX(i);
        if (itemSize > 1) buf[i * itemSize + 1] = attr.getY(i);
        if (itemSize > 2) buf[i * itemSize + 2] = attr.getZ(i);
        if (itemSize > 3) buf[i * itemSize + 3] = attr.getW(i);
      }
      geo.setAttribute(attrName, new THREE.BufferAttribute(buf, itemSize, false));
    }
  }
  return geo;
}

/**
 * Normalizes a list of BufferGeometries so mergeGeometries() succeeds cleanly:
 * - Matching indexed / non-indexed state
 * - Identical attribute set (position, normal, and uv/color when needed)
 */
function normalizeBucketGeometries(geos, material) {
  const needsUV = !!(
    material.map ||
    material.normalMap ||
    material.roughnessMap ||
    material.metalnessMap ||
    material.aoMap ||
    material.bumpMap ||
    material.emissiveMap ||
    material.alphaMap
  );
  const needsColor = !!material.vertexColors;

  let hasIndexed = false;
  let hasNonIndexed = false;
  let allHaveUV = true;
  let allHaveColor = true;

  for (const g of geos) {
    if (g.index) hasIndexed = true;
    else hasNonIndexed = true;
    if (!g.attributes.uv) allHaveUV = false;
    if (!g.attributes.color) allHaveColor = false;
  }

  const convertToNonIndexed = hasIndexed && hasNonIndexed;
  const keepUV = needsUV || allHaveUV;
  const keepColor = needsColor && allHaveColor;

  const out = [];
  for (let g of geos) {
    if (convertToNonIndexed && g.index) {
      const nonIdx = g.toNonIndexed();
      g.dispose();
      g = nonIdx;
    }

    if (!g.attributes.normal) {
      g.computeVertexNormals();
    }

    if (keepUV && !g.attributes.uv) {
      const count = g.attributes.position.count;
      g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
    }

    // Strip any extra or mismatched attributes (e.g. tangent, uv1, _batchid)
    for (const attrName of Object.keys(g.attributes)) {
      if (attrName === 'position' || attrName === 'normal') continue;
      if (attrName === 'uv' && keepUV) continue;
      if (attrName === 'color' && keepColor) continue;
      g.deleteAttribute(attrName);
    }

    // Ensure consistent typed arrays for position/normal/uv/color (Float32Array)
    for (const attrName of Object.keys(g.attributes)) {
      const attr = g.attributes[attrName];
      if (attr.isInterleavedBufferAttribute || !(attr.array instanceof Float32Array)) {
        const count = attr.count;
        const itemSize = attr.itemSize;
        const buf = new Float32Array(count * itemSize);
        for (let i = 0; i < count; i++) {
          buf[i * itemSize] = attr.getX(i);
          if (itemSize > 1) buf[i * itemSize + 1] = attr.getY(i);
          if (itemSize > 2) buf[i * itemSize + 2] = attr.getZ(i);
          if (itemSize > 3) buf[i * itemSize + 3] = attr.getW(i);
        }
        g.setAttribute(attrName, new THREE.BufferAttribute(buf, itemSize));
      }
    }

    out.push(g);
  }
  return out;
}

/**
 * Merges all visible static meshes inside `root` by material (and shadow flags),
 * returning a new compact THREE.Group with dramatically fewer draw calls.
 * Preserves local transforms relative to `root`.
 */
export function mergeStaticModel(root, options = {}) {
  const {
    castShadow = true,
    receiveShadow = true,
    freezeMatrices = true,
    filter = null,
    disposeSource = filter === null,
  } = options;

  root.updateMatrixWorld(true);
  const invRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const relMatrix = new THREE.Matrix4();

  const buckets = new Map();
  const unmerged = [];

  root.traverse((child) => {
    if (!child.isMesh || !child.visible) return;
    if (filter && !filter(child)) return;

    // Keep skinned, morph-target, instanced, or multi-material meshes untouched
    if (
      child.isSkinnedMesh ||
      child.isInstancedMesh ||
      Array.isArray(child.material) ||
      !child.geometry ||
      !child.geometry.attributes?.position ||
      child.geometry.morphAttributes?.position?.length
    ) {
      unmerged.push(child);
      return;
    }

    const mat = child.material;
    const cShadow = castShadow && child.castShadow;
    const rShadow = receiveShadow && child.receiveShadow;
    const key = `${getMaterialMergeKey(mat)}|cs:${cShadow ? 1 : 0}|rs:${rShadow ? 1 : 0}`;

    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { material: mat, castShadow: cShadow, receiveShadow: rShadow, geos: [], originals: [] };
      buckets.set(key, bucket);
    }

    relMatrix.multiplyMatrices(invRoot, child.matrixWorld);
    const clonedGeo = dequantizeGeometry(child.geometry.clone());
    clonedGeo.applyMatrix4(relMatrix);
    if (relMatrix.determinant() < 0) {
      flipGeometryWinding(clonedGeo);
    }

    bucket.geos.push(clonedGeo);
    bucket.originals.push(child);
  });

  const mergedGroup = new THREE.Group();
  mergedGroup.name = root.name ? `${root.name}_merged` : 'merged_model';

  for (const bucket of buckets.values()) {
    if (bucket.geos.length === 1) {
      const g = bucket.geos[0];
      if (!g.attributes.normal) g.computeVertexNormals();
      g.computeBoundingBox();
      g.computeBoundingSphere();
      const mesh = new THREE.Mesh(g, bucket.material);
      mesh.castShadow = bucket.castShadow;
      mesh.receiveShadow = bucket.receiveShadow;
      if (freezeMatrices) {
        mesh.matrixAutoUpdate = false;
        mesh.updateMatrix();
      }
      mergedGroup.add(mesh);
      continue;
    }

    const normalized = normalizeBucketGeometries(bucket.geos, bucket.material);
    const mergedGeo = mergeGeometries(normalized, false);

    if (mergedGeo) {
      for (const g of normalized) g.dispose();
      mergedGeo.computeBoundingBox();
      mergedGeo.computeBoundingSphere();
      const mesh = new THREE.Mesh(mergedGeo, bucket.material);
      mesh.castShadow = bucket.castShadow;
      mesh.receiveShadow = bucket.receiveShadow;
      if (freezeMatrices) {
        mesh.matrixAutoUpdate = false;
        mesh.updateMatrix();
      }
      mergedGroup.add(mesh);
    } else {
      // Fallback: keep individual geometries if merge failed
      for (const g of normalized) {
        const mesh = new THREE.Mesh(g, bucket.material);
        mesh.castShadow = bucket.castShadow;
        mesh.receiveShadow = bucket.receiveShadow;
        if (freezeMatrices) {
          mesh.matrixAutoUpdate = false;
          mesh.updateMatrix();
        }
        mergedGroup.add(mesh);
      }
    }
  }

  for (const mesh of unmerged) {
    relMatrix.multiplyMatrices(invRoot, mesh.matrixWorld);
    const clone = mesh.clone();
    clone.applyMatrix4(relMatrix);
    if (freezeMatrices) {
      clone.matrixAutoUpdate = false;
      clone.updateMatrix();
    }
    mergedGroup.add(clone);
  }

  // Safely dispose cloned/stripped source geometries not referenced by mergedGroup
  if (disposeSource) {
    const keptGeos = new Set();
    mergedGroup.traverse((obj) => {
      if (obj.geometry) keptGeos.add(obj.geometry);
    });
    const toDispose = new Set();
    root.traverse((obj) => {
      if (obj.geometry && !keptGeos.has(obj.geometry)) {
        toDispose.add(obj.geometry);
      }
    });
    for (const geo of toDispose) geo.dispose();
  }

  return mergedGroup;
}

/**
 * Freezes matrixAutoUpdate on a static subtree to skip per-frame matrix recomputation.
 */
export function freezeStaticSubtree(root) {
  root.updateMatrixWorld(true);
  root.traverse((obj) => {
    obj.matrixAutoUpdate = false;
    obj.updateMatrix();
  });
}
