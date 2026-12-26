import * as THREE from 'three';

/**
 * ConventoMaterials — restores realistic PBR albedo + bump textures for the
 * Blender procedural materials in convento_mulchen.glb (which export as plain
 * white when using Blender shader nodes). Tuned to match the real Convento San
 * Francisco de Mulchén (Cerro Convento): warm cream stucco, terracotta portico
 * roof, corrugated zinc nave roof, burgundy fascia, weathered concrete & dark
 * stone escalinatas, cast-iron cannons, aged bronze statue, and lush ivy/grass.
 */

const _texCache = new Map();

function makeCanvasTex(key, size, draw, repeat = 4, isColor = true) {
  const fullKey = `${key}:${repeat}:${isColor}`;
  if (_texCache.has(fullKey)) return _texCache.get(fullKey);
  const c = document.createElement('canvas');
  c.width = c.height = size;
  draw(c.getContext('2d'), size);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeat, repeat);
  t.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = 4;
  _texCache.set(fullKey, t);
  return t;
}

function drawNoise(ctx, s, base, variance, grain = 2) {
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, s, s);
  let seed = 1337;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5;
  for (let y = 0; y < s; y += grain) {
    for (let x = 0; x < s; x += grain) {
      const v = Math.round(rnd() * variance);
      ctx.fillStyle = v > 0 ? `rgba(255,255,255,${v / 255})` : `rgba(0,0,0,${-v / 255})`;
      ctx.fillRect(x, y, grain, grain);
    }
  }
}

function getStoneTex(base, mortar, rows = 8, cols = 4) {
  return makeCanvasTex(`stone_${base}_${rows}_${cols}`, 256, (ctx, s) => {
    drawNoise(ctx, s, base, 24, 4);
    ctx.strokeStyle = mortar;
    ctx.lineWidth = 2;
    const rh = s / rows;
    const cw = s / cols;
    for (let r = 0; r < rows; r++) {
      const y = r * rh;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(s, y);
      ctx.stroke();
      const off = (r % 2) * (cw * 0.5);
      for (let c = 0; c <= cols; c++) {
        const x = (c * cw + off) % s;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x, y + rh);
        ctx.stroke();
      }
    }
  }, 3, true);
}

function getTerracottaTex() {
  return makeCanvasTex('terracotta', 256, (ctx, s) => {
    drawNoise(ctx, s, '#b85c42', 26, 4);
    const cols = 12;
    const cw = s / cols;
    for (let i = 0; i < cols; i++) {
      const x = i * cw;
      const g = ctx.createLinearGradient(x, 0, x + cw, 0);
      g.addColorStop(0, 'rgba(0,0,0,0.28)');
      g.addColorStop(0.4, 'rgba(255,210,180,0.14)');
      g.addColorStop(1, 'rgba(0,0,0,0.28)');
      ctx.fillStyle = g;
      ctx.fillRect(x, 0, cw, s);
    }
    ctx.strokeStyle = 'rgba(50,20,10,0.32)';
    ctx.lineWidth = 2;
    for (let y = 0; y < s; y += 32) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(s, y);
      ctx.stroke();
    }
  }, 4, true);
}

function getWoodTex(base = '#7a4b2a') {
  return makeCanvasTex(`wood_${base}`, 256, (ctx, s) => {
    drawNoise(ctx, s, base, 18, 4);
    ctx.strokeStyle = 'rgba(35,16,5,0.22)';
    ctx.lineWidth = 2;
    for (let i = 0; i < 42; i++) {
      const y = (i / 42) * s;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.bezierCurveTo(s * 0.33, y + Math.sin(i) * 4, s * 0.66, y - Math.sin(i) * 4, s, y);
      ctx.stroke();
    }
  }, 2, true);
}

function getCorrugatedMetalTex() {
  return makeCanvasTex('metal_roof', 256, (ctx, s) => {
    drawNoise(ctx, s, '#adb3b8', 16, 4);
    const ribs = 24;
    const rw = s / ribs;
    for (let i = 0; i < ribs; i++) {
      const x = i * rw;
      const g = ctx.createLinearGradient(x, 0, x + rw, 0);
      g.addColorStop(0, 'rgba(0,0,0,0.18)');
      g.addColorStop(0.5, 'rgba(255,255,255,0.16)');
      g.addColorStop(1, 'rgba(0,0,0,0.18)');
      ctx.fillStyle = g;
      ctx.fillRect(x, 0, rw, s);
    }
  }, 6, true);
}

