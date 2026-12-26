import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

let sharedLoader = null;
let dracoLoader = null;
let ktx2Loader = null;

/**
 * Initializes the single shared GLTFLoader for the entire app with:
 * - MeshoptDecoder (EXT_meshopt_compression)
 * - DRACOLoader (KHR_draco_mesh_compression)
 * - KTX2Loader (KHR_texture_basisu / BasisU GPU-compressed textures)
 */
export function initAssetLoader(renderer) {
  if (sharedLoader && ktx2Loader) return sharedLoader;

  const loader = sharedLoader || new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);

  if (!dracoLoader) {
    dracoLoader = new DRACOLoader();
    dracoLoader.setDecoderPath(
      'https://cdn.jsdelivr.net/npm/three@0.174.0/examples/jsm/libs/draco/gltf/'
    );
    loader.setDRACOLoader(dracoLoader);
  }

  if (renderer && !ktx2Loader) {
    ktx2Loader = new KTX2Loader();
    ktx2Loader.setTranscoderPath(
      'https://cdn.jsdelivr.net/npm/three@0.174.0/examples/jsm/libs/basis/'
    );
    ktx2Loader.detectSupport(renderer);
    loader.setKTX2Loader(ktx2Loader);
  }

  sharedLoader = loader;
  return sharedLoader;
}

/**
 * Returns the shared GLTFLoader (always with Meshopt + Draco; plus KTX2 once initAssetLoader ran).
 */
export function getAssetLoader() {
  if (!sharedLoader) {
    return initAssetLoader(null);
  }
  return sharedLoader;
}

/**
 * Properly disposes GPU resources (geometries, and optionally materials + textures) in a subtree.
 * Use `{ disposeMaterials: false }` immediately after `mergeStaticModel(model)` because the
 * merged meshes reuse the original material instances while cloning/baking geometries.
 */
export function disposeObject3D(root, { disposeMaterials = true } = {}) {
  if (!root) return;
  const geometries = new Set();
  const materials = new Set();
  const textures = new Set();

  root.traverse((obj) => {
    if (obj.geometry) geometries.add(obj.geometry);
    if (disposeMaterials && obj.material) {
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (!m) continue;
        materials.add(m);
        for (const val of Object.values(m)) {
          if (val && val.isTexture) textures.add(val);
        }
      }
    }
  });

  for (const g of geometries) g.dispose();
  for (const t of textures) t.dispose();
  for (const m of materials) m.dispose();
}
