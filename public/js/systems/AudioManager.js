/**
 * AudioManager — 100% original procedural Web Audio API soundscape for Mulchén Open World.
 * Generates ambient breeze, daytime bird chirps, footsteps, gentle engine hum,
 * discovery chimes, and an optional original pentatonic exploration music bed.
 */

export class AudioManager {
  constructor() {
    this.ctx = null;
    this.enabled = true;
    this.musicEnabled = true;
    this.initialized = false;

    this.windGain = null;
    this.windFilter = null;
    this.engineOsc = null;
    this.engineGain = null;

    this.birdTimer = 3.0;
    this.musicTimer = 1.2;
    this.musicStep = 0;
    this.footstepTimer = 0;
  }

  init() {
    if (this.initialized) {
      if (this.ctx?.state === 'suspended') this.ctx.resume();
      return;
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

    this.ctx = new AudioCtx();
    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = this.enabled ? 0.5 : 0;
    this.masterGain.connect(this.ctx.destination);

    // 1. Soft procedural ambient wind (filtered noise buffer)
    const bufferSize = this.ctx.sampleRate * 2;
    const noiseBuffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    let lastOut = 0;
    for (let i = 0; i < bufferSize; i++) {
      const white = Math.random() * 2 - 1;
      data[i] = (lastOut + 0.03 * white) / 1.03;
      lastOut = data[i];
      data[i] *= 2.2;
    }
    const windSrc = this.ctx.createBufferSource();
    windSrc.buffer = noiseBuffer;
    windSrc.loop = true;

    this.windFilter = this.ctx.createBiquadFilter();
    this.windFilter.type = 'bandpass';
    this.windFilter.frequency.value = 340;
    this.windFilter.Q.value = 1.4;

    this.windGain = this.ctx.createGain();
    this.windGain.gain.value = 0.08;

    windSrc.connect(this.windFilter);
    this.windFilter.connect(this.windGain);
    this.windGain.connect(this.masterGain);
    windSrc.start();

    // 2. Soft vehicle engine hum (audible only while driving)
    this.engineOsc = this.ctx.createOscillator();
    this.engineOsc.type = 'triangle';
    this.engineOsc.frequency.value = 62;
    const engFilter = this.ctx.createBiquadFilter();
    engFilter.type = 'lowpass';
    engFilter.frequency.value = 180;
    this.engineGain = this.ctx.createGain();
    this.engineGain.gain.value = 0.0;

    this.engineOsc.connect(engFilter);
    engFilter.connect(this.engineGain);
    this.engineGain.connect(this.masterGain);
    this.engineOsc.start();

    this.initialized = true;
  }

  setEnabled(on) {
    this.enabled = on;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(on ? 0.5 : 0, this.ctx.currentTime, 0.08);
    }
  }

  setMusicEnabled(on) {
    this.musicEnabled = on;
  }

