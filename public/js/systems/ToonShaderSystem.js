import * as THREE from 'three';
import { auditSceneMaterials } from './PBRRenderPipeline.js';

/**
 * Compatibility adapter replacing legacy cel-shading with WebGL2 PBR materials
 * so world.js, entities.js, NPCSystem.js, and ExplorationSystem.js require zero
 * game-logic modifications while rendering with physically-based shading.
 */

export function makeToonMaterial(options = {}) {
  const {
    color = 0xffffff,
    map = null,
    emissive = 0x000000,
    emissiveIntensity = 1.0,
    transparent = false,
    opacity = 1.0,
    vertexColors = false,
    side = THREE.FrontSide,
    depthWrite = true,
    polygonOffset = false,
    polygonOffsetFactor = 0,
    roughness = 0.85,
    metalness = 0.0,
  } = options;

  if (map && map.isTexture) {
    map.colorSpace = THREE.SRGBColorSpace;
  }

  return new THREE.MeshStandardMaterial({
    color,
    map,
    emissive,
    emissiveIntensity,
    transparent,
    opacity,
    vertexColors,
    side,
    depthWrite,
    polygonOffset,
    polygonOffsetFactor,
    roughness,
    metalness,
  });
}

/**
 * Runs the PBR material, colorSpace, roughness, and shadow audit on loaded GLB models.
 */
export function stylizeGLBMaterials(root) {
  auditSceneMaterials(root);
}

/**
 * Disabled cartoon inverted-hull outline for realistic PBR rendering.
 */
export function addToonOutline() {
  return null;
}

/**
 * Realistic Atmospheric River Water Shader (Río Bureo, Río Mulchén, Plaza fountain)
 * Harmonized with ACESFilmicToneMapping and exponential atmospheric fog.
 */
export function createStylizedWaterMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uDeepColor: { value: new THREE.Color('#1c3c4a') },
      uShallowColor: { value: new THREE.Color('#2f5d6b') },
      uFoamColor: { value: new THREE.Color('#d9d6cf') },
      uHighlightColor: { value: new THREE.Color('#ffe4c4') },
      uFogColor: { value: new THREE.Color('#dfbfa0') },
      uFogDensity: { value: 0.00048 },
    },
    vertexShader: `
      uniform float uTime;
      varying vec3 vWorldPos;
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        wp.y += sin(wp.x * 0.18 + uTime * 1.8) * 0.035 + cos(wp.z * 0.14 + uTime * 1.4) * 0.03;
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uDeepColor;
      uniform vec3 uShallowColor;
      uniform vec3 uFoamColor;
      uniform vec3 uHighlightColor;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      varying vec3 vWorldPos;
      varying vec2 vUv;

      float wavePattern(vec2 p, float t) {
        float w1 = sin(p.x * 0.35 + t * 1.1 + sin(p.y * 0.28 + t * 0.9));
        float w2 = cos(p.y * 0.42 - t * 0.95 + cos(p.x * 0.31 - t * 0.7));
        return (w1 + w2) * 0.5;
      }

      void main() {
        vec2 p = vWorldPos.xz;
        float w = wavePattern(p, uTime);
        float wFine = wavePattern(p * 2.2 + vec2(3.7, -2.1), uTime * 1.2);

        vec3 viewDir = normalize(cameraPosition - vWorldPos);
        float fresnel = pow(1.0 - max(dot(viewDir, vec3(0.0, 1.0, 0.0)), 0.0), 3.0);

        vec3 col = mix(uDeepColor, uShallowColor, smoothstep(-0.3, 0.45, w));
        col = mix(col, uFogColor * 0.95, fresnel * 0.55);

        float glint = smoothstep(0.76, 0.95, w * 0.6 + wFine * 0.4) * fresnel;
        col += uHighlightColor * glint * 0.35;

        float bankFoam = smoothstep(0.46, 0.496, abs(vUv.x - 0.5)) * 0.35;
        col = mix(col, uFoamColor, clamp(bankFoam, 0.0, 1.0));

        float dist = length(cameraPosition - vWorldPos);
        float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
        col = mix(col, uFogColor, clamp(fogFactor, 0.0, 1.0));

        gl_FragColor = vec4(col, 0.94);
      }
    `,
    transparent: true,
  });
}

/**
 * Physically-inspired Atmospheric Sky Dome with Rayleigh/Mie scattering,
 * solar disc, and animated multi-octave FBM volumetric-style cloud layers
 * synchronized with FogExp2 horizon, lighting preset, and weather.
 */
