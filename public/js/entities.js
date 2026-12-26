import * as THREE from 'three';
import { addToonOutline, makeToonMaterial } from './systems/ToonShaderSystem.js';

export class PlayerCharacter {
  constructor(scene) {
    this.group = new THREE.Group();
    this.defaultMeshGroup = new THREE.Group();
    this.skinContainer = new THREE.Group();
    this.group.add(this.defaultMeshGroup, this.skinContainer);

    this.position = this.group.position;
    this.yaw = 0;
    this.vy = 0;
    this.onGround = true;
    this.walkCycle = 0;
    this.radius = 0.55;
    this.isMoving = false;
    this.isSprinting = false;

    this.skinSystem = null;
    this.activeSkinId = 'default';
    this.activeSkinRig = null;
    this._skinReqId = 0;
    this._elapsed = 0;

    this._buildMesh();
    scene.add(this.group);
  }

  async setSkin(skinId, skinSystem) {
    this.skinSystem = skinSystem;
    const reqId = ++this._skinReqId;

    if (!skinId || skinId === 'default') {
      this.skinContainer.clear();
      this.activeSkinRig = null;
      this.activeSkinId = 'default';
      this.defaultMeshGroup.visible = true;
      skinSystem.saveSkinId('default');
      return skinSystem.getSkinMeta('default');
    }

    const rig = await skinSystem.loadSkinRig(skinId);
    if (reqId !== this._skinReqId) return null; // superseded by newer request

    this.skinContainer.clear();
    if (rig) {
      this.skinContainer.add(rig.root);
      this.activeSkinRig = rig;
      this.activeSkinId = skinId;
      this.defaultMeshGroup.visible = false;
      skinSystem.saveSkinId(skinId);
      // Immediately apply idle pose so it never flashes in A-pose
      skinSystem.animateRig(rig, 0.016, this._elapsed, {
        isMoving: false,
        isSprinting: false,
        onGround: this.onGround,
        walkCycle: this.walkCycle,
      });
    }
    return skinSystem.getSkinMeta(skinId);
  }

