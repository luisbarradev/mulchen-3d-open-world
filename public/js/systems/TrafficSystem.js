import * as THREE from 'three';
import { getAssetLoader } from './AssetLoader.js';
import { makeToonMaterial, stylizeGLBMaterials } from './ToonShaderSystem.js';
import { mergeStaticModel } from './MeshOptimizer.js';

/**
 * Catálogo de modelos 3D reales (.glb) de vehículos comunes en Chile / Biobío.
 * Cada entrada define su longitud real 1:1 en metros para normalizar escala.
 * `yawFix` permite corregir orientación si un modelo apunta a -Z en su origen.
 */
const CAR_CATALOG = [
  { id: 'toyota-corolla', label: 'Toyota Corolla', file: '/models/cars/toyota-corolla.glb', length: 4.55, yawFix: 0, weight: 1.4 },
  { id: 'chevrolet-corsa', label: 'Chevrolet Corsa', file: '/models/cars/chevrolet-corsa.glb', length: 3.95, yawFix: 0, weight: 1.4 },
  { id: 'nissan-frontier', label: 'Nissan Frontier', file: '/models/cars/nissan-frontier.glb', length: 5.15, yawFix: 0, weight: 1.3 },
  { id: 'hyundai-santa-fe', label: 'Hyundai Santa Fe', file: '/models/cars/hyundai-santa-fe.glb', length: 4.68, yawFix: 0, weight: 1.0 },
  { id: 'peugeot-partner', label: 'Peugeot Partner', file: '/models/cars/peugeot-partner.glb', length: 4.38, yawFix: 0, weight: 1.1 },
  { id: 'nissan-versa', label: 'Nissan Versa', file: '/models/cars/nissan-versa.glb', length: 4.48, yawFix: 0, weight: 1.2 },
  { id: 'hyundai-ix35', label: 'Hyundai ix35', file: '/models/cars/hyundai-ix35.glb', length: 4.42, yawFix: 0, weight: 1.0 },
  { id: 'ford-focus', label: 'Ford Focus', file: '/models/cars/ford-focus.glb', length: 4.32, yawFix: 0, weight: 1.1 },
];

const ROAD_SPEEDS = {
  motorway: 18.5,
  secondary: 12.0,
  tertiary: 10.5,
  unclassified: 9.0,
  residential: 8.2,
  living_street: 6.2,
};

const ROAD_SPAWN_WEIGHT = {
  secondary: 4.0,
  tertiary: 3.2,
  motorway: 1.6,
  residential: 1.2,
  unclassified: 1.0,
  living_street: 0.4,
};

const DRIVABLE_TYPES = new Set([
  'motorway',
  'secondary',
  'tertiary',
  'residential',
  'living_street',
  'unclassified',
]);

export class TrafficSystem {
  constructor(scene, world, options = {}) {
    this.scene = scene;
    this.world = world;
    this.maxVehicles = options.maxVehicles ?? 22;
    this.despawnRadius = options.despawnRadius ?? 240;
    this.spawnMinRadius = options.spawnMinRadius ?? 65;
    this.spawnMaxRadius = options.spawnMaxRadius ?? 200;

    this.group = new THREE.Group();
    this.group.name = 'traffic_system';
    this.scene.add(this.group);

    this.nodes = new Map();
    this.adj = new Map();
    this.edges = [];
    this.weightedEdges = [];
    this.totalEdgeWeight = 0;

    this.templates = [];
    this.vehicles = [];
    this.ready = false;
    this.isNight = false;

    this._up = new THREE.Vector3(0, 1, 0);
    this._tmpQuat = new THREE.Quaternion();
    this._yawQuat = new THREE.Quaternion();
    this._tmpNormal = new THREE.Vector3();
    this._hlGeo = new THREE.BoxGeometry(0.24, 0.11, 0.06);
    this._tlGeo = new THREE.BoxGeometry(0.26, 0.11, 0.06);
    this._lodBodyGeo = new THREE.BoxGeometry(1, 1, 1);
    this._lodGlassMat = new THREE.MeshStandardMaterial({ color: 0x26323d, roughness: 0.25, metalness: 0.2 });
    this._lodPaintMats = [0xd8dde3, 0x3b4856, 0x993838, 0x2c4a6b, 0x6b7075, 0xc9b89e].map(
      (hex) => new THREE.MeshStandardMaterial({ color: hex, roughness: 0.55, metalness: 0.25 })
    );

    // Pre-allocate a single shared SpotLight pair for whichever traffic car the player drives
    // (avoids adding new SpotLights at runtime, which triggers full-scene WebGL shader recompilation!)
    this._sharedSpotL = new THREE.SpotLight(0xfde3d0, 0, 58, Math.PI / 5, 0.45, 1.3);
    this._sharedTargetL = new THREE.Object3D();
    this._sharedSpotL.target = this._sharedTargetL;
    this._sharedSpotR = new THREE.SpotLight(0xfde3d0, 0, 58, Math.PI / 5, 0.45, 1.3);
    this._sharedTargetR = new THREE.Object3D();
    this._sharedSpotR.target = this._sharedTargetR;
    this.group.add(this._sharedSpotL, this._sharedTargetL, this._sharedSpotR, this._sharedTargetR);
  }

