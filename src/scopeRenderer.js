(function (global) {
  'use strict';

  const TIMEBASE_STEPS_US = [100, 200, 500, 1000, 2000, 5000]; // us per div (10 divs total)

  class ScopeRenderer {
    constructor(engine) {
      this.engine = engine;
      this.canvas = document.getElementById('scope-canvas');
      this.ctx = this.canvas.getContext('2d');

      this.channels = {
        clk: true,
        pwm: true,
        uart: true,
        adc: true
      };
      this.decoderEnabled = true;
      this.highlightedChannel = null;

      this.timebaseIdx = 3; // 1000 us/div = 10 ms total width
      this.triggerMode = 'pwm'; // auto | pwm | uart
      this.paused = false;
      this.frozenEndSample = 0;
      this.panOffsetSamples = 0;

      this.hoverX = null;
      this.hoverY = null;

      this.el = {
        timebase: document.getElementById('scope-timebase'),
        btnPause: document.getElementById('btn-scope-pause'),
        scrubHint: document.getElementById('scope-scrub-hint'),
        triggerSelect: document.getElementById('scope-trigger'),
        btnDecoder: document.getElementById('btn-decoder-toggle'),
        measClk: document.getElementById('meas-clk-freq'),
        measPwmDuty: document.getElementById('meas-pwm-duty'),
        measPwmWidth: document.getElementById('meas-pwm-width'),
        measAdcAvg: document.getElementById('meas-adc-avg'),
        measUartLast: document.getElementById('meas-uart-last'),
        measCursor: document.getElementById('meas-cursor')
      };

      this.setupControls();
    }

    setupControls() {
      document.querySelectorAll('.ch-pill[data-ch]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const ch = btn.dataset.ch;
          this.channels[ch] = !this.channels[ch];
          btn.classList.toggle('active', this.channels[ch]);
        });
      });

      this.el.btnDecoder.addEventListener('click', () => {
        this.decoderEnabled = !this.decoderEnabled;
        this.el.btnDecoder.classList.toggle('active', this.decoderEnabled);
      });

      document.getElementById('btn-zoom-in').addEventListener('click', () => this.adjustZoom(-1));
      document.getElementById('btn-zoom-out').addEventListener('click', () => this.adjustZoom(1));

      this.el.triggerSelect.addEventListener('change', (e) => {
        this.triggerMode = e.target.value;
      });

      this.el.btnPause.addEventListener('click', () => this.togglePause());

      // Mouse wheel zoom & drag pan when paused
      this.canvas.addEventListener('wheel', (e) => {
        e.preventDefault();
        this.adjustZoom(e.deltaY > 0 ? 1 : -1);
      }, { passive: false });

      let panDrag = null;
      this.canvas.addEventListener('pointerdown', (e) => {
        if (!this.paused) return;
        this.canvas.setPointerCapture(e.pointerId);
        panDrag = { pointerId: e.pointerId, startX: e.clientX, origPan: this.panOffsetSamples };
      });
      this.canvas.addEventListener('pointermove', (e) => {
        const rect = this.canvas.getBoundingClientRect();
        this.hoverX = e.clientX - rect.left;
        this.hoverY = e.clientY - rect.top;

        if (panDrag && e.pointerId === panDrag.pointerId && this.paused) {
          const windowSamples = this.getWindowSamples();
          const dx = e.clientX - panDrag.startX;
          const deltaSamples = Math.round((dx / Math.max(1, rect.width - 76)) * windowSamples);
          const maxBack = this.engine.bufferLen - windowSamples - 10;
          this.panOffsetSamples = Math.max(-maxBack, Math.min(0, panDrag.origPan - deltaSamples));
        }
      });
      const stopPan = (e) => {
        if (panDrag && e.pointerId === panDrag.pointerId) panDrag = null;
      };
      this.canvas.addEventListener('pointerup', stopPan);
      this.canvas.addEventListener('pointercancel', stopPan);

      this.canvas.addEventListener('mouseleave', () => {
        this.hoverX = null;
        this.hoverY = null;
        this.el.measCursor.textContent = '—';
      });

      this.updateTimebaseLabel();
    }

    togglePause() {
      this.paused = !this.paused;
      if (this.paused) {
        this.frozenEndSample = this.engine.totalSamples - 1;
        this.panOffsetSamples = 0;
        this.el.btnPause.textContent = 'RESUME';
        this.el.btnPause.classList.add('paused');
        this.el.scrubHint.classList.remove('hidden');
      } else {
        this.panOffsetSamples = 0;
        this.el.btnPause.textContent = 'PAUSE';
        this.el.btnPause.classList.remove('paused');
        this.el.scrubHint.classList.add('hidden');
      }
    }

    adjustZoom(dir) {
      this.timebaseIdx = Math.max(0, Math.min(TIMEBASE_STEPS_US.length - 1, this.timebaseIdx + dir));
      this.updateTimebaseLabel();
    }

    updateTimebaseLabel() {
      const us = TIMEBASE_STEPS_US[this.timebaseIdx];
      this.el.timebase.textContent = us >= 1000 ? `${(us / 1000).toFixed(1)} ms/div` : `${us} µs/div`;
    }

    getWindowUs() {
      return TIMEBASE_STEPS_US[this.timebaseIdx] * 10;
    }

    getWindowSamples() {
      return Math.round(this.getWindowUs() / this.engine.dtUs);
    }

    setHighlightedChannel(ch) {
      this.highlightedChannel = ch;
    }

    findTriggerStartSample(windowSamples) {
      const eng = this.engine;
      const latest = this.paused ? this.frozenEndSample : (eng.totalSamples - 1);
      const baseEnd = latest + (this.paused ? this.panOffsetSamples : 0);

      if (this.paused || this.triggerMode === 'auto') {
        return baseEnd - windowSamples;
      }

      const trigPosSamples = Math.round(windowSamples * 0.15);
      const searchMax = baseEnd - (windowSamples - trigPosSamples) - 2;
      const searchMin = Math.max(eng.totalSamples - eng.bufferLen + 4, searchMax - Math.max(windowSamples * 1.6, 5000));

      if (this.triggerMode === 'pwm') {
        for (let s = searchMax; s > searchMin; s--) {
          const cur = eng.getSampleAt(s).pwm;
          const prev = eng.getSampleAt(s - 1).pwm;
          if (prev === 0 && cur === 1) {
            return s - trigPosSamples;
          }
        }
      } else if (this.triggerMode === 'uart') {
        // Trigger on recent UART frame start
        for (let i = eng.decodedFrames.length - 1; i >= 0; i--) {
          const fr = eng.decodedFrames[i];
          if (fr.startSample <= searchMax && fr.startSample >= searchMin) {
            return fr.startSample - trigPosSamples;
          }
        }
      }

      return baseEnd - windowSamples;
    }

    render() {
      const rect = this.canvas.parentElement.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const w = Math.max(300, Math.floor(rect.width));
      const h = Math.max(160, Math.floor(rect.height));

      if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
        this.canvas.width = Math.round(w * dpr);
        this.canvas.height = Math.round(h * dpr);
      }

      const ctx = this.ctx;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const leftGutter = 78;
      const plotW = Math.max(100, w - leftGutter - 10);
      const plotH = h - 14;
      const plotTop = 7;

      // 1. Draw Graticule Grid (10 vertical divisions)
      ctx.save();
      ctx.strokeStyle = 'rgba(30, 44, 63, 0.75)';
      ctx.lineWidth = 1;
      for (let d = 0; d <= 10; d++) {
        const x = leftGutter + (d / 10) * plotW;
        ctx.beginPath();
        ctx.moveTo(x, plotTop);
        ctx.lineTo(x, plotTop + plotH);
        ctx.stroke();
      }

      // Trigger line marker at 15%
      if (!this.paused && this.triggerMode !== 'auto') {
        const trigX = leftGutter + plotW * 0.15;
        ctx.strokeStyle = 'rgba(251, 191, 36, 0.35)';
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(trigX, plotTop);
        ctx.lineTo(trigX, plotTop + plotH);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.restore();

      const activeList = ['clk', 'pwm', 'uart', 'adc'].filter((c) => this.channels[c]);
      if (activeList.length === 0) {
        ctx.fillStyle = '#64748b';
        ctx.font = '600 12px "JetBrains Mono", monospace';
        ctx.fillText('Enable at least one channel above to view signals', leftGutter + 24, h / 2);
        return;
      }

      const windowSamples = this.getWindowSamples();
      const startSample = this.findTriggerStartSample(windowSamples);
      const eng = this.engine;

      // Compute lane geometry (give UART extra height if decoder is enabled)
      const weights = activeList.map((ch) => (ch === 'uart' && this.decoderEnabled) ? 1.45 : 1.0);
      const totalWeight = weights.reduce((a, b) => a + b, 0);
      let curY = plotTop;

      const laneMap = {};
      activeList.forEach((ch, i) => {
        const laneH = (weights[i] / totalWeight) * plotH;
        laneMap[ch] = { top: curY, height: laneH };
        curY += laneH;
      });

      // Draw lane separators & labels
      const chMeta = {
        clk: { name: 'CH1 CLK', color: '#22d3ee' },
        pwm: { name: 'CH2 PWM', color: '#34d399' },
        uart: { name: 'CH3 UART', color: '#38bdf8' },
        adc: { name: 'CH4 ADC0', color: '#c084fc' }
      };

      for (const ch of activeList) {
        const lane = laneMap[ch];
        const meta = chMeta[ch];
        const dimmed = this.highlightedChannel && this.highlightedChannel !== ch;

        ctx.save();
        ctx.globalAlpha = dimmed ? 0.35 : 1.0;

        // Lane divider
        ctx.strokeStyle = 'rgba(29, 41, 58, 0.9)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, lane.top + lane.height);
        ctx.lineTo(w, lane.top + lane.height);
        ctx.stroke();

        // Gutter badge
        ctx.fillStyle = '#0c131d';
        ctx.fillRect(4, lane.top + 4, leftGutter - 10, lane.height - 8);
        ctx.fillStyle = meta.color;
        ctx.fillRect(4, lane.top + 4, 3, lane.height - 8);

        ctx.font = '700 10px "JetBrains Mono", monospace';
        ctx.fillStyle = meta.color;
        ctx.fillText(meta.name, 12, lane.top + 19);

        ctx.font = '500 9.5px "JetBrains Mono", monospace';
        ctx.fillStyle = '#64748b';
        ctx.fillText(ch === 'adc' ? '0-5.0V' : '3.3/5V', 12, lane.top + 33);

        // Plot waveform
        const padTop = 9;
        const decoderReserve = (ch === 'uart' && this.decoderEnabled) ? 24 : 8;
        const waveTop = lane.top + padTop;
        const waveBot = lane.top + lane.height - decoderReserve;
        const waveH = Math.max(16, waveBot - waveTop);

        if (ch === 'adc') {
          this.drawAnalogTrace(ctx, leftGutter, plotW, waveTop, waveBot, startSample, windowSamples, meta.color);
        } else {
          this.drawDigitalTrace(ctx, ch, leftGutter, plotW, waveTop, waveBot, waveH, startSample, windowSamples, meta.color);
        }

        // Draw Color-Coded UART Logic Analyzer Frame Decoder
        if (ch === 'uart' && this.decoderEnabled) {
          this.drawUartDecoderTrack(ctx, leftGutter, plotW, waveBot + 4, startSample, windowSamples);
        }

        ctx.restore();
      }

      // Draw Interactive Hover Crosshair & Readout
      if (this.hoverX !== null && this.hoverX >= leftGutter && this.hoverX <= leftGutter + plotW) {
        const frac = (this.hoverX - leftGutter) / plotW;
        const hoverSample = Math.round(startSample + frac * windowSamples);
        const s = eng.getSampleAt(hoverSample);
        const tUs = (frac * this.getWindowUs()).toFixed(0);

        ctx.save();
        ctx.strokeStyle = 'rgba(226, 232, 240, 0.42)';
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(this.hoverX, plotTop);
        ctx.lineTo(this.hoverX, plotTop + plotH);
        ctx.stroke();
        ctx.restore();

        this.el.measCursor.textContent = `+${tUs}µs | CLK:${s.clk} PWM:${s.pwm} TX:${s.uart} ADC:${s.adc.toFixed(2)}V`;
      }

      this.updateMeasurementBar();
    }

    drawDigitalTrace(ctx, ch, leftX, plotW, topY, botY, waveH, startSample, windowSamples, color) {
      const eng = this.engine;
      const pxCount = Math.floor(plotW);
      const step = windowSamples / pxCount;

      ctx.save();
      ctx.beginPath();
      let prevY = null;
      const glitchPoints = [];

      for (let px = 0; px <= pxCount; px++) {
        const sIdx = Math.floor(startSample + px * step);
        let val = 0;
        let hasGlitch = false;

        // Peak-detect transitions inside pixel bucket so narrow glitches/edges never vanish!
        const bucketEnd = Math.max(sIdx + 1, Math.floor(startSample + (px + 1) * step));
        let minV = 1, maxV = 0;
        for (let k = sIdx; k < bucketEnd; k += Math.max(1, Math.floor((bucketEnd - sIdx) / 4))) {
          const sample = eng.getSampleAt(k);
          const v = sample[ch];
          if (v < minV) minV = v;
          if (v > maxV) maxV = v;
          if (sample.glitch) hasGlitch = true;
        }
        val = eng.getSampleAt(sIdx)[ch];

        const x = leftX + px;
        const y = val ? topY : botY;

        if (px === 0) {
          ctx.moveTo(x, y);
        } else {
          if (minV !== maxV) {
            ctx.lineTo(x, topY);
            ctx.lineTo(x, botY);
          }
          if (y !== prevY) {
            ctx.lineTo(x, prevY);
          }
          ctx.lineTo(x, y);
        }
        if (hasGlitch) {
          glitchPoints.push({ x, y: (topY + botY) * 0.5 });
        }
        prevY = y;
      }

      ctx.strokeStyle = color;
      ctx.lineWidth = 1.8;
      ctx.shadowColor = color;
      ctx.shadowBlur = 6;
      ctx.stroke();
      ctx.shadowBlur = 0;

      // Highlight EMI Glitch spikes in crimson
      if (glitchPoints.length > 0) {
        ctx.fillStyle = 'rgba(244, 63, 94, 0.85)';
        for (let i = 0; i < glitchPoints.length; i += 2) {
          const gp = glitchPoints[i];
          ctx.fillRect(gp.x - 1, topY - 2, 2, waveH + 4);
        }
      }
      ctx.restore();
    }

    drawAnalogTrace(ctx, leftX, plotW, topY, botY, startSample, windowSamples, color) {
      const eng = this.engine;
      const pxCount = Math.floor(plotW);
      const step = windowSamples / pxCount;

      ctx.save();
      ctx.beginPath();
      for (let px = 0; px <= pxCount; px++) {
        const sIdx = Math.floor(startSample + px * step);
        const v = eng.getSampleAt(sIdx).adc;
        const norm = Math.max(0, Math.min(1, v / 5.0));
        const x = leftX + px;
        const y = botY - norm * (botY - topY);
        if (px === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }

      ctx.strokeStyle = eng.faults.floatingPin ? '#fb7185' : color;
      ctx.lineWidth = 2;
      ctx.shadowColor = eng.faults.floatingPin ? '#f43f5e' : color;
      ctx.shadowBlur = 6;
      ctx.stroke();
      ctx.shadowBlur = 0;

      // Subtle fill under analog wave
      ctx.lineTo(leftX + pxCount, botY);
      ctx.lineTo(leftX, botY);
      ctx.closePath();
      const grad = ctx.createLinearGradient(0, topY, 0, botY);
      grad.addColorStop(0, eng.faults.floatingPin ? 'rgba(244, 63, 94, 0.22)' : 'rgba(192, 132, 252, 0.22)');
      grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = grad;
      ctx.fill();
      ctx.restore();
    }

    drawUartDecoderTrack(ctx, leftX, plotW, trackY, startSample, windowSamples) {
      const endSample = startSample + windowSamples;
      const pxPerSample = plotW / windowSamples;
      const pillH = 17;

      ctx.save();
      ctx.font = '700 9.5px "JetBrains Mono", monospace';
      ctx.textBaseline = 'middle';

      for (const fr of this.engine.decodedFrames) {
        if (fr.endSample < startSample || fr.startSample > endSample) continue;

        const x1 = leftX + Math.max(0, (fr.startSample - startSample) * pxPerSample);
        const x2 = leftX + Math.min(plotW, (fr.endSample - startSample) * pxPerSample);
        const boxW = x2 - x1;
        if (boxW < 8) continue;

        // If zoomed in enough, draw individual START | DATA | PAR | STOP bit cells!
        const bitW = fr.bitDurSamples * pxPerSample;
        if (bitW >= 18) {
          fr.bits.forEach((b, idx) => {
            const bx = leftX + (fr.startSample + idx * fr.bitDurSamples - startSample) * pxPerSample;
            if (bx + bitW < leftX || bx > leftX + plotW) return;
            const cx = Math.max(leftX, bx);
            const cw = Math.min(leftX + plotW, bx + bitW) - cx;
            if (cw < 4) return;

            let bg = 'rgba(56, 189, 248, 0.22)';
            let border = '#38bdf8';
            let text = String(b.val);

            const isStart = idx === 0;
            const isParity = fr.parityEnabled && idx === 9;
            const isStop = idx === fr.bits.length - 1;

            if (isStart) {
              bg = b.val === 0 ? 'rgba(251, 191, 36, 0.22)' : 'rgba(244, 63, 94, 0.35)';
              border = b.val === 0 ? '#fbbf24' : '#f43f5e';
              text = 'S';
            } else if (isStop) {
              bg = b.val === 1 ? 'rgba(52, 211, 153, 0.22)' : 'rgba(244, 63, 94, 0.42)';
              border = b.val === 1 ? '#34d399' : '#f43f5e';
              text = b.val === 1 ? 'P' : 'ERR';
            } else if (isParity) {
              bg = 'rgba(192, 132, 252, 0.24)';
              border = '#c084fc';
              text = `E:${b.val}`;
            } else if (b.glitchCount > 2) {
              bg = 'rgba(244, 63, 94, 0.38)';
              border = '#f43f5e';
            }

            ctx.fillStyle = bg;
            ctx.fillRect(cx + 0.5, trackY, cw - 1, pillH);
            ctx.strokeStyle = border;
            ctx.lineWidth = 1;
            ctx.strokeRect(cx + 0.5, trackY, cw - 1, pillH);

            if (cw >= 14) {
              ctx.fillStyle = '#f8fafc';
              ctx.fillText(text, cx + 4, trackY + pillH / 2);
            }
          });
        }

        // Draw summary frame badge (Byte value or Error)
        const hex = fr.byteVal.toString(16).toUpperCase().padStart(2, '0');
        const label = fr.valid
          ? `0x${hex}${fr.char ? ` '${fr.char}'` : ''}`
          : `${fr.errorType} (0x${hex})`;

        if (bitW < 18) {
          ctx.fillStyle = fr.valid ? 'rgba(56, 189, 248, 0.2)' : 'rgba(244, 63, 94, 0.32)';
          ctx.fillRect(x1, trackY, boxW, pillH);
          ctx.strokeStyle = fr.valid ? '#38bdf8' : '#f43f5e';
          ctx.lineWidth = 1.2;
          ctx.strokeRect(x1, trackY, boxW, pillH);

          if (boxW >= 34) {
            ctx.save();
            ctx.beginPath();
            ctx.rect(x1 + 2, trackY, boxW - 4, pillH);
            ctx.clip();
            ctx.fillStyle = fr.valid ? '#e0f2fe' : '#fecdd3';
            ctx.fillText(label, x1 + 4, trackY + pillH / 2);
            ctx.restore();
          }
        } else if (!fr.valid) {
          // Overlay red error banner above frame bits when zoomed in
          ctx.fillStyle = 'rgba(244, 63, 94, 0.9)';
          ctx.fillText(`▲ ${fr.errorType}`, x1 + 2, trackY - 7);
        } else {
          ctx.fillStyle = '#7dd3fc';
          ctx.fillText(`BYTE: ${label}`, x1 + 2, trackY - 7);
        }
      }

      ctx.restore();
    }

    updateMeasurementBar() {
      const eng = this.engine;
      const clkHz = eng.getClkFreqHz();
      const pwmHz = eng.getPwmFreqHz();
      const pwmOn = eng.getBit('SYS_CTRL', SiliconLab.SYS_BITS.MCU_EN) && eng.getBit('SYS_CTRL', SiliconLab.SYS_BITS.PWM_EN);
      const duty = pwmOn ? eng.getDutyRatio() : 0;
      const periodUs = 1e6 / Math.max(1, pwmHz);
      const widthUs = periodUs * duty;

      this.el.measClk.textContent = clkHz >= 1000 ? `${(clkHz / 1000).toFixed(2)} kHz` : `${Math.round(clkHz)} Hz`;
      this.el.measPwmDuty.textContent = pwmOn ? `${(duty * 100).toFixed(1)}%` : 'OFF';
      this.el.measPwmWidth.textContent = pwmOn
        ? (widthUs >= 1000 ? `${(widthUs / 1000).toFixed(2)} ms` : `${Math.round(widthUs)} µs`)
        : '0 µs';
      this.el.measAdcAvg.textContent = `${eng.adcInstantV.toFixed(2)} V`;

      const last = eng.lastDecodedByte;
      if (last) {
        const hex = `0x${last.byteVal.toString(16).toUpperCase().padStart(2, '0')}`;
        this.el.measUartLast.textContent = last.valid
          ? `${hex}${last.char ? ` '${last.char}'` : ''}`
          : `${last.errorType} ${hex}`;
        this.el.measUartLast.style.color = last.valid ? '#38bdf8' : '#f43f5e';
      }
    }
  }

  SiliconLab.ScopeRenderer = ScopeRenderer;
})(window.SiliconLab = window.SiliconLab || {});
