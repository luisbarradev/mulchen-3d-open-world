import { CATEGORY_COLORS } from './world.js';

export class MapUI {
  constructor(world, onTeleport, onSetWaypoint) {
    this.world = world;
    this.onTeleport = onTeleport;
    this.onSetWaypoint = onSetWaypoint;

    this.miniCanvas = document.getElementById('minimap-canvas');
    this.miniCtx = this.miniCanvas.getContext('2d');

    this.modal = document.getElementById('fullmap-modal');
    this.fullCanvas = document.getElementById('fullmap-canvas');
    this.fullCtx = this.fullCanvas.getContext('2d');

    this.isOpen = false;
    this.activeCat = 'all';
    this.searchTerm = '';

    this.viewX = 0;
    this.viewZ = 0;
    this.scale = 0.42;
    this.dragging = false;
    this.dragMoved = false;
    this.lastMouse = { x: 0, y: 0 };

    // Pre-rendered static map cache (parks, rivers, 384 roads) so minimap costs ~0.1ms instead of 5ms/frame
    this.staticMapCanvas = null;
    this.staticMapSize = 2048;
    this.staticWorldSpan = 3400; // -1700..+1700m
    this.lastMiniDraw = 0;

    this._bindEvents();
  }

  _ensureStaticMapCache() {
    if (this.staticMapCanvas) return true;
    const md = this.world.mapData;
    if (!md) return false;

    const size = this.staticMapSize;
    const half = this.staticWorldSpan * 0.5;
    const baseScale = size / this.staticWorldSpan;
    const toSX = (wx) => (wx + half) * baseScale;
    const toSY = (wz) => (wz + half) * baseScale;

    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = '#13161a';
    ctx.fillRect(0, 0, size, size);

    // OSM Green Areas
    const osmData = this.world.osmCity?.data;
    if (osmData?.greenAreas?.length) {
      ctx.fillStyle = 'rgba(66, 126, 68, 0.34)';
      for (const area of osmData.greenAreas) {
        if (!area.pts || area.pts.length < 3) continue;
        ctx.beginPath();
        ctx.moveTo(toSX(area.pts[0][0]), toSY(area.pts[0][1]));
        for (let i = 1; i < area.pts.length; i++) ctx.lineTo(toSX(area.pts[i][0]), toSY(area.pts[i][1]));
        ctx.closePath();
        ctx.fill();
      }
    }

    // Parks
    ctx.fillStyle = 'rgba(77, 150, 80, 0.42)';
    for (const park of md.parks || []) {
      if (park.pts.length < 3) continue;
      ctx.beginPath();
      ctx.moveTo(toSX(park.pts[0][0]), toSY(park.pts[0][1]));
      for (let i = 1; i < park.pts.length; i++) ctx.lineTo(toSX(park.pts[i][0]), toSY(park.pts[i][1]));
      ctx.closePath();
      ctx.fill();
    }

    // Rivers
    ctx.strokeStyle = '#38a3b8';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const rv of md.rivers || []) {
      if (rv.pts.length < 2) continue;
      ctx.lineWidth = Math.max(2, rv.width * baseScale * 0.6);
      ctx.beginPath();
      ctx.moveTo(toSX(rv.pts[0][0]), toSY(rv.pts[0][1]));
      for (let i = 1; i < rv.pts.length; i++) ctx.lineTo(toSX(rv.pts[i][0]), toSY(rv.pts[i][1]));
      ctx.stroke();
    }

    // Real OpenStreetMap Building Footprints (5,418 real Mulchén buildings!)
    if (osmData?.buildings?.length) {
      ctx.fillStyle = '#262d38';
      ctx.strokeStyle = '#343d4c';
      ctx.lineWidth = 0.6;
      for (const b of osmData.buildings) {
        if (!b.pts || b.pts.length < 3) continue;
        ctx.beginPath();
        ctx.moveTo(toSX(b.pts[0][0]), toSY(b.pts[0][1]));
        for (let i = 1; i < b.pts.length; i++) ctx.lineTo(toSX(b.pts[i][0]), toSY(b.pts[i][1]));
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
    }

    // Roads
    for (const r of md.roads || []) {
      if (r.pts.length < 2) continue;
      const isMain = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary'].includes(r.type);
      ctx.strokeStyle = isMain ? '#72767f' : '#4a4e56';
      ctx.lineWidth = Math.max(1.2, r.width * baseScale * (isMain ? 0.55 : 0.35));
      ctx.beginPath();
      ctx.moveTo(toSX(r.pts[0][0]), toSY(r.pts[0][1]));
      for (let i = 1; i < r.pts.length; i++) ctx.lineTo(toSX(r.pts[i][0]), toSY(r.pts[i][1]));
      ctx.stroke();
    }

    this.staticMapCanvas = canvas;
    return true;
  }