  async init(initialFocusPos = { x: 0, z: 0 }) {
    this._buildRoadGraph();
    if (this.edges.length === 0) {
      console.warn('[TrafficSystem] No se encontraron calles manejables para tráfico.');
      return;
    }

    await this._loadCarTemplates();
    if (this.templates.length === 0) {
      this.templates.push(this._createFallbackTemplate('#3b82f6', 4.3));
      this.templates.push(this._createFallbackTemplate('#ef4444', 4.1));
      this.templates.push(this._createFallbackTemplate('#e5e7eb', 4.6));
    }

    this._spawnInitialFleet(initialFocusPos);
    this.ready = true;
  }

  _buildRoadGraph() {
    const roads = this.world?.mapData?.roads || [];
    const snapKey = (x, z) => `${Math.round(x * 2)}_${Math.round(z * 2)}`;

    const rawNodes = new Map();
    const rawAdj = new Map();

    const getOrCreate = (x, z) => {
      const k = snapKey(x, z);
      if (!rawNodes.has(k)) {
        rawNodes.set(k, { id: k, x, z });
        rawAdj.set(k, []);
      }
      return k;
    };

    for (const r of roads) {
      if (!DRIVABLE_TYPES.has(r.type) || !r.pts || r.pts.length < 2) continue;
      const width = r.width || 7.5;
      const speedLimit = ROAD_SPEEDS[r.type] || 8.5;
      const spawnWeight = ROAD_SPAWN_WEIGHT[r.type] || 1.0;

      for (let i = 0; i < r.pts.length - 1; i++) {
        const a = r.pts[i];
        const b = r.pts[i + 1];
        const dx = b[0] - a[0];
        const dz = b[1] - a[1];
        const len = Math.hypot(dx, dz);
        if (len < 2.0) continue;

        const u = getOrCreate(a[0], a[1]);
        const v = getOrCreate(b[0], b[1]);
        if (u === v) continue;

        const ux = dx / len;
        const uz = dz / len;
        const laneOffset = Math.min(2.2, Math.max(1.35, width * 0.24));

        // Forward edge u -> v (right-hand lane in Chile: right normal is (-uz, ux))
        rawAdj.get(u).push({
          from: u,
          to: v,
          ax: a[0],
          az: a[1],
          bx: b[0],
          bz: b[1],
          ux,
          uz,
          rx: -uz,
          rz: ux,
          len,
          width,
          laneOffset,
          speedLimit,
          type: r.type,
          name: r.name || '',
          spawnWeight: spawnWeight * Math.min(len, 120),
        });

        // Reverse edge v -> u (right-hand lane in opposite direction: (uz, -ux))
        rawAdj.get(v).push({
          from: v,
          to: u,
          ax: b[0],
          az: b[1],
          bx: a[0],
          bz: a[1],
          ux: -ux,
          uz: -uz,
          rx: uz,
          rz: -ux,
          len,
          width,
          laneOffset,
          speedLimit,
          type: r.type,
          name: r.name || '',
          spawnWeight: spawnWeight * Math.min(len, 120),
        });
      }
    }

    // Keep only the largest connected component so cars never spawn in isolated stubs
    const visited = new Set();
    let bestComp = new Set();
    for (const id of rawNodes.keys()) {
      if (visited.has(id)) continue;
      const comp = new Set();
      const stack = [id];
      visited.add(id);
      while (stack.length) {
        const cur = stack.pop();
        comp.add(cur);
        for (const e of rawAdj.get(cur) || []) {
          if (!visited.has(e.to)) {
            visited.add(e.to);
            stack.push(e.to);
          }
        }
      }
      if (comp.size > bestComp.size) bestComp = comp;
    }

    this.nodes.clear();
    this.adj.clear();
    this.edges = [];
    this.weightedEdges = [];
    this.totalEdgeWeight = 0;

    for (const id of bestComp) {
      this.nodes.set(id, rawNodes.get(id));
      const list = (rawAdj.get(id) || []).filter((e) => bestComp.has(e.to));
      this.adj.set(id, list);
      for (const e of list) {
        this.edges.push(e);
        if (e.len >= 12) {
          this.totalEdgeWeight += e.spawnWeight;
          this.weightedEdges.push({ edge: e, acc: this.totalEdgeWeight });
        }
      }
    }
  }

  async _loadCarTemplates() {
    const loader = getAssetLoader();

    const results = await Promise.allSettled(
      CAR_CATALOG.map(
        (spec) =>
          new Promise((resolve, reject) => {
            loader.load(
              spec.file,
              (gltf) => {
                try {
                  const template = this._normalizeCarModel(gltf.scene, spec);
                  resolve(template);
                } catch (err) {
                  reject(err);
                }
              },
              undefined,
              (err) => reject(err)
            );
          })
      )
    );

    for (let i = 0; i < results.length; i++) {
      if (results[i].status === 'fulfilled') {
        this.templates.push(results[i].value);
      } else {
        console.warn(`[TrafficSystem] No se pudo cargar ${CAR_CATALOG[i].file}:`, results[i].reason);
      }
    }
  }

