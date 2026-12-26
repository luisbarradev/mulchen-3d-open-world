import * as THREE from 'three';
import { getAssetLoader } from './AssetLoader.js';

export const PLAYER_SKINS = [
  {
    id: 'default',
    name: 'Explorador Mulchén',
    subtitle: 'Original del juego',
    tag: 'Original',
    modelUrl: null,
    thumbUrl: null,
  },
  {
    id: 'lapd1',
    name: 'Carabinero Clásico',
    subtitle: 'Uniforme de servicio',
    tag: 'Carabineros',
    modelUrl: '/models/skins/lapd1.glb',
    thumbUrl: '/images/skins/lapd1.webp',
  },
  {
    id: 'sfpd1',
    name: 'Carabinero Tránsito',
    subtitle: 'Chaleco reflectante',
    tag: 'Carabineros',
    modelUrl: '/models/skins/sfpd1.glb',
    thumbUrl: '/images/skins/sfpd1.webp',
  },
  {
    id: 'lapdm1',
    name: 'Carabinero Motorizado',
    subtitle: 'Casco blanco y guantes',
    tag: 'Carabineros',
    modelUrl: '/models/skins/lapdm1.glb',
    thumbUrl: '/images/skins/lapdm1.webp',
  },
  {
    id: 'csher',
    name: 'Carabinero Sargento',
    subtitle: 'Uniforme de invierno',
    tag: 'Carabineros',
    modelUrl: '/models/skins/csher.glb',
    thumbUrl: '/images/skins/csher.webp',
  },
  {
    id: 'dsher',
    name: 'Carabinero Verano',
    subtitle: 'Camisa manga corta',
    tag: 'Carabineros',
    modelUrl: '/models/skins/dsher.glb',
    thumbUrl: '/images/skins/dsher.webp',
  },
  {
    id: 'lvpd1',
    name: 'Fuerzas Especiales',
    subtitle: 'Casco visor y protector',
    tag: 'COP / FF.EE.',
    modelUrl: '/models/skins/lvpd1.glb',
    thumbUrl: '/images/skins/lvpd1.webp',
  },
  {
    id: 'swat',
    name: 'GOPE Carabineros',
    subtitle: 'Equipo táctico pesado',
    tag: 'GOPE',
    modelUrl: '/models/skins/swat.glb',
    thumbUrl: '/images/skins/swat.webp',
  },
  {
    id: 'fbi',
    name: 'Detective PDI',
    subtitle: 'Policía de Investigaciones',
    tag: 'PDI',
    modelUrl: '/models/skins/fbi.glb',
    thumbUrl: '/images/skins/fbi.webp',
  },
  {
    id: 'army',
    name: 'Ejército de Chile',
    subtitle: 'Camuflaje desierto',
    tag: 'Ejército',
    modelUrl: '/models/skins/army.glb',
    thumbUrl: '/images/skins/army.webp',
  },
];

const STORAGE_KEY = 'mulchen_player_skin';

const WORLD_X = new THREE.Vector3(1, 0, 0);
const WORLD_Y = new THREE.Vector3(0, 1, 0);
const WORLD_Z = new THREE.Vector3(0, 0, 1);

const _qWorld = new THREE.Quaternion();
const _qDeltaX = new THREE.Quaternion();
const _qDeltaY = new THREE.Quaternion();
const _qDeltaZ = new THREE.Quaternion();

function normalizeBoneKey(name) {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

const BONE_ALIASES = {
  pelvis: ['pelvis', 'hips', 'root'],
  spine: ['spine'],
  spine1: ['spine1', 'chest'],
  neck: ['neck'],
  head: ['head'],
  lUpperArm: ['lupperarm', 'leftupperarm', 'upperarml'],
  lForearm: ['lforearm', 'leftforearm', 'forearml'],
  rUpperArm: ['rupperarm', 'rightupperarm', 'upperarmr'],
  rForearm: ['rforearm', 'rightforearm', 'forearmr'],
  lThigh: ['lthigh', 'leftthigh', 'thighl'],
  lCalf: ['lcalf', 'leftcalf', 'calfl'],
  rThigh: ['rthigh', 'rightthigh', 'thighr'],
  rCalf: ['rcalf', 'rightcalf', 'calfr'],
};

function setupRig(sceneRoot) {
  sceneRoot.updateMatrixWorld(true);

  const rawBones = new Map();
  sceneRoot.traverse((obj) => {
    if (obj.isBone) {
      rawBones.set(normalizeBoneKey(obj.name), obj);
    }
    if (obj.isMesh) {
      obj.castShadow = true;
      obj.receiveShadow = true;
      obj.frustumCulled = false;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (!m) continue;
        if (m.transparent || m.alphaMode === 'MASK') {
          m.alphaTest = Math.max(m.alphaTest || 0, 0.4);
          m.transparent = false;
          m.depthWrite = true;
        }
        m.side = THREE.DoubleSide;
        if ('roughness' in m) m.roughness = Math.max(m.roughness ?? 0.85, 0.78);
        if ('metalness' in m) m.metalness = Math.min(m.metalness ?? 0, 0.12);
        m.needsUpdate = true;
      }
    }
  });

  const bones = {};
  for (const [slot, aliases] of Object.entries(BONE_ALIASES)) {
    for (const alias of aliases) {
      const b = rawBones.get(alias);
      if (b) {
        b.getWorldQuaternion(_qWorld);
        const inv = _qWorld.clone().invert();
        bones[slot] = {
          bone: b,
          restQuat: b.quaternion.clone(),
          restPos: b.position.clone(),
          axisX: WORLD_X.clone().applyQuaternion(inv).normalize(),
          axisY: WORLD_Y.clone().applyQuaternion(inv).normalize(),
          axisZ: WORLD_Z.clone().applyQuaternion(inv).normalize(),
        };
        break;
      }
    }
  }

  return {
    root: sceneRoot,
    bones,
    blendMove: 0,
  };
}