function getConcreteTex(base = '#cbc4b8') {
  return makeCanvasTex(`concrete_${base}`, 256, (ctx, s) => {
    drawNoise(ctx, s, base, 28, 3);
    ctx.strokeStyle = 'rgba(60,55,48,0.16)';
    ctx.lineWidth = 2;
    for (let i = 0; i < s; i += 64) {
      ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(s, i); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, s); ctx.stroke();
    }
  }, 4, true);
}

function getStuccoTex(base = '#ebe1cf') {
  return makeCanvasTex(`stucco_${base}`, 256, (ctx, s) => {
    drawNoise(ctx, s, base, 18, 2);
  }, 3, true);
}

function getFountainTileTex() {
  return makeCanvasTex('fountain_tile', 256, (ctx, s) => {
    drawNoise(ctx, s, '#3b8299', 22, 4);
    ctx.strokeStyle = 'rgba(215,235,245,0.45)';
    ctx.lineWidth = 2;
    for (let i = 0; i < s; i += 32) {
      ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(s, i); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, s); ctx.stroke();
    }
  }, 3, true);
}

const MATERIAL_SPECS = {
  Mat_Stucco_White:       { color: 0xf2ece0, roughness: 0.88, metalness: 0.0, tex: () => getStuccoTex('#f2ece0') },
  Mat_Stucco_Cream:       { color: 0xe6d6bc, roughness: 0.88, metalness: 0.0, tex: () => getStuccoTex('#e6d6bc') },
  Mat_PebbleDash:         { color: 0xd8cdb8, roughness: 0.94, metalness: 0.0, tex: () => getConcreteTex('#d8cdb8') },
  Mat_Concrete_Steps:     { color: 0xc2b9aa, roughness: 0.90, metalness: 0.0, tex: () => getConcreteTex('#c2b9aa') },
  Mat_Concrete_Light:     { color: 0xd6cfc2, roughness: 0.88, metalness: 0.0, tex: () => getConcreteTex('#d6cfc2') },
  Mat_Stone_Steps_Dark:   { color: 0x8f887d, roughness: 0.92, metalness: 0.0, tex: () => getStoneTex('#8f887d', 'rgba(40,36,32,0.45)', 10, 4) },
  Mat_Stone_Retaining:    { color: 0x8a8275, roughness: 0.93, metalness: 0.0, tex: () => getStoneTex('#8a8275', 'rgba(38,34,28,0.52)', 8, 5) },
  Mat_Stone_Ashlar_Light: { color: 0xc8beac, roughness: 0.88, metalness: 0.0, tex: () => getStoneTex('#c8beac', 'rgba(70,62,52,0.35)', 8, 4) },
  Convento_Terrace_Plinth:{ color: 0x8c8478, roughness: 0.92, metalness: 0.0, tex: () => getStoneTex('#8c8478', 'rgba(45,40,35,0.4)', 8, 4) },
  Mat_Pedestal_Ochre:     { color: 0xd8c39e, roughness: 0.86, metalness: 0.0, tex: () => getStuccoTex('#d8c39e') },
  Mat_Terracotta_Tile:    { color: 0xc46347, roughness: 0.82, metalness: 0.0, tex: getTerracottaTex },
  Mat_Fascia_Burgundy:    { color: 0xd17e6b, roughness: 0.80, metalness: 0.0 },
  Mat_Nave_MetalRoof:     { color: 0xb4bac0, roughness: 0.52, metalness: 0.35, tex: getCorrugatedMetalTex },
  Mat_Wood_Varnished:     { color: 0x8a5430, roughness: 0.58, metalness: 0.0, tex: () => getWoodTex('#8a5430') },
  Mat_Wood_Soffit:        { color: 0x9c673d, roughness: 0.72, metalness: 0.0, tex: () => getWoodTex('#9c673d') },
  Mat_Wood_Bench:         { color: 0x7c4c28, roughness: 0.76, metalness: 0.0, tex: () => getWoodTex('#7c4c28') },
  Mat_Cannon_Iron:        { color: 0x26292d, roughness: 0.44, metalness: 0.85 },
  Mat_Iron_Black:         { color: 0x22252a, roughness: 0.48, metalness: 0.78 },
  Mat_Steel_Galv:         { color: 0xbcc2c8, roughness: 0.42, metalness: 0.72 },
  Mat_Bronze_Statue:      { color: 0x4b5848, roughness: 0.42, metalness: 0.78 }, // weathered patinated bronze
  Mat_Bronze_Plaque:      { color: 0x7a5c32, roughness: 0.40, metalness: 0.82 },
  Mat_Bell_Bronze:        { color: 0x8f6b32, roughness: 0.36, metalness: 0.86 },
  Mat_White_Cross:        { color: 0xf5f3ee, roughness: 0.65, metalness: 0.05 },
  Mat_Fountain_Tile:      { color: 0x3b8299, roughness: 0.38, metalness: 0.05, tex: getFountainTileTex },
  Mat_Water_Real:         { color: 0x2a7b96, roughness: 0.10, metalness: 0.05, transparent: true, opacity: 0.82 },
  Mat_Soil_Mulch:         { color: 0x4d3a28, roughness: 0.96, metalness: 0.0 },
  Mat_Grass_Real:         { color: 0x52823c, roughness: 0.94, metalness: 0.0 },
  Mat_Leaves_Mid:         { color: 0x457336, roughness: 0.88, metalness: 0.0 },
  Mat_Leaves_Dark:        { color: 0x33592a, roughness: 0.90, metalness: 0.0 },
  Mat_Ivy_Wall:           { color: 0x3b6930, roughness: 0.88, metalness: 0.0 },
  Mat_Bark_Real:          { color: 0x5c4632, roughness: 0.94, metalness: 0.0 },
  Mat_Glass_Arch:         { color: 0x253842, roughness: 0.12, metalness: 0.15, transparent: true, opacity: 0.55 },
  Mat_Lamp_Glass:         { color: 0xf2ebd8, roughness: 0.25, metalness: 0.0 },
  Mat_Step_Light:         { color: 0xf4e8c8, roughness: 0.45, metalness: 0.0 },
};

