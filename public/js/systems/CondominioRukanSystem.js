import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { makeToonMaterial, stylizeGLBMaterials } from './ToonShaderSystem.js';
import { mergeStaticModel, freezeStaticSubtree } from './MeshOptimizer.js';

/**
 * CondominioRukanSystem — 1:1 Recreation of Condominio Altos de Rukán (Mulchén)
 * Aligned directly to the real OSM streets (reached via José Joaquín Pérez -> Neruda):
 *   - Entrada Etapa 1: south off Neruda at (-358.0, 1132.6) -> 60 real houses (12 Lenga, 18 Coihue A, 30 Coihue B)
 *   - Entrada Etapa 2: separate entrance east off Andrés Bello at (-290.5, 1095.0) -> 40 real houses (16 Lenga, 17 Coihue A, 7 Coihue B)
 */

export class CondominioRukanSystem {
  constructor(scene, world) {
    this.scene = scene;
    this.world = world;
    this.root = new THREE.Group();
    this.scene.add(this.root);

    // Exact center of the real OSM Etapa 1 rectangular loop:
    // Upper E-W: [-361.6, 1159.8] -> [-233.0, 1176.0]
    // Lower E-W: [-364.9, 1196.0] -> [-237.8, 1215.1]
    this.e1x = -299.0;
    this.e1z = 1186.5;
    this.tilt = THREE.MathUtils.degToRad(-7.2); // Exact tilt of real OSM Etapa 1 streets!
    this.cosT = Math.cos(this.tilt);
    this.sinT = Math.sin(this.tilt);

    // Separate Etapa 2 entrance origin off Andrés Bello
    this.e2x = -290.5;
    this.e2z = 1095.0;
    this.houseCount = 0;
  }

  _e1World(lx, lz) {
    return {
      x: this.e1x + lx * this.cosT + lz * this.sinT,
      z: this.e1z - lx * this.sinT + lz * this.cosT,
    };
  }

  _e2World(lx, lz) {
    return {
      x: this.e2x + lx * this.cosT + lz * this.sinT,
      z: this.e2z - lx * this.sinT + lz * this.cosT,
    };
  }

  _buildEtapa1Lots() {
    const lots = [];
    const add = (model, lx, lz, facingDeg) => lots.push({ stage: 1, model, lx, lz, facingDeg });

    // Real OSM Etapa 1 street coordinates in local frame:
    // West entry street: lx = -62, Upper E-W: lz = -19, Lower E-W: lz = +19, East N-S: lx = +62
    // 1. North Row (13 houses facing South toward lz=-19): 7 Lenga (W) + 6 Coihue B (E)
    const northModels = [
      'lenga', 'lenga', 'lenga', 'lenga', 'lenga', 'lenga', 'lenga',
      'coihue_b', 'coihue_b', 'coihue_b', 'coihue_b', 'coihue_b', 'coihue_b',
    ];
    for (let i = 0; i < 13; i++) {
      add(northModels[i], -42 + i * 9.8, -32.5, 0);
    }

    // 2. Central Island (24 houses between lz=-19 and lz=+19):
    // 2a. West end (3 Lenga facing West toward lx=-62)
    for (let i = 0; i < 3; i++) {
      add('lenga', -49.0, -9.5 + i * 9.5, -90);
    }
    // 2b. Upper middle row (9 Coihue A facing North toward lz=-19)
    for (let i = 0; i < 9; i++) {
      add('coihue_a', -36.5 + i * 9.3, -7.2, 180);
    }
    // 2c. Lower middle row (9 Coihue A facing South toward lz=+19)
    for (let i = 0; i < 9; i++) {
      add('coihue_a', -36.5 + i * 9.3, +7.2, 0);
    }
    // 2d. East end (3 Coihue B facing East toward lx=+62)
    for (let i = 0; i < 3; i++) {
      add('coihue_b', +49.5, -9.5 + i * 9.5, 90);
    }

    // 3. East Column (8 Coihue B facing West toward lx=+62)
    for (let i = 0; i < 7; i++) {
      add('coihue_b', +75.5, -21.0 + i * 9.5, -90);
    }
    add('coihue_b', +75.5, +33.0, 180);

    // 4. South Row (15 houses facing North toward lz=+19): 2 Lenga (W) + 13 Coihue B (E)
    for (let i = 0; i < 15; i++) {
      add(i < 2 ? 'lenga' : 'coihue_b', -62.0 + i * 9.4, +33.0, 180);
    }

    return lots;
  }

