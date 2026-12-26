import * as THREE from 'three';
import { addToonOutline, makeToonMaterial } from './ToonShaderSystem.js';

/**
 * NPCSystem — Original stylized Mulchén townspeople with idle animation,
 * context-sensitive interaction prompts, and multi-line original dialogue.
 */

const NPC_DEFINITIONS = [
  {
    id: 'npc_plaza',
    name: 'Don Mateo',
    role: 'Historiador de la Plaza',
    lat: -37.72025,
    lon: -72.24415,
    coatColor: '#cc3f8b', // GitHits Primary
    hatColor: '#3e2411',
    lines: [
      '¡Bienvenido a Mulchén! Estás en la Plaza de Armas, el corazón de nuestra ciudad en la Región del Biobío.',
      'Justo al frente tienes la Ilustre Municipalidad por Aníbal Pinto, y siguiendo Sotomayor llegarás a la Biblioteca Pública.',
      'Si miras el cielo o abres el mapa con [M], verás los 27 edificios emblemáticos ubicados exactamente donde están en la vida real.',
    ],
  },
  {
    id: 'npc_biblioteca',
    name: 'Sofía',
    role: 'Bibliotecaria Cultural',
    lat: -37.71968,
    lon: -72.24342,
    coatColor: '#ff872f', // GitHits Secondary
    hatColor: '#651f45',
    lines: [
      '¡Hola! Esta es la Biblioteca Pública Ignacio Verdugo Cavada, en Calle Sotomayor.',
      'Dicen que hay 12 Estrellas del Bureo brillando por los rincones más lindos de Mulchén. ¿Ya encontraste alguna?',
    ],
  },
  {
    id: 'npc_convento',
    name: 'Fray Tomás',
    role: 'Guardián del Cerro Convento',
    lat: -37.72295,
    lon: -72.23775,
    coatColor: '#7c4822', // GitHits Secondary earth
    hatColor: '#3e2411',
    lines: [
      '¿Notaste la subida por Calle Misión? Aquí en el Cerro Convento estamos varios metros más arriba que la Plaza de Armas.',
      'Desde este mirador se contempla toda la ciudad entre el Río Bureo al norte y el Río Mulchén al sur.',
    ],
  },
  {
    id: 'npc_unico',
    name: 'Camila',
    role: 'Vecina de Calle Villagrán',
    lat: -37.72172,
    lon: -72.24148,
    coatColor: '#ff4fae', // GitHits Primary
    hatColor: '#21262d',
    lines: [
      'Aquí en la esquina de Villagrán con San Martín siempre hay movimiento: Supermercado Único, Unimarc y Santa Isabel están a pasos.',
      'Si vienes en auto, recuerda respetar los pasos peatonales en las esquinas — ¡puedes probar el freno de mano con [Espacio]!',
    ],
  },
  {
    id: 'npc_estadio',
    name: 'Profe Rodrigo',
    role: 'Entrenador del Estadio Fiscal',
    lat: -37.71505,
    lon: -72.24625,
    coatColor: '#ba6c33',
    hatColor: '#13161a',
    lines: [
      '¡Qué buena energía! Aquí baja el terreno hacia el sector norte y el Estadio Fiscal de Mulchén.',
      'Un poco más al norte cruzas el Río Bureo. Al atardecer [T] el agua se ve increíble con el reflejo del cielo.',
    ],
  },
  {
    id: 'npc_hospital',
    name: 'Dra. Elena',
    role: 'Hospital de Mulchén',
    lat: -37.72015,
    lon: -72.24095,
    coatColor: '#d5d9df',
    hatColor: '#992f68',
    lines: [
      'El Hospital de la Familia y la Comunidad está siempre abierto para todos los vecinos de Mulchén.',
      'Si quieres recorrer toda la comuna rápido, abre el mapa con [M] para marcar una ruta o hacer viaje rápido.',
    ],
  },
];

export class NPCSystem {
  constructor(scene, geoSystem) {
    this.scene = scene;
    this.geo = geoSystem;
    this.npcs = [];
    this.activeDialogue = null;
  }

  spawnAll(getElevationFn) {
    const skinMat = makeToonMaterial({ color: 0xfcc8a1 });
    const pantsMat = makeToonMaterial({ color: 0x21262d });

    for (const def of NPC_DEFINITIONS) {
      const { x, z } = this.geo.gpsToWorldXZ(def.lat, def.lon);
      const y = getElevationFn(x, z) + 0.16;

      const group = new THREE.Group();
      group.position.set(x, y, z);

      const coatMat = makeToonMaterial({ color: def.coatColor });
      const hatMat = makeToonMaterial({ color: def.hatColor });

      // Stylized cel-shaded NPC with ink outlines
      const torso = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.72, 0.30), coatMat);
      torso.position.y = 1.15;
      torso.castShadow = true;
      addToonOutline(torso, 1.07);
      group.add(torso);

      const legs = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.78, 0.24), pantsMat);
      legs.position.y = 0.42;
      legs.castShadow = true;
      addToonOutline(legs, 1.06);
      group.add(legs);

      const head = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.36, 0.36), skinMat);
      head.position.y = 1.72;
      head.castShadow = true;
      addToonOutline(head, 1.08);
      group.add(head);

      const hat = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.30, 0.14, 8), hatMat);
      hat.position.y = 1.96;
      addToonOutline(hat, 1.08);
      group.add(hat);

      // Floating speech diamond indicator (GitHits #ffb8de)
      const indicator = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.22, 0),
        new THREE.MeshBasicMaterial({ color: '#ff72be' })
      );
      indicator.position.y = 2.48;
      group.add(indicator);

      this.scene.add(group);
      this.npcs.push({
        ...def,
        x,
        y,
        z,
        group,
        indicator,
        phase: Math.random() * Math.PI * 2,
      });
    }
  }

  getNearestInteractable(pos, maxDist = 4.6) {
    let best = null;
    let bestD = maxDist;
    for (const npc of this.npcs) {
      const d = Math.hypot(pos.x - npc.x, pos.z - npc.z);
      if (d < bestD) {
        bestD = d;
        best = npc;
      }
    }
    return best;
  }

  startDialogue(npc) {
    this.activeDialogue = { npc, lineIndex: 0 };
    return this.getCurrentDialogueState();
  }

  advanceDialogue() {
    if (!this.activeDialogue) return null;
    this.activeDialogue.lineIndex++;
    if (this.activeDialogue.lineIndex >= this.activeDialogue.npc.lines.length) {
      this.activeDialogue = null;
      return null;
    }
    return this.getCurrentDialogueState();
  }

  closeDialogue() {
    this.activeDialogue = null;
  }

  getCurrentDialogueState() {
    if (!this.activeDialogue) return null;
    const { npc, lineIndex } = this.activeDialogue;
    return {
      name: npc.name,
      role: npc.role,
      text: npc.lines[lineIndex],
      index: lineIndex + 1,
      total: npc.lines.length,
    };
  }

  update(dt, elapsed, playerPos) {
    for (const npc of this.npcs) {
      // Gentle idle breathing bob & floating indicator spin
      npc.indicator.rotation.y += dt * 2.2;
      npc.indicator.position.y = 2.48 + Math.sin(elapsed * 3.0 + npc.phase) * 0.12;

      // Turn gently to face player when nearby
      const dx = playerPos.x - npc.x;
      const dz = playerPos.z - npc.z;
      if (dx * dx + dz * dz < 14 * 14) {
        const targetYaw = Math.atan2(dx, dz);
        let diff = targetYaw - npc.group.rotation.y;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        npc.group.rotation.y += diff * Math.min(1, dt * 6);
      }
    }
  }
}