  playFootstep(sprinting = false) {
    if (!this.initialized || !this.enabled) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(sprinting ? 145 : 115, now);
    osc.frequency.exponentialRampToValueAtTime(48, now + 0.06);
    gain.gain.setValueAtTime(0.08, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.07);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.08);
  }

  playChime(type = 'discover') {
    if (!this.initialized || !this.enabled) return;
    const now = this.ctx.currentTime;
    // Original bright major-9th arpeggio
    const notes = type === 'star' ? [523.25, 659.25, 783.99, 1046.5] : [440, 554.37, 659.25, 880];
    notes.forEach((freq, i) => {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      const t = now + i * 0.085;
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(0.14, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.45);
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(t);
      osc.stop(t + 0.48);
    });
  }

  _playBirdChirp() {
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    const base = 1800 + Math.random() * 900;
    osc.frequency.setValueAtTime(base, now);
    osc.frequency.exponentialRampToValueAtTime(base * 1.35, now + 0.07);
    osc.frequency.exponentialRampToValueAtTime(base * 0.92, now + 0.14);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.035, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.18);
  }

  _playAmbientMusicNote() {
    // Original gentle D-major pentatonic plucked acoustic vibe
    const scale = [293.66, 329.63, 369.99, 440.0, 493.88, 587.33, 659.25];
    const pattern = [0, 2, 3, 5, 3, 2, 4, 1];
    const freq = scale[pattern[this.musicStep % pattern.length]];
    this.musicStep++;

    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.045, now + 0.04);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 1.4);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 1.45);
  }

  playCannon() {
    if (!this.initialized || !this.enabled) return;
    const now = this.ctx.currentTime;

    // 1. Sub-bass thump (chest-rattling black powder boom)
    const osc = this.ctx.createOscillator();
    const oscGain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(115, now);
    osc.frequency.exponentialRampToValueAtTime(26, now + 0.42);
    oscGain.gain.setValueAtTime(0.85, now);
    oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.65);
    osc.connect(oscGain);
    oscGain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.7);

    // 2. Filtered noise blast + rolling canyon echo
    const dur = 1.6;
    const len = Math.floor(this.ctx.sampleRate * dur);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      const t = i / len;
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - t, 2.2);
    }
    const src = this.ctx.createBufferSource();
    src.buffer = buf;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1400, now);
    filter.frequency.exponentialRampToValueAtTime(140, now + 1.3);

    const nGain = this.ctx.createGain();
    nGain.gain.setValueAtTime(0.95, now);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + dur);

    src.connect(filter);
    filter.connect(nGain);
    nGain.connect(this.masterGain);
    src.start(now);
  }

  playImpact(distance = 40) {
    if (!this.initialized || !this.enabled) return;
    const now = this.ctx.currentTime;
    const atten = Math.max(0.08, Math.min(0.75, 22 / (18 + distance)));

    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(82, now);
    osc.frequency.exponentialRampToValueAtTime(24, now + 0.35);
    g.gain.setValueAtTime(atten, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.45);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.48);

    const dur = 0.85;
    const len = Math.floor(this.ctx.sampleRate * dur);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.6);
    }
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const f = this.ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.setValueAtTime(520, now);
    f.frequency.exponentialRampToValueAtTime(90, now + dur);
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(atten * 0.8, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + dur);
    src.connect(f);
    f.connect(ng);
    ng.connect(this.masterGain);
    src.start(now);
  }

  update(dt, { isDriving, carSpeed, isWalking, isSprinting, isNight, weatherIndex }) {
    if (!this.initialized || !this.enabled) return;
    const now = this.ctx.currentTime;

    // Wind modulation
    const windLevel = weatherIndex === 1 ? 0.16 : weatherIndex === 2 ? 0.18 : 0.07;
    this.windGain.gain.setTargetAtTime(windLevel, now, 0.2);
    this.windFilter.frequency.setTargetAtTime(weatherIndex === 1 ? 520 : 320, now, 0.25);

    // Engine hum
    if (isDriving) {
      const spd = Math.abs(carSpeed);
      this.engineGain.gain.setTargetAtTime(0.05 + Math.min(0.09, spd * 0.003), now, 0.08);
      this.engineOsc.frequency.setTargetAtTime(55 + spd * 4.5, now, 0.08);
    } else {
      this.engineGain.gain.setTargetAtTime(0, now, 0.12);
    }

    // Footsteps
    if (!isDriving && isWalking) {
      this.footstepTimer -= dt;
      if (this.footstepTimer <= 0) {
        this.playFootstep(isSprinting);
        this.footstepTimer = isSprinting ? 0.26 : 0.42;
      }
    } else {
      this.footstepTimer = 0.1;
    }

    // Daytime birds
    if (!isNight && weatherIndex !== 2) {
      this.birdTimer -= dt;
      if (this.birdTimer <= 0) {
        this._playBirdChirp();
        this.birdTimer = 3.5 + Math.random() * 5.5;
      }
    }

    // Gentle original music bed
    if (this.musicEnabled) {
      this.musicTimer -= dt;
      if (this.musicTimer <= 0) {
        this._playAmbientMusicNote();
        this.musicTimer = 1.6 + Math.random() * 1.1;
      }
    }
  }
}
