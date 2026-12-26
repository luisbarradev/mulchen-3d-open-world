import * as THREE from 'three';
import { createStylizedSkyDome, makeToonMaterial } from './ToonShaderSystem.js';

/**
 * EnvironmentSystem — Physically-based outdoor lighting (single golden-hour sun
 * DirectionalLight with tight 2048x2048 shadow frustum + subtle HemisphereLight fill),
 * atmospheric FogExp2 matched to the sky horizon, and real-time presets.
 */

export const TIME_PRESETS = [
  {
    name: 'Hora dorada',
    top: '#32527b',
    mid: '#8ea8c3',
    horizon: '#e6c5a3',
    fog: '#dfbfa0',
    sunColor: '#ffe4c4',
    sunIntensity: 3.1,
    sunAzimuth: 215,
    sunElevation: 15,
    hemiSky: '#8cb4db',
    hemiGround: '#3e3833',
    hemiIntensity: 0.38,
    hdriIntensity: 0.85,
    exposure: 1.0,
    fogDensity: 0.00048,
    bloomStrength: 0.16,
    isNight: false,
  },
  {
    name: 'Nublado realista',
    top: '#6e7b88',
    mid: '#9aa6b2',
    horizon: '#bec7cf',
    fog: '#bcc5cd',
    sunColor: '#e2eaf2',
    sunIntensity: 1.35,
    sunAzimuth: 190,
    sunElevation: 38,
    hemiSky: '#a8b8c8',
    hemiGround: '#43413d',
    hemiIntensity: 0.48,
    hdriIntensity: 0.95,
    exposure: 0.96,
    fogDensity: 0.00082,
    bloomStrength: 0.08,
    isNight: false,
  },
  {
    name: 'Mediodía duro',
    top: '#245d99',
    mid: '#76add9',
    horizon: '#c8dced',
    fog: '#c4d8e8',
    sunColor: '#fff6e8',
    sunIntensity: 3.4,
    sunAzimuth: 162,
    sunElevation: 66,
    hemiSky: '#98c4eb',
    hemiGround: '#443f39',
    hemiIntensity: 0.34,
    hdriIntensity: 0.78,
    exposure: 0.94,
    fogDensity: 0.00032,
    bloomStrength: 0.12,
    isNight: false,
  },
  {
    name: 'Noche estrellada',
    top: '#060c18',
    mid: '#0e192c',
    horizon: '#1b283d',
    fog: '#141e30',
    sunColor: '#9ab8e8',
    sunIntensity: 0.45,
    sunAzimuth: 320,
    sunElevation: 28,
    hemiSky: '#263a5c',
    hemiGround: '#12151c',
    hemiIntensity: 0.36,
    hdriIntensity: 0.18,
    exposure: 1.08,
    fogDensity: 0.00062,
    bloomStrength: 0.38,
    isNight: true,
  },
];

export const WEATHER_MODES = ['Despejado', 'Brisa', 'Lluvia Suave'];

export class EnvironmentSystem {
  constructor(scene) {
    this.scene = scene;
    this.timeIndex = 0; // Start in "Hora dorada"
    this.weatherIndex = 0;
    this.autoCycle = false;
    this.cycleTimer = 0;

    this.clouds = [];
    this.birds = [];
    this.sunDistance = 190;
    this.sunOffset = new THREE.Vector3(120, 50, 120);
    this.currentAzimuth = 215;
    this.currentElevation = 15;

    this._initSkyAndLights();
    this._initStylizedClouds();
    this._initBirds();
    this._initAmbientParticles();
    this._initRain();

    this.setTimePreset(0);
  }

