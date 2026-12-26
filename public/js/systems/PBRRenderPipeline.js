import * as THREE from 'three';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { GUI } from 'three/addons/libs/lil-gui.module.min.js';

const DEFAULT_HDRI_URL =
  'https://cdn.jsdelivr.net/gh/mrdoob/three.js@r174/examples/textures/equirectangular/venice_sunset_1k.hdr';

const GLASS_RE = /glass|vidrio|ventana|window|windshield|cristal|glazing|pane/;
const VEHICLE_GLASS_RE = /windshield|parabrisas|car_|auto_|vehicle|wheel|tire/;
const METAL_RE = /metal|steel|acero|iron|hierro|chrome|cromo|alumin|pole|poste|lamp|reja|fence|rim|grille|baranda/;

// Track glass/window materials on custom Blender buildings so they glow warmly at night!
export const BUILDING_WINDOW_MATERIALS = new Set();

export function updateBuildingWindowGlow(nightFactor) {
  const intensity = nightFactor * 1.45;
  for (const mat of BUILDING_WINDOW_MATERIALS) {
    if (!mat) continue;
    mat.emissiveIntensity = intensity;
  }
}
const FOLIAGE_RE = /canopy|crown|leaf|leaves|follaje|foliage|tree|arbol|arbusto|bush|hedge|seto|araucaria|copa|pino/;
const WOOD_RE = /trunk|tronco|wood|madera|bark|door|puerta|bench|banca/;
const GROUND_RE = /terrain|ground|suelo|road|calle|asphalt|concrete_road|sidewalk|vereda|park|plaza_pad|crosswalk|intersection|riverbank|gravel|grass|pasto/;

function hashString(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967295;
}

function enforceTextureColorSpaces(mat) {
  const srgbMaps = ['map', 'emissiveMap'];
  for (const key of srgbMaps) {
    const tex = mat[key];
    if (tex && tex.isTexture && tex.colorSpace !== THREE.SRGBColorSpace) {
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.needsUpdate = true;
    }
  }

  const linearMaps = [
    'normalMap',
    'roughnessMap',
    'metalnessMap',
    'aoMap',
    'bumpMap',
    'displacementMap',
    'alphaMap',
  ];
  for (const key of linearMaps) {
    const tex = mat[key];
    if (tex && tex.isTexture && tex.colorSpace !== THREE.NoColorSpace) {
      tex.colorSpace = THREE.NoColorSpace;
      tex.needsUpdate = true;
    }
  }
}

function desaturateIfGarish(color, isFoliage = false) {
  if (!color || !color.isColor) return;
  const hsl = { h: 0, s: 0, l: 0 };
  color.getHSL(hsl);

  if (isFoliage) {
    // Keep natural muted greens for Biobío vegetation
    const targetS = Math.min(hsl.s * 0.76, 0.44);
    const targetL = Math.min(hsl.l * 0.94, 0.46);
    color.setHSL(hsl.h, targetS, targetL);
    return;
  }

  if (hsl.s > 0.38) {
    const dampenedS = 0.38 + (hsl.s - 0.38) * 0.45;
    const dampenedL = hsl.l > 0.78 ? 0.78 + (hsl.l - 0.78) * 0.6 : hsl.l;
    color.setHSL(hsl.h, Math.min(dampenedS, 0.65), dampenedL);
  }
}

/**
 * Audits a mesh subtree (full scene or newly streamed GLB) to enforce WebGL2 PBR:
 * - Converts MeshToon/Lambert/Phong to MeshStandardMaterial (or MeshPhysicalMaterial for glass)
 * - Enforces SRGBColorSpace on color maps & NoColorSpace on data maps
 * - Eliminates plastic look (roughness >= 0.75-0.95 with subtle variation on matte surfaces)
 * - Gently desaturates garish colors
 * - Applies selective castShadow / receiveShadow (ground receives only; structures cast & receive)
 */