  _buildMesh() {
    // Wind Waker-inspired cel-shaded traveler with GitHits palette & ink outlines
    const skin = makeToonMaterial({ color: '#fcc8a1' });
    const tunic = makeToonMaterial({ color: '#ff4fae' });   // GitHits Primary vivid magenta explorer jacket
    const scarf = makeToonMaterial({ color: '#ff872f' });   // GitHits Secondary warm amber scarf
    const pants = makeToonMaterial({ color: '#21262d' });   // GitHits Neutral dark slate
    const boots = makeToonMaterial({ color: '#3e2411' });   // GitHits Secondary deep leather
    const hair = makeToonMaterial({ color: '#13161a' });

    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.66, 0.28), tunic);
    torso.position.y = 1.18;
    torso.castShadow = true;
    addToonOutline(torso, 1.07);
    this.defaultMeshGroup.add(torso);

    const scarfMesh = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.14, 0.34), scarf);
    scarfMesh.position.y = 1.50;
    addToonOutline(scarfMesh, 1.07);
    this.defaultMeshGroup.add(scarfMesh);

    const head = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.36, 0.35), skin);
    head.position.y = 1.74;
    head.castShadow = true;
    addToonOutline(head, 1.08);
    this.defaultMeshGroup.add(head);

    const hairCap = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.16, 0.38), hair);
    hairCap.position.set(0, 1.90, -0.02);
    addToonOutline(hairCap, 1.07);
    this.defaultMeshGroup.add(hairCap);

    this.armL = new THREE.Group();
    this.armL.position.set(-0.35, 1.44, 0);
    const armLMesh = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.62, 0.16), tunic);
    armLMesh.position.y = -0.28;
    armLMesh.castShadow = true;
    addToonOutline(armLMesh, 1.09);
    this.armL.add(armLMesh);
    this.defaultMeshGroup.add(this.armL);

    this.armR = new THREE.Group();
    this.armR.position.set(0.35, 1.44, 0);
    const armRMesh = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.62, 0.16), tunic);
    armRMesh.position.y = -0.28;
    armRMesh.castShadow = true;
    addToonOutline(armRMesh, 1.09);
    this.armR.add(armRMesh);
    this.defaultMeshGroup.add(this.armR);

    this.legL = new THREE.Group();
    this.legL.position.set(-0.14, 0.84, 0);
    const legLMesh = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.74, 0.2), pants);
    legLMesh.position.y = -0.37;
    legLMesh.castShadow = true;
    addToonOutline(legLMesh, 1.08);
    const shoeL = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.14, 0.30), boots);
    shoeL.position.set(0, -0.78, 0.04);
    this.legL.add(legLMesh, shoeL);
    this.defaultMeshGroup.add(this.legL);

    this.legR = new THREE.Group();
    this.legR.position.set(0.14, 0.84, 0);
    const legRMesh = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.74, 0.2), pants);
    legRMesh.position.y = -0.37;
    legRMesh.castShadow = true;
    addToonOutline(legRMesh, 1.08);
    const shoeR = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.14, 0.30), boots);
    shoeR.position.set(0, -0.78, 0.04);
    this.legR.add(legRMesh, shoeR);
    this.defaultMeshGroup.add(this.legR);
  }

  update(dt, keys, cameraYaw, world, traffic = null) {
    this._elapsed += dt;
    let moveF = 0;
    let moveR = 0;
    if (keys.KeyW || keys.ArrowUp) moveF += 1;
    if (keys.KeyS || keys.ArrowDown) moveF -= 1;
    if (keys.KeyD || keys.ArrowRight) moveR += 1;
    if (keys.KeyA || keys.ArrowLeft) moveR -= 1;

    this.isMoving = moveF !== 0 || moveR !== 0;
    this.isSprinting = !!(keys.ShiftLeft || keys.ShiftRight);
    const speed = this.isSprinting ? 10.5 : 5.2;

    const prevY = this.position.y;

    if (this.isMoving) {
      const len = Math.hypot(moveF, moveR);
      moveF /= len;
      moveR /= len;

      const sinC = Math.sin(cameraYaw);
      const cosC = Math.cos(cameraYaw);
      const wx = -sinC * moveF + cosC * moveR;
      const wz = -cosC * moveF - sinC * moveR;

      const nx = this.position.x + wx * speed * dt;
      const nz = this.position.z + wz * speed * dt;
      let res = world.resolveCircleCollision(nx, nz, this.radius);
      if (world.resolveWalkableCollision) {
        res = world.resolveWalkableCollision(res.x, prevY, res.z, this.radius * 0.85, [0.9, 1.38]);
      }
      if (traffic) {
        res = traffic.resolveVehicleCollision(res.x, res.z, this.radius);
      }
      this.position.x = res.x;
      this.position.z = res.z;

      const targetYaw = Math.atan2(wx, wz);
      let diff = targetYaw - this.yaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      this.yaw += diff * Math.min(1, dt * 12);
      this.group.rotation.y = this.yaw;

      this.walkCycle += dt * (this.isSprinting ? 14 : 9);
      const swing = Math.sin(this.walkCycle) * (this.isSprinting ? 0.78 : 0.52);
      this.legL.rotation.x = swing;
      this.legR.rotation.x = -swing;
      this.armL.rotation.x = -swing * 0.8;
      this.armR.rotation.x = swing * 0.8;
    } else {
      this.legL.rotation.x *= 0.8;
      this.legR.rotation.x *= 0.8;
      this.armL.rotation.x *= 0.8;
      this.armR.rotation.x *= 0.8;
    }

    const terrainY = world.getElevation(this.position.x, this.position.z) + 0.06;
    const stepUp = this.onGround ? 0.65 : 0.25;
    const walkY = world.getWalkableHeight
      ? world.getWalkableHeight(this.position.x, this.position.z, prevY + stepUp)
      : -Infinity;
    const groundY = Math.max(terrainY, walkY);

    const jumped = !!(keys.Space && this.onGround);
    if (jumped) {
      this.vy = 6.2;
      this.onGround = false;
    }
    this.vy -= 18.0 * dt;
    this.position.y += this.vy * dt;
    if (this.position.y <= groundY) {
      this.position.y = groundY;
      this.vy = 0;
      this.onGround = true;
    } else if (this.onGround && !jumped && this.position.y - groundY <= 0.52) {
      // Smoothly follow descending stair steps without bouncing
      this.position.y = groundY;
      this.vy = 0;
    }

    if (this.activeSkinRig && this.skinSystem) {
      this.skinSystem.animateRig(this.activeSkinRig, dt, this._elapsed, {
        isMoving: this.isMoving,
        isSprinting: this.isSprinting,
        onGround: this.onGround,
        walkCycle: this.walkCycle,
      });
    }
  }
}

