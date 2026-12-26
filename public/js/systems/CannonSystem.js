import * as THREE from 'three';

/**
 * CannonSystem — the two historic iron cannons at the foot of the Fray Alejandro
 * Manera monument (escalinata del Convento San Francisco, Mulchén).
 *
 * Each cannon is rebuilt from the original Blender meshes as a pivot hierarchy:
 *   yawPivot (carriage, rotates on Y) -> pitchPivot (trunnion, rotates on X) -> barrel
 * so it can be manned (E), aimed (A/D, W/S) and fired (Espacio / clic).
 * Cannonballs follow a ballistic trajectory, collide with the convento geometry
 * and the terrain, and burst into dust with a crater mark.
 */

const MUZZLE_SPEED = 62;          // m/s (light field gun, playful but believable)
const GRAVITY = 9.81;
const RELOAD = 2.2;               // seconds
const YAW_LIMIT = THREE.MathUtils.degToRad(55);
const ELEV_MIN = THREE.MathUtils.degToRad(0);
const ELEV_MAX = THREE.MathUtils.degToRad(42);

let _puffTex = null;
function puffTexture() {
  if (_puffTex) return _puffTex;
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(32, 32, 2, 32, 32, 31);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.45, 'rgba(255,255,255,0.55)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 64, 64);
  _puffTex = new THREE.CanvasTexture(c);
  _puffTex.colorSpace = THREE.SRGBColorSpace;
  return _puffTex;
}

export class CannonSystem {
  constructor(world, cerro, parentRoot, parts) {
    this.world = world;
    this.cerro = cerro;
    this.scene = world.scene;
    this.cannons = [];
    this.balls = [];
    this.puffs = [];
    this.flashes = [];
    this.craters = [];
    this.active = null;
    this.audio = null;
    this.traffic = null;
    this.shake = 0;
    this.shotCount = 0;
    this.onImpact = null;

    this._v1 = new THREE.Vector3();
    this._v2 = new THREE.Vector3();
    this._q = new THREE.Quaternion();

    const rootInv = new THREE.Matrix4();
    for (const side of ['Left', 'Right']) {
      const p = parts[side];
      if (!p?.barrel) continue;
      // Matrices relative to the GLB root (model frame)
      const modelRoot = findRoot(p.barrel);
      modelRoot.updateMatrixWorld(true);
      rootInv.copy(modelRoot.matrixWorld).invert();

      const cheekGeos = p.cheeks.map((c) => {
        const g = c.geometry.clone();
        g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(rootInv, c.matrixWorld));
        return { g, mat: c.material };
      });
      const bb = new THREE.Box3();
      for (const { g } of cheekGeos) {
        g.computeBoundingBox();
        bb.union(g.boundingBox);
      }
      const barrelRel = new THREE.Matrix4().multiplyMatrices(rootInv, p.barrel.matrixWorld);
      const bPos = new THREE.Vector3();
      const bQuat = new THREE.Quaternion();
      const bScale = new THREE.Vector3();
      barrelRel.decompose(bPos, bQuat, bScale);
      const center = bb.isEmpty()
        ? new THREE.Vector3(bPos.x, bPos.y - 0.5, bPos.z + 0.8)
        : new THREE.Vector3((bb.min.x + bb.max.x) / 2, bb.min.y, (bb.min.z + bb.max.z) / 2);

      const yawPivot = new THREE.Group();
      yawPivot.name = `Cannon_${side}_Yaw`;
      yawPivot.position.copy(center);
      parentRoot.add(yawPivot);

      for (const { g, mat } of cheekGeos) {
        g.translate(-center.x, -center.y, -center.z);
        const m = new THREE.Mesh(g, mat);
        m.castShadow = true;
        m.receiveShadow = true;
        yawPivot.add(m);
      }

      const pitchPivot = new THREE.Group();
      pitchPivot.position.copy(bPos).sub(center);
      yawPivot.add(pitchPivot);

      const barrel = new THREE.Mesh(p.barrel.geometry, p.barrel.material);
      barrel.quaternion.copy(bQuat);
      barrel.scale.copy(bScale);
      barrel.castShadow = true;
      pitchPivot.add(barrel);

      p.barrel.geometry.computeBoundingBox();
      const gbb = p.barrel.geometry.boundingBox;
      const dirLocal = new THREE.Vector3(0, 1, 0).applyQuaternion(bQuat).normalize();
      const baseElev = Math.asin(THREE.MathUtils.clamp(dirLocal.y, -1, 1));

      this.cannons.push({
        side,
        name: side === 'Left' ? 'Cañón histórico (oeste)' : 'Cañón histórico (este)',
        yawPivot,
        pitchPivot,
        barrel,
        dirLocal,
        muzzleLen: gbb.max.y * bScale.y,
        breechLen: gbb.min.y * bScale.y,
        baseElev,
        yaw: 0,
        elev: THREE.MathUtils.degToRad(16),
        recoil: 0,
        cooldown: 0,
      });
    }
    for (const c of this.cannons) this._applyPose(c);
    this._buildTrajectoryPreview();