  _buildEtapa2Lots() {
    const lots = [];
    const add = (model, lx, lz, facingDeg) => lots.push({ stage: 2, model, lx, lz, facingDeg });

    // Etapa 2 local frame: entry at (0,0) off Andrés Bello -> east to (34,0) -> north to (34,-108) -> east to (126,-108)
    // 1. Vertical street (lx=34, lz=-12..-100):
    const e2East = [
      'coihue_a', 'coihue_a', 'coihue_a', 'coihue_a', 'coihue_a',
      'coihue_a', 'coihue_a', 'coihue_b', 'coihue_b', 'coihue_a',
    ];
    for (let i = 0; i < 10; i++) {
      add(e2East[i], 47.5, -12.0 - i * 9.6, -90);
    }
    const e2West = [
      'coihue_a', 'coihue_a', 'coihue_a', 'coihue_a', 'coihue_a', 'coihue_a',
      'coihue_b', 'coihue_b', 'coihue_b', 'coihue_b', 'coihue_b',
    ];
    for (let i = 0; i < 11; i++) {
      add(e2West[i], 20.5, -12.0 - i * 9.6, 90);
    }
    // Lot 22 (NW corner, Coihue A facing South)
    add('coihue_a', 22.0, -121.5, 0);

    // 2. Upper Horizontal Branch (lz=-108, lx=34..126):
    for (let i = 0; i < 9; i++) {
      add('lenga', 42.0 + i * 9.6, -121.5, 0);
    }
    add('coihue_a', 132.0, -121.5, -90);

    for (let i = 0; i < 7; i++) {
      add('lenga', 60.0 + i * 9.6, -94.5, 180);
    }
    add('coihue_a', 132.0, -94.5, -90);

    return lots;
  }

  _buildGatehouse(worldPos, rotY, labelColor) {
    const gy = this.world.getElevation(worldPos.x, worldPos.z);
    const g = new THREE.Group();
    g.position.set(worldPos.x, gy, worldPos.z);
    g.rotation.y = rotY;

    const wallMat = makeToonMaterial({ color: '#d5d9df' });
    const roofMat = makeToonMaterial({ color: '#21262d' });
    const accentMat = makeToonMaterial({ color: labelColor });

    const booth = new THREE.Mesh(new THREE.BoxGeometry(3.2, 2.8, 2.6), wallMat);
    booth.position.set(-5.2, 1.4, 0);
    const boothRoof = new THREE.Mesh(new THREE.BoxGeometry(4.0, 0.32, 3.4), roofMat);
    boothRoof.position.set(-5.2, 2.95, 0);

    const pillarL = new THREE.Mesh(new THREE.BoxGeometry(0.55, 4.4, 0.55), roofMat);
    pillarL.position.set(-4.0, 2.2, 0);
    const pillarR = new THREE.Mesh(new THREE.BoxGeometry(0.55, 4.4, 0.55), roofMat);
    pillarR.position.set(+4.0, 2.2, 0);
    const beam = new THREE.Mesh(new THREE.BoxGeometry(9.2, 0.8, 1.0), accentMat);
    beam.position.set(0, 4.3, 0);

    g.add(booth, boothRoof, pillarL, pillarR, beam);
    this.root.add(g);
  }

