(function (global) {
  'use strict';

  class CanvasNodesController {
    constructor(engine, onSelectChannel) {
      this.engine = engine;
      this.onSelectChannel = onSelectChannel;

      this.viewport = document.getElementById('pcb-viewport');
      this.wireCanvas = document.getElementById('pcb-wires-canvas');
      this.ctx = this.wireCanvas.getContext('2d');

      this.nodes = {
        mcu: document.getElementById('node-mcu'),
        pot: document.getElementById('node-pot'),
        pwm: document.getElementById('node-pwm'),
        uart: document.getElementById('node-uart')
      };

      this.highlightedChannel = null;
      this.pulsePhase = { adc: 0, clk: 0, pwm: 0, uart: 0 };
      this.uartBurstEnergy = 1.0;
      this.recentUartErrorFlash = 0;

      // DOM References for live peripheral readouts
      this.el = {
        mcuLed: document.getElementById('mcu-status-led'),
        dieSys: document.getElementById('die-sys'),
        diePwm: document.getElementById('die-pwm'),
        dieBaud: document.getElementById('die-baud'),
        pinAdcBadge: document.getElementById('mcu-pin-adc-badge'),
        pinClkBadge: document.getElementById('mcu-pin-clk-badge'),
        pinPwmBadge: document.getElementById('mcu-pin-pwm-badge'),
        pinUartBadge: document.getElementById('mcu-pin-uart-badge'),
        chkAdcPwm: document.getElementById('chk-adc-pwm-link'),

        potKnob: document.getElementById('pot-knob'),
        potPointer: document.getElementById('pot-pointer'),
        potSlider: document.getElementById('pot-slider'),
        potVolts: document.getElementById('pot-volts'),
        potRaw10: document.getElementById('pot-raw-10'),
        potRaw8: document.getElementById('pot-raw-8'),
        potFloatWarn: document.getElementById('pot-float-warn'),

        pwmLedGlow: document.getElementById('pwm-led-glow'),
        pwmLedBulb: document.getElementById('pwm-led-bulb'),
        pwmLedPct: document.getElementById('pwm-led-pct'),
        servoHorn: document.getElementById('servo-horn'),
        servoArc: document.getElementById('servo-arc-active'),
        pwmServoDeg: document.getElementById('pwm-servo-deg'),
        pwmFreqReadout: document.getElementById('pwm-freq-readout'),
        pwmActiveBadge: document.getElementById('pwm-active-badge'),

        uartConsole: document.getElementById('uart-console'),
        uartBaudBar: document.getElementById('uart-baud-status'),
        uartErrBadge: document.getElementById('uart-err-badge'),
        uartTermBaud: document.getElementById('uart-term-baud'),
        uartTxInput: document.getElementById('uart-tx-input'),
        btnUartSend: document.getElementById('btn-uart-send'),
        btnUartClear: document.getElementById('btn-uart-clear')
      };

      this.setupNodeDragging();
      this.setupPotentiometerControls();
      this.setupUartControls();
      this.setupPinClickSelection();
      this.alignNodes();

      window.addEventListener('resize', () => this.alignNodes());
      document.getElementById('btn-reset-layout').addEventListener('click', () => this.alignNodes());
    }

    alignNodes() {
      const rect = this.viewport.getBoundingClientRect();
      const w = Math.max(rect.width, 640);
      const h = Math.max(rect.height, 340);

      const potW = this.nodes.pot.offsetWidth || 208;
      const mcuW = this.nodes.mcu.offsetWidth || 304;
      const pwmW = this.nodes.pwm.offsetWidth || 234;
      const uartW = this.nodes.uart.offsetWidth || 266;
      const pwmH = this.nodes.pwm.offsetHeight || 148;
      const uartH = this.nodes.uart.offsetHeight || 172;
      const mcuH = this.nodes.mcu.offsetHeight || 168;

      const potX = Math.max(12, Math.round(w * 0.025));
      const potY = Math.max(10, Math.round(h * 0.05));

      const mcuX = Math.max(potX + potW + 26, Math.round(w * 0.48 - mcuW * 0.5));
      const mcuY = Math.max(12, Math.min(h - mcuH - 12, Math.round(h * 0.5 - mcuH * 0.5)));

      const pwmX = Math.max(mcuX + mcuW + 26, Math.round(w - pwmW - 14));
      const pwmY = Math.max(10, Math.round(h * 0.03));

      const uartX = Math.max(mcuX + mcuW + 20, Math.round(w - uartW - 14));
      const uartY = Math.max(pwmY + pwmH + 10, Math.min(h - uartH - 10, h - uartH - 12));

      this.setNodePos(this.nodes.pot, potX, potY);
      this.setNodePos(this.nodes.mcu, mcuX, mcuY);
      this.setNodePos(this.nodes.pwm, Math.min(w - pwmW - 10, pwmX), pwmY);
      this.setNodePos(this.nodes.uart, Math.min(w - uartW - 10, uartX), Math.min(h - uartH - 8, uartY));
    }

    setNodePos(node, x, y) {
      node.style.left = `${x}px`;
      node.style.top = `${y}px`;
    }

    setupNodeDragging() {
      Object.values(this.nodes).forEach((node) => {
        const handle = node.querySelector('[data-drag-handle]');
        if (!handle) return;

        let dragState = null;

        handle.addEventListener('pointerdown', (e) => {
          if (e.target.closest('button, select, input')) return;
          e.preventDefault();
          handle.setPointerCapture(e.pointerId);
          node.classList.add('dragging');
          dragState = {
            pointerId: e.pointerId,
            startX: e.clientX,
            startY: e.clientY,
            origLeft: parseFloat(node.style.left) || 0,
            origTop: parseFloat(node.style.top) || 0
          };
        });

        handle.addEventListener('pointermove', (e) => {
          if (!dragState || e.pointerId !== dragState.pointerId) return;
          const vpRect = this.viewport.getBoundingClientRect();
          const maxLeft = Math.max(8, vpRect.width - node.offsetWidth - 8);
          const maxTop = Math.max(8, vpRect.height - node.offsetHeight - 8);
          const nx = Math.max(8, Math.min(maxLeft, dragState.origLeft + (e.clientX - dragState.startX)));
          const ny = Math.max(8, Math.min(maxTop, dragState.origTop + (e.clientY - dragState.startY)));
          this.setNodePos(node, nx, ny);
        });

        const endDrag = (e) => {
          if (!dragState || e.pointerId !== dragState.pointerId) return;
          node.classList.remove('dragging');
          dragState = null;
        };

        handle.addEventListener('pointerup', endDrag);
        handle.addEventListener('pointercancel', endDrag);
      });
    }

    setupPotentiometerControls() {
      const updatePot = (val) => {
        const clamped = Math.max(0, Math.min(255, Math.round(val)));
        this.engine.potValue = clamped;
        this.el.potSlider.value = clamped;
      };

      this.el.potSlider.addEventListener('input', (e) => {
        updatePot(Number(e.target.value));
      });

      let knobDrag = null;
      this.el.potKnob.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        this.el.potKnob.setPointerCapture(e.pointerId);
        knobDrag = { pointerId: e.pointerId, startY: e.clientY, startVal: this.engine.potValue };
      });
      this.el.potKnob.addEventListener('pointermove', (e) => {
        if (!knobDrag || e.pointerId !== knobDrag.pointerId) return;
        const delta = (knobDrag.startY - e.clientY) * 1.6;
        updatePot(knobDrag.startVal + delta);
      });
      const stopKnob = (e) => {
        if (knobDrag && e.pointerId === knobDrag.pointerId) knobDrag = null;
      };
      this.el.potKnob.addEventListener('pointerup', stopKnob);
      this.el.potKnob.addEventListener('pointercancel', stopKnob);

      this.el.potKnob.addEventListener('wheel', (e) => {
        e.preventDefault();
        updatePot(this.engine.potValue + (e.deltaY < 0 ? 6 : -6));
      }, { passive: false });

      this.el.chkAdcPwm.addEventListener('change', (e) => {
        this.engine.setBit('SYS_CTRL', SiliconLab.SYS_BITS.ADC_PWM, e.target.checked ? 1 : 0);
      });
    }

    setupUartControls() {
      this.el.uartTermBaud.addEventListener('change', (e) => {
        this.engine.termBaud = Number(e.target.value);
      });

      const sendPacket = () => {
        const text = this.el.uartTxInput.value || 'PING';
        this.engine.enqueueText(text + '\n');
      };

      this.el.btnUartSend.addEventListener('click', sendPacket);
      this.el.uartTxInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') sendPacket();
      });

      this.el.btnUartClear.addEventListener('click', () => {
        this.el.uartConsole.innerHTML = '';
        this.engine.uartErrorCount = 0;
      });
    }

    setupPinClickSelection() {
      this.viewport.querySelectorAll('[data-channel]').forEach((el) => {
        el.addEventListener('click', () => {
          const ch = el.getAttribute('data-channel');
          this.setHighlightedChannel(this.highlightedChannel === ch ? null : ch);
          if (this.onSelectChannel) this.onSelectChannel(this.highlightedChannel);
        });
      });

      this.wireCanvas.addEventListener('click', (e) => {
        const rect = this.wireCanvas.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        const traces = this.getTraceDefinitions();
        let best = null;
        let bestDist = 14;
        for (const tr of traces) {
          const d = this.distanceToPolyline(x, y, tr.points);
          if (d < bestDist) {
            bestDist = d;
            best = tr.channel;
          }
        }
        if (best) {
          this.setHighlightedChannel(this.highlightedChannel === best ? null : best);
          if (this.onSelectChannel) this.onSelectChannel(this.highlightedChannel);
        }
      });
    }

    setHighlightedChannel(ch) {
      this.highlightedChannel = ch;
    }

    appendTerminalFrame(frame) {
      const span = document.createElement('span');
      if (!frame.valid) {
        span.className = 'uart-ch-err';
        const hex = frame.byteVal.toString(16).toUpperCase().padStart(2, '0');
        span.textContent = `[${frame.errorType}:0x${hex}]`;
        this.recentUartErrorFlash = 1.0;
      } else if (frame.byteVal === 10) {
        this.el.uartConsole.appendChild(document.createElement('br'));
        this.el.uartConsole.scrollTop = this.el.uartConsole.scrollHeight;
        return;
      } else if (frame.byteVal === 13) {
        return;
      } else if (frame.char) {
        span.className = 'uart-ch-ok';
        span.textContent = frame.char;
      } else {
        span.className = 'uart-ch-ctrl';
        span.textContent = `<0x${frame.byteVal.toString(16).toUpperCase().padStart(2, '0')}>`;
      }

      this.el.uartConsole.appendChild(span);
      while (this.el.uartConsole.childNodes.length > 260) {
        this.el.uartConsole.removeChild(this.el.uartConsole.firstChild);
      }
      this.el.uartConsole.scrollTop = this.el.uartConsole.scrollHeight;
    }

    getPinCenter(id) {
      const vpRect = this.viewport.getBoundingClientRect();
      const el = document.getElementById(id);
      if (!el) return { x: 0, y: 0 };
      const r = el.getBoundingClientRect();
      return {
        x: r.left - vpRect.left + r.width / 2,
        y: r.top - vpRect.top + r.height / 2
      };
    }

    buildChamferedRoute(p1, p2, offsetBias = 0) {
      const dx = p2.x - p1.x;
      const dy = p2.y - p1.y;
      const midX = p1.x + dx * 0.5 + offsetBias;
      const chamfer = Math.min(18, Math.abs(dy) * 0.35, Math.abs(dx) * 0.25);
      const signY = dy >= 0 ? 1 : -1;

      if (Math.abs(dy) < 4) {
        return [p1, p2];
      }
      return [
        p1,
        { x: midX - chamfer * Math.sign(dx || 1), y: p1.y },
        { x: midX, y: p1.y + chamfer * signY },
        { x: midX, y: p2.y - chamfer * signY },
        { x: midX + chamfer * Math.sign(dx || 1), y: p2.y },
        p2
      ];
    }

    getTraceDefinitions() {
      const potOut = this.getPinCenter('pin-pot-out');
      const mcuAdc = this.getPinCenter('pin-mcu-adc');
      const mcuClk = this.getPinCenter('pin-mcu-clk');
      const mcuPwm = this.getPinCenter('pin-mcu-pwm');
      const pwmIn = this.getPinCenter('pin-pwm-in');
      const mcuUart = this.getPinCenter('pin-mcu-uart');
      const uartIn = this.getPinCenter('pin-uart-in');

      // CLK test probe point below-left of MCU
      const vpH = this.viewport.clientHeight || 360;
      const clkProbe = { x: Math.max(36, mcuClk.x - 86), y: Math.min(vpH - 24, mcuClk.y + 46) };

      return [
        {
          id: 'adc',
          channel: 'adc',
          label: 'ADC0 (ANALOG)',
          color: '#c084fc',
          points: this.buildChamferedRoute(potOut, mcuAdc, -8),
          faulted: this.engine.faults.floatingPin || this.engine.faults.noiseGlitch
        },
        {
          id: 'clk',
          channel: 'clk',
          label: 'CLKOUT (TP1)',
          color: '#22d3ee',
          points: [
            mcuClk,
            { x: mcuClk.x - 42, y: mcuClk.y },
            { x: clkProbe.x + 14, y: clkProbe.y },
            clkProbe
          ],
          probeEnd: clkProbe,
          faulted: this.engine.faults.clkJitter || this.engine.faults.noiseGlitch
        },
        {
          id: 'pwm',
          channel: 'pwm',
          label: 'OC1A (PWM)',
          color: '#34d399',
          points: this.buildChamferedRoute(mcuPwm, pwmIn, 0),
          faulted: this.engine.faults.noiseGlitch || this.engine.faults.clkJitter
        },
        {
          id: 'uart',
          channel: 'uart',
          label: 'TXD → RXD (UART)',
          color: '#38bdf8',
          points: this.buildChamferedRoute(mcuUart, uartIn, 10),
          faulted: this.engine.faults.baudMismatch || this.engine.faults.noiseGlitch
        }
      ];
    }

    distanceToPolyline(px, py, pts) {
      let minD = Infinity;
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        const vx = b.x - a.x;
        const vy = b.y - a.y;
        const len2 = vx * vx + vy * vy || 1;
        const t = Math.max(0, Math.min(1, ((px - a.x) * vx + (py - a.y) * vy) / len2));
        const cx = a.x + t * vx;
        const cy = a.y + t * vy;
        const d = Math.hypot(px - cx, py - cy);
        if (d < minD) minD = d;
      }
      return minD;
    }

    polylineLength(pts) {
      let total = 0;
      for (let i = 0; i < pts.length - 1; i++) {
        total += Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
      }
      return total;
    }

    pointAlongPolyline(pts, normT) {
      const total = this.polylineLength(pts);
      if (total <= 0) return pts[0];
      let target = Math.max(0, Math.min(1, normT)) * total;
      for (let i = 0; i < pts.length - 1; i++) {
        const segLen = Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
        if (target <= segLen || i === pts.length - 2) {
          const frac = segLen > 0 ? target / segLen : 0;
          return {
            x: pts[i].x + (pts[i + 1].x - pts[i].x) * frac,
            y: pts[i].y + (pts[i + 1].y - pts[i].y) * frac
          };
        }
        target -= segLen;
      }
      return pts[pts.length - 1];
    }

    updateDOM(dtSec) {
      const eng = this.engine;
      const mcuOn = eng.getBit('SYS_CTRL', SiliconLab.SYS_BITS.MCU_EN) === 1;
      const pwmOn = mcuOn && eng.getBit('SYS_CTRL', SiliconLab.SYS_BITS.PWM_EN) === 1;
      const uartOn = mcuOn && eng.getBit('SYS_CTRL', SiliconLab.SYS_BITS.UART_EN) === 1;
      const adcLink = eng.getBit('SYS_CTRL', SiliconLab.SYS_BITS.ADC_PWM) === 1;

      const clkHz = eng.getClkFreqHz();
      const pwmHz = eng.getPwmFreqHz();
      const duty = pwmOn ? eng.getDutyRatio() : 0;
      const mcuBaud = eng.getMcuBaud();
      const effTxBaud = eng.getEffectiveTxBaud();

      // MCU Die & Pin Badges
      this.el.mcuLed.classList.toggle('on', mcuOn);
      this.el.dieSys.textContent = mcuOn ? 'RUN' : 'HALT';
      this.el.diePwm.textContent = pwmOn ? `${Math.round(duty * 100)}%` : 'OFF';
      this.el.dieBaud.textContent = mcuBaud;
      this.el.chkAdcPwm.checked = adcLink;

      const adcV = eng.adcInstantV;
      this.el.pinAdcBadge.textContent = `${adcV.toFixed(2)}V`;
      this.el.pinClkBadge.textContent = clkHz >= 1000 ? `${(clkHz / 1000).toFixed(1)}k` : `${Math.round(clkHz)}Hz`;
      this.el.pinPwmBadge.textContent = pwmOn ? `${Math.round(duty * 100)}%` : 'OFF';
      this.el.pinUartBadge.textContent = !uartOn ? 'OFF' : (eng.isUartTransmitting() ? 'TX*' : 'IDLE');

      // Potentiometer Readouts
      const knobAngle = -135 + (eng.potValue / 255) * 270;
      this.el.potPointer.style.transform = `rotate(${knobAngle}deg)`;
      this.el.potSlider.value = eng.potValue;
      this.el.potVolts.textContent = adcV.toFixed(2);
      this.el.potRaw10.textContent = Math.round((adcV / 5.0) * 1023);
      this.el.potRaw8.textContent = `0x${eng.regs.ADCH.toString(16).toUpperCase().padStart(2, '0')}`;
      this.el.potFloatWarn.classList.toggle('hidden', !eng.faults.floatingPin);

      // PWM LED & Servo
      const pct = duty * 100;
      this.el.pwmLedGlow.style.opacity = pwmOn ? (0.12 + duty * 0.88).toFixed(2) : '0';
      this.el.pwmLedGlow.style.transform = `scale(${0.75 + duty * 0.55})`;
      this.el.pwmLedBulb.style.opacity = pwmOn ? (0.28 + duty * 0.72).toFixed(2) : '0.18';
      this.el.pwmLedBulb.style.boxShadow = pwmOn
        ? `0 0 ${Math.round(4 + duty * 18)}px rgba(52, 211, 153, ${(0.3 + duty * 0.7).toFixed(2)})`
        : 'none';
      this.el.pwmLedPct.textContent = `${pct.toFixed(1)}%`;

      const servoDeg = Math.round(duty * 180);
      const hornRot = -90 + servoDeg;
      this.el.servoHorn.setAttribute('transform', `translate(50,54) rotate(${hornRot})`);
      this.el.pwmServoDeg.textContent = `${servoDeg}°`;
      this.el.pwmFreqReadout.textContent = pwmHz >= 1000 ? `${(pwmHz / 1000).toFixed(2)} kHz` : `${Math.round(pwmHz)} Hz`;
      this.el.pwmActiveBadge.textContent = pwmOn ? 'ACTIVE' : 'DISABLED';

      // UART Terminal Status
      const baudDiff = Math.abs(effTxBaud - eng.termBaud) / eng.termBaud;
      const baudOk = baudDiff <= 0.06 && !eng.faults.baudMismatch;
      this.el.uartBaudBar.className = `uart-baud-bar ${baudOk ? 'ok' : 'err'}`;
      this.el.uartBaudBar.firstElementChild.textContent = baudOk
        ? `RX LOCK: ${eng.termBaud} bps (8N1)`
        : `SYNC ERR: TX ${effTxBaud} ≠ RX ${eng.termBaud}`;
      this.el.uartErrBadge.textContent = `${eng.uartErrorCount} ERR`;

      // Update pin pad fault highlights
      document.getElementById('pin-pot-out')?.classList.toggle('faulted', eng.faults.floatingPin);
      document.getElementById('pin-mcu-adc')?.classList.toggle('faulted', eng.faults.floatingPin);
      document.getElementById('pin-uart-in')?.classList.toggle('faulted', !baudOk || eng.faults.noiseGlitch);
      document.getElementById('pin-mcu-uart')?.classList.toggle('faulted', !baudOk || eng.faults.noiseGlitch);

      // Advance pulse animation phases
      if (eng.running) {
        this.pulsePhase.adc = (this.pulsePhase.adc + dtSec * (0.35 + (adcV / 5) * 0.85)) % 1;
        this.pulsePhase.clk = (this.pulsePhase.clk + dtSec * Math.min(3.5, Math.max(0.4, clkHz / 900))) % 1;
        this.pulsePhase.pwm = (this.pulsePhase.pwm + dtSec * Math.min(3.0, Math.max(0.35, pwmHz / 600))) % 1;
        this.pulsePhase.uart = (this.pulsePhase.uart + dtSec * 1.45) % 1;
      }
      this.uartBurstEnergy = eng.isUartTransmitting() ? 1.0 : Math.max(0.25, this.uartBurstEnergy - dtSec * 1.5);
      this.recentUartErrorFlash = Math.max(0, this.recentUartErrorFlash - dtSec * 1.2);
    }

    renderWires() {
      const rect = this.viewport.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const targetW = Math.round(rect.width * dpr);
      const targetH = Math.round(rect.height * dpr);

      if (this.wireCanvas.width !== targetW || this.wireCanvas.height !== targetH) {
        this.wireCanvas.width = targetW;
        this.wireCanvas.height = targetH;
      }

      const ctx = this.ctx;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, rect.width, rect.height);

      const eng = this.engine;
      const mcuOn = eng.getBit('SYS_CTRL', SiliconLab.SYS_BITS.MCU_EN) === 1;
      const pwmOn = mcuOn && eng.getBit('SYS_CTRL', SiliconLab.SYS_BITS.PWM_EN) === 1;
      const uartOn = mcuOn && eng.getBit('SYS_CTRL', SiliconLab.SYS_BITS.UART_EN) === 1;

      const traces = this.getTraceDefinitions();

      for (const tr of traces) {
        const isHighlighted = this.highlightedChannel === tr.channel;
        const pts = tr.points;
        const activeColor = tr.faulted && (tr.channel === 'uart' && this.recentUartErrorFlash > 0.1 || tr.channel === 'adc' && eng.faults.floatingPin)
          ? '#f43f5e'
          : tr.color;

        // 1. Copper trace outer sheath
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.strokeStyle = isHighlighted ? 'rgba(255,255,255,0.2)' : 'rgba(15, 23, 36, 0.9)';
        ctx.lineWidth = isHighlighted ? 7 : 5;
        ctx.stroke();

        // 2. Inner trace core
        ctx.strokeStyle = activeColor;
        ctx.globalAlpha = isHighlighted ? 0.95 : 0.42;
        ctx.lineWidth = isHighlighted ? 2.6 : 1.8;
        if (tr.channel === 'adc' && eng.faults.floatingPin) {
          ctx.setLineDash([5, 5]);
        }
        ctx.stroke();
        ctx.restore();

        // 3. Probe pad for CLKOUT
        if (tr.probeEnd) {
          ctx.save();
          ctx.beginPath();
          ctx.arc(tr.probeEnd.x, tr.probeEnd.y, 5, 0, Math.PI * 2);
          ctx.fillStyle = '#070b12';
          ctx.fill();
          ctx.lineWidth = 2;
          ctx.strokeStyle = activeColor;
          ctx.stroke();
          ctx.font = '600 9.5px "JetBrains Mono", monospace';
          ctx.fillStyle = '#94a3b8';
          ctx.fillText('TP1: CLKOUT', tr.probeEnd.x - 28, tr.probeEnd.y + 16);
          ctx.restore();
        }

        // 4. Animated Glowing Signal Pulses along trace
        let activeFlow = true;
        let pulseCount = 3;
        let pulseRadius = 3.6;

        if (tr.channel === 'clk' && !mcuOn) activeFlow = false;
        if (tr.channel === 'pwm') {
          activeFlow = pwmOn;
          pulseCount = Math.max(2, Math.round(2 + eng.getDutyRatio() * 3));
          pulseRadius = 2.6 + eng.getDutyRatio() * 2.2;
        }
        if (tr.channel === 'uart') {
          activeFlow = uartOn;
          pulseCount = eng.isUartTransmitting() ? 4 : 1;
          pulseRadius = eng.isUartTransmitting() ? 4.0 : 2.2;
        }

        if (activeFlow) {
          const basePhase = this.pulsePhase[tr.channel];
          for (let p = 0; p < pulseCount; p++) {
            let t = (basePhase + p / pulseCount) % 1;
            if (tr.channel === 'clk' && eng.faults.clkJitter) {
              t = Math.max(0, Math.min(1, t + (Math.random() - 0.5) * 0.03));
            }
            const pos = this.pointAlongPolyline(pts, t);
            const glitchSpark = eng.faults.noiseGlitch && Math.random() < 0.12;
            const pulseColor = glitchSpark ? '#f43f5e' : activeColor;

            ctx.save();
            ctx.beginPath();
            ctx.arc(pos.x, pos.y, pulseRadius * 2.4, 0, Math.PI * 2);
            const grad = ctx.createRadialGradient(pos.x, pos.y, 0.5, pos.x, pos.y, pulseRadius * 2.4);
            grad.addColorStop(0, pulseColor);
            grad.addColorStop(1, 'rgba(0,0,0,0)');
            ctx.fillStyle = grad;
            ctx.globalAlpha = tr.channel === 'uart' ? this.uartBurstEnergy : 0.85;
            ctx.fill();

            ctx.beginPath();
            ctx.arc(pos.x, pos.y, pulseRadius * 0.72, 0, Math.PI * 2);
            ctx.fillStyle = '#ffffff';
            ctx.fill();
            ctx.restore();
          }
        }
      }
    }
  }

  SiliconLab.CanvasNodesController = CanvasNodesController;
})(window.SiliconLab = window.SiliconLab || {});
