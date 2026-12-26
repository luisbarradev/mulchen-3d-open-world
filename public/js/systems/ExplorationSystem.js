import * as THREE from 'three';
import { addToonOutline, makeToonMaterial } from './ToonShaderSystem.js';

/**
 * ExplorationSystem — Discoverable Landmarks (27), Collectible "Estrellas del Bureo" (12),
 * and Stylized Waypoint Light Pillar (GitHits #ff4fae) for open-world navigation.
 */

const COLLECTIBLE_SPOTS = [
  { name: 'Estrella de la Plaza de Armas', lat: -37.71992, lon: -72.24425 },
  { name: 'Estrella de la Municipalidad', lat: -37.72062, lon: -72.24422 },
  { name: 'Estrella de la Biblioteca', lat: -37.71952, lon: -72.24348 },
  { name: 'Estrella del Cerro Convento', lat: -37.72292, lon: -72.23745 },
  { name: 'Estrella de Calle Villagrán', lat: -37.72175, lon: -72.24135 },
  { name: 'Estrella del Estadio Fiscal', lat: -37.71485, lon: -72.24615 },
  { name: 'Estrella del Hospital', lat: -37.72008, lon: -72.24088 },
  { name: 'Estrella del Puente Bureo', lat: -37.71310, lon: -72.24875 },
  { name: 'Estrella de Plaza P. Manera', lat: -37.72182, lon: -72.23805 },
  { name: 'Estrella de Ex Estación Mulchén', lat: -37.72288, lon: -72.25210 },
  { name: 'Estrella de Plaza Bureo', lat: -37.71252, lon: -72.23668 },
  { name: 'Estrella de Liceo Nuevo Mundo', lat: -37.71152, lon: -72.23985 },
];

export class ExplorationSystem {
  constructor(scene, geoSystem, landmarkRegistry) {
    this.scene = scene;
    this.geo = geoSystem;
    this.registry = landmarkRegistry;

    this.discoveredIds = new Set();
    this.collectibles = [];
    this.collectedCount = 0;

    // Active Waypoint Pillar (GitHits #ff4fae)
    this.waypoint = null;
    this._buildWaypointBeam();
  }

  _buildWaypointBeam() {
    const group = new THREE.Group();
    const beamGeo = new THREE.CylinderGeometry(0.45, 1.1, 140, 12, 1, true);
    const beamMat = new THREE.MeshBasicMaterial({
      color: '#ff4fae',
      transparent: true,
      opacity: 0.32,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const beam = new THREE.Mesh(beamGeo, beamMat);
    beam.position.y = 70;
    group.add(beam);

    const ringGeo = new THREE.TorusGeometry(2.6, 0.22, 8, 24);
    ringGeo.rotateX(Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({ color: '#ffb8de' });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.position.y = 1.2;
    group.add(ring);

    group.visible = false;
    this.waypointGroup = group;
    this.waypointRing = ring;
    this.scene.add(group);
  }

  setWaypoint(x, z, label, getElevationFn) {
    const y = getElevationFn(x, z);
    this.waypoint = { x, z, label };
    this.waypointGroup.position.set(x, y, z);
    this.waypointGroup.visible = true;
  }

  clearWaypoint() {
    this.waypoint = null;
    this.waypointGroup.visible = false;
  }

  spawnCollectibles(getElevationFn) {
    const starGeo = new THREE.OctahedronGeometry(0.62, 0);
    const starMat = makeToonMaterial({
      color: '#ff872f',      // GitHits Secondary bright amber
      emissive: '#ff4fae',   // GitHits Primary magenta glow
      emissiveIntensity: 0.45,
    });
    const haloGeo = new THREE.TorusGeometry(0.95, 0.08, 6, 18);
    const haloMat = new THREE.MeshBasicMaterial({ color: '#ffb8de' });

    for (const spot of COLLECTIBLE_SPOTS) {
      const { x, z } = this.geo.gpsToWorldXZ(spot.lat, spot.lon);
      const y = getElevationFn(x, z) + 1.35;

      const group = new THREE.Group();
      group.position.set(x, y, z);

      const star = new THREE.Mesh(starGeo, starMat);
      addToonOutline(star, 1.12);
      const halo = new THREE.Mesh(haloGeo, haloMat);
      group.add(star, halo);

      this.scene.add(group);
      this.collectibles.push({
        ...spot,
        x,
        y,
        z,
        collected: false,
        group,
        star,
        halo,
        phase: Math.random() * Math.PI * 2,
      });
    }
  }

  update(dt, elapsed, playerPos, callbacks = {}) {
    // 1. Check landmark discovery
    for (const lm of this.registry.getAll()) {
      if (this.discoveredIds.has(lm.id)) continue;
      const dist = Math.hypot(playerPos.x - lm.x, playerPos.z - lm.z);
      const triggerR = Math.max(40, (lm.radius || 28) + 12);
      if (dist <= triggerR) {
        this.discoveredIds.add(lm.id);
        lm.discovered = true;
        callbacks.onDiscoverLandmark?.(lm, this.discoveredIds.size, this.registry.getAll().length);
      }
    }

    // 2. Animate & collect Estrellas del Bureo
    for (const c of this.collectibles) {
      if (c.collected) continue;
      c.star.rotation.y += dt * 2.4;
      c.halo.rotation.x += dt * 1.6;
      c.halo.rotation.y -= dt * 1.2;
      c.group.position.y = c.y + Math.sin(elapsed * 2.8 + c.phase) * 0.25;

      const dist = Math.hypot(playerPos.x - c.x, playerPos.z - c.z);
      if (dist < 3.2) {
        c.collected = true;
        c.group.visible = false;
        this.collectedCount++;
        callbacks.onCollectStar?.(c, this.collectedCount, this.collectibles.length);
      }
    }

    // 3. Animate & auto-clear arrived waypoint
    if (this.waypoint) {
      this.waypointRing.rotation.z += dt * 1.8;
      this.waypointRing.scale.setScalar(1 + Math.sin(elapsed * 3.5) * 0.14);
      const dist = Math.hypot(playerPos.x - this.waypoint.x, playerPos.z - this.waypoint.z);
      if (dist < 14) {
        const label = this.waypoint.label;
        this.clearWaypoint();
        callbacks.onArriveWaypoint?.(label);
      }
    }
  }
}