  _normalizeCarModel(rawScene, spec) {
    // Wrap so we can rotate/scale cleanly without mutating internal bone/node assumptions
    const wrapper = new THREE.Group();
    wrapper.name = `car_tpl_${spec.id}`;
    wrapper.add(rawScene);

    // First bounding box to detect major horizontal axis
    rawScene.updateMatrixWorld(true);
    let box = new THREE.Box3().setFromObject(rawScene);
    const rawSize = new THREE.Vector3();
    box.getSize(rawSize);

    // If model is oriented along X instead of Z, rotate 90 deg around Y
    if (rawSize.x > rawSize.z * 1.12) {
      rawScene.rotation.y += Math.PI / 2;
    }
    if (spec.yawFix) {
      rawScene.rotation.y += spec.yawFix;
    }

    rawScene.updateMatrixWorld(true);
    box = new THREE.Box3().setFromObject(rawScene);
    box.getSize(rawSize);

    const maxHoriz = Math.max(rawSize.z, 0.001);
    const scale = spec.length / maxHoriz;
    rawScene.scale.multiplyScalar(scale);

    rawScene.updateMatrixWorld(true);
    box = new THREE.Box3().setFromObject(rawScene);
    const center = new THREE.Vector3();
    const finalSize = new THREE.Vector3();
    box.getCenter(center);
    box.getSize(finalSize);

    // Center X and Z, sit wheels flush on y = 0
    rawScene.position.x -= center.x;
    rawScene.position.z -= center.z;
    rawScene.position.y -= box.min.y;

    // Apply PBR audit, enable shadows, and guard against invisible/over-transparent/untextured car materials
    stylizeGLBMaterials(wrapper);
    this._fixCarMaterials(spec.id, wrapper);
    wrapper.traverse((child) => {
      if (!child.isMesh) return;
      child.castShadow = true;
      child.receiveShadow = true;
      const mats = Array.isArray(child.material) ? child.material : [child.material];
      for (const m of mats) {
        if (!m) continue;
        // Guard against transmission or near-zero opacity making car parts invisible
        if (m.transparent && m.opacity < 0.28 && !m.alphaMap) {
          m.opacity = 0.42;
          m.needsUpdate = true;
        }
        if (m.transparent && m.opacity >= 0.95 && !m.alphaMap) {
          m.transparent = false;
          m.needsUpdate = true;
        }
      }
    });

    const mergedCar = mergeStaticModel(wrapper, {
      castShadow: true,
      receiveShadow: true,
      freezeMatrices: true,
    });

    // Verify merged bounding box is valid (non-zero & finite) so a bad mesh never produces an invisible car
    mergedCar.updateMatrixWorld(true);
    const mergedBox = new THREE.Box3().setFromObject(mergedCar);
    const mergedSize = new THREE.Vector3();
    mergedBox.getSize(mergedSize);
    if (
      !isFinite(mergedSize.x) ||
      !isFinite(mergedSize.y) ||
      !isFinite(mergedSize.z) ||
      mergedSize.z < 1.0 ||
      mergedSize.y < 0.4
    ) {
      console.warn(`[TrafficSystem] Modelo ${spec.id} resultó con bounds inválidos; usando fallback.`);
      return this._createFallbackTemplate('#4b5563', spec.length);
    }

    return {
      id: spec.id,
      weight: spec.weight,
      scene: mergedCar,
      length: finalSize.z,
      width: Math.min(2.3, Math.max(1.5, finalSize.x)),
      height: finalSize.y,
    };
  }

  /**
   * Repairs broken/missing material colors on specific third-party car GLBs
   * (e.g. chevrolet-corsa exports all parts as pure white, hyundai-ix35 has placeholder neon RGB colors).
   */
  _fixCarMaterials(carId, root) {
    if (carId === 'chevrolet-corsa') {
      const corsaPaint = new THREE.Color('#2c4a6b'); // Authentic Chilean metallic navy-slate
      root.traverse((child) => {
        if (!child.isMesh || !child.material) return;
        const m = child.material.clone();
        const mn = (m.name || '').toLowerCase();
        if (mn.includes('tire')) {
          m.color.set('#1c1e22'); m.roughness = 0.9; m.metalness = 0.0;
        } else if (mn.includes('wheel') || mn.includes('hub') || mn.includes('disc') || mn.includes('logo')) {
          m.color.set('#bfc4cc'); m.roughness = 0.28; m.metalness = 0.82;
        } else if (mn.includes('interior') || mn.includes('chassis') || mn.includes('shifter') || mn.includes('spring') || mn.includes('upperarm') || mn.includes('caliper')) {
          m.color.set('#22262c'); m.roughness = 0.78; m.metalness = 0.25;
        } else if (mn.includes('cupper')) {
          m.color.set('#7a5b3e'); m.roughness = 0.5; m.metalness = 0.6;
        } else {
          // Body panels (Bootok, Doorrfok, Mala, Meshpart, Part, Tenth, Union)
          m.color.copy(corsaPaint); m.roughness = 0.34; m.metalness = 0.45;
        }
        m.needsUpdate = true;
        child.material = m;
      });
    } else if (carId === 'hyundai-ix35') {
      root.traverse((child) => {
        if (!child.isMesh || !child.material) return;
        const m = child.material.clone();
        const mn = (m.name || '').toLowerCase();
        if (mn === 'tucson') {
          m.color.set('#8f1d24'); m.roughness = 0.32; m.metalness = 0.48;
        } else if (mn === 'tucson_glass') {
          m.color.set('#1e2c3a'); m.roughness = 0.08; m.metalness = 0.15; m.transparent = true; m.opacity = 0.72;
        } else if (mn === 'mirror') {
          m.color.set('#cfd4dc'); m.roughness = 0.12; m.metalness = 0.9;
        } else if (mn === 'tucson_text') {
          m.color.set('#d5dae0'); m.roughness = 0.25; m.metalness = 0.85;
        } else if (mn.includes('leather')) {
          m.color.set('#2e2824'); m.roughness = 0.85; m.metalness = 0.0;
        } else if (mn === 'frontlights') {
          m.color.set('#e8e4d8'); m.roughness = 0.15; m.metalness = 0.1;
        } else if (mn.includes('rearlights')) {
          m.color.set('#8b1218'); m.roughness = 0.2; m.metalness = 0.1;
        }
        m.needsUpdate = true;
        child.material = m;
      });
    }
  }

