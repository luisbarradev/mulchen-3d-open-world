import * as THREE from 'three';
import { makeToonMaterial } from './ToonShaderSystem.js';

/**
 * Aeródromo Cerro Los Acacios — ubicado en la loma detrás de Pasaje Los Acacios,
 * Villa La Granja (Mulchén, Biobío), mirando al Oeste hacia la ciudad.
 */
export const AIRFIELD_POS = { x: 1058, z: 1134 };
export const AIRFIELD_HEADING = -Math.PI / 2; // Apuntando al Oeste (-X), directo sobre Villa La Granja y Mulchén

export class FlyableAircraft {
  constructor(scene, options = {}) {
    this.id = options.id || 'plane-1';
    this.name = options.name || 'Avioneta Cessna Biobío';
    this.primaryColor = options.primaryColor || '#f4f6f8';
    this.accentColor = options.accentColor || '#c82333';
    this.wingSpan = options.wingSpan || 10.6;

    this.group = new THREE.Group();
    this.airframe = new THREE.Group();
    this.group.add(this.airframe);

    this.position = this.group.position;
    this.yaw = options.yaw ?? AIRFIELD_HEADING;
    this.pitch = 0;
    this.roll = 0;
    this.speed = 0;       // m/s
    this.throttle = 0;    // 0..1
    this.grounded = true;
    this.radius = 3.2;

    this.propGroup = null;
    this.propBlur = null;
    this.rudder = null;
    this.elevator = null;
    this.strobeMat = null;

    this._buildMesh();
    scene.add(this.group);
  }

  _buildMesh() {
    const bodyMat = makeToonMaterial({ color: this.primaryColor, roughness: 0.36, metalness: 0.15 });
    const accentMat = makeToonMaterial({ color: this.accentColor, roughness: 0.38, metalness: 0.15 });
    const darkMetal = makeToonMaterial({ color: '#242930', roughness: 0.45, metalness: 0.72 });
    const chromeMat = makeToonMaterial({ color: '#d8dee6', roughness: 0.25, metalness: 0.85 });
    const glassMat = new THREE.MeshPhysicalMaterial({
      color: 0x3b5870,
      transparent: true,
      opacity: 0.62,
      roughness: 0.08,
      metalness: 0.1,
      clearcoat: 1.0,
    });
    const tireMat = makeToonMaterial({ color: '#17191d', roughness: 0.92 });

    // 1. Fuselage (nose at +Z, tail at -Z)
    const cabinBody = new THREE.Mesh(new THREE.BoxGeometry(1.32, 1.18, 2.7), bodyMat);
    cabinBody.position.set(0, 1.28, 0.35);
    cabinBody.castShadow = true;
    cabinBody.receiveShadow = true;
    this.airframe.add(cabinBody);

    // Nose cowling tapered forward
    const noseGeo = new THREE.CylinderGeometry(0.44, 0.68, 1.45, 10);
    noseGeo.rotateX(Math.PI / 2);
    const nose = new THREE.Mesh(noseGeo, bodyMat);
    nose.position.set(0, 1.20, 2.38);
    nose.scale.set(0.95, 0.82, 1.0);
    nose.castShadow = true;
    this.airframe.add(nose);

    // Accent racing stripe along both sides
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(1.36, 0.22, 2.75), accentMat);
    stripe.position.set(0, 1.05, 0.35);
    this.airframe.add(stripe);

    // Tapered tail boom
    const tailGeo = new THREE.CylinderGeometry(0.64, 0.20, 3.65, 10);
    tailGeo.rotateX(Math.PI / 2);
    const tailBoom = new THREE.Mesh(tailGeo, bodyMat);
    tailBoom.position.set(0, 1.32, -2.75);
    tailBoom.scale.set(0.86, 0.88, 1.0);
    tailBoom.castShadow = true;
    this.airframe.add(tailBoom);

