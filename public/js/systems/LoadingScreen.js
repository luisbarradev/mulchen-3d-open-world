/**
 * GTA San Andreas–inspired 2.5D parallax loading screen controller.
 * Cycles through iconic Blender-rendered Mulchén scenes inside a tilted
 * comic-panel frame with counter-moving foreground vehicle cutouts.
 */

const GTA_SLIDES = [
  {
    id: 'plaza-de-armas',
    title: 'PLAZA DE ARMAS',
    subtitle: 'Centro Histórico · Mulchén',
    bg: '/images/loading/01_plaza_de_armas.jpg',
    fg: '/images/loading/fg_frontier.png',
    fgSide: 'right',
    tilt: 'tilt-a',
    panDir: 'left',
  },
  {
    id: 'convento',
    title: 'CONVENTO SAN FRANCISCO',
    subtitle: 'Cerro El Convento · Patrimonio de Mulchén',
    bg: '/images/loading/02_convento.jpg',
    fg: '/images/loading/fg_corolla.png',
    fgSide: 'right',
    tilt: 'tilt-b',
    panDir: 'right',
  },
  {
    id: 'villa-la-granja',
    title: 'POBLACIÓN VILLA LA GRANJA',
    subtitle: 'Sector Norte · Barrios de Mulchén',
    bg: '/images/loading/03_villa_la_granja.jpg',
    fg: '/images/loading/fg_focus.png',
    fgSide: 'left',
    tilt: 'tilt-a',
    panDir: 'left',
  },
  {
    id: 'municipalidad',
    title: 'ILUSTRE MUNICIPALIDAD',
    subtitle: 'Calle Aníbal Pinto · Corazón Cívico',
    bg: '/images/loading/04_municipalidad.jpg',
    fg: '/images/loading/fg_frontier.png',
    fgSide: 'right',
    tilt: 'tilt-b',
    panDir: 'right',
  },
  {
    id: 'quinta-venecia',
    title: 'PARQUE QUINTA VENECIA',
    subtitle: 'Áreas Verdes y Recreación · Mulchén',
    bg: '/images/loading/05_quinta_venecia.jpg',
    fg: '/images/loading/fg_corolla.png',
    fgSide: 'left',
    tilt: 'tilt-a',
    panDir: 'left',
  },
  {
    id: 'plaza-bureo',
    title: 'PLAZA BUREO',
    subtitle: 'Ribera del Río Bureo · Biobío',
    bg: '/images/loading/06_plaza_bureo.jpg',
    fg: '/images/loading/fg_focus.png',
    fgSide: 'right',
    tilt: 'tilt-b',
    panDir: 'right',
  },
];

export class LoadingScreen {
  constructor() {
    this.root = document.getElementById('loading-screen');
    this.stage = document.getElementById('gta-stage');
    this.locTitle = document.getElementById('gta-loc-title');
    this.locSub = document.getElementById('gta-loc-sub');
    this.dotsWrap = document.getElementById('gta-slide-dots');
    this.spinner = document.getElementById('gta-spinner');
    this.audioBtn = document.getElementById('gta-audio-btn');
    this.index = 0;
    this.timer = null;
    this.slideEls = [];
    this.dotEls = [];
    this.active = false;
    this.muted = false;
    this.bgm = null;
    this._unlockHandler = null;

    if (this.stage) {
      this._buildSlides();
      this._preload();
      this._initAudio();
      this.start();
    }
  }