export function auditSceneMaterials(root) {
  root.traverse((child) => {
    if (!child.isMesh) return;
    if (child.userData?.skipPBRAudit) return;

    // Remove legacy cartoon inverted-hull outlines if any remain
    if (child.name === '__toon_outline__') {
      child.visible = false;
      return;
    }

    const meshName = (child.name || '').toLowerCase();
    const isGround = child.userData?.isGround === true || GROUND_RE.test(meshName);
    const isNoShadow =
      child.userData?.noShadow === true ||
      child.material?.isShaderMaterial ||
      child.material?.isMeshBasicMaterial;

    if (!isNoShadow) {
      if (isGround) {
        child.castShadow = false;
        child.receiveShadow = true;
      } else {
        child.castShadow = true;
        child.receiveShadow = true;
      }
    }

    if (!child.material) return;

    const convertMaterial = (mat) => {
      if (!mat || mat.isShaderMaterial || mat.isMeshBasicMaterial || mat.isPointsMaterial || mat.isLineBasicMaterial) {
        return mat;
      }

      const matName = (mat.name || '').toLowerCase();
      const combined = `${meshName} ${matName}`;
      const isFoliage = FOLIAGE_RE.test(combined) && !WOOD_RE.test(combined);
      const isGlass =
        GLASS_RE.test(combined) ||
        (mat.transparent && mat.opacity < 0.86 && !mat.alphaMap && !isFoliage && !isGround);
      const isMetal = METAL_RE.test(combined) && !isGlass && !isFoliage;

      const seed = hashString(combined || String(child.id));

      // Convert non-PBR materials; keep glass on fast MeshStandardMaterial (avoids heavy MeshPhysicalMaterial clearcoat shader)
      let pbr = mat;
      const needsStandard = !mat.isMeshStandardMaterial || (isGlass && mat.isMeshPhysicalMaterial);

      if (isGlass && needsStandard) {
        pbr = new THREE.MeshStandardMaterial({
          name: mat.name,
          color: mat.color ? mat.color.clone() : new THREE.Color(0x9fb8c9),
          map: mat.map || null,
          normalMap: mat.normalMap || null,
          roughnessMap: mat.roughnessMap || null,
          metalnessMap: mat.metalnessMap || null,
          aoMap: mat.aoMap || null,
          emissive: mat.emissive ? mat.emissive.clone() : new THREE.Color(0x000000),
          emissiveMap: mat.emissiveMap || null,
          emissiveIntensity: mat.emissiveIntensity ?? 1.0,
          transparent: true,
          opacity: Math.min(mat.opacity ?? 0.55, 0.78),
          roughness: 0.08 + seed * 0.05,
          metalness: 0.15,
          side: mat.side ?? THREE.FrontSide,
          depthWrite: mat.depthWrite ?? true,
        });
        pbr.userData = { ...mat.userData, pbrAudited: true };
      } else if (needsStandard) {
        pbr = new THREE.MeshStandardMaterial({
          name: mat.name,
          color: mat.color ? mat.color.clone() : new THREE.Color(0xffffff),
          map: mat.map || null,
          normalMap: mat.normalMap || null,
          roughnessMap: mat.roughnessMap || null,
          metalnessMap: mat.metalnessMap || null,
          aoMap: mat.aoMap || null,
          bumpMap: mat.bumpMap || null,
          alphaMap: mat.alphaMap || null,
          emissive: mat.emissive ? mat.emissive.clone() : new THREE.Color(0x000000),
          emissiveMap: mat.emissiveMap || null,
          emissiveIntensity: mat.emissiveIntensity ?? 1.0,
          transparent: !!mat.transparent,
          opacity: mat.opacity ?? 1.0,
          vertexColors: !!mat.vertexColors,
          side: mat.side ?? THREE.FrontSide,
          depthWrite: mat.depthWrite ?? true,
          polygonOffset: !!mat.polygonOffset,
          polygonOffsetFactor: mat.polygonOffsetFactor ?? 0,
          polygonOffsetUnits: mat.polygonOffsetUnits ?? 0,
          roughness: 0.85,
          metalness: 0.0,
        });
        pbr.userData = { ...mat.userData, pbrAudited: true };
      }

      // Fix procedural Blender foliage exported as pure white
      if (
        isFoliage &&
        !pbr.map &&
        pbr.color &&
        pbr.color.r > 0.72 &&
        pbr.color.g > 0.72 &&
        pbr.color.b > 0.72
      ) {
        pbr.color.set('#4c7044');
      }

      // Enforce SRGB / Linear color spaces on all texture slots
      enforceTextureColorSpaces(pbr);

      if (!pbr.userData?.pbrColorTuned) {
        if (!pbr.map && !pbr.vertexColors && pbr.color && !isGlass) {
          desaturateIfGarish(pbr.color, isFoliage);
        }
        pbr.userData = { ...pbr.userData, pbrColorTuned: true };
      }

      // Anti-plastic roughness & metalness calibration
      if (isGlass) {
        pbr.roughness = Math.min(pbr.roughness, 0.14);
        pbr.metalness = Math.min(Math.max(pbr.metalness, 0.05), 0.15);
        pbr.envMapIntensity = 1.35;
        // Give architectural windows on custom Blender models warm interior glow at night
        if (!VEHICLE_GLASS_RE.test(combined)) {
          if (!pbr.emissive || pbr.emissive.getHex() === 0x000000) {
            pbr.emissive = new THREE.Color('#ffcb7d');
          }
          pbr.emissiveIntensity = 0.0;
          BUILDING_WINDOW_MATERIALS.add(pbr);
        }
      } else if (isMetal) {
        pbr.metalness = pbr.metalnessMap ? Math.max(pbr.metalness, 0.7) : 0.75 + seed * 0.15;
        pbr.roughness = pbr.roughnessMap ? Math.max(pbr.roughness, 0.25) : 0.30 + seed * 0.18;
        pbr.envMapIntensity = 1.1;
      } else if (isFoliage) {
        pbr.metalness = 0.0;
        pbr.roughness = 0.80 + seed * 0.12;
        pbr.envMapIntensity = 0.75;
      } else {
        // Concrete, asphalt, facades, wood, general urban surfaces
        if (!pbr.metalnessMap) {
          pbr.metalness = Math.min(pbr.metalness ?? 0.0, 0.08);
        }
        if (!pbr.roughnessMap) {
          const currentR = pbr.roughness ?? 0.5;
          if (currentR < 0.72 || !pbr.userData?.pbrRoughnessTuned) {
            // 0.76 - 0.94 with subtle deterministic variation per mesh/material
            pbr.roughness = 0.76 + seed * 0.18;
          }
        } else if (pbr.roughness < 0.35) {
          pbr.roughness = 0.85;
        }
        pbr.envMapIntensity = isGround ? 0.75 : 0.9;
        pbr.userData = { ...pbr.userData, pbrRoughnessTuned: true };
      }

      pbr.needsUpdate = true;
      return pbr;
    };

    if (Array.isArray(child.material)) {
      child.material = child.material.map(convertMaterial);
    } else {
      child.material = convertMaterial(child.material);
    }
  });
}