    const tailStripe = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.18, 3.2), accentMat);
    tailStripe.position.set(0, 1.24, -2.55);
    this.airframe.add(tailStripe);

    // Cockpit windshield & side windows
    const windshield = new THREE.Mesh(new THREE.BoxGeometry(1.24, 0.62, 1.15), glassMat);
    windshield.position.set(0, 1.66, 1.25);
    windshield.rotation.x = -0.34;
    this.airframe.add(windshield);

    const sideGlass = new THREE.Mesh(new THREE.BoxGeometry(1.36, 0.52, 1.55), glassMat);
    sideGlass.position.set(0, 1.58, 0.15);
    this.airframe.add(sideGlass);

    // 2. High Wings (Cessna-style) + Wing Struts
    const wing = new THREE.Mesh(new THREE.BoxGeometry(this.wingSpan, 0.14, 1.58), bodyMat);
    wing.position.set(0, 1.94, 0.45);
    wing.castShadow = true;
    wing.receiveShadow = true;
    this.airframe.add(wing);

    const wingTipL = new THREE.Mesh(new THREE.BoxGeometry(0.65, 0.15, 1.52), accentMat);
    wingTipL.position.set(-this.wingSpan * 0.5 + 0.32, 1.94, 0.45);
    const wingTipR = new THREE.Mesh(new THREE.BoxGeometry(0.65, 0.15, 1.52), accentMat);
    wingTipR.position.set(this.wingSpan * 0.5 - 0.32, 1.94, 0.45);
    this.airframe.add(wingTipL, wingTipR);

    // Wing struts
    const strutGeo = new THREE.CylinderGeometry(0.035, 0.035, 2.25, 6);
    for (const side of [-1, 1]) {
      const strut = new THREE.Mesh(strutGeo, chromeMat);
      strut.position.set(side * 1.65, 1.38, 0.48);
      strut.rotation.z = side * 0.96;
      this.airframe.add(strut);
    }

    // 3. Empennage (Horizontal stabilizer + Vertical fin + movable rudder)
    const hStab = new THREE.Mesh(new THREE.BoxGeometry(3.35, 0.10, 0.85), bodyMat);
    hStab.position.set(0, 1.48, -4.35);
    hStab.castShadow = true;
    this.airframe.add(hStab);

    const vFin = new THREE.Mesh(new THREE.BoxGeometry(0.12, 1.45, 1.05), accentMat);
    vFin.position.set(0, 2.15, -4.25);
    vFin.rotation.x = 0.22;
    vFin.castShadow = true;
    this.airframe.add(vFin);

    this.rudder = new THREE.Mesh(new THREE.BoxGeometry(0.10, 1.25, 0.42), bodyMat);
    this.rudder.position.set(0, 2.12, -4.78);
    this.airframe.add(this.rudder);

    // 4. Propeller & Spinner + Blur Disc
    this.propGroup = new THREE.Group();
    this.propGroup.position.set(0, 1.20, 3.16);
    const spinner = new THREE.Mesh(new THREE.ConeGeometry(0.20, 0.42, 12), chromeMat);
    spinner.rotation.x = Math.PI / 2;
    spinner.position.z = 0.12;
    this.propGroup.add(spinner);

    const bladeGeo = new THREE.BoxGeometry(1.92, 0.14, 0.04);
    const blade1 = new THREE.Mesh(bladeGeo, darkMetal);
    const blade2 = new THREE.Mesh(bladeGeo, darkMetal);
    blade2.rotation.z = Math.PI / 2;
    this.propGroup.add(blade1, blade2);

    this.propBlur = new THREE.Mesh(
      new THREE.CircleGeometry(0.96, 20),
      new THREE.MeshBasicMaterial({
        color: 0xd8dee6,
        transparent: true,
        opacity: 0.0,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    this.propBlur.position.z = 0.05;
    this.propGroup.add(this.propBlur);
    this.airframe.add(this.propGroup);

    // 5. Tricycle Landing Gear
    const wheelGeo = new THREE.CylinderGeometry(0.24, 0.24, 0.18, 12);
    wheelGeo.rotateZ(Math.PI / 2);
    const legGeo = new THREE.CylinderGeometry(0.045, 0.045, 0.78, 6);

    const gearCoords = [
      [0, 0.24, 2.15, 0],
      [-1.08, 0.24, 0.30, -0.35],
      [1.08, 0.24, 0.30, 0.35],
    ];
    for (const [gx, gy, gz, tilt] of gearCoords) {
      const wheel = new THREE.Mesh(wheelGeo, tireMat);
      wheel.position.set(gx, gy, gz);
      wheel.castShadow = true;
      const leg = new THREE.Mesh(legGeo, darkMetal);
      leg.position.set(gx * 0.82, 0.62, gz);
      leg.rotation.z = tilt;
      this.airframe.add(wheel, leg);
    }

    // 6. Aviation Navigation Lights (Port Red, Starboard Green, Tail Strobe)
    const navGeo = new THREE.SphereGeometry(0.09, 8, 8);
    const redNav = new THREE.Mesh(navGeo, new THREE.MeshBasicMaterial({ color: 0xff2b2b }));
    redNav.position.set(-this.wingSpan * 0.5 - 0.02, 1.94, 0.55);
    const greenNav = new THREE.Mesh(navGeo, new THREE.MeshBasicMaterial({ color: 0x22ff66 }));
    greenNav.position.set(this.wingSpan * 0.5 + 0.02, 1.94, 0.55);
    this.strobeMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const tailStrobe = new THREE.Mesh(navGeo, this.strobeMat);
    tailStrobe.position.set(0, 2.86, -4.45);
    this.airframe.add(redNav, greenNav, tailStrobe);
  }

  getExitPosition(world) {
    const sideX = Math.cos(this.yaw) * 3.4;
    const sideZ = -Math.sin(this.yaw) * 3.4;
    const ex = this.position.x + sideX;
    const ez = this.position.z + sideZ;
    return new THREE.Vector3(ex, world.getElevation(ex, ez) + 0.12, ez);
  }

  update(dt, elapsed, keys, world, isControlled) {
    const groundY = world.getElevation(this.position.x, this.position.z) + 0.06;

    // Blink tail strobe
    if (this.strobeMat) {
      const blink = Math.sin(elapsed * 7.5) > 0.72;
      this.strobeMat.color.setHex(blink ? 0xffffff : 0x555555);
    }

    if (!isControlled) {
      // Idle parked on ground (slowly coast to stop if player exited while rolling)
      this.throttle = Math.max(0, this.throttle - dt * 0.8);
      this.speed *= Math.pow(0.25, dt);
      if (this.speed < 0.15) this.speed = 0;

      if (!this.grounded) {
        // Gently descend to ground if abandoned mid-air
        this.position.y = Math.max(groundY, this.position.y - 14 * dt);
        if (this.position.y <= groundY + 0.1) {
          this.grounded = true;
          this.pitch = 0;
          this.roll = 0;
        }
      } else {
        this.position.y = groundY;
      }

      this.propGroup.rotation.z += (2.0 + this.throttle * 38.0) * dt;
      this.propBlur.material.opacity = Math.max(0, (this.throttle - 0.35) * 0.45);
      this._applyOrientation();
      return;
    }

    // --- Active Flight Controls ---
    const boost = !!(keys.ShiftLeft || keys.ShiftRight);
    let throttleInput = 0;
    if (keys.KeyW) throttleInput += 1;
    if (keys.KeyS) throttleInput -= 1;

    let steerInput = 0;
    if (keys.KeyA || keys.ArrowLeft) steerInput += 1;
    if (keys.KeyD || keys.ArrowRight) steerInput -= 1;

    let pitchInput = 0;
    if (keys.ArrowUp || keys.Space || keys.KeyQ) pitchInput += 1; // Subir (Ascender)
    if (keys.ArrowDown || keys.KeyX || keys.ControlLeft || keys.ControlRight) pitchInput -= 1; // Bajar (Descender)

    // Smooth throttle response
    if (throttleInput > 0) {
      this.throttle = Math.min(1.0, this.throttle + dt * 0.65);
    } else if (throttleInput < 0) {
      this.throttle = Math.max(0.0, this.throttle - dt * 0.85);
    } else if (!this.grounded && this.throttle < 0.58) {
      // Auto-cruise minimum throttle in air so plane stays effortlessly airborne
      this.throttle += (0.58 - this.throttle) * Math.min(1, dt * 1.4);
    }

    const maxAirSpeed = boost ? 74 : 54; // ~195-265 km/h for scenic overflight of Mulchén
    const takeoffSpeed = 19.5;
    const minFlightSpeed = 20.0;

    if (this.grounded) {
      const targetSpeed = this.throttle * (boost ? 48 : 36);
      const accel = throttleInput < 0 ? 18 : 11;
      this.speed += (targetSpeed - this.speed) * Math.min(1, dt * (accel / 10));
      if (throttleInput < 0) this.speed = Math.max(0, this.speed - 14 * dt);

      // Ground steering
      const turnFactor = Math.min(1, this.speed / 4.5);
      this.yaw += steerInput * 1.35 * turnFactor * dt;
      this.roll *= Math.pow(0.08, dt);

      // Liftoff when fast enough and pitching up (or automatically at high takeoff speed)
      if (this.speed >= takeoffSpeed && (pitchInput > 0 || this.speed > 31)) {
        this.grounded = false;
        this.pitch = Math.max(this.pitch, 0.16);
      } else {
        this.pitch *= Math.pow(0.1, dt);
      }
    } else {
      // Airborne flight dynamics
      const targetSpeed = Math.max(minFlightSpeed, this.throttle * maxAirSpeed);
      this.speed += (targetSpeed - this.speed) * Math.min(1, dt * 1.6);

      // Pitch control (clamped -32° to +35°)
      const maxPitch = 0.60;
      const minPitch = -0.54;
      if (pitchInput !== 0) {
        this.pitch = THREE.MathUtils.clamp(this.pitch + pitchInput * 1.05 * dt, minPitch, maxPitch);
      } else {
        // Gentle auto-level pitch toward slight cruise level
        this.pitch += (0 - this.pitch) * Math.min(1, dt * 1.8);
      }

      // Banked turning (A/D banks the wings and smoothly yaws the plane)
      const targetRoll = -steerInput * 0.68;
      this.roll += (targetRoll - this.roll) * Math.min(1, dt * 4.5);
      this.yaw += -this.roll * 1.35 * dt;
    }

    // Compute 3D velocity vector (Three.js: +Z is forward when yaw=0)
    const cosPitch = Math.cos(this.pitch);
    const vx = Math.sin(this.yaw) * cosPitch * this.speed;
    const vy = Math.sin(this.pitch) * this.speed;
    const vz = Math.cos(this.yaw) * cosPitch * this.speed;

    this.position.x += vx * dt;
    this.position.z += vz * dt;

    const newGroundY = world.getElevation(this.position.x, this.position.z) + 0.06;
    if (this.grounded) {
      this.position.y = newGroundY;
    } else {
      this.position.y += vy * dt;
      // Soft altitude ceiling (above 3D clouds!)
      const maxAlt = 480;
      if (this.position.y > maxAlt) {
        this.position.y = maxAlt;
        this.pitch = Math.min(this.pitch, 0);
      }
      // Smooth touchdown / landing
      if (this.position.y <= newGroundY) {
        this.position.y = newGroundY;
        this.grounded = true;
        this.pitch = 0;
        this.roll = 0;
      }
    }

    // Soft world-boundary turn-back (> 1720m from Mulchén Plaza de Armas)
    const distFromCenter = Math.hypot(this.position.x, this.position.z);
    if (distFromCenter > 1720) {
      const toCenterYaw = Math.atan2(-this.position.x, -this.position.z);
      let diff = toCenterYaw - this.yaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      this.yaw += diff * Math.min(1, dt * 1.5);
    }

    // Spin propeller & animate rudder
    this.propGroup.rotation.z += (8.0 + this.throttle * 46.0 + this.speed * 0.6) * dt;
    this.propBlur.material.opacity = THREE.MathUtils.clamp((this.throttle - 0.2) * 0.52, 0, 0.42);
    if (this.rudder) {
      this.rudder.rotation.y = steerInput * 0.35;
    }

    this._applyOrientation();
  }

  _applyOrientation() {
    // YXZ order: Yaw around world Y, then Pitch around local X (-pitch lifts nose +Z up!), then Roll around local Z
    this.airframe.rotation.order = 'YXZ';
    this.airframe.rotation.set(-this.pitch, this.yaw, this.roll);
  }
}

export class AircraftSystem {
  constructor(scene, world) {
    this.scene = scene;
    this.world = world;
    this.planes = [];
    this.windsock = null;
    this.airfieldPos = { ...AIRFIELD_POS };
  }

  init() {
    this._buildHillAirfield();
    this._spawnAirplanes();
  }

  _buildHillAirfield() {
    const cx = AIRFIELD_POS.x;
    const cz = AIRFIELD_POS.z;

    // 1. Dirt/Asphalt hilltop airstrip running East-West (104m x 14m) conforming to hill terrain
    const segsX = 24;
    const segsZ = 4;
    const stripGeo = new THREE.PlaneGeometry(104, 14, segsX, segsZ);
    stripGeo.rotateX(-Math.PI / 2);

    const pos = stripGeo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const wx = cx + pos.getX(i);
      const wz = cz + pos.getZ(i);
      pos.setY(i, this.world.getElevation(wx, wz) + 0.14);
    }
    stripGeo.computeVertexNormals();

    const stripMat = makeToonMaterial({
      map: this._makeRunwayTexture(),
      roughness: 0.90,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });
    const strip = new THREE.Mesh(stripGeo, stripMat);
    strip.position.set(cx, 0, cz);
    strip.userData.isGround = true;
    strip.castShadow = false;
    strip.receiveShadow = true;
    this.scene.add(strip);

    // 2. Small wooden aviation hangar / shelter on the north edge of the strip
    const hx = cx + 14;
    const hz = cz - 14;
    const hy = this.world.getElevation(hx, hz);
    const hangar = new THREE.Group();
    hangar.position.set(hx, hy, hz);

    const wallMat = makeToonMaterial({ color: '#c9c4ba', roughness: 0.88 });
    const roofMat = makeToonMaterial({ color: '#7a352e', roughness: 0.82 });
    const backWall = new THREE.Mesh(new THREE.BoxGeometry(14, 4.6, 0.35), wallMat);
    backWall.position.set(0, 2.3, -5.0);
    backWall.castShadow = true;
    backWall.receiveShadow = true;
    const sideL = new THREE.Mesh(new THREE.BoxGeometry(0.35, 4.6, 10.0), wallMat);
    sideL.position.set(-7.0, 2.3, 0);
    sideL.castShadow = true;
    const sideR = new THREE.Mesh(new THREE.BoxGeometry(0.35, 4.6, 10.0), wallMat);
    sideR.position.set(7.0, 2.3, 0);
    sideR.castShadow = true;
    const roof = new THREE.Mesh(new THREE.BoxGeometry(15.2, 0.35, 11.2), roofMat);
    roof.position.set(0, 4.75, 0);
    roof.castShadow = true;
    roof.receiveShadow = true;
    hangar.add(backWall, sideL, sideR, roof);
    this.scene.add(hangar);

    // 3. Animated orange-white windsock beside the runway
    const wx = cx - 32;
    const wz = cz - 10;
    const wy = this.world.getElevation(wx, wz);
    const poleGroup = new THREE.Group();
    poleGroup.position.set(wx, wy, wz);
    const pole = new THREE.Mesh(
      new THREE.CylinderGeometry(0.08, 0.10, 6.2, 8),
      makeToonMaterial({ color: '#e5e7eb', roughness: 0.5, metalness: 0.6 })
    );
    pole.position.y = 3.1;
    pole.castShadow = true;
    poleGroup.add(pole);

    this.windsock = new THREE.Group();
    this.windsock.position.set(0, 5.9, 0);
    const sockMat = makeToonMaterial({ color: '#ff5a1f', roughness: 0.75 });
    const sockGeo = new THREE.ConeGeometry(0.42, 2.6, 10, 1, true);
    sockGeo.rotateZ(-Math.PI / 2);
    const sockMesh = new THREE.Mesh(sockGeo, sockMat);
    sockMesh.position.x = 1.3;
    sockMesh.material.side = THREE.DoubleSide;
    this.windsock.add(sockMesh);
    poleGroup.add(this.windsock);
    this.scene.add(poleGroup);
  }

  _makeRunwayTexture() {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = '#474c54';
    ctx.fillRect(0, 0, 512, 128);

    // Subtle asphalt grain
    for (let i = 0; i < 1200; i++) {
      ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.08)';
      ctx.fillRect(Math.random() * 512, Math.random() * 128, 3, 2);
    }

    // White edge lines
    ctx.fillStyle = '#e5e7eb';
    ctx.fillRect(10, 8, 492, 4);
    ctx.fillRect(10, 116, 492, 4);

    // Dashed centerline
    for (let x = 52; x < 450; x += 42) {
      ctx.fillRect(x, 61, 24, 6);
    }

    // Threshold piano keys at both ends
    for (let y = 20; y <= 98; y += 16) {
      ctx.fillRect(18, y, 22, 8);
      ctx.fillRect(472, y, 22, 8);
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  _spawnAirplanes() {
    // Avioneta 1: Cessna 172 Biobío en cabecera de pista, lista para despegar hacia Mulchén (-X)
    const p1 = new FlyableAircraft(this.scene, {
      id: 'cessna-biobio',
      name: 'Avioneta Cessna Biobío',
      primaryColor: '#f5f7fa',
      accentColor: '#c92a2a',
      wingSpan: 10.8,
      yaw: AIRFIELD_HEADING,
    });
    const p1x = AIRFIELD_POS.x + 34;
    const p1z = AIRFIELD_POS.z;
    p1.position.set(p1x, this.world.getElevation(p1x, p1z) + 0.06, p1z);
    p1._applyOrientation();
    this.planes.push(p1);

    // Avioneta 2: Piper Bureo amarilla estacionada junto al hangar del cerro
    const p2 = new FlyableAircraft(this.scene, {
      id: 'piper-bureo',
      name: 'Avioneta Piper Bureo',
      primaryColor: '#f4c430',
      accentColor: '#1e3a5f',
      wingSpan: 9.8,
      yaw: AIRFIELD_HEADING + 0.35,
    });
    const p2x = AIRFIELD_POS.x + 14;
    const p2z = AIRFIELD_POS.z - 2.5;
    p2.position.set(p2x, this.world.getElevation(p2x, p2z) + 0.06, p2z);
    p2._applyOrientation();
    this.planes.push(p2);
  }

  getNearestPlane(pos, maxDist = 7.5) {
    let best = null;
    let bestDist = maxDist;
    for (const p of this.planes) {
      const d = pos.distanceTo(p.position);
      if (d <= bestDist) {
        bestDist = d;
        best = p;
      }
    }
    return best;
  }

  update(dt, elapsed, keys, activePlane) {
    if (this.windsock) {
      this.windsock.rotation.y = Math.sin(elapsed * 1.4) * 0.25;
      this.windsock.rotation.z = Math.sin(elapsed * 5.2) * 0.08 - 0.12;
    }

    for (const p of this.planes) {
      p.update(dt, elapsed, keys, this.world, p === activePlane);
    }
  }
}
