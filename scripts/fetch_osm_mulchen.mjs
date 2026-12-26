/**
 * Fetches real OpenStreetMap data for Mulchén, Biobío, Chile via Overpass API
 * and projects all geometries into Mulchén 3D's exact UTM 18S local coordinates
 * (origin: Plaza de Armas -37.720033, -72.244289, 1 unit = 1 meter).
 *
 * Output: public/data/osm_city.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.resolve(__dirname, '../public/data/osm_city.json');

// Exact WGS84 -> UTM Zone 18S matching GeographicCoordinateSystem.js
const WGS84_A = 6378137.0;
const WGS84_F = 1.0 / 298.257223563;
const WGS84_E2 = WGS84_F * (2.0 - WGS84_F);
const WGS84_EP2 = WGS84_E2 / (1.0 - WGS84_E2);
const UTM_K0 = 0.9996;
const LON0_RAD = (-75.0 * Math.PI) / 180.0;

function wgs84ToUTM18S(latDeg, lonDeg) {
  const lat = (latDeg * Math.PI) / 180.0;
  const lon = (lonDeg * Math.PI) / 180.0;
  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);
  const tanLat = Math.tan(lat);

  const N = WGS84_A / Math.sqrt(1.0 - WGS84_E2 * sinLat * sinLat);
  const T = tanLat * tanLat;
  const C = WGS84_EP2 * cosLat * cosLat;
  const A = cosLat * (lon - LON0_RAD);

  const e2 = WGS84_E2;
  const e4 = e2 * e2;
  const e6 = e4 * e2;
  const M =
    WGS84_A *
    ((1.0 - e2 / 4.0 - (3.0 * e4) / 64.0 - (5.0 * e6) / 256.0) * lat -
      ((3.0 * e2) / 8.0 + (3.0 * e4) / 32.0 + (45.0 * e6) / 1024.0) * Math.sin(2.0 * lat) +
      ((15.0 * e4) / 256.0 + (45.0 * e6) / 1024.0) * Math.sin(4.0 * lat) -
      ((35.0 * e6) / 3072.0) * Math.sin(6.0 * lat));

  const easting =
    500000.0 +
    UTM_K0 *
      N *
      (A +
        ((1.0 - T + C) * A ** 3) / 6.0 +
        ((5.0 - 18.0 * T + T * T + 72.0 * C - 58.0 * WGS84_EP2) * A ** 5) / 120.0);

  const northing =
    10000000.0 +
    UTM_K0 *
      (M +
        N *
          tanLat *
          ((A * A) / 2.0 +
            ((5.0 - T + 9.0 * C + 4.0 * C * C) * A ** 4) / 24.0 +
            ((61.0 - 58.0 * T + T * T + 600.0 * C - 330.0 * WGS84_EP2) * A ** 6) / 720.0));

  return { easting, northing };
}

const ORIGIN_LAT = -37.720033;
const ORIGIN_LON = -72.244289;
const originUTM = wgs84ToUTM18S(ORIGIN_LAT, ORIGIN_LON);

function gpsToXZ(lat, lon) {
  const { easting, northing } = wgs84ToUTM18S(lat, lon);
  return [
    Math.round((easting - originUTM.easting) * 100) / 100,
    Math.round(-(northing - originUTM.northing) * 100) / 100,
  ];
}

// Bounding box covering urban Mulchén (~3.2 km x 3.2 km around Plaza de Armas)
const S = -37.7365;
const W = -72.2660;
const N = -37.7045;
const E = -72.2220;

const OVERPASS_QUERY = `
[out:json][timeout:60];
(
  way["building"](${S},${W},${N},${E});
  node["natural"="tree"](${S},${W},${N},${E});
  way["landuse"~"forest|meadow|grass|recreation_ground|orchard|cemetery"](${S},${W},${N},${E});
  way["natural"~"wood|scrub|heath"](${S},${W},${N},${E});
  way["amenity"="parking"](${S},${W},${N},${E});
);
out body;
>;
out skel qt;
`;

const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://lz4.overpass-api.de/api/interpreter',
];

async function fetchOverpass() {
  for (const url of ENDPOINTS) {
    console.log(`Querying Overpass: ${url} ...`);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': 'Mulchen3D-OpenWorld/1.0',
        },
        body: `data=${encodeURIComponent(OVERPASS_QUERY)}`,
      });
      if (!res.ok) {
        console.warn(`HTTP ${res.status} from ${url}`);
        continue;
      }
      const json = await res.json();
      if (json?.elements?.length) {
        console.log(`Received ${json.elements.length} OSM elements from ${url}`);
        return json;
      }
    } catch (err) {
      console.warn(`Failed ${url}:`, err.message);
    }
  }
  throw new Error('All Overpass API endpoints failed');
}

function polygonArea(pts) {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, z1] = pts[i];
    const [x2, z2] = pts[(i + 1) % pts.length];
    area += x1 * z2 - x2 * z1;
  }
  return Math.abs(area) * 0.5;
}

function classifyBuilding(tags, area) {
  const b = (tags.building || 'yes').toLowerCase();
  if (['commercial', 'retail', 'supermarket', 'shop', 'office', 'bank', 'hotel'].includes(b) || tags.shop) {
    return 'commercial';
  }
  if (['industrial', 'warehouse', 'hangar', 'manufacture', 'farm_auxiliary', 'barn', 'shed'].includes(b)) {
    return 'industrial';
  }
  if (['school', 'hospital', 'church', 'cathedral', 'civic', 'public', 'government', 'university', 'kindergarten'].includes(b) || tags.amenity) {
    return 'public';
  }
  if (['apartments', 'dormitory'].includes(b)) {
    return 'apartments';
  }
  if (area > 420) return 'commercial';
  return 'residential';
}

function estimateLevels(tags, kind, area) {
  const rawLevels = parseFloat(tags['building:levels']);
  if (Number.isFinite(rawLevels) && rawLevels > 0 && rawLevels <= 12) {
    return rawLevels;
  }
  const rawHeight = parseFloat(tags.height);
  if (Number.isFinite(rawHeight) && rawHeight > 2 && rawHeight <= 40) {
    return Math.max(1, Math.round((rawHeight / 3.1) * 10) / 10);
  }
  if (kind === 'apartments') return 3;
  if (kind === 'public') return 2;
  if (kind === 'industrial') return 1.8;
  if (kind === 'commercial') return area > 260 ? 2 : 1.3;
  return area > 135 ? 2 : 1;
}

async function main() {
  const data = await fetchOverpass();
  const nodes = new Map();
  for (const el of data.elements) {
    if (el.type === 'node') {
      nodes.set(el.id, [el.lat, el.lon, el.tags || null]);
    }
  }

  const buildings = [];
  const greenAreas = [];
  const parkingLots = [];
  const trees = [];

  for (const el of data.elements) {
    if (el.type === 'node' && el.tags?.natural === 'tree') {
      const [x, z] = gpsToXZ(el.lat, el.lon);
      if (Math.abs(x) <= 1850 && Math.abs(z) <= 1850) {
        trees.push([x, z]);
      }
      continue;
    }

    if (el.type !== 'way' || !el.nodes || el.nodes.length < 3 || !el.tags) continue;

    const pts = [];
    for (const nid of el.nodes) {
      const n = nodes.get(nid);
      if (!n) continue;
      pts.push(gpsToXZ(n[0], n[1]));
    }
    if (pts.length < 3) continue;

    // Remove closing duplicate vertex for compact polygon storage
    const last = pts[pts.length - 1];
    if (Math.hypot(last[0] - pts[0][0], last[1] - pts[0][1]) < 0.05) {
      pts.pop();
    }
    if (pts.length < 3) continue;

    // Compute centroid
    let cx = 0, cz = 0;
    for (const [x, z] of pts) {
      cx += x;
      cz += z;
    }
    cx /= pts.length;
    cz /= pts.length;
    if (Math.abs(cx) > 1800 || Math.abs(cz) > 1800) continue;

    const area = polygonArea(pts);

    if (el.tags.building) {
      if (area < 9 || area > 25000) continue; // skip tiny artifacts / huge errors
      const kind = classifyBuilding(el.tags, area);
      const levels = estimateLevels(el.tags, kind, area);
      const bObj = {
        id: el.id,
        k: kind[0], // r=residential, c=commercial, i=industrial, p=public, a=apartments
        l: levels,
        cx: Math.round(cx * 10) / 10,
        cz: Math.round(cz * 10) / 10,
        pts,
      };
      if (el.tags.name) bObj.n = el.tags.name;
      buildings.push(bObj);
    } else if (el.tags.amenity === 'parking') {
      if (area >= 40 && area <= 40000) {
        parkingLots.push({ pts });
      }
    } else if (el.tags.landuse || el.tags.natural) {
      if (area >= 120 && area <= 900000) {
        const tag = el.tags.natural || el.tags.landuse;
        greenAreas.push({ t: tag, pts });
      }
    }
  }

  const out = {
    source: 'OpenStreetMap (Overpass API)',
    fetchedAt: new Date().toISOString(),
    origin: { lat: ORIGIN_LAT, lon: ORIGIN_LON },
    counts: {
      buildings: buildings.length,
      trees: trees.length,
      greenAreas: greenAreas.length,
      parkingLots: parkingLots.length,
    },
    buildings,
    trees,
    greenAreas,
    parkingLots,
  };

  fs.writeFileSync(OUT_PATH, JSON.stringify(out));
  const sizeKB = (fs.statSync(OUT_PATH).size / 1024).toFixed(1);
  console.log(`Saved ${OUT_PATH} (${sizeKB} KB):`, out.counts);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