  _initAudio() {
    this.bgm = new Audio('/audio/loading.mp3');
    this.bgm.loop = true;
    this.bgm.volume = 0.55;
    this.bgm.preload = 'auto';

    const updateBtn = () => {
      if (!this.audioBtn) return;
      const isPlaying = this.bgm && !this.bgm.paused && !this.muted;
      this.audioBtn.classList.toggle('muted', !isPlaying);
      this.audioBtn.textContent = isPlaying ? '🔊 MÚSICA' : '🔇 ACTIVAR MÚSICA';
    };

    const tryPlay = () => {
      if (!this.active || this.muted || !this.bgm) return;
      this.bgm
        .play()
        .then(() => {
          updateBtn();
          if (this._unlockHandler) {
            window.removeEventListener('pointerdown', this._unlockHandler);
            window.removeEventListener('keydown', this._unlockHandler);
            this._unlockHandler = null;
          }
        })
        .catch(() => {
          updateBtn();
        });
    };

    // Attempt immediate autoplay; if browser blocks it, unlock on first interaction
    tryPlay();
    this._unlockHandler = () => tryPlay();
    window.addEventListener('pointerdown', this._unlockHandler);
    window.addEventListener('keydown', this._unlockHandler);

    if (this.audioBtn) {
      this.audioBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!this.bgm) return;
        if (this.bgm.paused || this.muted) {
          this.muted = false;
          this.bgm.volume = 0.55;
          tryPlay();
        } else {
          this.muted = true;
          this.bgm.pause();
          updateBtn();
        }
      });
    }
  }

  _fadeOutAudio() {
    if (this._unlockHandler) {
      window.removeEventListener('pointerdown', this._unlockHandler);
      window.removeEventListener('keydown', this._unlockHandler);
      this._unlockHandler = null;
    }
    if (!this.bgm) return;
    const audio = this.bgm;
    if (audio.paused) {
      audio.currentTime = 0;
      return;
    }
    const startVol = audio.volume;
    const steps = 16;
    let step = 0;
    const fade = setInterval(() => {
      step++;
      audio.volume = Math.max(0, startVol * (1 - step / steps));
      if (step >= steps) {
        clearInterval(fade);
        audio.pause();
        audio.currentTime = 0;
      }
    }, 32);
  }

  _preload() {
    for (const s of GTA_SLIDES) {
      const i1 = new Image();
      i1.src = s.bg;
      if (s.fg) {
        const i2 = new Image();
        i2.src = s.fg;
      }
    }
  }

  _buildSlides() {
    this.stage.innerHTML = '';
    if (this.dotsWrap) this.dotsWrap.innerHTML = '';

    GTA_SLIDES.forEach((slide, idx) => {
      const el = document.createElement('div');
      el.className = `gta-slide ${slide.tilt} pan-${slide.panDir}`;
      el.innerHTML = `
        <div class="gta-frame">
          <div class="gta-bg" style="background-image: url('${slide.bg}')"></div>
          <div class="gta-vignette"></div>
        </div>
        ${
          slide.fg
            ? `<img class="gta-fg fg-${slide.fgSide}" src="${slide.fg}" alt="${slide.title}" draggable="false" />`
            : ''
        }
      `;
      this.stage.appendChild(el);
      this.slideEls.push(el);

      if (this.dotsWrap) {
        const dot = document.createElement('button');
        dot.type = 'button';
        dot.className = 'gta-dot';
        dot.title = slide.title;
        dot.addEventListener('click', () => {
          this.show(idx);
          this._resetTimer();
        });
        this.dotsWrap.appendChild(dot);
        this.dotEls.push(dot);
      }
    });
  }

  start() {
    if (!this.slideEls.length) return;
    this.active = true;
    this.show(0);
    this._resetTimer();
  }

  _resetTimer() {
    if (this.timer) clearInterval(this.timer);
    this.timer = setInterval(() => {
      if (!this.active) return;
      this.show((this.index + 1) % GTA_SLIDES.length);
    }, 4200);
  }

  show(idx) {
    this.index = idx;
    const slide = GTA_SLIDES[idx];

    this.slideEls.forEach((el, i) => {
      const isCurrent = i === idx;
      if (isCurrent) {
        // Restart Ken Burns & parallax CSS animation cleanly
        el.classList.remove('active');
        void el.offsetWidth;
        el.classList.add('active');
      } else {
        el.classList.remove('active');
      }
    });

    this.dotEls.forEach((d, i) => d.classList.toggle('active', i === idx));

    if (this.locTitle) {
      this.locTitle.classList.remove('loc-anim');
      void this.locTitle.offsetWidth;
      this.locTitle.textContent = slide.title;
      this.locTitle.classList.add('loc-anim');
    }
    if (this.locSub) {
      this.locSub.textContent = slide.subtitle;
    }
  }

  setReady() {
    if (this.spinner) this.spinner.classList.add('hidden');
    if (this.root) this.root.classList.add('is-ready');
  }

  dismiss() {
    this.active = false;
    this._fadeOutAudio();
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (!this.root) return;
    this.root.classList.add('fade-out');
    setTimeout(() => {
      this.root.classList.add('hidden');
    }, 520);
  }
}
