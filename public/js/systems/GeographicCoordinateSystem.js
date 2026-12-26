/**
 * GeographicCoordinateSystem — Exact WGS84 <-> UTM Zone 18S (EPSG:32718)
 * Single source of truth for Mulchén, Chile (1 world unit = 1 real-world meter).
 * Origin: Plaza de Armas de Mulchén (-37.720033, -72.244289).
 */

const WGS84_A = 6378137.0;
const WGS84_F = 1.0 / 298.257223563;
const WGS84_E2 = WGS84_F * (2.0 - WGS84_F);
const WGS84_EP2 = WGS84_E2 / (1.0 - WGS84_E2);
const UTM_K0 = 0.9996;
const LON0_RAD = (-75.0 * Math.PI) / 180.0; // UTM Zone 18 Central Meridian

export class GeographicCoordinateSystem {
  constructor(originLat = -37.720033, originLon = -72.244289) {
    this.originLat = originLat;
    this.originLon = originLon;
    const utm = this.wgs84ToUTM18S(originLat, originLon);
    this.originEasting = utm.easting;
    this.originNorthing = utm.northing;
  }

  wgs84ToUTM18S(latDeg, lonDeg) {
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

  gpsToWorldXZ(lat, lon) {
    const { easting, northing } = this.wgs84ToUTM18S(lat, lon);
    return {
      x: easting - this.originEasting,
      z: -(northing - this.originNorthing),
      easting,
      northing,
    };
  }

  worldXZToUTM(x, z) {
    return {
      easting: this.originEasting + x,
      northing: this.originNorthing - z,
    };
  }

  worldXZToGPS(x, z) {
    // Inverse UTM Zone 18S (high accuracy within Mulchén +/- 5km)
    const easting = this.originEasting + x - 500000.0;
    const northing = this.originNorthing - z - 10000000.0;

    const e1 = (1.0 - Math.sqrt(1.0 - WGS84_E2)) / (1.0 + Math.sqrt(1.0 - WGS84_E2));
    const M = northing / UTM_K0;
    const mu =
      M /
      (WGS84_A *
        (1.0 - WGS84_E2 / 4.0 - (3.0 * WGS84_E2 ** 2) / 64.0 - (5.0 * WGS84_E2 ** 3) / 256.0));

    const phi1 =
      mu +
      ((3.0 * e1) / 2.0 - (27.0 * e1 ** 3) / 32.0) * Math.sin(2.0 * mu) +
      ((21.0 * e1 ** 2) / 16.0 - (55.0 * e1 ** 4) / 32.0) * Math.sin(4.0 * mu) +
      ((151.0 * e1 ** 3) / 96.0) * Math.sin(6.0 * mu);

    const sinP = Math.sin(phi1);
    const cosP = Math.cos(phi1);
    const tanP = Math.tan(phi1);
    const N1 = WGS84_A / Math.sqrt(1.0 - WGS84_E2 * sinP * sinP);
    const T1 = tanP * tanP;
    const C1 = WGS84_EP2 * cosP * cosP;
    const R1 = (WGS84_A * (1.0 - WGS84_E2)) / Math.pow(1.0 - WGS84_E2 * sinP * sinP, 1.5);
    const D = easting / (N1 * UTM_K0);

    const latRad =
      phi1 -
      ((N1 * tanP) / R1) *
        ((D * D) / 2.0 -
          ((5.0 + 3.0 * T1 + 10.0 * C1 - 4.0 * C1 * C1 - 9.0 * WGS84_EP2) * D ** 4) / 24.0);
    const lonRad =
      LON0_RAD +
      (D - ((1.0 + 2.0 * T1 + C1) * D ** 3) / 6.0) / cosP;

    return {
      lat: (latRad * 180.0) / Math.PI,
      lon: (lonRad * 180.0) / Math.PI,
    };
  }

  validateLandmarks(landmarks) {
    let maxDriftMeters = 0;
    for (const lm of landmarks) {
      const check = this.gpsToWorldXZ(lm.lat, lm.lon);
      const drift = Math.hypot(check.x - lm.x, check.z - lm.z);
      if (drift > maxDriftMeters) maxDriftMeters = drift;
    }
    return { count: landmarks.length, maxDriftMeters: Number(maxDriftMeters.toFixed(3)) };
  }
}