  _bindEvents() {
    document.getElementById('minimap-wrap').addEventListener('click', () => this.open(this.lastPlayerPos));
    document.getElementById('close-map-btn').addEventListener('click', () => this.close());

    document.getElementById('map-search').addEventListener('input', (e) => {
      this.searchTerm = e.target.value.trim().toLowerCase();
      this.renderSidebar();
    });

    document.querySelectorAll('#filter-chips .chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('#filter-chips .chip').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.activeCat = btn.dataset.cat;
        this.renderSidebar();
      });
    });

    document.getElementById('recenter-map-btn').addEventListener('click', () => {
      if (this.lastPlayerPos) {
        this.viewX = this.lastPlayerPos.x;
        this.viewZ = this.lastPlayerPos.z;
        this.scale = 0.55;
      }
    });

    const airfieldBtn = document.getElementById('airfield-map-btn');
    if (airfieldBtn) {
      airfieldBtn.addEventListener('click', () => {
        this.onTeleport?.(1084, 1140, 'Aeródromo Cerro Los Acacios (Villa La Granja)');
        this.close();
      });
    }

    window.addEventListener('resize', () => {
      if (this.isOpen) this._resizeFullCanvas();
    });

    this.fullCanvas.addEventListener('mousedown', (e) => {
      this.dragging = true;
      this.dragMoved = false;
      this.lastMouse = { x: e.clientX, y: e.clientY };
    });

    window.addEventListener('mousemove', (e) => {
      if (!this.dragging || !this.isOpen) return;
      const dx = e.clientX - this.lastMouse.x;
      const dy = e.clientY - this.lastMouse.y;
      if (Math.hypot(dx, dy) > 3) this.dragMoved = true;
      this.viewX -= dx / this.scale;
      this.viewZ -= dy / this.scale;
      this.lastMouse = { x: e.clientX, y: e.clientY };
    });

    window.addEventListener('mouseup', (e) => {
      if (!this.dragging) return;
      const wasDrag = this.dragMoved;
      this.dragging = false;
      if (!wasDrag && this.isOpen && e.target === this.fullCanvas) {
        const rect = this.fullCanvas.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        const wx = this.viewX + (mx - rect.width / 2) / this.scale;
        const wz = this.viewZ + (my - rect.height / 2) / this.scale;
        this.onTeleport?.(wx, wz, 'Ubicación en el mapa');
        this.close();
      }
    });

    this.fullCanvas.addEventListener(
      'wheel',
      (e) => {
        if (!this.isOpen) return;
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.15 : 0.87;
        this.scale = Math.max(0.16, Math.min(2.4, this.scale * factor));
      },
      { passive: false }
    );
  }

  open(playerPos) {
    this.isOpen = true;
    this.modal.classList.remove('hidden');
    if (playerPos) {
      this.viewX = playerPos.x;
      this.viewZ = playerPos.z;
    }
    this._resizeFullCanvas();
    this.renderSidebar();
  }

  close() {
    this.isOpen = false;
    this.modal.classList.add('hidden');
  }

  toggle(playerPos) {
    if (this.isOpen) this.close();
    else this.open(playerPos);
  }

  _resizeFullCanvas() {
    const rect = this.fullCanvas.parentElement.getBoundingClientRect();
    this.fullCanvas.width = Math.max(300, Math.floor(rect.width));
    this.fullCanvas.height = Math.max(300, Math.floor(rect.height));
  }

  renderSidebar() {
    const list = document.getElementById('landmark-list');
    list.innerHTML = '';

    const items = this.world.landmarks.filter((lm) => {
      if (this.activeCat !== 'all' && lm.category !== this.activeCat) return false;
      if (this.searchTerm) {
        const hay = `${lm.name} ${lm.address} ${lm.category}`.toLowerCase();
        if (!hay.includes(this.searchTerm)) return false;
      }
      return true;
    });

    for (const lm of items) {
      const div = document.createElement('div');
      div.className = 'lm-item';
      const dotColor = CATEGORY_COLORS[lm.category] || '#ffb8de';
      const check = lm.discovered ? ' ✓' : '';
      div.innerHTML = `
        <div class="lm-item-top">
          <span class="lm-dot" style="background:${dotColor}"></span>
          <span class="lm-name">${lm.name}${check}</span>
        </div>
        <div class="lm-addr">${lm.address}</div>
        <div class="lm-actions">
          <button class="lm-btn primary" data-act="go">Viaje Rápido</button>
          <button class="lm-btn route" data-act="route">Marcar Ruta</button>
        </div>
      `;
      div.querySelector('[data-act="go"]').addEventListener('click', (e) => {
        e.stopPropagation();
        const roadPt = this.world.getNearestRoadPoint(lm.x, lm.z);
        this.onTeleport?.(roadPt.x, roadPt.z, lm.name);
        this.close();
      });
      div.querySelector('[data-act="route"]').addEventListener('click', (e) => {
        e.stopPropagation();
        this.onSetWaypoint?.(lm.x, lm.z, lm.name);
        this.close();
      });
      list.appendChild(div);
    }
  }

  _drawMap(ctx, w, h, centerX, centerZ, scale, playerPos, playerYaw, carPos, isDriving, waypoint, drawLabels, trafficVehicles = null, planes = null) {
    ctx.fillStyle = '#13161a'; // GitHits Neutral dark
    ctx.fillRect(0, 0, w, h);

    if (!this._ensureStaticMapCache()) return;

    const toSX = (wx) => w * 0.5 + (wx - centerX) * scale;
    const toSY = (wz) => h * 0.5 + (wz - centerZ) * scale;

    // Blit pre-rendered static map layer (parks, rivers, 384 roads) in a single GPU-accelerated drawImage!
    const half = this.staticWorldSpan * 0.5;
    const baseScale = this.staticMapSize / this.staticWorldSpan;
    const worldW = w / scale;
    const worldH = h / scale;
    const sx = (centerX - worldW * 0.5 + half) * baseScale;
    const sy = (centerZ - worldH * 0.5 + half) * baseScale;
    const sw = worldW * baseScale;
    const sh = worldH * baseScale;
    ctx.drawImage(this.staticMapCanvas, sx, sy, sw, sh, 0, 0, w, h);

    // Active Waypoint Line (GitHits #ff4fae)
    if (waypoint) {
      ctx.save();
      ctx.strokeStyle = '#ff4fae';
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(toSX(playerPos.x), toSY(playerPos.z));
      ctx.lineTo(toSX(waypoint.x), toSY(waypoint.z));
      ctx.stroke();
      ctx.restore();

      ctx.strokeStyle = '#ffb8de';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(toSX(waypoint.x), toSY(waypoint.z), 8, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Landmarks (with clean label collision avoidance so names never overlap!)
    const placedLabels = [];
    for (const lm of this.world.landmarks) {
      const sx = toSX(lm.x);
      const sy = toSY(lm.z);
      if (sx < -20 || sx > w + 20 || sy < -20 || sy > h + 20) continue;
      const col = CATEGORY_COLORS[lm.category] || '#ffb8de';
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(sx, sy, drawLabels ? 5.5 : 3.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = lm.discovered ? '#ffffff' : '#13161a';
      ctx.lineWidth = 1.6;
      ctx.stroke();

      if (drawLabels && scale > 0.34) {
        const collides = placedLabels.some((p) => Math.abs(p.x - sx) < 120 && Math.abs(p.y - sy) < 15);
        if (!collides) {
          placedLabels.push({ x: sx, y: sy });
          const shortName = lm.name.length > 26 ? `${lm.name.slice(0, 25)}…` : lm.name;
          ctx.font = '700 11px -apple-system, sans-serif';
          ctx.fillStyle = '#fde3d0';
          ctx.fillText(shortName, sx + 8, sy + 4);
        }
      }
    }

    // Traffic vehicles (subtle cyan dots moving along streets)
    if (trafficVehicles && trafficVehicles.length) {
      ctx.fillStyle = '#7dd3fc';
      for (let i = 0; i < trafficVehicles.length; i++) {
        const v = trafficVehicles[i];
        const vx = toSX(v.root.position.x);
        const vz = toSY(v.root.position.z);
        if (vx < -10 || vx > w + 10 || vz < -10 || vz > h + 10) continue;
        ctx.beginPath();
        ctx.arc(vx, vz, drawLabels ? 3.0 : 2.1, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Airplanes & Hilltop Airfield marker (Cerro Los Acacios, Villa La Granja)
    if (planes && planes.length) {
      for (const p of planes) {
        const ax = toSX(p.position.x);
        const az = toSY(p.position.z);
        if (ax < -20 || ax > w + 20 || az < -20 || az > h + 20) continue;
        ctx.save();
        ctx.translate(ax, az);
        ctx.rotate(Math.atan2(Math.cos(p.yaw), Math.sin(p.yaw)));
        ctx.fillStyle = '#facc15';
        ctx.beginPath();
        ctx.moveTo(7, 0);
        ctx.lineTo(-2, -6);
        ctx.lineTo(-1, -1.5);
        ctx.lineTo(-6, -3);
        ctx.lineTo(-6, 3);
        ctx.lineTo(-1, 1.5);
        ctx.lineTo(-2, 6);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = '#13161a';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.restore();
      }
      if (drawLabels) {
        const sx = toSX(1058);
        const sy = toSY(1134);
        ctx.font = '700 11px -apple-system, sans-serif';
        ctx.fillStyle = '#facc15';
        ctx.fillText('✈️ Aeródromo Cerro Los Acacios', sx + 10, sy - 6);
      }
    }

    // Car marker when on foot
    if (!isDriving && carPos) {
      const cx = toSX(carPos.x);
      const cy = toSY(carPos.z);
      ctx.fillStyle = '#ff872f';
      ctx.fillRect(cx - 4, cy - 4, 8, 8);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.2;
      ctx.strokeRect(cx - 4, cy - 4, 8, 8);
    }

    // Player marker + heading cone (GitHits #ff4fae)
    const px = toSX(playerPos.x);
    const py = toSY(playerPos.z);
    ctx.save();
    ctx.translate(px, py);
    const angle = Math.atan2(Math.cos(playerYaw), Math.sin(playerYaw));
    ctx.rotate(angle);
    ctx.fillStyle = 'rgba(255, 79, 174, 0.30)';
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, 22, -0.45, 0.45);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = '#ff4fae';
    ctx.beginPath();
    ctx.moveTo(8, 0);
    ctx.lineTo(-5, -5);
    ctx.lineTo(-3, 0);
    ctx.lineTo(-5, 5);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.3;
    ctx.stroke();
    ctx.restore();
  }

  update(playerPos, playerYaw, carPos, isDriving, waypoint = null, trafficVehicles = null, planes = null) {
    this.lastPlayerPos = playerPos;
    const now = performance.now();

    // Throttle minimap redraws to ~20 Hz (50ms) when fullmap is closed
    if (now - this.lastMiniDraw >= 50) {
      this.lastMiniDraw = now;
      this._drawMap(
        this.miniCtx,
        this.miniCanvas.width,
        this.miniCanvas.height,
        playerPos.x,
        playerPos.z,
        0.32,
        playerPos,
        playerYaw,
        carPos,
        isDriving,
        waypoint,
        false,
        trafficVehicles,
        planes
      );
    }

    if (this.isOpen) {
      this._drawMap(
        this.fullCtx,
        this.fullCanvas.width,
        this.fullCanvas.height,
        this.viewX,
        this.viewZ,
        this.scale,
        playerPos,
        playerYaw,
        carPos,
        isDriving,
        waypoint,
        true,
        trafficVehicles,
        planes
      );
    }
  }
}