export function createStylizedSkyDome() {
  const geo = new THREE.SphereGeometry(3900, 48, 28);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uTime: { value: 0 },
      uTopColor: { value: new THREE.Color('#32527b') },
      uMidColor: { value: new THREE.Color('#8ea8c3') },
      uHorizonColor: { value: new THREE.Color('#e6c5a3') },
      uSunDir: { value: new THREE.Vector3(0.5, 0.25, 0.35).normalize() },
      uSunColor: { value: new THREE.Color('#ffe4c4') },
      uCloudCoverage: { value: 0.48 },
      uCloudBrightness: { value: 1.0 },
      uNightFactor: { value: 0.0 },
    },
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uTopColor;
      uniform vec3 uMidColor;
      uniform vec3 uHorizonColor;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform float uCloudCoverage;
      uniform float uCloudBrightness;
      uniform float uNightFactor;
      varying vec3 vDir;

      float hash(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
          mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
          u.y
        );
      }

      float fbm(vec2 p) {
        float v = 0.0;
        float a = 0.54;
        mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
        for (int i = 0; i < 3; i++) {
          v += a * noise(p);
          p = rot * p * 2.05 + vec2(17.1, 31.7);
          a *= 0.48;
        }
        return v;
      }

      void main() {
        vec3 d = normalize(vDir);
        vec3 sunDir = normalize(uSunDir);
        float h = clamp(d.y, 0.0, 1.0);

        // 1. Atmospheric Rayleigh gradient + warm horizon belt
        vec3 col = mix(uHorizonColor, uMidColor, smoothstep(0.0, 0.24, h));
        col = mix(col, uTopColor, smoothstep(0.18, 0.78, h));

        // 2. Solar Mie scattering glow + crisp solar disc (faded out at night)
        float dayWeight = 1.0 - clamp(uNightFactor, 0.0, 1.0);
        float sunDot = max(dot(d, sunDir), 0.0);
        float horizonGlow = pow(1.0 - h, 4.0) * (0.28 + 0.45 * pow(sunDot, 3.0)) * dayWeight;
        float mie = (pow(sunDot, 8.0) * 0.26 + pow(sunDot, 72.0) * 0.48) * dayWeight;
        float disc = smoothstep(0.9986, 0.99945, sunDot) * 1.35 * dayWeight;
        col += uSunColor * (mie + disc + horizonGlow * 0.35);

        // 2b. Crisp starry night sky + subtle moonlight glow (Spawn earth-modded night look)
        if (uNightFactor > 0.02 && d.y > 0.04) {
          vec2 starGrid = floor((d.xz / (d.y + 0.35)) * 180.0);
          float starRand = hash(starGrid);
          float twinkle = 0.72 + 0.28 * sin(uTime * 2.2 + starRand * 62.8);
          float star = smoothstep(0.9945, 0.9995, starRand) * twinkle;
          float starFade = smoothstep(0.04, 0.28, d.y);
          vec3 starCol = mix(vec3(0.82, 0.90, 1.0), vec3(1.0, 0.94, 0.84), fract(starRand * 37.0));
          col += starCol * star * starFade * uNightFactor * 1.35;

          // Subtle moon halo
          float moonDot = max(dot(d, normalize(vec3(-0.35, 0.48, -0.78))), 0.0);
          col += vec3(0.55, 0.68, 0.92) * (pow(moonDot, 16.0) * 0.14 + smoothstep(0.9991, 0.9996, moonDot) * 0.9) * uNightFactor;
        }

        // 3. Procedural multi-layer clouds (optimized 7 noise taps instead of 20)
        if (d.y > 0.012) {
          vec2 wind = vec2(uTime * 0.0085, uTime * 0.0032);
          vec2 uv = d.xz / (d.y + 0.16);

          float baseNoise = fbm(uv * 1.15 + wind);
          float detailNoise = noise(uv * 3.1 - wind * 1.4);
          float cloudField = baseNoise * 0.78 + detailNoise * 0.22;

          float thresh = 1.0 - clamp(uCloudCoverage, 0.15, 0.92);
          float density = smoothstep(thresh, thresh + 0.32, cloudField);

          // High wispy cirrus layer (single cheap noise tap)
          float cirrus = noise(uv * 2.6 + vec2(4.2, -1.7) + wind * 0.55) * 0.65 + detailNoise * 0.35;
          float cirrusMask = smoothstep(0.58, 0.85, cirrus) * 0.26;

          // Directional sun-lit shading & silver lining (single offset noise tap)
          vec2 sunStep = sunDir.xz * 0.09;
          float litSample = noise((uv + sunStep) * 1.15 + wind);
          float selfShadow = clamp((baseNoise - litSample) * 1.9 + 0.58, 0.0, 1.0);
          float silverLining = pow(sunDot, 6.0) * (1.0 - density * 0.55) * 0.65;

          vec3 cloudShadowCol = mix(uMidColor * 0.62, uHorizonColor * 0.72, 0.45);
          vec3 cloudLitCol = mix(vec3(0.96, 0.97, 0.99), uSunColor * 1.08, 0.52) * uCloudBrightness;
          vec3 cloudCol = mix(cloudShadowCol, cloudLitCol, selfShadow);
          cloudCol += uSunColor * silverLining;

          float horizonFade = smoothstep(0.012, 0.20, d.y);
          float totalAlpha = clamp(density * 0.86 + cirrusMask, 0.0, 0.92) * horizonFade;

          col = mix(col, cloudCol, totalAlpha);
        }

        // Smooth ground hemisphere fill below horizon
        if (d.y < 0.0) {
          col = mix(uHorizonColor, uHorizonColor * 0.72, clamp(-d.y * 3.0, 0.0, 1.0));
        }

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.userData.noShadow = true;
  return { mesh, material: mat };
}