/**
 * Generates clean box-projected UVs in real-world metres (1 UV unit = tileSize m)
 * for GLB meshes that were exported without TEXCOORD_0.
 */
function ensureBoxUVs(mesh, tileSize = 3.0) {
  const geo = mesh.geometry;
  if (!geo || geo.attributes.uv || !geo.attributes.position) return;
  if (!geo.attributes.normal) geo.computeVertexNormals();
  const pos = geo.attributes.position;
  const nrm = geo.attributes.normal;
  const uvs = new Float32Array(pos.count * 2);
  const inv = 1 / tileSize;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const ax = Math.abs(nrm.getX(i)), ay = Math.abs(nrm.getY(i)), az = Math.abs(nrm.getZ(i));
    if (ay >= ax && ay >= az) {
      uvs[i * 2] = x * inv;
      uvs[i * 2 + 1] = z * inv;
    } else if (ax >= az) {
      uvs[i * 2] = z * inv;
      uvs[i * 2 + 1] = y * inv;
    } else {
      uvs[i * 2] = x * inv;
      uvs[i * 2 + 1] = y * inv;
    }
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
}

/**
 * Applies realistic PBR color, roughness, metalness, and procedural textures to
 * every material inside the convento GLB before static mesh merging.
 */
export function applyConventoMaterials(root) {
  const seen = new Set();
  root.traverse((child) => {
    if (!child.isMesh || !child.material) return;
    ensureBoxUVs(child, 3.0);
    const mats = Array.isArray(child.material) ? child.material : [child.material];
    for (const mat of mats) {
      if (!mat || seen.has(mat)) continue;
      seen.add(mat);
      const spec = MATERIAL_SPECS[mat.name];
      if (!spec) continue;
      if (mat.color) mat.color.setHex(spec.color);
      if (spec.roughness !== undefined) mat.roughness = spec.roughness;
      if (spec.metalness !== undefined) mat.metalness = spec.metalness;
      if (spec.transparent !== undefined) mat.transparent = spec.transparent;
      if (spec.opacity !== undefined) mat.opacity = spec.opacity;
      if (spec.tex && !mat.map) {
        // When using an albedo texture, keep base color near white so it doesn't double-darken
        mat.map = spec.tex();
        mat.color.setHex(0xffffff);
      }
      mat.envMapIntensity = mat.metalness > 0.5 ? 0.95 : 0.48;
      mat.userData = { ...mat.userData, pbrAudited: true };
      mat.needsUpdate = true;
    }
  });
}