  _buildEtapa1PlazaAndGates() {
    // 1. NW Corner Green Plaza inside Etapa 1
    const plazaCenter = this._e1World(-53, -30);
    const py = this.world.getElevation(plazaCenter.x, plazaCenter.z);
    const plazaMesh = new THREE.Mesh(
      new THREE.BoxGeometry(15, 0.25, 15),
      makeToonMaterial({ color: '#4d9650', bands: 3 })
    );
    plazaMesh.position.set(plazaCenter.x, py - 0.02, plazaCenter.z);
    plazaMesh.rotation.y = this.tilt;
    plazaMesh.receiveShadow = true;
    this.root.add(plazaMesh);

    const trunkMat = makeToonMaterial({ color: '#7c4822' });
    const leafMat = makeToonMaterial({ color: '#3b823f' });
    const blossomMat = makeToonMaterial({ color: '#ff95ce' });
    for (const [ox, oz, isPink] of [[-4, -4, false], [4, -4, true], [-4, 4, false], [4, 4, false]]) {
      const tp = this._e1World(-53 + ox, -30 + oz);
      const ty = this.world.getElevation(tp.x, tp.z);
      const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.28, 2.8, 6), trunkMat);
      trunk.position.set(tp.x, ty + 1.4, tp.z);
      const crown = new THREE.Mesh(new THREE.DodecahedronGeometry(1.9, 1), isPink ? blossomMat : leafMat);
      crown.position.set(tp.x, ty + 3.6, tp.z);
      this.root.add(trunk, crown);
    }

    // 2. Portería Etapa 1 (at real entrance off Neruda: [-358.8, 1141.0], spanning the N-S entry road)
    this._buildGatehouse({ x: -358.8, z: 1141.0 }, this.tilt, '#ff872f');

    // 3. Portería Etapa 2 (separate entrance off Andrés Bello, spanning the E-W entry road)
    this._buildGatehouse(this._e2World(9, 0), this.tilt + Math.PI / 2, '#ff4fae');

    // 4. Exterior Perimeter Precast Concrete Panderetas (Etapa 1 & Etapa 2) + Entrance Black Metal Fences
    this._buildPerimeterPanderetas();
  }

  _makePanderetaTexture() {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 256;
    const ctx = c.getContext('2d');
    // Unpainted light-medium gray vibrated precast concrete (hormigón vibrado)
    ctx.fillStyle = '#a4a8ae';
    ctx.fillRect(0, 0, 256, 256);

    // Subtle concrete mottling
    for (let i = 0; i < 500; i++) {
      ctx.fillStyle = i % 2 ? 'rgba(255,255,255,0.06)' : 'rgba(33,38,45,0.07)';
      ctx.fillRect(Math.random() * 256, Math.random() * 256, 5, 4);
    }

    // 4 horizontal precast panel seams (losetas apiladas)
    ctx.fillStyle = 'rgba(33, 38, 45, 0.42)';
    for (const y of [64, 128, 192]) {
      ctx.fillRect(0, y - 2, 256, 4);
    }
    // Lower concrete plinth / sobrecimiento tint
    ctx.fillStyle = '#8b9097';
    ctx.fillRect(0, 224, 256, 32);

    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    return tex;
  }

  /**
   * Adds a terrain-following 3D concrete pandereta wall with H-posts every 2.0m between (ax,az) and (bx,bz).
   */
  _addPanderetaSegment(ax, az, bx, bz, height, panelMatrices, postMatrices, withCollider = false) {
    const dx = bx - ax;
    const dz = bz - az;
    const totalLen = Math.hypot(dx, dz);
    if (totalLen < 0.8) return;

    const bayLen = 2.0; // Standard 2.0m Chilean pandereta bay
    const bays = Math.max(1, Math.round(totalLen / bayLen));
    const stepLen = totalLen / bays;
    const yaw = Math.atan2(dx, dz);
    const dummy = new THREE.Object3D();

    for (let i = 0; i < bays; i++) {
      const t0 = i / bays;
      const t1 = (i + 1) / bays;
      const mx = ax + dx * ((t0 + t1) * 0.5);
      const mz = az + dz * ((t0 + t1) * 0.5);
      const my = this.world.getElevation(mx, mz);

      // Panel slab (local Z = along wall length, local X = thickness 0.10m, local Y = height)
      dummy.position.set(mx, my + height * 0.5 - 0.12, mz);
      dummy.rotation.set(0, yaw, 0);
      dummy.scale.set(0.10, height + 0.24, stepLen);
      dummy.updateMatrix();
      panelMatrices.push(dummy.matrix.clone());

      // Vertical concrete H-post (pilar) at start of each bay
      const px = ax + dx * t0;
      const pz = az + dz * t0;
      const py = this.world.getElevation(px, pz);
      dummy.position.set(px, py + height * 0.5 - 0.1, pz);
      dummy.scale.set(0.16, height + 0.28, 0.16);
      dummy.updateMatrix();
      postMatrices.push(dummy.matrix.clone());

      if (withCollider && i % 2 === 0) {
        this.world._addCollider(mx - 0.6, mx + 0.6, mz - 0.6, mz + 0.6);
      }
    }
    // End post
    const ey = this.world.getElevation(bx, bz);
    dummy.position.set(bx, ey + height * 0.5 - 0.1, bz);
    dummy.rotation.set(0, yaw, 0);
    dummy.scale.set(0.16, height + 0.28, 0.16);
    dummy.updateMatrix();
    postMatrices.push(dummy.matrix.clone());
  }

  _buildPerimeterPanderetas() {
    const panelMatrices = [];
    const postMatrices = [];

    const addSegE1 = (x0, z0, x1, z1, h = 2.25, col = true) => {
      const a = this._e1World(x0, z0);
      const b = this._e1World(x1, z1);
      this._addPanderetaSegment(a.x, a.z, b.x, b.z, h, panelMatrices, postMatrices, col);
    };
    const addSegE2 = (x0, z0, x1, z1, h = 2.25, col = true) => {
      const a = this._e2World(x0, z0);
      const b = this._e2World(x1, z1);
      this._addPanderetaSegment(a.x, a.z, b.x, b.z, h, panelMatrices, postMatrices, col);
    };

    // --- 1. ETAPA 1 EXTERIOR PERIMETER PANDERETA (2.25m high, open ONLY at NW entrance x=-62..-54) ---
    addSegE1(-50, -42.5, +85.5, -42.5); // North perimeter (along Neruda / Andrés Bello)
    addSegE1(+85.5, -42.5, +85.5, +43.0); // East perimeter
    addSegE1(+85.5, +43.0, -70.0, +43.0); // South perimeter
    addSegE1(-70.0, +43.0, -70.0, -42.5); // West perimeter (along entry road / J.J. Pérez back)

    // --- 2. ETAPA 1 INTERIOR MEDIANERO PANDERETAS (1.9m high between lots — open front yards!) ---
    // North row side dividers (13 lots -> 12 dividers between back & front wall)
    for (let i = 0; i < 12; i++) {
      const x = -42 + i * 9.8 + 4.9;
      addSegE1(x, -42.2, x, -29.5, 1.9, false);
    }
    // Central island spine (rear medianero between upper & lower Coihue A rows) + side dividers
    addSegE1(-41.5, 0.0, +44.5, 0.0, 1.9, false);
    for (let i = 0; i < 8; i++) {
      const x = -36.5 + i * 9.3 + 4.65;
      addSegE1(x, -12.5, x, +12.5, 1.9, false);
    }
    // Central island west & east end dividers
    addSegE1(-41.5, -13.0, -41.5, +13.0, 1.9, false);
    addSegE1(+44.5, -13.0, +44.5, +13.0, 1.9, false);
    // East column side dividers
    for (let i = 0; i < 7; i++) {
      const z = -21.0 + i * 9.5 + 4.75;
      addSegE1(+71.0, z, +85.2, z, 1.9, false);
    }
    // South row side dividers (15 lots -> 14 dividers)
    for (let i = 0; i < 14; i++) {
      const x = -62.0 + i * 9.4 + 4.7;
      addSegE1(x, +29.5, x, +42.8, 1.9, false);
    }

    // --- 3. ETAPA 2 EXTERIOR PERIMETER PANDERETA (2.25m high, open ONLY at west entrance z=-4..+4) ---
    addSegE2(11.0, -131.5, 141.5, -131.5); // North perimeter
    addSegE2(141.5, -131.5, 141.5, -84.5); // East perimeter (upper branch)
    addSegE2(141.5, -84.5, 57.5, -84.5);   // South of upper branch
    addSegE2(57.5, -84.5, 57.5, -2.0);     // East of vertical leg
    addSegE2(11.0, -131.5, 11.0, -7.0);    // West of vertical leg (north of gate)

    // Etapa 2 interior lot medianeros (1.9m high)
    for (let i = 0; i < 9; i++) {
      const z = -12.0 - i * 9.6 - 4.8;
      addSegE2(43.5, z, 57.2, z, 1.9, false); // East side lots
      addSegE2(11.3, z, 24.5, z, 1.9, false); // West side lots
    }
    for (let i = 0; i < 8; i++) {
      const x = 42.0 + i * 9.6 + 4.8;
      addSegE2(x, -131.2, x, -118.0, 1.9, false); // North branch lots
    }
    for (let i = 0; i < 6; i++) {
      const x = 60.0 + i * 9.6 + 4.8;
      addSegE2(x, -98.0, x, -84.8, 1.9, false); // South branch lots
    }

    // Build 2 ultra-fast InstancedMeshes for ALL panderetas across the entire condominio!
    const panelGeo = new THREE.BoxGeometry(1, 1, 1);
    const panelMat = makeToonMaterial({ map: this._makePanderetaTexture(), bands: 3 });
    const panelsInst = new THREE.InstancedMesh(panelGeo, panelMat, panelMatrices.length);
    panelsInst.receiveShadow = true;
    for (let i = 0; i < panelMatrices.length; i++) panelsInst.setMatrixAt(i, panelMatrices[i]);
    panelsInst.instanceMatrix.needsUpdate = true;

    const postGeo = new THREE.BoxGeometry(1, 1, 1);
    const postMat = makeToonMaterial({ color: '#8d9299', bands: 3 });
    const postsInst = new THREE.InstancedMesh(postGeo, postMat, postMatrices.length);
    for (let i = 0; i < postMatrices.length; i++) postsInst.setMatrixAt(i, postMatrices[i]);
    postsInst.instanceMatrix.needsUpdate = true;

    this.root.add(panelsInst, postsInst);

    // --- 4. Entrance Frontage Black Metal Fence on 0.8m Concrete Base Wall (16 Pablo Neruda Street View!) ---
    this._buildEntranceMetalFence(this._e1World(-69.5, -42.5), this._e1World(-65.5, -42.5));
    this._buildEntranceMetalFence(this._e1World(-55.5, -42.5), this._e1World(-50.0, -42.5));
  }

  _buildEntranceMetalFence(a, b) {
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dz);
    if (len < 0.5) return;
    const mx = (a.x + b.x) * 0.5;
    const mz = (a.z + b.z) * 0.5;
    const my = this.world.getElevation(mx, mz);
    const yaw = Math.atan2(dx, dz);

    const g = new THREE.Group();
    g.position.set(mx, my, mz);
    g.rotation.y = yaw;

    // 0.8m unpainted gray concrete base wall (murete/zócalo)
    const baseWall = new THREE.Mesh(
      new THREE.BoxGeometry(0.18, 0.85, len),
      makeToonMaterial({ color: '#9ea3aa' })
    );
    baseWall.position.y = 0.42;
    g.add(baseWall);

    // Black metal vertical bars + top/bottom rails (reja metálica negra)
    const metalMat = makeToonMaterial({ color: '#1b1f24' });
    const topRail = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.06, len), metalMat);
    topRail.position.y = 2.05;
    const botRail = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.06, len), metalMat);
    botRail.position.y = 0.92;
    g.add(topRail, botRail);

    const bars = Math.max(4, Math.floor(len / 0.25));
    for (let i = 0; i <= bars; i++) {
      const z = -len * 0.5 + (i / bars) * len;
      const bar = new THREE.Mesh(new THREE.BoxGeometry(0.03, 1.15, 0.03), metalMat);
      bar.position.set(0, 1.48, z);
      g.add(bar);
    }
    this.root.add(g);
  }

  async load() {
    this._buildEtapa1PlazaAndGates();

    const loader = new GLTFLoader();
    const [lengaGltf, coihueAGltf, coihueBGltf] = await Promise.all([
      loader.loadAsync('/models/rukan_lenga.glb?v=2'),
      loader.loadAsync('/models/rukan_coihue_a.glb?v=2'),
      loader.loadAsync('/models/rukan_coihue_b.glb?v=2'),
    ]);

    const templates = {};
    for (const [key, gltf] of [
      ['lenga', lengaGltf],
      ['coihue_a', coihueAGltf],
      ['coihue_b', coihueBGltf],
    ]) {
      stylizeGLBMaterials(gltf.scene);
      gltf.scene.traverse((c) => {
        if (c.isMesh) {
          c.castShadow = false;
          c.receiveShadow = true;
        }
      });
      // Merge meshes by material first so each house type has minimal draw calls
      templates[key] = mergeStaticModel(gltf.scene, {
        castShadow: false,
        receiveShadow: true,
        freezeMatrices: false,
      });
    }

    // Group all 100 lots by house model and render via GPU InstancedMesh (~50 draw calls instead of ~13,000!)
    const lotsByModel = { lenga: [], coihue_a: [], coihue_b: [] };
    const collectLots = (lots, toWorldFn) => {
      for (const lot of lots) {
        if (!lotsByModel[lot.model]) continue;
        const wp = toWorldFn(lot.lx, lot.lz);
        const wy = this.world.getElevation(wp.x, wp.z);
        lotsByModel[lot.model].push({
          x: wp.x,
          y: wy + 0.04,
          z: wp.z,
          rotY: this.tilt + THREE.MathUtils.degToRad(lot.facingDeg),
        });
        this.world._addCollider(wp.x - 4.0, wp.x + 4.0, wp.z - 5.0, wp.z + 5.0);
        this.houseCount++;
      }
    };

    collectLots(this._buildEtapa1Lots(), (lx, lz) => this._e1World(lx, lz));
    collectLots(this._buildEtapa2Lots(), (lx, lz) => this._e2World(lx, lz));

    const dummy = new THREE.Object3D();
    for (const [modelKey, placed] of Object.entries(lotsByModel)) {
      if (placed.length === 0) continue;
      const tpl = templates[modelKey];
      tpl.traverse((child) => {
        if (!child.isMesh) return;
        const inst = new THREE.InstancedMesh(child.geometry, child.material, placed.length);
        inst.castShadow = false;
        inst.receiveShadow = true;
        for (let i = 0; i < placed.length; i++) {
          const p = placed[i];
          dummy.position.set(p.x, p.y, p.z);
          dummy.rotation.set(0, p.rotY, 0);
          dummy.scale.set(1, 1, 1);
          dummy.updateMatrix();
          inst.setMatrixAt(i, dummy.matrix);
        }
        inst.instanceMatrix.needsUpdate = true;
        inst.computeBoundingSphere();
        this.root.add(inst);
      });
    }

    freezeStaticSubtree(this.root);
    console.info(`[CondominioRukanSystem] Built ${this.houseCount} real 1:1 3D houses via GPU InstancedMesh (Etapa 1: 60, Etapa 2: 40)`);
  }

  update(focusPos) {
    if (!focusPos) return;
    const d = Math.hypot(focusPos.x - this.e1x, focusPos.z - this.e1z);
    this.root.visible = d <= 560;
  }
}
