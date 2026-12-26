import * as THREE from 'three';
import { MulchenWorld } from './world.js';
import { PlayerCharacter, DrivableCar } from './entities.js';
import { MapUI } from './mapUI.js';
import { EnvironmentSystem } from './systems/EnvironmentSystem.js';
import { PBRRenderPipeline, auditSceneMaterials } from './systems/PBRRenderPipeline.js';
import { initAssetLoader } from './systems/AssetLoader.js';
import { NPCSystem } from './systems/NPCSystem.js';
import { TrafficSystem } from './systems/TrafficSystem.js';
import { AircraftSystem, AIRFIELD_POS } from './systems/AircraftSystem.js';
import { ExplorationSystem } from './systems/ExplorationSystem.js';
import { AudioManager } from './systems/AudioManager.js';
import { LoadingScreen } from './systems/LoadingScreen.js';
import { SkinSystem, PLAYER_SKINS } from './systems/SkinSystem.js';

const CAMERA_MODES = ['3ra Persona', 'Capó / 1ra Persona', 'Aérea'];

class MulchenGame {
  constructor() {
    this.container = document.getElementById('canvas-container');
    this.keys = {};
    this.started = false;
    this.paused = false;
    this.skinsOpen = false;
    this.isDriving = false;
    this.activeCar = null; // Points to either this.car or any taken-over TrafficSystem vehicle!
    this.activePlane = null;
    this.activeCannon = null;
    this.camMode = 0;

    this.camYaw = THREE.MathUtils.degToRad(163);
    this.camPitch = 0.28;
    this.camDistance = 8.5;
    this.isPointerDragging = false;
    this.lastPointer = { x: 0, y: 0 };

    this.toastTimer = 0;
    this.hudTimer = 0;
    this.minimapTimer = 0;
    this.fpsFrames = 0;
    this.fpsAccum = 0;
    this.showPerf = false;
    this._camTarget = new THREE.Vector3();
    this._camLook = new THREE.Vector3();

    this._initRenderer();
    this.env = new EnvironmentSystem(this.scene);
    this.world = new MulchenWorld(this.scene);
    this.pipeline = new PBRRenderPipeline(
      this.renderer,
      this.scene,
      this.camera,
      this.env,
      () => this.world?.waterMaterial ?? null
    );
    this.player = new PlayerCharacter(this.scene);
    this.car = new DrivableCar(this.scene);
    this.npcSystem = new NPCSystem(this.scene, this.world.geo);
    this.traffic = new TrafficSystem(this.scene, this.world, { maxVehicles: 22 });
    this.aircraft = new AircraftSystem(this.scene, this.world);
    this.exploration = new ExplorationSystem(this.scene, this.world.geo, this.world.registry);
    this.audio = new AudioManager();
    this.loadingScreen = new LoadingScreen();
    this.skinSystem = new SkinSystem();

    this.mapUI = new MapUI(
      this.world,
      (wx, wz, label) => this.teleportTo(wx, wz, label),
      (wx, wz, label) => this.setWaypoint(wx, wz, label)
    );

    this._initInput();
    this._initPauseUI();
    this._initSkinsUI();
    this.clock = new THREE.Clock();
    this._boot();
  }

  _initRenderer() {
    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0xdfbfa0, 0.00048);

