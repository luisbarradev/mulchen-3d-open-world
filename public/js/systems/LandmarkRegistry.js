/**
 * LandmarkRegistry — Centralized source of truth for all Mulchén 3D models.
 * Supports progressive addition of new Blender GLB models without changing game architecture.
 */

export const GITHITS_PALETTE = {
  primary: ['#ffb8de', '#ff95ce', '#ff72be', '#ff4fae', '#cc3f8b', '#992f68', '#651f45'],
  secondary: ['#fde3d0', '#fcc8a1', '#faac72', '#ff872f', '#ba6c33', '#7c4822', '#3e2411'],
  neutral: ['#ffffff', '#d5d9df', '#abb2bf', '#72767f', '#4a4e56', '#21262d', '#13161a'],
};

export const CATEGORY_COLORS = {
  publico: '#ff872f',      // GitHits Secondary bright amber
  patrimonio: '#ff4fae',   // GitHits Primary vivid magenta
  supermercado: '#faac72', // GitHits Secondary warm peach
  colegio: '#ffb8de',      // GitHits Primary soft rose
  parque: '#46c46a',       // Lush Biobío emerald green for parks & plazas
};

export class LandmarkRegistry {
  constructor(geoSystem) {
    this.geo = geoSystem;
    this.entries = [];
    this.byId = new Map();
  }

  async load(url = '/data/landmarks.json') {
    const res = await fetch(url);
    const json = await res.json();
    this.entries = json.landmarks.map((lm) => {
      // Preserve calibrated world-space (x, z) from landmarks.json when present;
      // fall back to projecting (lat, lon) only if x/z are omitted.
      const hasWorldXZ = typeof lm.x === 'number' && typeof lm.z === 'number';
      const utm = hasWorldXZ
        ? this.geo.worldXZToUTM(lm.x, lm.z)
        : this.geo.gpsToWorldXZ(lm.lat, lm.lon);
      const x = hasWorldXZ ? lm.x : utm.x;
      const z = hasWorldXZ ? lm.z : utm.z;
      const gps = hasWorldXZ ? this.geo.worldXZToGPS(x, z) : { lat: lm.lat, lon: lm.lon };
      return {
        ...lm,
        x,
        z,
        lat: gps.lat,
        lon: gps.lon,
        utmEasting: utm.easting,
        utmNorthing: utm.northing,
        discovered: false,
        loaded: false,
        meshRoot: null,
      };
    });
    this.byId.clear();
    for (const e of this.entries) this.byId.set(e.id, e);

    const report = this.geo.validateLandmarks(this.entries);
    console.info(`[LandmarkRegistry] Validated ${report.count} landmarks (max UTM drift: ${report.maxDriftMeters}m)`);
    return this.entries;
  }

  getAll() {
    return this.entries;
  }

  getById(id) {
    return this.byId.get(id);
  }

  getNearest(x, z) {
    let best = null;
    let bestDist = Infinity;
    for (const lm of this.entries) {
      const d = Math.hypot(x - lm.x, z - lm.z);
      if (d < bestDist) {
        bestDist = d;
        best = lm;
      }
    }
    return { landmark: best, distance: bestDist };
  }
}