    this.ballGeo = new THREE.SphereGeometry(0.11, 14, 10);
    this.ballMat = new THREE.MeshStandardMaterial({ color: 0x1c1c1f, metalness: 0.7, roughness: 0.45 });
    this.craterGeo = new THREE.CircleGeometry(1.6, 20).rotateX(-Math.PI / 2);
    this.craterMat = new THREE.MeshBasicMaterial({
      color: 0x1d1712, transparent: true, opacity: 0.55, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -4,
    });

    // Pre-allocate 2 pooled PointLights so firing/impacts NEVER add/remove lights
    // (adding/removing lights at runtime forces Three.js to recompile every shader in the scene!)
    this._flashLightPool = [
      new THREE.PointLight(0xffb35c, 0, 30, 2),
      new THREE.PointLight(0xffa040, 0, 30, 2),
    ];
    for (const l of this._flashLightPool) {
      l.position.set(0, -1000, 0);
      this.scene.add(l);
    }
    this._flashPoolCursor = 0;
  }

  // ---------- pose & queries ----------
  _applyPose(c) {
    c.yawPivot.rotation.y = c.yaw;
    // rotating about +X tilts +Z toward -Y, so negate to raise the muzzle
    c.pitchPivot.rotation.x = -c.elev;
    c.barrel.position.copy(c.dirLocal).multiplyScalar(-c.recoil);
  }

  getMuzzle(c, outPos, outDir) {
    c.barrel.updateWorldMatrix(true, false);
    c.barrel.getWorldQuaternion(this._q);
    outDir.set(0, 1, 0).applyQuaternion(this._q).normalize();
    outPos.set(0, c.muzzleLen / Math.max(1e-6, c.barrel.scale.y), 0);
    c.barrel.localToWorld(outPos);
    return outPos;
  }

  getPivotWorld(c, out = new THREE.Vector3()) {
    c.yawPivot.updateWorldMatrix(true, false);
    return c.yawPivot.getWorldPosition(out);
  }

  getNearest(pos, maxDist = 2.8) {
    let best = null;
    let bestD = maxDist;
    for (const c of this.cannons) {
      const p = this.getPivotWorld(c, this._v1);
      const d = Math.hypot(pos.x - p.x, pos.z - p.z);
      if (d < bestD && Math.abs(pos.y - p.y) < 2.5) {
        bestD = d;
        best = c;
      }
    }
    return best;
  }

  /** Where the gunner stands (behind the breech) and which way he faces. */
  getOperatorPose(c) {
    const muzzle = this._v1;
    const dir = this._v2;
    this.getMuzzle(c, muzzle, dir);
    const hx = dir.x, hz = dir.z;
    const hl = Math.hypot(hx, hz) || 1;
    const pivot = this.getPivotWorld(c, new THREE.Vector3());
    const x = pivot.x - (hx / hl) * 1.9;
    const z = pivot.z - (hz / hl) * 1.9;
    return { x, z, yaw: Math.atan2(hx, hz), dirX: hx / hl, dirZ: hz / hl, muzzle: muzzle.clone(), dir: dir.clone() };
  }

  enter(c) {
    this.active = c;
    this.preview.visible = true;
  }

  exit() {
    this.active = null;
    this.preview.visible = false;
  }

  control(dt, keys) {
    const c = this.active;
    if (!c) return;
    const yawSpeed = 0.9;
    const elevSpeed = 0.5;
    if (keys.KeyA || keys.ArrowLeft) c.yaw += yawSpeed * dt;
    if (keys.KeyD || keys.ArrowRight) c.yaw -= yawSpeed * dt;
    if (keys.KeyW || keys.ArrowUp) c.elev += elevSpeed * dt;
    if (keys.KeyS || keys.ArrowDown) c.elev -= elevSpeed * dt;
    c.yaw = THREE.MathUtils.clamp(c.yaw, -YAW_LIMIT, YAW_LIMIT);
    c.elev = THREE.MathUtils.clamp(c.elev, ELEV_MIN, ELEV_MAX);
    this._applyPose(c);
  }

  getElevationDeg(c = this.active) {
    if (!c) return 0;
    return THREE.MathUtils.radToDeg(c.elev + c.baseElev);
  }

  // ---------- firing ----------
  fire(c = this.active) {
    if (!c || c.cooldown > 0) return false;
    c.cooldown = RELOAD;
    c.recoil = 0.42;
    this._applyPose(c);
    c.recoil = 0.42;

    const pos = new THREE.Vector3();
    const dir = new THREE.Vector3();
    this.getMuzzle(c, pos, dir);
    // restore muzzle position as if not recoiled (ball leaves before recoil)
    pos.addScaledVector(dir, 0.42);

    const mesh = new THREE.Mesh(this.ballGeo, this.ballMat);
    mesh.castShadow = true;
    mesh.position.copy(pos);
    this.scene.add(mesh);
    this.balls.push({ mesh, vel: dir.clone().multiplyScalar(MUZZLE_SPEED), age: 0, start: pos.clone() });

    // Muzzle flash + smoke
    this._flash(pos, 0xffb35c, 60, 0.12, 1.6);
    for (let i = 0; i < 16; i++) {
      const spread = this._v1.set(Math.random() - 0.5, Math.random() * 0.6, Math.random() - 0.5).multiplyScalar(1.6);
      const v = dir.clone().multiplyScalar(2.5 + Math.random() * 4.5).add(spread);
      this._puff(pos, v, 0xd9d4cc, 0.6 + Math.random() * 0.5, 2.2 + Math.random() * 1.6, 3.2 + Math.random() * 1.5, 0.85);
    }
    this.shake = Math.max(this.shake, 0.35);
    this.shotCount++;
    this.audio?.playCannon?.();
    return true;
  }

  _flash(pos, color, intensity, life, size) {
    const light = this._flashLightPool[this._flashPoolCursor];
    this._flashPoolCursor = (this._flashPoolCursor + 1) % this._flashLightPool.length;
    light.color.setHex(color);
    light.intensity = intensity;
    light.position.copy(pos);

    const spr = new THREE.Sprite(new THREE.SpriteMaterial({
      map: puffTexture(), color, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    spr.position.copy(pos);
    spr.scale.setScalar(size);
    this.scene.add(spr);
    this.flashes.push({ light, spr, age: 0, life, intensity, size });
  }

  _puff(pos, vel, color, size0, size1, life, opacity) {
    const spr = new THREE.Sprite(new THREE.SpriteMaterial({
      map: puffTexture(), color, transparent: true, depthWrite: false, opacity,
    }));
    spr.position.copy(pos);
    spr.scale.setScalar(size0);
    this.scene.add(spr);
    this.puffs.push({ spr, vel: vel.clone(), age: 0, life, size0, size1, opacity });
  }

  _groundAt(x, z, maxY) {
    let g = this.world.getElevation(x, z) + 0.06;
    const h = this.world.getWalkableHeight ? this.world.getWalkableHeight(x, z, maxY) : -Infinity;
    if (h > g) g = h;
    return g;
  }

  _impact(p, ball) {
    const dist = Math.round(Math.hypot(p.x - ball.start.x, p.z - ball.start.z));
    this._flash(p, 0xffa040, 45, 0.18, 2.6);
    for (let i = 0; i < 26; i++) {
      const a = Math.random() * Math.PI * 2;
      const s = 2 + Math.random() * 6;
      const v = new THREE.Vector3(Math.cos(a) * s, 3 + Math.random() * 7, Math.sin(a) * s);
      const col = i % 3 === 0 ? 0x6b5a47 : 0xa8987f;
      this._puff(p, v, col, 0.5 + Math.random() * 0.6, 2.4 + Math.random() * 2.2, 1.6 + Math.random() * 1.4, 0.9);
    }
    const crater = new THREE.Mesh(this.craterGeo, this.craterMat.clone());
    crater.position.set(p.x, p.y + 0.03, p.z);
    crater.scale.setScalar(0.7 + Math.random() * 0.5);
    this.scene.add(crater);
    this.craters.push({ mesh: crater, age: 0 });
    if (this.craters.length > 14) {
      const old = this.craters.shift();
      this.scene.remove(old.mesh);
      old.mesh.material.dispose();
    }

    // Startle nearby traffic
    for (const v of this.traffic?.getVehicleStates?.() || []) {
      if (!v.position || v.playerControlled) continue;
      if (v.position.distanceTo(p) < 9 && 'speed' in v) v.speed = 0;
    }

    const focus = this.world._lastFocus;
    const dFocus = focus ? focus.distanceTo(p) : 50;
    this.shake = Math.max(this.shake, THREE.MathUtils.clamp(0.5 - dFocus / 120, 0, 0.4));
    this.audio?.playImpact?.(dFocus);
    this.onImpact?.(dist, p);
  }

  // ---------- trajectory preview ----------
  _buildTrajectoryPreview() {
    this.previewCount = 70;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.previewCount * 3), 3));
    this.preview = new THREE.Points(geo, new THREE.PointsMaterial({
      color: 0xffe2a8, size: 0.32, transparent: true, opacity: 0.85, depthWrite: false,
    }));
    this.preview.frustumCulled = false;
    this.preview.visible = false;
    this.preview.userData.noShadow = true;
    this.scene.add(this.preview);
    this.landingMarker = new THREE.Mesh(
      new THREE.RingGeometry(1.1, 1.5, 32).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0xff5a3c, transparent: true, opacity: 0.8, depthWrite: false })
    );
    this.landingMarker.visible = false;
    this.scene.add(this.landingMarker);
  }

  _updatePreview() {
    const c = this.active;
    this.landingMarker.visible = !!c;
    if (!c) return;
    const pos = new THREE.Vector3();
    const dir = new THREE.Vector3();
    this.getMuzzle(c, pos, dir);
    pos.addScaledVector(dir, c.recoil);
    const vel = dir.multiplyScalar(MUZZLE_SPEED);
    const arr = this.preview.geometry.attributes.position.array;
    const h = 0.11;
    let landed = false;
    let lastX = pos.x, lastY = pos.y, lastZ = pos.z;
    for (let i = 0; i < this.previewCount; i++) {
      if (!landed) {
        for (let s = 0; s < 3; s++) {
          const nx = pos.x + vel.x * (h / 3);
          const ny = pos.y + vel.y * (h / 3);
          const nz = pos.z + vel.z * (h / 3);
          vel.y -= GRAVITY * (h / 3);
          const gy = this._groundAt(nx, nz, ny + 0.5);
          if (ny <= gy) {
            pos.set(nx, gy, nz);
            landed = true;
            break;
          }
          pos.set(nx, ny, nz);
        }
        lastX = pos.x; lastY = pos.y; lastZ = pos.z;
      }
      arr[i * 3] = lastX;
      arr[i * 3 + 1] = lastY;
      arr[i * 3 + 2] = lastZ;
    }
    this.preview.geometry.attributes.position.needsUpdate = true;
    this.landingMarker.position.set(lastX, lastY + 0.08, lastZ);
    this.landingMarker.visible = landed;
    this.previewRange = Math.round(Math.hypot(lastX - arr[0], lastZ - arr[2]));
  }

  // ---------- per frame ----------
  update(dt, elapsed) {
    for (const c of this.cannons) {
      if (c.cooldown > 0) c.cooldown = Math.max(0, c.cooldown - dt);
      if (c.recoil > 0) {
        c.recoil = Math.max(0, c.recoil - dt * (c.recoil > 0.2 ? 0.9 : 0.5));
        this._applyPose(c);
      }
    }

    // Cannonballs
    for (let i = this.balls.length - 1; i >= 0; i--) {
      const b = this.balls[i];
      b.age += dt;
      const sub = 4;
      const h = dt / sub;
      let hit = null;
      for (let s = 0; s < sub && !hit; s++) {
        const p = b.mesh.position;
        const nx = p.x + b.vel.x * h;
        const ny = p.y + b.vel.y * h;
        const nz = p.z + b.vel.z * h;
        b.vel.y -= GRAVITY * h;
        b.vel.multiplyScalar(1 - 0.0009 * b.vel.length() * h);
        if (b.age > 0.06) {
          const t = this.cerro.collider ? this.cerro.collider.segmentHit(p.x, p.y, p.z, nx, ny, nz) : -1;
          if (t >= 0) {
            hit = new THREE.Vector3(p.x + (nx - p.x) * t, p.y + (ny - p.y) * t, p.z + (nz - p.z) * t);
            break;
          }
        }
        const gy = this.world.getElevation(nx, nz) + 0.06;
        if (ny <= gy) {
          hit = new THREE.Vector3(nx, gy, nz);
          break;
        }
        p.set(nx, ny, nz);
      }
      if (hit || b.age > 14) {
        if (hit) this._impact(hit, b);
        this.scene.remove(b.mesh);
        this.balls.splice(i, 1);
      }
    }

    // Smoke / dust puffs
    for (let i = this.puffs.length - 1; i >= 0; i--) {
      const f = this.puffs[i];
      f.age += dt;
      const t = f.age / f.life;
      if (t >= 1) {
        this.scene.remove(f.spr);
        f.spr.material.dispose();
        this.puffs.splice(i, 1);
        continue;
      }
      f.vel.multiplyScalar(Math.pow(0.18, dt));
      f.vel.y += 0.35 * dt; // warm smoke rises gently
      f.spr.position.addScaledVector(f.vel, dt);
      f.spr.scale.setScalar(f.size0 + (f.size1 - f.size0) * Math.sqrt(t));
      f.spr.material.opacity = f.opacity * (1 - t) * (1 - t);
    }

    // Flashes
    for (let i = this.flashes.length - 1; i >= 0; i--) {
      const f = this.flashes[i];
      f.age += dt;
      const t = f.age / f.life;
      if (t >= 1) {
        f.light.intensity = 0;
        this.scene.remove(f.spr);
        f.spr.material.dispose();
        this.flashes.splice(i, 1);
        continue;
      }
      f.light.intensity = f.intensity * (1 - t);
      f.spr.material.opacity = 1 - t;
      f.spr.scale.setScalar(f.size * (1 + t));
    }

    // Craters fade out slowly
    for (let i = this.craters.length - 1; i >= 0; i--) {
      const c = this.craters[i];
      c.age += dt;
      if (c.age > 40) {
        c.mesh.material.opacity = Math.max(0, 0.55 * (1 - (c.age - 40) / 10));
        if (c.age > 50) {
          this.scene.remove(c.mesh);
          c.mesh.material.dispose();
          this.craters.splice(i, 1);
        }
      }
    }

    this.shake = Math.max(0, this.shake - dt * 1.4);
    this._updatePreview();
  }
}

function findRoot(obj) {
  let o = obj;
  while (o.parent && !o.parent.isScene) o = o.parent;
  return o;
}