/**
 * PBRRenderPipeline — WebGL2 ACES Filmic rendering, HDRI PMREM IBL,
 * EffectComposer (RenderPass -> subtle UnrealBloomPass -> OutputPass),
 * and compact lil-gui real-time controls with lighting presets.
 */
export class PBRRenderPipeline {
  constructor(renderer, scene, camera, envSystem, getWaterMaterial = () => null) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.env = envSystem;
    this.getWaterMaterial = getWaterMaterial;

    this.envMap = null;
    this.gui = null;

    this.params = {
      preset: 'Hora dorada',
      quality: 'Equilibrado',
      exposure: 1.0,
      sunAzimuth: 215,
      sunElevation: 15,
      hdriIntensity: 0.85,
      fogDensity: 0.00048,
      bloomStrength: 0.0,
    };

    this.maxPixelRatio = 1.5;
    this._initComposer();
    this.bloomPass.enabled = false;
    this._loadHDRI(DEFAULT_HDRI_URL);
    this._initGUI();
  }

  _initComposer() {
    const width = window.innerWidth;
    const height = window.innerHeight;
    const pr = Math.min(window.devicePixelRatio, this.maxPixelRatio);

    // WebGL2 2x MSAA HalfFloat render target balances crisp edges & high FPS on Retina displays
    const renderTarget = new THREE.WebGLRenderTarget(
      Math.max(1, Math.floor(width * pr)),
      Math.max(1, Math.floor(height * pr)),
      {
        type: THREE.HalfFloatType,
        samples: 2,
      }
    );

    this.composer = new EffectComposer(this.renderer, renderTarget);
    this.composer.setPixelRatio(pr);
    this.composer.setSize(width, height);

    this.renderPass = new RenderPass(this.scene, this.camera);
    this.composer.addPass(this.renderPass);

    // Half-resolution bloom: identical soft glow at 4x lower GPU cost
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(Math.max(1, Math.floor(width * 0.5)), Math.max(1, Math.floor(height * 0.5))),
      this.params.bloomStrength,
      0.42,
      0.92
    );
    this.composer.addPass(this.bloomPass);

    // OutputPass MUST be at the end for ACESFilmicToneMapping + SRGBColorSpace conversion
    this.outputPass = new OutputPass();
    this.composer.addPass(this.outputPass);
  }

  applyQualityPreset(mode) {
    this.params.quality = mode;
    if (mode === 'Rendimiento') {
      this.maxPixelRatio = 1.0;
      this.bloomPass.enabled = false;
      this.env.sunLight.shadow.mapSize.set(1024, 1024);
    } else if (mode === 'Ultra') {
      this.maxPixelRatio = Math.min(window.devicePixelRatio, 2.0);
      this.bloomPass.enabled = true;
      this.env.sunLight.shadow.mapSize.set(2048, 2048);
    } else {
      // Equilibrado (default): direct hardware MSAA rendering (no expensive HalfFloat composer/bloom) for locked 60-120 FPS
      this.maxPixelRatio = 1.5;
      this.bloomPass.enabled = false;
      this.env.sunLight.shadow.mapSize.set(2048, 2048);
    }
    if (this.env.sunLight.shadow.map) {
      this.env.sunLight.shadow.map.dispose();
      this.env.sunLight.shadow.map = null;
    }
    this.renderer.shadowMap.needsUpdate = true;
    this.resize(window.innerWidth, window.innerHeight);
    // Re-sync bloom enabled state with active preset + new quality mode
    this.applyPreset(this.params.preset);
  }

  _loadHDRI(url) {
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    pmrem.compileEquirectangularShader();

    // Immediate procedural PMREM fallback so IBL is active from frame 1 while HDR downloads
    this._applyProceduralFallbackEnv(pmrem);

    const loader = new RGBELoader();
    loader.load(
      url,
      (hdrTexture) => {
        hdrTexture.mapping = THREE.EquirectangularReflectionMapping;
        const envRT = pmrem.fromEquirectangular(hdrTexture);
        if (this.envMap) this.envMap.dispose();
        this.envMap = envRT.texture;
        this.scene.environment = this.envMap;
        this.scene.environmentIntensity = this.params.hdriIntensity;
        hdrTexture.dispose();
        pmrem.dispose();
      },
      undefined,
      (err) => {
        console.warn('HDRI load failed, keeping procedural PMREM environment:', err);
        pmrem.dispose();
      }
    );
  }

  _applyProceduralFallbackEnv(pmrem) {
    const envScene = new THREE.Scene();
    const skyGeo = new THREE.SphereGeometry(50, 24, 16);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      uniforms: {
        uTop: { value: new THREE.Color('#3b6fa0') },
        uHorizon: { value: new THREE.Color('#e8c8a8') },
        uGround: { value: new THREE.Color('#3d3832') },
      },
      vertexShader: `
        varying vec3 vPos;
        void main() {
          vPos = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 uTop;
        uniform vec3 uHorizon;
        uniform vec3 uGround;
        varying vec3 vPos;
        void main() {
          float y = vPos.y;
          vec3 col = y >= 0.0
            ? mix(uHorizon, uTop, pow(y, 0.55))
            : mix(uHorizon * 0.7, uGround, pow(-y, 0.5));
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    envScene.add(new THREE.Mesh(skyGeo, skyMat));
    const rt = pmrem.fromScene(envScene, 0.04);
    this.envMap = rt.texture;
    this.scene.environment = this.envMap;
    this.scene.environmentIntensity = this.params.hdriIntensity;
    skyGeo.dispose();
    skyMat.dispose();
  }

  applyPreset(presetName) {
    const p = this.env.applyLightingPreset(presetName, this.getWaterMaterial());
    if (!p) return;

    this.params.preset = p.name;
    this.params.exposure = p.exposure;
    this.params.sunAzimuth = p.sunAzimuth;
    this.params.sunElevation = p.sunElevation;
    this.params.hdriIntensity = p.hdriIntensity;
    this.params.fogDensity = p.fogDensity;
    // Equilibrado uses direct hardware MSAA during daytime (zero EffectComposer/Bloom overhead),
    // enabling selective Bloom only at night (streetlamps & lit windows) or in Ultra mode.
    const allowBloom =
      this.params.quality === 'Ultra' ||
      (this.params.quality === 'Equilibrado' && p.isNight);
    this.params.bloomStrength = allowBloom ? p.bloomStrength : 0.0;

    this.renderer.toneMappingExposure = p.exposure;
    this.scene.environmentIntensity = p.hdriIntensity;
    this.bloomPass.strength = this.params.bloomStrength;
    this.bloomPass.enabled = allowBloom && this.params.bloomStrength > 0.001;
    this.renderer.shadowMap.needsUpdate = true;

    if (this.gui) {
      this.gui.controllersRecursive().forEach((c) => c.updateDisplay());
    }
  }

  _initGUI() {
    this.gui = new GUI({ title: 'PBR & Atmósfera', width: 248 });
    this.gui.domElement.style.top = '18px';
    this.gui.domElement.style.bottom = 'auto';
    this.gui.domElement.style.left = '18px';
    this.gui.domElement.style.right = 'auto';
    this.gui.domElement.style.zIndex = '45';
    this.gui.close();
    this.gui.hide();

    const presetNames = this.env.getPresetNames();
    this.gui
      .add(this.params, 'preset', presetNames)
      .name('Preset')
      .onChange((name) => this.applyPreset(name));

    this.gui
      .add(this.params, 'quality', ['Rendimiento', 'Equilibrado', 'Ultra'])
      .name('Calidad')
      .onChange((mode) => this.applyQualityPreset(mode));

    this.gui
      .add(this.params, 'exposure', 0.4, 2.0, 0.02)
      .name('Exposición')
      .onChange((v) => {
        this.renderer.toneMappingExposure = v;
      });

    this.gui
      .add(this.params, 'sunAzimuth', 0, 360, 1)
      .name('Sol Azimut (°)')
      .onChange(() => {
        this.env.setSunAngles(this.params.sunAzimuth, this.params.sunElevation);
        this.renderer.shadowMap.needsUpdate = true;
      });

    this.gui
      .add(this.params, 'sunElevation', 3, 85, 0.5)
      .name('Sol Elevación (°)')
      .onChange(() => {
        this.env.setSunAngles(this.params.sunAzimuth, this.params.sunElevation);
        this.renderer.shadowMap.needsUpdate = true;
      });

    this.gui
      .add(this.params, 'hdriIntensity', 0.0, 2.0, 0.05)
      .name('Intensidad HDRI')
      .onChange((v) => {
        this.scene.environmentIntensity = v;
      });

    this.gui
      .add(this.params, 'fogDensity', 0.0, 0.0022, 0.00004)
      .name('Densidad Niebla')
      .onChange((v) => {
        this.env.setFogDensity(v, this.getWaterMaterial());
      });

    this.gui
      .add(this.params, 'bloomStrength', 0.0, 0.65, 0.01)
      .name('Fuerza Bloom')
      .onChange((v) => {
        this.bloomPass.strength = v;
        this.bloomPass.enabled = v > 0.001;
      });

    // Apply initial preset ("Hora dorada") cleanly
    this.applyPreset('Hora dorada');
  }

  resize(width, height) {
    const pr = Math.min(window.devicePixelRatio, this.maxPixelRatio);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(width, height);
    this.composer.setPixelRatio(pr);
    this.composer.setSize(width, height);
    this.bloomPass.resolution.set(
      Math.max(1, Math.floor(width * 0.5)),
      Math.max(1, Math.floor(height * 0.5))
    );
  }

  render() {
    if (!this.bloomPass.enabled || this.params.bloomStrength <= 0.001) {
      this.renderer.render(this.scene, this.camera);
    } else {
      this.composer.render();
    }
  }
}