function applyBoneWorldRot(entry, rx = 0, ry = 0, rz = 0) {
  if (!entry) return;
  const q = entry.bone.quaternion;
  q.copy(entry.restQuat);
  if (Math.abs(rz) > 1e-4) {
    _qDeltaZ.setFromAxisAngle(entry.axisZ, rz);
    q.multiply(_qDeltaZ);
  }
  if (Math.abs(ry) > 1e-4) {
    _qDeltaY.setFromAxisAngle(entry.axisY, ry);
    q.multiply(_qDeltaY);
  }
  if (Math.abs(rx) > 1e-4) {
    _qDeltaX.setFromAxisAngle(entry.axisX, rx);
    q.multiply(_qDeltaX);
  }
}

export class SkinSystem {
  constructor() {
    this.cache = new Map();
    this.loadingPromises = new Map();
    this.currentSkinId = this.getSavedSkinId();
  }

  getSavedSkinId() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved && PLAYER_SKINS.some((s) => s.id === saved)) {
        return saved;
      }
    } catch {
      // ignore storage errors
    }
    return 'lapd1';
  }

  saveSkinId(skinId) {
    this.currentSkinId = skinId;
    try {
      localStorage.setItem(STORAGE_KEY, skinId);
    } catch {
      // ignore storage errors
    }
  }

  getSkinMeta(skinId) {
    return PLAYER_SKINS.find((s) => s.id === skinId) || PLAYER_SKINS[0];
  }

  async loadSkinRig(skinId) {
    const meta = this.getSkinMeta(skinId);
    if (!meta || !meta.modelUrl) return null;

    if (this.cache.has(skinId)) {
      return this.cache.get(skinId);
    }
    if (this.loadingPromises.has(skinId)) {
      return this.loadingPromises.get(skinId);
    }

    const loader = getAssetLoader();
    const promise = new Promise((resolve, reject) => {
      loader.load(
        meta.modelUrl,
        (gltf) => {
          const rig = setupRig(gltf.scene);
          this.cache.set(skinId, rig);
          this.loadingPromises.delete(skinId);
          resolve(rig);
        },
        undefined,
        (err) => {
          this.loadingPromises.delete(skinId);
          reject(err);
        }
      );
    });

    this.loadingPromises.set(skinId, promise);
    return promise;
  }

  animateRig(rig, dt, elapsed, { isMoving, isSprinting, onGround, walkCycle }) {
    if (!rig || !rig.bones) return;
    const b = rig.bones;

    const targetMove = isMoving ? (isSprinting ? 1.0 : 0.65) : 0.0;
    rig.blendMove += (targetMove - rig.blendMove) * Math.min(1, dt * 11);
    const m = rig.blendMove;

    const breath = Math.sin(elapsed * 2.2) * 0.025;
    const stride = Math.sin(walkCycle);
    const strideCos = Math.cos(walkCycle);

    // Relax arms down from A-pose toward torso sides
    const armDown = 0.44;
    const armSwing = stride * (0.68 * m);
    const legSwing = stride * (0.76 * m);

    // Knee bends backward (+X) when leg swings back or lifts during stride
    const kneeL = Math.max(0, -strideCos) * (0.85 * m) + (!onGround ? 0.35 : 0);
    const kneeR = Math.max(0, strideCos) * (0.85 * m) + (!onGround ? 0.25 : 0);

    // Forearms bend forward (-X) naturally
    const elbowL = -0.14 - Math.max(0, -stride) * (0.48 * m);
    const elbowR = -0.14 - Math.max(0, stride) * (0.48 * m);

    // Subtle torso lean & counter-twist
    const lean = isSprinting && isMoving ? 0.12 * m : 0.03 * m;
    const twist = -stride * (0.09 * m);

    applyBoneWorldRot(b.spine, lean + breath * 0.5, twist, 0);
    applyBoneWorldRot(b.spine1, lean * 0.5 + breath, twist * 0.6, 0);
    applyBoneWorldRot(b.head, -lean * 0.6, -twist * 0.5, 0);

    // Arms: +X rotates arm backward/forward; +Z lowers left/right arms
    applyBoneWorldRot(b.lUpperArm, -armSwing, 0, -armDown + breath * 0.4);
    applyBoneWorldRot(b.rUpperArm, armSwing, 0, armDown - breath * 0.4);
    applyBoneWorldRot(b.lForearm, elbowL, 0, 0);
    applyBoneWorldRot(b.rForearm, elbowR, 0, 0);

    // Legs
    const jumpLeg = onGround ? 0 : -0.22;
    applyBoneWorldRot(b.lThigh, legSwing + jumpLeg, 0, 0);
    applyBoneWorldRot(b.rThigh, -legSwing + jumpLeg * 0.5, 0, 0);
    applyBoneWorldRot(b.lCalf, kneeL, 0, 0);
    applyBoneWorldRot(b.rCalf, kneeR, 0, 0);

    // Subtle vertical walk bounce on root
    rig.root.position.y = onGround ? Math.abs(Math.sin(walkCycle)) * 0.045 * m : 0;
  }
}