  _createFallbackTemplate(colorHex, length = 4.2) {
    const group = new THREE.Group();
    const paint = makeToonMaterial({ color: colorHex, roughness: 0.35, metalness: 0.2 });
    const glass = makeToonMaterial({ color: '#2b3a4a', roughness: 0.15, metalness: 0.5 });
    const tire = makeToonMaterial({ color: '#1a1d22', roughness: 0.9 });

    const body = new THREE.Mesh(new THREE.BoxGeometry(1.75, 0.62, length), paint);
    body.position.y = 0.58;
    body.castShadow = true;
    body.receiveShadow = true;
    group.add(body);

    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.52, 0.52, length * 0.52), glass);
    cabin.position.set(0, 1.1, -0.15);
    cabin.castShadow = true;
    group.add(cabin);

    const wGeo = new THREE.CylinderGeometry(0.32, 0.32, 0.22, 12);
    wGeo.rotateZ(Math.PI / 2);
    for (const [wx, wz] of [
      [-0.86, length * 0.3],
      [0.86, length * 0.3],
      [-0.86, -length * 0.3],
      [0.86, -length * 0.3],
    ]) {
      const w = new THREE.Mesh(wGeo, tire);
      w.position.set(wx, 0.32, wz);
      group.add(w);
    }

    return {
      id: 'fallback',
      weight: 1,
      scene: group,
      length,
      width: 1.75,
      height: 1.4,
    };
  }

  _pickTemplate() {
    let total = 0;
    for (const t of this.templates) total += t.weight;
    let r = Math.random() * total;
    for (const t of this.templates) {
      r -= t.weight;
      if (r <= 0) return t;
    }
    return this.templates[0];
  }

  _createVehicleInstance() {
    const tpl = this._pickTemplate();
    const root = new THREE.Group();
    const bodyPivot = new THREE.Group();
    const modelClone = tpl.scene.clone(true);
    bodyPivot.add(modelClone);

    // Ultra-lightweight 24-triangle LOD proxy for mid-distance cars (85m - 190m)
    const lodProxy = new THREE.Group();
    const paintMat = this._lodPaintMats[Math.floor(Math.random() * this._lodPaintMats.length)];
    const lodBody = new THREE.Mesh(this._lodBodyGeo, paintMat);
    lodBody.scale.set(tpl.width, tpl.height * 0.44, tpl.length);
    lodBody.position.y = tpl.height * 0.34;
    const lodCabin = new THREE.Mesh(this._lodBodyGeo, this._lodGlassMat);
    lodCabin.scale.set(tpl.width * 0.84, tpl.height * 0.36, tpl.length * 0.52);
    lodCabin.position.set(0, tpl.height * 0.72, -tpl.length * 0.04);
    lodProxy.add(lodBody, lodCabin);
    lodProxy.visible = false;
    bodyPivot.add(lodProxy);

    root.add(bodyPivot);

    // Headlights & brake lights (small emissive quads so vehicles read clearly day & night)
    const hlMat = new THREE.MeshBasicMaterial({ color: 0xfff3d6 });
    const tlMat = new THREE.MeshBasicMaterial({ color: 0xcc1a1a });

    const hlGeo = this._hlGeo;
    const tlGeo = this._tlGeo;
    const halfW = tpl.width * 0.34;
    const halfL = tpl.length * 0.5 + 0.02;
    const lightY = Math.min(0.75, Math.max(0.48, tpl.height * 0.42));

    const hlL = new THREE.Mesh(hlGeo, hlMat);
    hlL.position.set(-halfW, lightY, halfL);
    const hlR = new THREE.Mesh(hlGeo, hlMat);
    hlR.position.set(halfW, lightY, halfL);

    const tlL = new THREE.Mesh(tlGeo, tlMat);
    tlL.position.set(-halfW, lightY + 0.04, -halfL);
    const tlR = new THREE.Mesh(tlGeo, tlMat);
    tlR.position.set(halfW, lightY + 0.04, -halfL);

    bodyPivot.add(hlL, hlR, tlL, tlR);
    this.group.add(root);

    const label = CAR_CATALOG.find((c) => c.id === tpl.id)?.label || 'Vehículo';

    const v = {
      root,
      position: root.position,
      bodyPivot,
      modelClone,
      lodProxy,
      modelId: tpl.id,
      label,
      length: tpl.length,
      width: tpl.width,
      radius: Math.max(1.55, tpl.length * 0.42),
      edge: null,
      distOnEdge: 0,
      speed: 0,
      steerAngle: 0,
      targetSpeed: 8,
      speedFactor: 0.85 + Math.random() * 0.3,
      yaw: 0,
      currentSlopeQ: new THREE.Quaternion(),
      braking: false,
      stoppedTimer: 0,
      playerControlled: false,
      parkedByPlayer: false,
      lightsOn: false,
      spotL: null,
      spotR: null,
      hlMat,
      tlMat,
      hlMeshes: [hlL, hlR],
      setLights: (on) => {
        v.lightsOn = !!on;
        if (v.spotL) v.spotL.intensity = v.lightsOn ? 42 : 0;
        if (v.spotR) v.spotR.intensity = v.lightsOn ? 42 : 0;
        v.hlMat.color.setHex(v.lightsOn ? 0xffffff : 0xddd6c5);
      },
      getExitPosition: (world) => this.getVehicleExitPosition(v, world),
    };
    return v;
  }

  _pickSpawnEdgeNear(focusPos, minDist, maxDist) {
    const candidates = [];
    const minSq = minDist * minDist;
    const maxSq = maxDist * maxDist;

    for (let i = 0; i < this.edges.length; i++) {
      const e = this.edges[i];
      if (e.len < 12) continue;
      const mx = (e.ax + e.bx) * 0.5;
      const mz = (e.az + e.bz) * 0.5;
      const dSq = (mx - focusPos.x) ** 2 + (mz - focusPos.z) ** 2;
      if (dSq >= minSq && dSq <= maxSq) {
        candidates.push(e);
      }
    }

    if (candidates.length === 0) {
      // Fallback: any weighted edge
      const r = Math.random() * this.totalEdgeWeight;
      for (const item of this.weightedEdges) {
        if (item.acc >= r) return item.edge;
      }
      return this.edges[Math.floor(Math.random() * this.edges.length)];
    }

    // Weighted pick among nearby candidates
    let totalW = 0;
    for (const c of candidates) totalW += c.spawnWeight;
    let pick = Math.random() * totalW;
    for (const c of candidates) {
      pick -= c.spawnWeight;
      if (pick <= 0) return c;
    }
    return candidates[0];
  }

  _isSpotClear(x, z, minSep = 11, ignoreVehicle = null) {
    const sepSq = minSep * minSep;
    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i];
      if (v === ignoreVehicle || !v.edge) continue;
      const dx = v.root.position.x - x;
      const dz = v.root.position.z - z;
      if (dx * dx + dz * dz < sepSq) return false;
    }
    return true;
  }

  _placeVehicleOnEdge(v, edge, distOnEdge) {
    v.edge = edge;
    v.distOnEdge = Math.max(0, Math.min(edge.len, distOnEdge));
    const px = edge.ax + edge.ux * v.distOnEdge + edge.rx * edge.laneOffset;
    const pz = edge.az + edge.uz * v.distOnEdge + edge.rz * edge.laneOffset;
    const py = this.world.getElevation(px, pz) + 0.06;

    v.root.position.set(px, py, pz);
    v.root.visible = true;
    if (v.modelClone) v.modelClone.visible = true;
    if (v.lodProxy) v.lodProxy.visible = false;
    v.yaw = Math.atan2(edge.ux, edge.uz);
    v.speed = edge.speedLimit * v.speedFactor * 0.7;
    v.stoppedTimer = 0;

    const normal = this.world.getTerrainNormal(px, pz, this._tmpNormal);
    v.currentSlopeQ.setFromUnitVectors(this._up, normal);
    this._yawQuat.setFromAxisAngle(this._up, v.yaw);
    v.bodyPivot.quaternion.copy(v.currentSlopeQ).multiply(this._yawQuat);
  }

  _spawnInitialFleet(focusPos) {
    for (let i = 0; i < this.maxVehicles; i++) {
      const v = this._createVehicleInstance();
      let placed = false;
      for (let tries = 0; tries < 12; tries++) {
        // Spread initial fleet around the player (35m..320m) so traffic is immediately visible!
        const edge = this._pickSpawnEdgeNear(focusPos, 35, 320);
        const d = Math.random() * Math.max(1, edge.len - 6) + 3;
        const px = edge.ax + edge.ux * d + edge.rx * edge.laneOffset;
        const pz = edge.az + edge.uz * d + edge.rz * edge.laneOffset;
        if (this._isSpotClear(px, pz, 12, v)) {
          this._placeVehicleOnEdge(v, edge, d);
          placed = true;
          break;
        }
      }
      if (!placed) {
        const edge = this._pickSpawnEdgeNear(focusPos, 60, 420);
        this._placeVehicleOnEdge(v, edge, edge.len * 0.5);
      }
      this.vehicles.push(v);
    }
  }

  _chooseNextEdge(currentEdge) {
    const outgoing = this.adj.get(currentEdge.to) || [];
    if (outgoing.length === 0) return null;

    // Filter out U-turns unless dead end
    const nonUTurn = outgoing.filter((e) => e.to !== currentEdge.from);
    const pool = nonUTurn.length > 0 ? nonUTurn : outgoing;
    if (pool.length === 1) return pool[0];

    // Weight by straightness (dot product) and road hierarchy
    let totalW = 0;
    const weights = pool.map((e) => {
      const dot = currentEdge.ux * e.ux + currentEdge.uz * e.uz; // -1..1
      const straightBonus = dot > 0.7 ? 3.5 : dot > 0.1 ? 1.5 : 0.7;
      const typeBonus = ROAD_SPAWN_WEIGHT[e.type] || 1.0;
      const w = straightBonus * typeBonus;
      totalW += w;
      return w;
    });

    let r = Math.random() * totalW;
    for (let i = 0; i < pool.length; i++) {
      r -= weights[i];
      if (r <= 0) return pool[i];
    }
    return pool[0];
  }

  _recycleVehicle(v, focusPos) {
    for (let tries = 0; tries < 10; tries++) {
      const edge = this._pickSpawnEdgeNear(focusPos, this.spawnMinRadius, this.spawnMaxRadius);
      const d = Math.random() * Math.max(1, edge.len - 6) + 3;
      const px = edge.ax + edge.ux * d + edge.rx * edge.laneOffset;
      const pz = edge.az + edge.uz * d + edge.rz * edge.laneOffset;
      if (this._isSpotClear(px, pz, 14, v)) {
        this._placeVehicleOnEdge(v, edge, d);
        return;
      }
    }
  }

  /**
   * Finds the nearest traffic/parked vehicle within maxDist of the player.
   */
  getNearestVehicle(pos, maxDist = 6.5) {
    let best = null;
    let bestDSq = maxDist * maxDist;
    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i];
      if (v.playerControlled || !v.root.visible) continue;
      const dx = v.root.position.x - pos.x;
      const dz = v.root.position.z - pos.z;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestDSq) {
        bestDSq = dSq;
        best = v;
      }
    }
    return best;
  }

  /**
   * Hands full player control to any traffic vehicle (stops AI & equips real headlights).
   */
  takeControlOfVehicle(v) {
    if (!v) return null;
    v.playerControlled = true;
    v.parkedByPlayer = false;
    v.braking = false;
    v.speed = Math.min(v.speed, 4.0);
    v.steerAngle = 0;
    v.root.visible = true;
    if (v.modelClone) v.modelClone.visible = true;
    if (v.lodProxy) v.lodProxy.visible = false;

    const halfW = v.width * 0.34;
    const halfL = v.length * 0.5 + 0.05;
    this._sharedSpotL.position.set(-halfW, 0.72, halfL);
    this._sharedTargetL.position.set(-0.8, 0.1, halfL + 16);
    this._sharedSpotR.position.set(halfW, 0.72, halfL);
    this._sharedTargetR.position.set(0.8, 0.1, halfL + 16);
    v.bodyPivot.add(this._sharedSpotL, this._sharedTargetL, this._sharedSpotR, this._sharedTargetR);
    v.spotL = this._sharedSpotL;
    v.spotR = this._sharedSpotR;
    v.setLights(this.isNight);
    return v;
  }

  /**
   * Releases a player-driven traffic vehicle, leaving it cleanly parked where exited.
   */
  releaseVehicle(v) {
    if (!v) return;
    v.playerControlled = false;
    v.parkedByPlayer = true;
    v.speed = 0;
    v.braking = false;
    v.setLights(false);
    if (v.spotL === this._sharedSpotL) {
      this._sharedSpotL.intensity = 0;
      this._sharedSpotR.intensity = 0;
      this.group.add(this._sharedSpotL, this._sharedTargetL, this._sharedSpotR, this._sharedTargetR);
      v.spotL = null;
      v.spotR = null;
    }
  }

  getVehicleExitPosition(v, world) {
    const sideOff = v.width * 0.5 + 1.15;
    const endOff = v.length * 0.5 + 1.15;
    const candidates = [
      [Math.cos(v.yaw) * sideOff, -Math.sin(v.yaw) * sideOff],
      [-Math.cos(v.yaw) * sideOff, Math.sin(v.yaw) * sideOff],
      [-Math.sin(v.yaw) * endOff, -Math.cos(v.yaw) * endOff],
      [Math.sin(v.yaw) * endOff, Math.cos(v.yaw) * endOff],
    ];
    for (const [ox, oz] of candidates) {
      const ex = v.root.position.x + ox;
      const ez = v.root.position.z + oz;
      const res = world.resolveCircleCollision(ex, ez, 0.65);
      if (!res.collided) {
        return new THREE.Vector3(res.x, world.getElevation(res.x, res.z) + 0.06, res.z);
      }
    }
    return new THREE.Vector3(v.root.position.x, world.getElevation(v.root.position.x, v.root.position.z) + 0.06, v.root.position.z);
  }

  /**
   * Drives a player-controlled traffic vehicle with full arcade-sim physics & collisions.
   */
  updatePlayerVehicle(v, dt, keys, world, starterCar = null) {
    if (!v || !v.playerControlled) return;

    let accel = 0;
    let steerInput = 0;
    let handbrake = false;

    if (keys.KeyW || keys.ArrowUp) accel += 1;
    if (keys.KeyS || keys.ArrowDown) accel -= 1;
    if (keys.KeyA || keys.ArrowLeft) steerInput += 1;
    if (keys.KeyD || keys.ArrowRight) steerInput -= 1;
    handbrake = !!keys.Space;

    const turbo = !!(keys.ShiftLeft || keys.ShiftRight);
    const maxSpeed = turbo ? 36.0 : 25.5;
    const maxReverse = -9.5;

    if (accel > 0) {
      v.speed += (turbo ? 16.5 : 11.8) * dt;
    } else if (accel < 0) {
      if (v.speed > 0.5) v.speed -= 24.0 * dt;
      else v.speed -= 7.8 * dt;
    } else {
      v.speed *= Math.pow(0.45, dt);
      if (Math.abs(v.speed) < 0.08) v.speed = 0;
    }

    // Slope gravity effect
    const fx = Math.sin(v.yaw);
    const fz = Math.cos(v.yaw);
    const hFront = world.getElevation(v.root.position.x + fx * 2.0, v.root.position.z + fz * 2.0);
    const hBack = world.getElevation(v.root.position.x - fx * 2.0, v.root.position.z - fz * 2.0);
    const slopeSin = Math.max(-0.35, Math.min(0.35, (hFront - hBack) / 4.0));
    if (Math.abs(v.speed) > 0.2 || accel !== 0) {
      v.speed -= slopeSin * 6.5 * dt;
    }

    if (handbrake) v.speed *= Math.pow(0.06, dt);
    v.speed = Math.max(maxReverse, Math.min(maxSpeed, v.speed));

    const targetSteer = steerInput * 0.52;
    v.steerAngle += (targetSteer - v.steerAngle) * Math.min(1, dt * 10);

    const turnFactor = Math.min(1, Math.abs(v.speed) / 3.0) * (v.speed >= 0 ? 1 : -1);
    const highSpeedDamp = 1 / (1 + Math.abs(v.speed) * 0.032);
    v.yaw += v.steerAngle * 2.4 * turnFactor * highSpeedDamp * dt;

    let nx = v.root.position.x + Math.sin(v.yaw) * v.speed * dt;
    let nz = v.root.position.z + Math.cos(v.yaw) * v.speed * dt;
    let hit = false;

    const resW = world.resolveCircleCollision(nx, nz, v.radius);
    nx = resW.x;
    nz = resW.z;
    if (resW.collided) hit = true;

    const resT = this.resolveVehicleCollision(nx, nz, v.radius, v);
    nx = resT.x;
    nz = resT.z;
    if (resT.collided) hit = true;

    if (starterCar) {
      const dx = nx - starterCar.position.x;
      const dz = nz - starterCar.position.z;
      const minDist = v.radius + starterCar.radius;
      const dSq = dx * dx + dz * dz;
      if (dSq < minDist * minDist && dSq > 1e-5) {
        const d = Math.sqrt(dSq);
        nx += (dx / d) * (minDist - d);
        nz += (dz / d) * (minDist - d);
        hit = true;
      }
    }

    if (hit) v.speed *= -0.25;
    v.root.position.x = nx;
    v.root.position.z = nz;
    v.root.position.y = world.getElevation(nx, nz) + 0.06;

    const normal = world.getTerrainNormal(nx, nz, this._tmpNormal);
    this._tmpQuat.setFromUnitVectors(this._up, normal);
    v.currentSlopeQ.slerp(this._tmpQuat, Math.min(1, dt * 8));
    this._yawQuat.setFromAxisAngle(this._up, v.yaw);
    v.bodyPivot.quaternion.copy(v.currentSlopeQ).multiply(this._yawQuat);

    v.braking = (accel < 0 && v.speed > 0.5) || handbrake;
    v.hlMat.color.setHex(v.lightsOn ? 0xffffff : 0xddd6c5);
    v.tlMat.color.setHex(v.braking ? 0xff2222 : v.lightsOn ? 0xcc1a1a : 0x771111);
  }

  /**
   * Resolves circle collision between a dynamic entity (player or player's car)
   * and all nearby traffic vehicles.
   */
  resolveVehicleCollision(x, z, radius, ignoreVehicle = null) {
    let rx = x;
    let rz = z;
    let collided = false;

    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i];
      if (v === ignoreVehicle || v.playerControlled || !v.root.visible) continue;
      const vx = v.root.position.x;
      const vz = v.root.position.z;
      const minDist = radius + v.radius;
      const dx = rx - vx;
      const dz = rz - vz;
      const dSq = dx * dx + dz * dz;
      if (dSq < minDist * minDist) {
        collided = true;
        if (dSq > 1e-5) {
          const d = Math.sqrt(dSq);
          const push = minDist - d;
          rx += (dx / d) * push;
          rz += (dz / d) * push;
        } else {
          rx += minDist;
        }
        // Traffic car also brakes immediately on contact
        v.speed = Math.min(v.speed, 0.5);
        v.braking = true;
      }
    }
    return { x: rx, z: rz, collided };
  }

  /**
   * Returns lightweight position & yaw array for minimap/fullmap rendering.
   */
  getVehicleStates() {
    return this.vehicles;
  }

  update(dt, focusPos, playerPos, playerCarPos, isNight = false) {
    if (!this.ready || this.vehicles.length === 0) return;

    this.isNight = isNight;
    const despawnSq = this.despawnRadius * this.despawnRadius;

    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i];
      if (v.playerControlled) continue;

      const pos = v.root.position;
      const distFocusSq = (pos.x - focusPos.x) ** 2 + (pos.z - focusPos.z) ** 2;

      // Keep cars parked by the player stationary until the player leaves the area (>420m)
      if (v.parkedByPlayer) {
        if (distFocusSq > despawnSq) {
          v.parkedByPlayer = false;
          this._recycleVehicle(v, focusPos);
        }
        continue;
      }

      if (!v.edge) continue;

      // Recycle distant vehicles closer to the active player
      if (distFocusSq > despawnSq) {
        this._recycleVehicle(v, focusPos);
        continue;
      }

      // Distance-based visibility, LOD proxy swap, and shadow culling
      // Keep visibility radius > despawnRadius (240m) so active cars never become invisible obstacles
      const isVisible = distFocusSq < 260 * 260;
      if (v.root.visible !== isVisible) v.root.visible = isVisible;

      const useHighLOD = isVisible && distFocusSq < 95 * 95;
      if (v.modelClone && v.modelClone.visible !== useHighLOD) {
        v.modelClone.visible = useHighLOD;
        if (v.lodProxy) v.lodProxy.visible = isVisible && !useHighLOD;
      }

      const castShadows = useHighLOD && distFocusSq < 55 * 55;
      if (v._lastShadow !== castShadows) {
        v._lastShadow = castShadows;
        (v.modelClone || v.bodyPivot).traverse((c) => {
          if (c.isMesh) c.castShadow = castShadows;
        });
      }

      // Compute forward unit vector from current yaw
      const fwdX = Math.sin(v.yaw);
      const fwdZ = Math.cos(v.yaw);

      // Desired cruising speed on current road
      let desiredSpeed = v.edge.speedLimit * v.speedFactor;
      v.braking = false;

      // Slow down slightly when approaching an intersection with a sharp turn
      const remaining = v.edge.len - v.distOnEdge;
      if (remaining < 10) {
        desiredSpeed = Math.min(desiredSpeed, 7.5);
      }

      // Check obstacles ahead: player, playerCar, and other traffic cars
      let minAheadDist = Infinity;

      const checkObstacle = (ox, oz, obsRadius, sameDirCheck = null) => {
        const dx = ox - pos.x;
        const dz = oz - pos.z;
        const dSq = dx * dx + dz * dz;
        if (dSq > 16 * 16 || dSq < 0.01) return;
        const forwardProj = dx * fwdX + dz * fwdZ;
        if (forwardProj <= 0) return; // Behind us
        const lateral = Math.abs(dx * -fwdZ + dz * fwdX);
        if (lateral < obsRadius + v.width * 0.65) {
          if (sameDirCheck !== null && sameDirCheck < -0.35 && lateral > 1.35) return;
          const gap = forwardProj - v.length * 0.5 - obsRadius;
          if (gap < minAheadDist) minAheadDist = gap;
        }
      };

      if (playerPos) {
        checkObstacle(playerPos.x, playerPos.z, 1.1);
        // If player is on foot right next to this car (within 6.5m), brake smoothly so player can stop & board it!
        const pdx = playerPos.x - pos.x;
        const pdz = playerPos.z - pos.z;
        if (pdx * pdx + pdz * pdz < 6.5 * 6.5) {
          desiredSpeed = 0;
          v.braking = true;
        }
      }
      if (playerCarPos) checkObstacle(playerCarPos.x, playerCarPos.z, 2.2);

      for (let j = 0; j < this.vehicles.length; j++) {
        if (i === j) continue;
        const other = this.vehicles[j];
        const op = other.root.position;
        const sameDir = fwdX * Math.sin(other.yaw) + fwdZ * Math.cos(other.yaw);
        checkObstacle(op.x, op.z, other.length * 0.5, sameDir);
      }

      if (minAheadDist < 3.8) {
        desiredSpeed = 0;
        v.braking = true;
      } else if (minAheadDist < 10.5) {
        const t = (minAheadDist - 3.8) / (10.5 - 3.8);
        desiredSpeed = Math.min(desiredSpeed, desiredSpeed * t);
        if (t < 0.55) v.braking = true;
      }

      // Anti-deadlock: if stuck for > 7 seconds far enough from player, recycle smoothly
      if (v.speed < 0.35) {
        v.stoppedTimer += dt;
        if (v.stoppedTimer > 7.5 && distFocusSq > 55 * 55) {
          this._recycleVehicle(v, focusPos);
          continue;
        }
      } else {
        v.stoppedTimer = 0;
      }

      // Smooth acceleration / braking
      const accelRate = desiredSpeed < v.speed ? 13.5 : 4.8;
      v.speed += (desiredSpeed - v.speed) * Math.min(1, dt * accelRate);
      if (v.speed < 0.05 && desiredSpeed === 0) v.speed = 0;

      // Advance along current edge
      v.distOnEdge += v.speed * dt;
      if (v.distOnEdge >= v.edge.len) {
        const overflow = v.distOnEdge - v.edge.len;
        const nextEdge = this._chooseNextEdge(v.edge);
        if (nextEdge) {
          v.edge = nextEdge;
          v.distOnEdge = Math.min(overflow, nextEdge.len * 0.5);
        } else {
          this._recycleVehicle(v, focusPos);
          continue;
        }
      }

      // Target world position in right-hand lane
      const e = v.edge;
      const targetX = e.ax + e.ux * v.distOnEdge + e.rx * e.laneOffset;
      const targetZ = e.az + e.uz * v.distOnEdge + e.rz * e.laneOffset;

      // Smooth lateral/cornering interpolation
      const moveLerp = Math.min(1, dt * 8.5);
      pos.x += (targetX - pos.x) * moveLerp;
      pos.z += (targetZ - pos.z) * moveLerp;
      pos.y = this.world.getElevation(pos.x, pos.z) + 0.06;

      // Smooth yaw toward travel direction
      const targetYaw = Math.atan2(e.ux, e.uz);
      let yawDiff = targetYaw - v.yaw;
      while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
      while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
      v.yaw += yawDiff * Math.min(1, dt * 6.5);

      // Align chassis smoothly to terrain slope
      const normal = this.world.getTerrainNormal(pos.x, pos.z, this._tmpNormal);
      this._tmpQuat.setFromUnitVectors(this._up, normal);
      v.currentSlopeQ.slerp(this._tmpQuat, Math.min(1, dt * 8));
      this._yawQuat.setFromAxisAngle(this._up, v.yaw);
      v.bodyPivot.quaternion.copy(v.currentSlopeQ).multiply(this._yawQuat);

      // Update headlight / brake light visibility & intensity
      v.hlMat.color.setHex(isNight ? 0xfff6cc : 0xddd6c5);
      v.tlMat.color.setHex(v.braking ? 0xff2222 : isNight ? 0xcc1a1a : 0x771111);
    }
  }
}