    this.camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.25, 6500);
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.needsUpdate = true;
    this._shadowTimer = 0;
    this._lastShadowPos = new THREE.Vector3(Infinity, Infinity, Infinity);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.container.appendChild(this.renderer.domElement);
    initAssetLoader(this.renderer);

    window.addEventListener('resize', () => {
      if (this.pipeline) {
        this.pipeline.resize(window.innerWidth, window.innerHeight);
      } else {
        this.camera.aspect = window.innerWidth / window.innerHeight;
        this.camera.updateProjectionMatrix();
        this.renderer.setSize(window.innerWidth, window.innerHeight);
      }
    });
  }

  _initPauseUI() {
    const resumeBtn = document.getElementById('resume-btn');
    const optAudio = document.getElementById('opt-audio');
    const optMusic = document.getElementById('opt-music');
    const optCycle = document.getElementById('opt-cycle');
    const optPerf = document.getElementById('opt-perf');
    const optWeatherBtn = document.getElementById('opt-weather-btn');
    const optTimeBtn = document.getElementById('opt-time-btn');
    const optSkinBtn = document.getElementById('opt-skin-btn');

    resumeBtn.addEventListener('click', () => this.setPaused(false));
    optAudio.addEventListener('change', (e) => this.audio.setEnabled(e.target.checked));
    optMusic.addEventListener('change', (e) => this.audio.setMusicEnabled(e.target.checked));
    optCycle.addEventListener('change', (e) => {
      this.env.autoCycle = e.target.checked;
    });
    optPerf.addEventListener('change', (e) => {
      this.showPerf = e.target.checked;
      document.getElementById('perf-badge').classList.toggle('hidden', !this.showPerf);
      if (this.pipeline?.gui) {
        if (this.showPerf) this.pipeline.gui.show();
        else this.pipeline.gui.hide();
      }
    });
    optWeatherBtn.addEventListener('click', () => {
      const w = this.cycleWeather();
      optWeatherBtn.textContent = w;
    });
    optTimeBtn.addEventListener('click', () => {
      const t = this.cycleTime();
      optTimeBtn.textContent = t;
    });
    optSkinBtn?.addEventListener('click', () => {
      this.setPaused(false);
      this.setSkinsOpen(true);
    });

    document.getElementById('clear-waypoint-btn').addEventListener('click', () => {
      this.exploration.clearWaypoint();
      document.getElementById('waypoint-banner').classList.add('hidden');
    });

    // GTA Pause Menu tabs
    const tabs = document.querySelectorAll('.pause-tab');
    const panels = document.querySelectorAll('.pause-panel');
    tabs.forEach((tab) => {
      tab.addEventListener('click', () => {
        const target = tab.dataset.tab;
        tabs.forEach((t) => t.classList.toggle('active', t === tab));
        panels.forEach((p) => p.classList.toggle('active', p.dataset.panel === target));
      });
    });

    // Pause Quick Actions
    document.getElementById('pause-open-map-btn')?.addEventListener('click', () => {
      this.setPaused(false);
      this.mapUI.open(this.getActivePosition());
    });
    document.getElementById('pause-skins-btn')?.addEventListener('click', () => {
      this.setPaused(false);
      this.setSkinsOpen(true);
    });
    document.getElementById('pause-airfield-btn')?.addEventListener('click', () => {
      this.setPaused(false);
      this.teleportTo(AIRFIELD_POS.x + 26, AIRFIELD_POS.z + 6, 'Aeródromo Cerro Los Acacios (Villa La Granja)');
    });
    document.getElementById('pause-road-btn')?.addEventListener('click', () => {
      this.setPaused(false);
      const pos = this.getActivePosition();
      const roadPt = this.world.getNearestRoadPoint(pos.x, pos.z);
      this.teleportTo(roadPt.x, roadPt.z, 'Calle más cercana');
    });
  }

  setPaused(flag) {
    this.paused = flag;
    document.getElementById('pause-modal').classList.toggle('hidden', !flag);
    if (flag) {
      document.getElementById('opt-weather-btn').textContent = this.env.getWeatherName();
      document.getElementById('opt-time-btn').textContent = this.env.getTimeName();
      const optSkinBtn = document.getElementById('opt-skin-btn');
      if (optSkinBtn) optSkinBtn.textContent = this.skinSystem.getSkinMeta(this.player.activeSkinId).name;
      const locVal = document.getElementById('pause-loc-val');
      const nearVal = document.getElementById('pause-near-val');
      const starsVal = document.getElementById('pause-stars-val');
      const hitosVal = document.getElementById('pause-hitos-val');
      if (locVal) locVal.textContent = document.getElementById('street-name')?.textContent || 'Mulchén';
      if (nearVal) nearVal.textContent = document.getElementById('landmark-near')?.textContent || '';
      if (starsVal) starsVal.textContent = document.getElementById('stars-badge')?.textContent || '★ 0 / 12';
      if (hitosVal) {
        const raw = document.getElementById('discovered-badge')?.textContent || '0 / 34';
        hitosVal.textContent = raw.replace(/^[^\d]+/, '');
      }
    }
  }

  _initSkinsUI() {
    const modal = document.getElementById('skins-modal');
    const closeBtn = document.getElementById('close-skins-btn');
    const hudBtn = document.getElementById('hud-skins-btn');

    closeBtn?.addEventListener('click', () => this.setSkinsOpen(false));
    hudBtn?.addEventListener('click', () => this.setSkinsOpen(!this.skinsOpen));
    modal?.addEventListener('click', (e) => {
      if (e.target === modal) this.setSkinsOpen(false);
    });

    this._renderSkinsGrid();
  }

  setSkinsOpen(flag) {
    this.skinsOpen = flag;
    document.getElementById('skins-modal')?.classList.toggle('hidden', !flag);
    if (flag) {
      this.keys = {};
      this.isPointerDragging = false;
      this._renderSkinsGrid();
    }
  }

  _renderSkinsGrid() {
    const grid = document.getElementById('skins-grid');
    if (!grid) return;
    grid.innerHTML = '';

    for (const skin of PLAYER_SKINS) {
      const isActive = this.player.activeSkinId === skin.id;
      const card = document.createElement('button');
      card.type = 'button';
      card.className = `skin-card${isActive ? ' active' : ''}`;
      card.dataset.skinId = skin.id;

      const thumbHtml = skin.thumbUrl
        ? `<img class="skin-thumb" src="${skin.thumbUrl}" alt="${skin.name}" loading="lazy" />`
        : `<div class="skin-thumb-placeholder">🧭</div>`;

      card.innerHTML = `
        <span class="skin-tag">${skin.tag}</span>
        <div class="skin-thumb-wrap">${thumbHtml}</div>
        <div class="skin-name">${skin.name}</div>
        <div class="skin-sub">${skin.subtitle}</div>
        ${isActive ? '<div class="skin-active-badge">✓ Equipada</div>' : ''}
      `;

      card.addEventListener('click', async () => {
        if (this.player.activeSkinId === skin.id) return;
        card.classList.add('loading');
        try {
          const meta = await this.player.setSkin(skin.id, this.skinSystem);
          if (meta) {
            this.showToast(`👮 Skin equipada: ${meta.name}`);
            this._renderSkinsGrid();
          }
        } catch (err) {
          console.error('[Skins] Error cargando skin:', skin.id, err);
          this.showToast(`Error al cargar skin ${skin.name}`);
        } finally {
          card.classList.remove('loading');
        }
      });

      grid.appendChild(card);
    }
  }

  _initInput() {
    window.addEventListener('keydown', (e) => {
      if (document.activeElement?.tagName === 'INPUT') {
        if (e.code === 'Escape') this.mapUI.close();
        return;
      }
      this.keys[e.code] = true;
      if (!this.started) return;

      // Active dialogue consumes F / Space / Escape
      if (this.npcSystem.activeDialogue) {
        if (e.code === 'KeyF' || e.code === 'Space' || e.code === 'Enter') {
          e.preventDefault();
          const next = this.npcSystem.advanceDialogue();
          this._renderDialogue(next);
        } else if (e.code === 'Escape') {
          this.npcSystem.closeDialogue();
          this._renderDialogue(null);
        }
        return;
      }

      if (e.code === 'Escape') {
        if (this.skinsOpen) this.setSkinsOpen(false);
        else if (this.mapUI.isOpen) this.mapUI.close();
        else if (this.activeCannon) this.toggleVehicle();
        else this.setPaused(!this.paused);
        return;
      }
      if (e.code === 'KeyK' && !this.paused && !this.mapUI.isOpen) {
        this.setSkinsOpen(!this.skinsOpen);
        return;
      }
      if (this.paused || this.skinsOpen) return;

      if (this.activeCannon && e.code === 'Space') {
        e.preventDefault();
        this.world.cerroConvento?.cannons?.fire();
        return;
      }

      if (e.code === 'KeyE') this.toggleVehicle();
      if (e.code === 'KeyF') this.tryTalkNPC();
      if (e.code === 'KeyC') this.cycleCamera();
      if (e.code === 'KeyT') this.cycleTime();
      if (e.code === 'KeyG') this.cycleWeather();
      if (e.code === 'KeyL') {
        const c = this.activeCar || this.car;
        c.setLights(!c.lightsOn);
      }
      if (e.code === 'KeyM') this.mapUI.toggle(this.getActivePosition());
      if (e.code === 'KeyP') {
        this.teleportTo(AIRFIELD_POS.x + 26, AIRFIELD_POS.z + 6, 'Aeródromo Cerro Los Acacios (Villa La Granja)');
      }
      if (e.code === 'KeyR') {
        const pos = this.getActivePosition();
        const roadPt = this.world.getNearestRoadPoint(pos.x, pos.z);
        this.teleportTo(roadPt.x, roadPt.z, 'Calle más cercana');
      }
    });

    window.addEventListener('keyup', (e) => {
      this.keys[e.code] = false;
    });

    // Prevent stuck movement keys when switching tabs or losing window focus
    const resetInputs = () => {
      this.keys = {};
      this.isPointerDragging = false;
    };
    window.addEventListener('blur', resetInputs);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) resetInputs();
    });

    const el = this.renderer.domElement;
    el.addEventListener('mousedown', (e) => {
      if (!this.started || this.mapUI.isOpen || this.paused || this.skinsOpen) return;
      this.isPointerDragging = true;
      this.lastPointer = { x: e.clientX, y: e.clientY };
    });

    window.addEventListener('mousemove', (e) => {
      if (!this.isPointerDragging) return;
      const dx = e.clientX - this.lastPointer.x;
      const dy = e.clientY - this.lastPointer.y;
      this.camYaw -= dx * 0.0055;
      this.camPitch = Math.max(-0.1, Math.min(1.25, this.camPitch + dy * 0.0045));
      this.lastPointer = { x: e.clientX, y: e.clientY };
    });

    window.addEventListener('mouseup', () => {
      this.isPointerDragging = false;
    });

    el.addEventListener(
      'wheel',
      (e) => {
        if (!this.started || this.mapUI.isOpen || this.paused || this.skinsOpen) return;
        this.camDistance = Math.max(3.5, Math.min(48, this.camDistance + e.deltaY * 0.015));
      },
      { passive: true }
    );
  }

  async _boot() {
    const bootStart = performance.now();
    const MIN_LOADING_MS = 8500;
    const fill = document.getElementById('loading-fill');
    const status = document.getElementById('loading-status');
    const menuActions = document.getElementById('menu-actions');
    const startBtn = document.getElementById('start-btn');

    await this.world.init((pct, text) => {
      // Scale initial world load into 0%..65% so cinematic GTA loading steps fill the rest smoothly
      const scaled = Math.min(65, Math.round(pct * 0.65));
      fill.style.width = `${scaled}%`;
      status.textContent = text;
    });

    // Spawn player & car cleanly on Calle Aníbal Pinto beside Plaza de Armas
    const spawnRoad = this.world.getNearestRoadPoint(10, 52);
    const py = this.world.getElevation(spawnRoad.x, spawnRoad.z);
    const cy = this.world.getElevation(spawnRoad.x + 8, spawnRoad.z + 2.4);
    this.player.position.set(spawnRoad.x, py + 0.06, spawnRoad.z);
    this.car.position.set(spawnRoad.x + 8, cy + 0.05, spawnRoad.z + 2.4);

    // Spawn original NPCs & 12 collectible Estrellas del Bureo
    this.npcSystem.spawnAll((x, z) => this.world.getElevation(x, z));
    this.exploration.spawnCollectibles((x, z) => this.world.getElevation(x, z));

    // Load saved/default player skin (Carabinero Clásico by default)
    this.player.setSkin(this.skinSystem.currentSkinId, this.skinSystem).catch((err) => {
      console.warn('[Skins] Fallback a skin original:', err);
    });

    // Load 3D car models and spawn city traffic along Mulchén's road graph
    fill.style.width = '72%';
    status.textContent = 'Cargando flota de vehículos 3D y tráfico urbano...';
    await this.traffic.init(spawnRoad);

    // Spawn hilltop airstrip & flyable airplanes behind Calle Los Acacios (Villa La Granja)
    this.aircraft.init();

    // Audit all initial scene meshes (terrain, roads, plaza, player, car, NPCs, collectibles)
    auditSceneMaterials(this.scene);

    this.pipeline.applyPreset('Hora dorada');
    document.getElementById('time-pill').textContent = this.env.getTimeName();
    document.getElementById('weather-pill').textContent = this.env.getWeatherName();

    // Give the GTA San Andreas loading sequence extra breathing room (~8.5s total)
    const remainingMs = Math.max(0, MIN_LOADING_MS - (performance.now() - bootStart));
    if (remainingMs > 300) {
      const gtaStages = [
        { pct: 79, text: 'Preparando Plaza de Armas y centro histórico...' },
        { pct: 86, text: 'Sincronizando Convento San Francisco y Cerro...' },
        { pct: 93, text: 'Cargando Población Villa La Granja y barrios...' },
        { pct: 98, text: 'Afinando iluminación de hora dorada en el Biobío...' },
      ];
      const stepDelay = remainingMs / gtaStages.length;
      for (const st of gtaStages) {
        fill.style.width = `${st.pct}%`;
        status.textContent = st.text;
        await new Promise((r) => setTimeout(r, stepDelay));
      }
    }

    const osmCount = this.world.osmCity?.data?.buildings?.length || 0;
    fill.style.width = '100%';
    status.textContent = `¡Mulchén 1:1 listo! 387 calles, 48 hitos y ${osmCount.toLocaleString('es-CL')} edificios.`;
    menuActions.classList.remove('hidden');
    this.loadingScreen.setReady();

    const beginGame = () => {
      if (this.started) return;
      this.audio.init();
      this.loadingScreen.dismiss();
      document.getElementById('hud').classList.remove('hidden');
      this.started = true;
    };

    startBtn.addEventListener('click', beginGame);
    window.addEventListener(
      'keydown',
      (e) => {
        if (!this.started && (e.code === 'Enter' || e.code === 'Space')) {
          e.preventDefault();
          beginGame();
        }
      },
      { once: false }
    );

    // Stream 27 real Blender 3D landmarks asynchronously
    const streamBadge = document.getElementById('stream-badge');
    this.world.onCerroConventoReady = (cerro) => {
      if (cerro?.cannons) {
        cerro.cannons.audio = this.audio;
        cerro.cannons.traffic = this.traffic;
        cerro.cannons.onImpact = (dist) => {
          this.showToast(`💥 ¡Impacto de cañón a ${dist} m!`);
        };
      }
    };
    this.world
      .streamLandmarks((loaded, total) => {
        if (streamBadge) {
          streamBadge.textContent = loaded >= total ? `3D: ${loaded} / ${total} ✓` : `3D: ${loaded} / ${total}...`;
        }
      })
      .then(() => {
        // Log full Three.js render & memory stats once all landmarks, streets & OSM city are loaded
        setTimeout(() => {
          console.log('[Mulchén 3D] renderer.info.render:', { ...this.renderer.info.render });
          console.log('[Mulchén 3D] renderer.info.memory:', { ...this.renderer.info.memory });
        }, 500);
      });

    this.animate();
  }

  getActivePosition() {
    if (this.activePlane) return this.activePlane.position;
    return this.isDriving && this.activeCar ? this.activeCar.position : this.player.position;
  }

  getActiveYaw() {
    if (this.activePlane) return this.activePlane.yaw;
    return this.isDriving && this.activeCar ? this.activeCar.yaw : this.player.yaw;
  }

  cycleTime() {
    const names = this.env.getPresetNames();
    const nextName = names[(this.env.timeIndex + 1) % names.length];
    this.pipeline.applyPreset(nextName);
    const p = this.env.getTimeName();
    document.getElementById('time-pill').textContent = p;
    (this.activeCar || this.car).setLights(this.env.isNight());
    return p;
  }

  cycleWeather() {
    const w = this.env.cycleWeather(this.world.waterMaterial);
    document.getElementById('weather-pill').textContent = w;
    this.showToast(`Clima: ${w}`);
    return w;
  }

  toggleVehicle() {
    if (this.activeCannon) {
      this.world.cerroConvento?.cannons?.exit();
      this.activeCannon = null;
      this.camDistance = 8.0;
      this._updateModeHUD();
      return;
    }

    if (this.activePlane) {
      const groundY = this.world.getElevation(this.activePlane.position.x, this.activePlane.position.z);
      const agl = this.activePlane.position.y - groundY;
      if (!this.activePlane.grounded && agl > 12) {
        this.showToast('✈️ Aterriza antes de bajar (↓ bajar · S frenar)');
        return;
      }
      this.player.position.copy(this.activePlane.getExitPosition(this.world));
      this.activePlane = null;
      this.player.group.visible = true;
      this.camDistance = 8.0;
      this._updateModeHUD();
      return;
    }

    if (this.isDriving && this.activeCar) {
      const exiting = this.activeCar;
      this.isDriving = false;
      this.activeCar = null;
      this.player.position.copy(exiting.getExitPosition(this.world));
      if (exiting !== this.car) {
        this.traffic.releaseVehicle(exiting);
      }
      this.player.group.visible = true;
      this.camDistance = 8.0;
    } else {
      const nearCannon = this.world.cerroConvento?.cannons?.getNearest(this.player.position, 3.2);
      if (nearCannon) {
        this.world.cerroConvento.cannons.enter(nearCannon);
        this.activeCannon = nearCannon;
        this.showToast(`💥 ${nearCannon.name}: A/D Girar · W/S Elevar · ESPACIO Disparar · E Salir`);
        this._updateModeHUD();
        return;
      }

      const nearPlane = this.aircraft.getNearestPlane(this.player.position, 8.0);
      const distStarter = this.player.position.distanceTo(this.car.position);
      const nearTraffic = this.traffic.getNearestVehicle(this.player.position, 6.8);
      const distTraffic = nearTraffic ? this.player.position.distanceTo(nearTraffic.position) : Infinity;

      if (nearPlane) {
        this.activePlane = nearPlane;
        this.player.group.visible = false;
        this.camDistance = 17.5;
        this.showToast(`✈️ ${nearPlane.name}: W/S Empuje · A/D Virar · ↑/↓ Subir/Bajar`);
      } else if (distStarter <= 5.5 && distStarter <= distTraffic) {
        this.isDriving = true;
        this.activeCar = this.car;
        this.player.group.visible = false;
        this.camDistance = 10.5;
      } else if (nearTraffic) {
        this.traffic.takeControlOfVehicle(nearTraffic);
        this.isDriving = true;
        this.activeCar = nearTraffic;
        this.player.group.visible = false;
        this.camDistance = 10.8;
        this.showToast(`🚗 Conduciendo ${nearTraffic.label}`);
      }
    }
    this._updateModeHUD();
  }

  tryTalkNPC() {
    if (this.isDriving) return;
    const npc = this.npcSystem.getNearestInteractable(this.player.position, 4.8);
    if (!npc) return;
    const state = this.npcSystem.startDialogue(npc);
    this._renderDialogue(state);
  }

  _renderDialogue(state) {
    const box = document.getElementById('dialogue-box');
    if (!state) {
      box.classList.add('hidden');
      return;
    }
    document.getElementById('dlg-name').textContent = state.name;
    document.getElementById('dlg-role').textContent = state.role;
    document.getElementById('dlg-page').textContent = `${state.index} / ${state.total}`;
    document.getElementById('dlg-text').textContent = state.text;
    box.classList.remove('hidden');
  }

  cycleCamera() {
    this.camMode = (this.camMode + 1) % CAMERA_MODES.length;
    document.getElementById('camera-badge').textContent = `C · ${CAMERA_MODES[this.camMode]}`;
  }

  setWaypoint(wx, wz, label) {
    this.exploration.setWaypoint(wx, wz, label, (x, z) => this.world.getElevation(x, z));
    document.getElementById('waypoint-banner').classList.remove('hidden');
    this.showToast(`Ruta marcada: ${label}`);
  }

  teleportTo(wx, wz, label) {
    if (this.activeCannon) {
      this.world.cerroConvento?.cannons?.exit();
      this.activeCannon = null;
      this._updateModeHUD();
    }
    const gy = this.world.getElevation(wx, wz);
    const walkY = this.world.getWalkableHeight ? this.world.getWalkableHeight(wx, wz, gy + 24) : -Infinity;
    const topY = Math.max(gy + 0.06, walkY);
    if (this.activePlane) {
      this.activePlane.position.set(wx, topY, wz);
      this.activePlane.speed = 0;
      this.activePlane.throttle = 0;
      this.activePlane.grounded = true;
      this.activePlane.pitch = 0;
      this.activePlane.roll = 0;
      this.activePlane._applyOrientation();
    } else if (this.isDriving && this.activeCar) {
      // Snap driving fast-travel cleanly onto the nearest paved street (never inside building facades!)
      const carPt = this.world.getNearestRoadPoint(wx, wz);
      const cy = this.world.getElevation(carPt.x, carPt.z);
      this.activeCar.position.set(carPt.x, cy + 0.06, carPt.z);
      this.activeCar.speed = 0;
    } else {
      this.player.position.set(wx, topY, wz);
      // Always snap car onto the nearest paved street slightly offset from player (never inside fences!)
      const carPt = this.world.getNearestRoadPoint(wx + 6, wz + 6);
      const cy = this.world.getElevation(carPt.x, carPt.z);
      this.car.position.set(carPt.x, cy + 0.05, carPt.z);
      this.car.speed = 0;
    }
    this.showToast(`Viaje rápido: ${label}`);
  }

  showToast(text) {
    const el = document.getElementById('landmark-toast');
    el.textContent = text;
    el.classList.remove('hidden');
    this.toastTimer = 4.2;
  }

  _updateModeHUD() {
    const pill = document.getElementById('mode-pill');
    const speedo = document.getElementById('speedo-panel');
    const unitEl = speedo.querySelector('.speed-unit');
    if (this.activeCannon) {
      pill.textContent = 'ARTILLERÍA · CAÑÓN';
      pill.classList.add('driving');
      speedo.classList.remove('hidden');
      if (unitEl) unitEl.textContent = 'ALCANCE';
    } else if (this.activePlane) {
      pill.textContent = 'VOLANDO AVIÓN';
      pill.classList.add('driving');
      speedo.classList.remove('hidden');
      if (unitEl) unitEl.textContent = 'KM/H';
    } else if (this.isDriving && this.activeCar) {
      pill.textContent = this.activeCar.label ? `CONDUCIENDO: ${this.activeCar.label.toUpperCase()}` : 'CONDUCIENDO AUTO';
      pill.classList.add('driving');
      speedo.classList.remove('hidden');
      if (unitEl) unitEl.textContent = 'KM/H';
    } else {
      pill.textContent = 'A PIE';
      pill.classList.remove('driving');
      speedo.classList.add('hidden');
    }
  }

  _updateCamera(dt, elapsed) {
    // Live scenic orbit camera over Plaza de Armas during Main Menu
    if (!this.started) {
      const a = elapsed * 0.14;
      const baseY = this.world.getElevation(0, 0);
      this.camera.position.set(Math.cos(a) * 68, baseY + 26, Math.sin(a) * 68);
      this.camera.lookAt(0, baseY + 5, 10);
      return;
    }

    const pos = this.getActivePosition();
    const cannons = this.world.cerroConvento?.cannons;

    if (this.activeCannon && cannons) {
      const pose = cannons.getOperatorPose(this.activeCannon);
      this._camTarget.set(
        pose.muzzle.x - pose.dirX * 4.4,
        pose.muzzle.y + 1.55,
        pose.muzzle.z - pose.dirZ * 4.4
      );
      this._camLook.set(
        pose.muzzle.x + pose.dir.x * 32,
        pose.muzzle.y + pose.dir.y * 18,
        pose.muzzle.z + pose.dir.z * 32
      );
      this.camera.position.lerp(this._camTarget, Math.min(1, dt * 8));
      if (cannons.shake > 0.001) {
        const s = cannons.shake * 0.45;
        this.camera.position.x += (Math.random() - 0.5) * s;
        this.camera.position.y += (Math.random() - 0.5) * s;
        this.camera.position.z += (Math.random() - 0.5) * s;
      }
      this.camera.lookAt(this._camLook);
      return;
    }

    if (this.camMode === 1) {
      if (this.activePlane) {
        const yaw = this.activePlane.yaw;
        const pitch = this.activePlane.pitch;
        this._camTarget.set(pos.x + Math.sin(yaw) * 0.9, pos.y + 1.85, pos.z + Math.cos(yaw) * 0.9);
        this._camLook.set(
          pos.x + Math.sin(yaw) * Math.cos(pitch) * 45,
          pos.y + 1.8 + Math.sin(pitch) * 45,
          pos.z + Math.cos(yaw) * Math.cos(pitch) * 45
        );
        this.camera.position.lerp(this._camTarget, Math.min(1, dt * 18));
        this.camera.lookAt(this._camLook);
      } else if (this.isDriving && this.activeCar) {
        const yaw = this.activeCar.yaw;
        this._camTarget.set(pos.x + Math.sin(yaw) * 0.4, pos.y + 1.55, pos.z + Math.cos(yaw) * 0.4);
        this._camLook.set(pos.x + Math.sin(yaw) * 24, pos.y + 1.2, pos.z + Math.cos(yaw) * 24);
        this.camera.position.lerp(this._camTarget, Math.min(1, dt * 18));
        this.camera.lookAt(this._camLook);
      } else {
        const yaw = this.camYaw;
        this._camTarget.set(pos.x, pos.y + 1.68, pos.z);
        this._camLook.set(
          pos.x - Math.sin(yaw) * 20,
          pos.y + 1.68 - Math.sin(this.camPitch) * 10,
          pos.z - Math.cos(yaw) * 20
        );
        this.camera.position.lerp(this._camTarget, Math.min(1, dt * 18));
        this.camera.lookAt(this._camLook);
      }
      return;
    }

    if (this.camMode === 2) {
      this._camTarget.set(pos.x, pos.y + 85, pos.z + 45);
      this.camera.position.lerp(this._camTarget, Math.min(1, dt * 5));
      this.camera.lookAt(pos.x, pos.y, pos.z);
      return;
    }

    if (this.activePlane && !this.isPointerDragging) {
      const desiredYaw = this.activePlane.yaw + Math.PI;
      let diff = desiredYaw - this.camYaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      this.camYaw += diff * Math.min(1, dt * 4.2);
    } else if (this.isDriving && this.activeCar && !this.isPointerDragging && Math.abs(this.activeCar.speed) > 0.6) {
      const desiredYaw = this.activeCar.yaw + Math.PI;
      let diff = desiredYaw - this.camYaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      this.camYaw += diff * Math.min(1, dt * 3.8);
    }

    const dist = this.activePlane ? Math.max(14, this.camDistance) + this.activePlane.speed * 0.08 : this.camDistance;
    const hDist = Math.cos(this.camPitch) * dist;
    const vDist = Math.sin(this.camPitch) * dist + (this.activePlane ? 3.8 : this.isDriving ? 2.4 : 1.9);

    const cx = pos.x + Math.sin(this.camYaw) * hDist;
    const cz = pos.z + Math.cos(this.camYaw) * hDist;
    // Camera terrain collision avoidance (never clips under hills!)
    const minCamY = this.world.getElevation(cx, cz) + 1.2;
    const cy = Math.max(minCamY, pos.y + vDist);

    this._camTarget.set(cx, cy, cz);
    const camSmooth = 1 - Math.exp(-12 * dt);
    this.camera.position.lerp(this._camTarget, camSmooth);
    if (cannons && cannons.shake > 0.001) {
      const s = cannons.shake * 0.35;
      this.camera.position.x += (Math.random() - 0.5) * s;
      this.camera.position.y += (Math.random() - 0.5) * s;
      this.camera.position.z += (Math.random() - 0.5) * s;
    }
    this.camera.lookAt(pos.x, pos.y + (this.isDriving ? 1.2 : 1.5), pos.z);
  }

  _updateHUD(dt) {
    const pos = this.getActivePosition();

    // Performance diagnostics (FPS + Draw Calls + Triangles + VRAM Geometries/Textures)
    this.fpsFrames++;
    this.fpsAccum += dt;
    if (this.fpsAccum >= 0.5) {
      const fps = Math.round(this.fpsFrames / this.fpsAccum);
      const { calls, triangles } = this.renderer.info.render;
      const { geometries, textures } = this.renderer.info.memory;
      if (this.showPerf) {
        const trisLabel =
          triangles >= 1_000_000
            ? `${(triangles / 1_000_000).toFixed(2)}M`
            : `${Math.round(triangles / 1000)}k`;
        document.getElementById('perf-badge').textContent =
          `${fps} FPS · ${calls} calls · ${trisLabel} tris · ${geometries} geo · ${textures} tex`;
      }
      this.fpsFrames = 0;
      this.fpsAccum = 0;
    }

    if (this.activeCannon) {
      const cannons = this.world.cerroConvento?.cannons;
      const range = cannons?.previewRange ?? 0;
      const elev = Math.round(cannons?.getElevationDeg(this.activeCannon) ?? 0);
      document.getElementById('speed-value').textContent = `${range}m`;
      document.getElementById('gear-label').textContent = `ELEV ${elev}°`;
      document.getElementById('lights-label').textContent =
        this.activeCannon.cooldown > 0 ? 'RECARGANDO...' : 'LISTO [ESPACIO]';
    } else if (this.activePlane) {
      const kmh = Math.round(Math.abs(this.activePlane.speed) * 3.6);
      const agl = Math.max(0, Math.round(this.activePlane.position.y - this.world.getElevation(pos.x, pos.z)));
      const thr = Math.round(this.activePlane.throttle * 100);
      document.getElementById('speed-value').textContent = kmh;
      document.getElementById('gear-label').textContent = `ALT ${agl}m`;
      document.getElementById('lights-label').textContent = `MOTOR ${thr}%`;
    } else if (this.isDriving && this.activeCar) {
      const kmh = Math.round(Math.abs(this.activeCar.speed) * 3.6);
      document.getElementById('speed-value').textContent = kmh;
      const gear = this.activeCar.speed < -0.2 ? 'R' : kmh < 2 ? 'N' : kmh < 25 ? '1' : kmh < 50 ? '2' : kmh < 78 ? '3' : '4';
      document.getElementById('gear-label').textContent = `MARCHA ${gear}`;
      document.getElementById('lights-label').textContent = this.activeCar.lightsOn ? 'LUCES ON' : 'LUCES OFF';
    }

    // Context-sensitive interaction prompt (NPC, Airplane, Starter Car, or ANY Traffic Car!)
    const promptEl = document.getElementById('interact-prompt');
    if (this.npcSystem.activeDialogue) {
      promptEl.classList.add('hidden');
    } else if (!this.isDriving && !this.activePlane && !this.activeCannon) {
      const nearCannon = this.world.cerroConvento?.cannons?.getNearest(this.player.position, 3.2);
      const npc = this.npcSystem.getNearestInteractable(this.player.position, 4.8);
      const nearPlane = this.aircraft.getNearestPlane(this.player.position, 8.0);
      const distStarter = this.player.position.distanceTo(this.car.position);
      const nearTraffic = this.traffic.getNearestVehicle(this.player.position, 6.8);
      const distTraffic = nearTraffic ? this.player.position.distanceTo(nearTraffic.position) : Infinity;

      if (nearCannon) {
        promptEl.classList.remove('hidden');
        document.getElementById('interact-key').textContent = 'E';
        document.getElementById('interact-text').textContent = `Usar ${nearCannon.name}`;
      } else if (npc) {
        promptEl.classList.remove('hidden');
        document.getElementById('interact-key').textContent = 'F';
        document.getElementById('interact-text').textContent = `Hablar con ${npc.name}`;
      } else if (nearPlane) {
        promptEl.classList.remove('hidden');
        document.getElementById('interact-key').textContent = 'E';
        document.getElementById('interact-text').textContent = `Subir a ${nearPlane.name}`;
      } else if (distStarter <= 5.5 && distStarter <= distTraffic) {
        promptEl.classList.remove('hidden');
        document.getElementById('interact-key').textContent = 'E';
        document.getElementById('interact-text').textContent = 'Subir al Auto';
      } else if (nearTraffic) {
        promptEl.classList.remove('hidden');
        document.getElementById('interact-key').textContent = 'E';
        const verb = Math.abs(nearTraffic.speed) > 0.6 ? 'Detener y conducir' : 'Conducir';
        document.getElementById('interact-text').textContent = `${verb} ${nearTraffic.label}`;
      } else {
        promptEl.classList.add('hidden');
      }
    } else {
      promptEl.classList.add('hidden');
    }

    if (this.toastTimer > 0) {
      this.toastTimer -= dt;
      if (this.toastTimer <= 0) document.getElementById('landmark-toast').classList.add('hidden');
    }

    this.hudTimer += dt;
    if (this.hudTimer >= 0.2) {
      this.hudTimer = 0;
      const gpsEl = document.getElementById('gps-coords');
      if (gpsEl) {
        const gps = this.world.gpsFromXZ(pos.x, pos.z);
        const alt = Math.round(this.world.getAltitudeASL(pos.x, pos.z));
        gpsEl.textContent = `${gps.lat.toFixed(5)}, ${gps.lon.toFixed(5)} · ${alt}m`;
      }
      document.getElementById('street-name').textContent = this.world.getNearestStreet(pos.x, pos.z);

      const { landmark, distance } = this.world.getNearestLandmark(pos.x, pos.z);
      if (landmark) {
        document.getElementById('landmark-near').textContent = `${landmark.name} · a ${Math.round(distance)} m`;
      }

      if (this.exploration.waypoint) {
        const wp = this.exploration.waypoint;
        const dist = Math.round(Math.hypot(pos.x - wp.x, pos.z - wp.z));
        document.getElementById('waypoint-text').textContent = `📍 Ruta: ${wp.label} (${dist} m)`;
      }
    }
  }

  animate() {
    requestAnimationFrame(() => this.animate());
    const dt = Math.min(0.05, this.clock.getDelta());
    const elapsed = this.clock.elapsedTime;

    const canMove = this.started && !this.paused && !this.skinsOpen && !this.mapUI.isOpen && !this.npcSystem.activeDialogue;

    if (canMove) {
      if (this.activeCannon) {
        const cannons = this.world.cerroConvento?.cannons;
        if (cannons) {
          cannons.control(dt, this.keys);
          const pose = cannons.getOperatorPose(this.activeCannon);
          const gy = Math.max(
            this.world.getElevation(pose.x, pose.z) + 0.06,
            this.world.getWalkableHeight(pose.x, pose.z, this.player.position.y + 1.5)
          );
          this.player.position.set(pose.x, gy, pose.z);
          this.player.yaw = pose.yaw;
          this.player.group.rotation.y = pose.yaw;
          this.player.isMoving = false;
        }
        this.car.update(dt, this.keys, this.world, false, this.traffic);
        this.aircraft.update(dt, elapsed, this.keys, null);
      } else if (this.activePlane) {
        this.aircraft.update(dt, elapsed, this.keys, this.activePlane);
        this.player.position.copy(this.activePlane.position);
        this.car.update(dt, this.keys, this.world, false, this.traffic);
      } else if (this.isDriving && this.activeCar) {
        if (this.activeCar === this.car) {
          this.car.update(dt, this.keys, this.world, true, this.traffic);
        } else {
          this.traffic.updatePlayerVehicle(this.activeCar, dt, this.keys, this.world, this.car);
          this.car.update(dt, this.keys, this.world, false, this.traffic);
        }
        this.player.position.copy(this.activeCar.position);
        this.aircraft.update(dt, elapsed, this.keys, null);
      } else {
        this.player.update(dt, this.keys, this.camYaw, this.world, this.traffic);
        this.car.update(dt, this.keys, this.world, false, this.traffic);
        this.aircraft.update(dt, elapsed, this.keys, null);
      }
    } else if (!this.paused) {
      this.aircraft.update(dt, elapsed, {}, null);
    }

    const pos = this.getActivePosition();

    this.env.petals.visible = this.camMode !== 2 && !this.activePlane;
    this.env.update(dt, elapsed, pos, this.world.waterMaterial);
    this.world.update(dt, elapsed, this.env.isNight(), pos);
    this.npcSystem.update(dt, elapsed, pos);
    if (!this.paused) {
      this.traffic.update(
        dt,
        pos,
        this.isDriving || this.activePlane ? null : this.player.position,
        this.activeCar ? this.activeCar.position : this.car.position,
        this.env.isNight()
      );
    }

    if (this.started && !this.paused) {
      this.exploration.update(dt, elapsed, pos, {
        onDiscoverLandmark: (lm, count, total) => {
          document.getElementById('discovered-badge').textContent = `🏛 ${count} / ${total}`;
          this.showToast(`¡DESCUBIERTO! ${lm.name}`);
          this.audio.playChime('discover');
        },
        onCollectStar: (star, count, total) => {
          document.getElementById('stars-badge').textContent = `★ ${count} / ${total}`;
          this.showToast(`★ ${star.name} (${count}/${total})`);
          this.audio.playChime('star');
        },
        onArriveWaypoint: (label) => {
          document.getElementById('waypoint-banner').classList.add('hidden');
          this.showToast(`✓ Llegaste a ${label}`);
          this.audio.playChime('discover');
        },
      });

      this.audio.update(dt, {
        isDriving: this.isDriving || !!this.activePlane,
        carSpeed: this.activePlane ? this.activePlane.speed * 0.7 : (this.activeCar ? this.activeCar.speed : this.car.speed),
        isWalking: !this.activePlane && this.player.isMoving && this.player.onGround,
        isSprinting: this.player.isSprinting,
        isNight: this.env.isNight(),
        weatherIndex: this.env.weatherIndex,
      });

      this._updateHUD(dt);
      this.minimapTimer += dt;
      if (this.minimapTimer >= 0.05 || this.mapUI.isOpen) {
        this.minimapTimer = 0;
        this.mapUI.update(
          pos,
          this.getActiveYaw(),
          this.car.position,
          this.isDriving || !!this.activePlane,
          this.exploration.waypoint,
          this.traffic.getVehicleStates(),
          this.aircraft.planes
        );
      }
    }

    this._updateCamera(dt, elapsed);

    // On-demand shadow map refresh (avoids full 2048x2048 shadow pass every frame when static)
    this._shadowTimer += dt;
    const movedForShadow = pos.distanceToSquared(this._lastShadowPos) > 0.25;
    if (movedForShadow || this._shadowTimer >= 0.05) {
      this.renderer.shadowMap.needsUpdate = true;
      this._lastShadowPos.copy(pos);
      this._shadowTimer = 0;
    }

    this.pipeline.render();
  }
}

window.__mulchen = new MulchenGame();