export class DrivableCar {
  constructor(scene) {
    this.group = new THREE.Group();
    this.chassisPivot = new THREE.Group();
    this.bodyGroup = new THREE.Group();
    this.chassisPivot.add(this.bodyGroup);
    this.group.add(this.chassisPivot);

    this.position = this.group.position;
    this.yaw = THREE.MathUtils.degToRad(73);
    this.speed = 0;
    this.steerAngle = 0;
    this.radius = 1.65;
    this.lightsOn = false;
    this.wheels = [];
    this.frontWheelPivots = [];

    this._up = new THREE.Vector3(0, 1, 0);
    this._targetSlopeQ = new THREE.Quaternion();
    this._currentSlopeQ = new THREE.Quaternion();
    this._yawQ = new THREE.Quaternion();
    this._tmpNormal = new THREE.Vector3();

    this._buildMesh();
    scene.add(this.group);
  }

  _buildMesh() {
    // Stylized Cel-Shaded Hatchback with GitHits Secondary vibrant amber & ink outlines!
    const paint = makeToonMaterial({ color: '#ff872f', bands: 3 });
    const accent = makeToonMaterial({ color: '#cc3f8b', bands: 3 });
    const darkTrim = makeToonMaterial({ color: '#21262d' });
    const glass = makeToonMaterial({ color: '#394c61' });
    const chrome = makeToonMaterial({ color: '#ffffff' });
    const tireMat = makeToonMaterial({ color: '#13161a' });
    const rimMat = makeToonMaterial({ color: '#d5d9df' });

    this.headlightMat = makeToonMaterial({
      color: '#ffffff',
      emissive: '#fde3d0',
      emissiveIntensity: 0.35,
    });
    this.taillightMat = makeToonMaterial({
      color: '#992f68',
      emissive: '#ff4fae',
      emissiveIntensity: 0.4,
    });

    // Realistic 1:1 Chilean compact hatchback (3.85m long x 1.66m wide x 1.38m tall)
    const chassis = new THREE.Mesh(new THREE.BoxGeometry(1.66, 0.56, 3.85), paint);
    chassis.position.set(0, 0.56, 0);
    chassis.castShadow = true;
    chassis.receiveShadow = true;
    addToonOutline(chassis, 1.03);
    this.bodyGroup.add(chassis);

    const stripe = new THREE.Mesh(new THREE.BoxGeometry(1.69, 0.09, 3.87), accent);
    stripe.position.set(0, 0.48, 0);
    this.bodyGroup.add(stripe);

    const bumperF = new THREE.Mesh(new THREE.BoxGeometry(1.68, 0.22, 0.18), darkTrim);
    bumperF.position.set(0, 0.36, 1.90);
    const bumperR = new THREE.Mesh(new THREE.BoxGeometry(1.68, 0.22, 0.18), darkTrim);
    bumperR.position.set(0, 0.36, -1.90);
    this.bodyGroup.add(bumperF, bumperR);

    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.46, 0.50, 1.95), paint);
    cabin.position.set(0, 1.06, -0.18);
    cabin.castShadow = true;
    addToonOutline(cabin, 1.035);
    this.bodyGroup.add(cabin);

    const windshield = new THREE.Mesh(new THREE.BoxGeometry(1.38, 0.42, 2.00), glass);
    windshield.position.set(0, 1.05, -0.18);
    const sideGlass = new THREE.Mesh(new THREE.BoxGeometry(1.50, 0.38, 1.72), glass);
    sideGlass.position.set(0, 1.06, -0.18);
    this.bodyGroup.add(windshield, sideGlass);

    const grille = new THREE.Mesh(new THREE.BoxGeometry(0.84, 0.20, 0.07), chrome);
    grille.position.set(0, 0.56, 1.93);
    this.bodyGroup.add(grille);

    for (const sx of [-0.60, 0.60]) {
      const hl = new THREE.Mesh(new THREE.BoxGeometry(0.30, 0.14, 0.07), this.headlightMat);
      hl.position.set(sx, 0.62, 1.93);
      this.bodyGroup.add(hl);

      const tl = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.14, 0.07), this.taillightMat);
      tl.position.set(sx, 0.64, -1.93);
      this.bodyGroup.add(tl);
    }

    this.spotL = new THREE.SpotLight(0xfde3d0, 0, 58, Math.PI / 5, 0.45, 1.3);
    this.spotL.position.set(-0.60, 0.65, 1.95);
    const targetL = new THREE.Object3D();
    targetL.position.set(-0.8, 0.1, 18);
    this.bodyGroup.add(targetL);
    this.spotL.target = targetL;
    this.bodyGroup.add(this.spotL);

    this.spotR = new THREE.SpotLight(0xfde3d0, 0, 58, Math.PI / 5, 0.45, 1.3);
    this.spotR.position.set(0.60, 0.65, 1.95);
    const targetR = new THREE.Object3D();
    targetR.position.set(0.8, 0.1, 18);
    this.bodyGroup.add(targetR);
    this.spotR.target = targetR;
    this.bodyGroup.add(this.spotR);

    const wheelGeo = new THREE.CylinderGeometry(0.31, 0.31, 0.22, 16);
    wheelGeo.rotateZ(Math.PI / 2);
    const hubGeo = new THREE.CylinderGeometry(0.18, 0.18, 0.23, 12);
    hubGeo.rotateZ(Math.PI / 2);

    const wheelCoords = [
      [-0.82, 0.31, 1.20, true],
      [0.82, 0.31, 1.20, true],
      [-0.82, 0.31, -1.20, false],
      [0.82, 0.31, -1.20, false],
    ];

    for (const [wx, wy, wz, isFront] of wheelCoords) {
      const pivot = new THREE.Group();
      pivot.position.set(wx, wy, wz);
      const wheel = new THREE.Group();
      const tire = new THREE.Mesh(wheelGeo, tireMat);
      tire.castShadow = true;
      const hub = new THREE.Mesh(hubGeo, rimMat);
      wheel.add(tire, hub);
      pivot.add(wheel);
      this.chassisPivot.add(pivot);
      this.wheels.push(wheel);
      if (isFront) this.frontWheelPivots.push(pivot);
    }
  }

  setLights(on) {
    this.lightsOn = on;
    this.headlightMat.emissiveIntensity = on ? 3.2 : 0.3;
    this.spotL.intensity = on ? 42 : 0;
    this.spotR.intensity = on ? 42 : 0;
  }

  update(dt, keys, world, isControlled, traffic = null) {
    let accel = 0;
    let steerInput = 0;
    let handbrake = false;

    if (isControlled) {
      if (keys.KeyW || keys.ArrowUp) accel += 1;
      if (keys.KeyS || keys.ArrowDown) accel -= 1;
      if (keys.KeyA || keys.ArrowLeft) steerInput += 1;
      if (keys.KeyD || keys.ArrowRight) steerInput -= 1;
      handbrake = !!keys.Space;
    }

    const turbo = isControlled && (keys.ShiftLeft || keys.ShiftRight);
    const maxSpeed = turbo ? 36.0 : 25.0;
    const maxReverse = -9.0;

    if (accel > 0) {
      this.speed += (turbo ? 16.5 : 11.5) * dt;
    } else if (accel < 0) {
      if (this.speed > 0.5) this.speed -= 24.0 * dt;
      else this.speed -= 7.5 * dt;
    } else {
      this.speed *= Math.pow(0.45, dt);
      if (Math.abs(this.speed) < 0.08) this.speed = 0;
    }

    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    const hFront = world.getElevation(this.position.x + fx * 2.0, this.position.z + fz * 2.0);
    const hBack = world.getElevation(this.position.x - fx * 2.0, this.position.z - fz * 2.0);
    const slopeSin = Math.max(-0.35, Math.min(0.35, (hFront - hBack) / 4.0));
    if (Math.abs(this.speed) > 0.2 || accel !== 0) {
      this.speed -= slopeSin * 6.5 * dt;
    }

    if (handbrake) this.speed *= Math.pow(0.06, dt);
    this.speed = Math.max(maxReverse, Math.min(maxSpeed, this.speed));

    const targetSteer = steerInput * 0.52;
    this.steerAngle += (targetSteer - this.steerAngle) * Math.min(1, dt * 10);

    const turnFactor = Math.min(1, Math.abs(this.speed) / 3.0) * (this.speed >= 0 ? 1 : -1);
    const highSpeedDamp = 1 / (1 + Math.abs(this.speed) * 0.032);
    this.yaw += this.steerAngle * 2.4 * turnFactor * highSpeedDamp * dt;

    const dx = Math.sin(this.yaw) * this.speed * dt;
    const dz = Math.cos(this.yaw) * this.speed * dt;
    let res = world.resolveCircleCollision(this.position.x + dx, this.position.z + dz, this.radius);
    if (traffic) {
      const tres = traffic.resolveVehicleCollision(res.x, res.z, this.radius);
      res = { x: tres.x, z: tres.z, collided: res.collided || tres.collided };
    }
    if (res.collided) this.speed *= -0.25;
    this.position.x = res.x;
    this.position.z = res.z;
    this.position.y = world.getElevation(this.position.x, this.position.z) + 0.05;

    const normal = world.getTerrainNormal(this.position.x, this.position.z, this._tmpNormal);
    this._targetSlopeQ.setFromUnitVectors(this._up, normal);
    this._currentSlopeQ.slerp(this._targetSlopeQ, Math.min(1, dt * 8));
    this._yawQ.setFromAxisAngle(this._up, this.yaw);
    this.chassisPivot.quaternion.copy(this._currentSlopeQ).multiply(this._yawQ);

    const targetRoll = -this.steerAngle * Math.min(1, Math.abs(this.speed) / 14) * 0.09;
    const targetPitch = -accel * 0.028;
    this.bodyGroup.rotation.z += (targetRoll - this.bodyGroup.rotation.z) * Math.min(1, dt * 8);
    this.bodyGroup.rotation.x += (targetPitch - this.bodyGroup.rotation.x) * Math.min(1, dt * 8);

    const braking = (accel < 0 && this.speed > 0.5) || handbrake;
    this.taillightMat.emissiveIntensity = braking ? 3.5 : (this.lightsOn ? 1.2 : 0.35);

    const wheelSpin = (this.speed * dt) / 0.36;
    for (const w of this.wheels) w.rotation.x += wheelSpin;
    for (const p of this.frontWheelPivots) p.rotation.y = this.steerAngle;
  }

  getExitPosition(world) {
    // Try left (driver), right (passenger), rear, then front so player NEVER exits inside a building wall
    const candidates = [
      [Math.cos(this.yaw) * 2.2, -Math.sin(this.yaw) * 2.2],
      [-Math.cos(this.yaw) * 2.2, Math.sin(this.yaw) * 2.2],
      [-Math.sin(this.yaw) * 3.0, -Math.cos(this.yaw) * 3.0],
      [Math.sin(this.yaw) * 3.0, Math.cos(this.yaw) * 3.0],
    ];
    for (const [ox, oz] of candidates) {
      const ex = this.position.x + ox;
      const ez = this.position.z + oz;
      const res = world.resolveCircleCollision(ex, ez, 0.65);
      if (!res.collided) {
        return new THREE.Vector3(res.x, world.getElevation(res.x, res.z) + 0.06, res.z);
      }
    }
    const fallback = world.resolveCircleCollision(this.position.x, this.position.z, 0.65);
    return new THREE.Vector3(fallback.x, world.getElevation(fallback.x, fallback.z) + 0.06, fallback.z);
  }
}