  _initSkyAndLights() {
    this.sky = createStylizedSkyDome();
    this.scene.add(this.sky.mesh);

    // Subtle sky/ground fill HemisphereLight (0.3 - 0.5 range, zero flat ambient)
    this.hemiLight = new THREE.HemisphereLight(0x8cb4db, 0x3e3833, 0.38);
    this.scene.add(this.hemiLight);

    // Single physical sun DirectionalLight with tight shadow frustum around player
    this.sunLight = new THREE.DirectionalLight(0xffe4c4, 3.1);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.camera.near = 20;
    this.sunLight.shadow.camera.far = 380;
    const d = 68;
    this.shadowFrustumHalf = d;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0004;
    this.sunLight.shadow.normalBias = 0.03;
    this.sunLight.shadow.camera.updateProjectionMatrix();
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);
  }

  _makeCloudPuffTexture() {
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, size, size);

    // Multi-lobe soft cumulus puff with bright sunlit top and cool shaded base
    const lobes = [
      { x: 128, y: 128, r: 96, a: 0.42 },
      { x: 92, y: 138, r: 70, a: 0.36 },
      { x: 164, y: 136, r: 72, a: 0.36 },
      { x: 126, y: 98, r: 68, a: 0.40 },
      { x: 108, y: 112, r: 58, a: 0.32 },
      { x: 152, y: 112, r: 56, a: 0.32 },
    ];
    for (const l of lobes) {
      const g = ctx.createRadialGradient(l.x, l.y - l.r * 0.18, l.r * 0.08, l.x, l.y, l.r);
      g.addColorStop(0.0, `rgba(255, 253, 250, ${l.a})`);
      g.addColorStop(0.45, `rgba(240, 244, 249, ${l.a * 0.72})`);
      g.addColorStop(0.78, `rgba(196, 208, 222, ${l.a * 0.28})`);
      g.addColorStop(1.0, 'rgba(180, 194, 210, 0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(l.x, l.y, l.r, 0, Math.PI * 2);
      ctx.fill();
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  _initStylizedClouds() {
    this.cloudTex = this._makeCloudPuffTexture();
    this.cloudMat = new THREE.SpriteMaterial({
      map: this.cloudTex,
      color: 0xfff5ea,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      fog: true,
    });

    // 22 soft volumetric-style 3D cumulus cloud clusters (4x fewer sprites & overdraw)
    for (let i = 0; i < 22; i++) {
      const group = new THREE.Group();
      const puffs = 3;
      for (let p = 0; p < puffs; p++) {
        const sprite = new THREE.Sprite(this.cloudMat);
        sprite.userData.noShadow = true;
        const w = 72 + ((i * 11 + p * 17) % 58);
        const h = w * (0.44 + (p % 3) * 0.08);
        sprite.scale.set(w, h, 1);
        sprite.position.set(
          (p - puffs * 0.5) * 32 + ((p * 13) % 14 - 7),
          (p % 2) * 8 - 3,
          ((p * 7) % 18 - 9) * 2.2
        );
        group.add(sprite);
      }
      group.position.set(
        (Math.random() - 0.5) * 3200,
        185 + Math.random() * 175,
        (Math.random() - 0.5) * 3200
      );
      group.userData.speed = 3.2 + Math.random() * 4.8;
      this.scene.add(group);
      this.clouds.push(group);
    }
  }

  _initBirds() {
    const wingGeo = new THREE.BoxGeometry(0.95, 0.06, 0.32);
    const birdMat = makeToonMaterial({ color: 0xe6e8eb, roughness: 0.85 });
    const tipMat = makeToonMaterial({ color: 0x2c323b, roughness: 0.85 });

    for (let i = 0; i < 16; i++) {
      const bird = new THREE.Group();
      const body = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.16, 0.62), tipMat);
      const wingL = new THREE.Mesh(wingGeo, birdMat);
      wingL.position.set(-0.48, 0, 0);
      const wingR = new THREE.Mesh(wingGeo, birdMat);
      wingR.position.set(0.48, 0, 0);
      body.userData.noShadow = true;
      wingL.userData.noShadow = true;
      wingR.userData.noShadow = true;
      bird.add(body, wingL, wingR);

      bird.userData = {
        centerX: (Math.random() - 0.5) * 600,
        centerZ: (Math.random() - 0.5) * 600,
        radius: 50 + Math.random() * 140,
        height: 28 + Math.random() * 42,
        speed: 0.22 + Math.random() * 0.25,
        phase: Math.random() * Math.PI * 2,
        wingL,
        wingR,
      };
      this.scene.add(bird);
      this.birds.push(bird);
    }
  }

  _initAmbientParticles() {
    const count = 120;
    const pos = new Float32Array(count * 3);
    const cols = new Float32Array(count * 3);
    const palette = [new THREE.Color('#e8d4be'), new THREE.Color('#d8c7b6')];

    for (let i = 0; i < count; i++) {
      pos[i * 3] = (Math.random() - 0.5) * 90;
      pos[i * 3 + 1] = 1.0 + Math.random() * 7.5;
      pos[i * 3 + 2] = (Math.random() - 0.5) * 90;
      const c = palette[i % palette.length];
      cols[i * 3] = c.r;
      cols[i * 3 + 1] = c.g;
      cols[i * 3 + 2] = c.b;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    const mat = new THREE.PointsMaterial({
      size: 0.16,
      vertexColors: true,
      transparent: true,
      opacity: 0.35,
    });
    this.petals = new THREE.Points(geo, mat);
    this.petals.frustumCulled = false;
    this.scene.add(this.petals);
  }

  _initRain() {
    const count = 520;
    const pos = new Float32Array(count * 6);
    for (let i = 0; i < count; i++) {
      const x = (Math.random() - 0.5) * 80;
      const y = Math.random() * 36;
      const z = (Math.random() - 0.5) * 80;
      pos[i * 6 + 0] = x;
      pos[i * 6 + 1] = y;
      pos[i * 6 + 2] = z;
      pos[i * 6 + 3] = x - 0.22;
      pos[i * 6 + 4] = y + 1.35;
      pos[i * 6 + 5] = z;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const mat = new THREE.LineBasicMaterial({
      color: 0xcfd6de,
      transparent: true,
      opacity: 0.45,
    });
    this.rain = new THREE.LineSegments(geo, mat);
    this.rain.visible = false;
    this.rain.frustumCulled = false;
    this.scene.add(this.rain);
  }

  getPresetNames() {
    return TIME_PRESETS.map((p) => p.name);
  }

  setSunAngles(azimuthDeg, elevationDeg) {
    this.currentAzimuth = azimuthDeg;
    this.currentElevation = elevationDeg;
    const phi = THREE.MathUtils.degToRad(90 - elevationDeg);
    const theta = THREE.MathUtils.degToRad(azimuthDeg);
    const dir = new THREE.Vector3().setFromSphericalCoords(1, phi, theta).normalize();

    this.sky.material.uniforms.uSunDir.value.copy(dir);
    this.sunOffset.copy(dir).multiplyScalar(this.sunDistance);
  }

  setFogDensity(density, waterMat = null) {
    if (this.scene.fog) {
      this.scene.fog.density = density;
    }
    if (waterMat) {
      waterMat.uniforms.uFogDensity.value = density;
    }
  }

  applyLightingPreset(presetName, waterMat = null) {
    const idx = TIME_PRESETS.findIndex((p) => p.name === presetName);
    return this.setTimePreset(idx >= 0 ? idx : 0, waterMat);
  }

  setTimePreset(idx, waterMat = null) {
    this.timeIndex = ((idx % TIME_PRESETS.length) + TIME_PRESETS.length) % TIME_PRESETS.length;
    const p = TIME_PRESETS[this.timeIndex];

    this.sky.material.uniforms.uTopColor.value.set(p.top);
    this.sky.material.uniforms.uMidColor.value.set(p.mid);
    this.sky.material.uniforms.uHorizonColor.value.set(p.horizon);
    this.sky.material.uniforms.uSunColor.value.set(p.sunColor);
    if (this.sky.material.uniforms.uNightFactor) {
      this.sky.material.uniforms.uNightFactor.value = p.isNight ? 1.0 : 0.0;
    }

    const baseCoverage = p.isNight ? 0.22 : p.name === 'Nublado realista' ? 0.78 : p.name === 'Mediodía duro' ? 0.42 : 0.52;
    const weatherBoost = this.weatherIndex === 2 ? 0.16 : this.weatherIndex === 1 ? 0.06 : 0.0;
    this.sky.material.uniforms.uCloudCoverage.value = Math.min(0.90, baseCoverage + weatherBoost);
    this.sky.material.uniforms.uCloudBrightness.value = p.isNight ? 0.18 : this.weatherIndex === 2 ? 0.72 : 1.0;

    if (this.cloudMat) {
      if (p.isNight) {
        this.cloudMat.color.set('#1f2c42');
        this.cloudMat.opacity = 0.32;
      } else if (this.weatherIndex === 2) {
        this.cloudMat.color.set('#b2bcc7');
        this.cloudMat.opacity = 0.82;
      } else if (p.name === 'Hora dorada') {
        this.cloudMat.color.set('#ffe9d2');
        this.cloudMat.opacity = 0.70;
      } else if (p.name === 'Nublado realista') {
        this.cloudMat.color.set('#cfd7df');
        this.cloudMat.opacity = 0.80;
      } else {
        this.cloudMat.color.set('#ffffff');
        this.cloudMat.opacity = 0.68;
      }
    }

    this.setSunAngles(p.sunAzimuth, p.sunElevation);

    const rainDim = this.weatherIndex === 2 ? 0.55 : 1.0;
    this.sunLight.color.set(p.sunColor);
    this.sunLight.intensity = p.sunIntensity * rainDim;
    this.hemiLight.color.set(p.hemiSky);
    this.hemiLight.groundColor.set(p.hemiGround);
    this.hemiLight.intensity = p.hemiIntensity;

    const fogColor = this.weatherIndex === 2 ? '#8f9aa4' : p.fog;
    const fogDensity = this.weatherIndex === 2 ? Math.max(p.fogDensity, 0.0011) : p.fogDensity;
    if (this.scene.fog) {
      this.scene.fog.color.set(fogColor);
      this.scene.fog.density = fogDensity;
    }

    if (waterMat) {
      waterMat.uniforms.uFogColor.value.set(fogColor);
      waterMat.uniforms.uFogDensity.value = fogDensity;
    }

    return p;
  }

  cycleWeather(waterMat = null) {
    this.weatherIndex = (this.weatherIndex + 1) % WEATHER_MODES.length;
    this.rain.visible = this.weatherIndex === 2;
    this.setTimePreset(this.timeIndex, waterMat);
    return WEATHER_MODES[this.weatherIndex];
  }

  isNight() {
    return TIME_PRESETS[this.timeIndex].isNight;
  }

  getTimeName() {
    return TIME_PRESETS[this.timeIndex].name;
  }

  getWeatherName() {
    return WEATHER_MODES[this.weatherIndex];
  }

  update(dt, elapsed, focusPos, waterMat = null) {
    if (this.autoCycle) {
      this.cycleTimer += dt;
      if (this.cycleTimer > 90) {
        this.cycleTimer = 0;
        this.setTimePreset(this.timeIndex + 1, waterMat);
      }
    }

    // Keep sky dome centered on player, and snap sun shadow frustum to texel grid
    // to eliminate shadow edge shimmering / trembling during movement!
    this.sky.mesh.position.copy(focusPos);
    this.sky.material.uniforms.uTime.value = elapsed;
    const mapSize = this.sunLight.shadow.mapSize.x || 2048;
    const texelWorld = (this.shadowFrustumHalf * 2) / mapSize;
    const snapStep = texelWorld * 4;
    const sx = Math.round(focusPos.x / snapStep) * snapStep;
    const sy = Math.round(focusPos.y / snapStep) * snapStep;
    const sz = Math.round(focusPos.z / snapStep) * snapStep;
    this.sunLight.target.position.set(sx, sy, sz);
    this.sunLight.position.set(sx + this.sunOffset.x, sy + this.sunOffset.y, sz + this.sunOffset.z);
    this.sunLight.target.updateMatrixWorld();

    const windMult = this.weatherIndex === 1 ? 2.6 : this.weatherIndex === 2 ? 1.8 : 1.0;

    for (const c of this.clouds) {
      c.position.x += c.userData.speed * windMult * dt;
      if (c.position.x > 1700) c.position.x = -1700;
    }

    const showBirds = !this.isNight() && this.weatherIndex !== 2;
    for (const b of this.birds) {
      b.visible = showBirds;
      if (!showBirds) continue;
      const u = b.userData;
      const a = elapsed * u.speed + u.phase;
      const nx = u.centerX + Math.cos(a) * u.radius;
      const nz = u.centerZ + Math.sin(a) * u.radius;
      b.position.set(nx, u.height + Math.sin(elapsed * 1.4 + u.phase) * 2.2, nz);
      b.rotation.y = -a;
      const flap = Math.sin(elapsed * 8.5 + u.phase * 3) * 0.45;
      u.wingL.rotation.z = flap;
      u.wingR.rotation.z = -flap;
    }

    if (this.petals.visible) {
      const pAttr = this.petals.geometry.attributes.position;
      for (let i = 0; i < pAttr.count; i++) {
        let x = pAttr.getX(i) + 2.4 * windMult * dt;
        let y = pAttr.getY(i) - 0.45 * dt + Math.sin(elapsed * 2 + i) * 0.012;
        let z = pAttr.getZ(i) + 1.0 * windMult * dt;
        if (x > 45) x -= 90;
        if (z > 45) z -= 90;
        if (y < 0.8) y = 8.5;
        pAttr.setXYZ(i, x, y, z);
      }
      pAttr.needsUpdate = true;
      this.petals.position.set(focusPos.x, focusPos.y, focusPos.z);
    }

    if (this.rain.visible) {
      const rAttr = this.rain.geometry.attributes.position;
      const drops = rAttr.count / 2;
      for (let i = 0; i < drops; i++) {
        let x = rAttr.getX(i * 2) + 4.2 * dt;
        let y = rAttr.getY(i * 2) - 32 * dt;
        const z = rAttr.getZ(i * 2);
        if (y < 0) {
          y = 36;
          x = (Math.random() - 0.5) * 80;
        }
        rAttr.setXYZ(i * 2, x, y, z);
        rAttr.setXYZ(i * 2 + 1, x - 0.22, y + 1.35, z);
      }
      rAttr.needsUpdate = true;
      this.rain.position.set(focusPos.x, focusPos.y, focusPos.z);
    }

    if (waterMat) {
      waterMat.uniforms.uTime.value = elapsed;
    }
  }
}
