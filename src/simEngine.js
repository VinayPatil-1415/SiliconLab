(function (global) {
  'use strict';

  const SAMPLE_DT_US = 2;          // 2 us per sample (500 kS/s virtual)
  const BUFFER_LEN = 32768;        // 65.536 ms capture depth
  const SIM_SPEED_US_PER_SEC = 8000; // 8 ms virtual time per 1s real wall time

  const SYS_BITS = {
    MCU_EN: 7,
    PWM_EN: 6,
    UART_EN: 5,
    ADC_EN: 4,
    ADC_PWM: 3,
    UART_AUTO: 2,
    PARITY_EN: 1,
    INV_PWM: 0
  };

  class SiliconLabEngine {
    constructor() {
      this.running = true;
      this.dtUs = SAMPLE_DT_US;
      this.bufferLen = BUFFER_LEN;

      // Ring buffer storage (typed arrays for 60fps speed)
      this.clkBuf = new Uint8Array(BUFFER_LEN);
      this.pwmBuf = new Uint8Array(BUFFER_LEN);
      this.uartBuf = new Uint8Array(BUFFER_LEN);
      this.adcBuf = new Float32Array(BUFFER_LEN);
      this.glitchBuf = new Uint8Array(BUFFER_LEN); // Marks injected noise/glitch samples

      // Initialize idle UART high
      this.uartBuf.fill(1);
      this.adcBuf.fill(2.5);

      this.writeIdx = 0;
      this.totalSamples = 0;
      this.simTimeUs = 0;

      // Registers (8-bit)
      this.regs = {
        SYS_CTRL: 0b11110100, // 0xF4: MCU_EN, PWM_EN, UART_EN, ADC_EN, UART_AUTO
        TCCR_PSC: 0x03,       // Prescaler index 3 -> 2 kHz CLK, 1 kHz PWM
        OCR1A: 0x80,          // 128/255 = 50.2% duty cycle
        UBRR0: 0x0B,          // 11 -> 115200 / (1+11) = 9600 bps
        ADCH: 0x80            // 128 -> ~2.51V
      };

      // Physical/User Inputs
      this.potValue = 128;    // 0..255
      this.termBaud = 9600;

      // Fault Injection Switches
      this.faults = {
        baudMismatch: false,
        noiseGlitch: false,
        floatingPin: false,
        clkJitter: false
      };

      // Phase accumulators
      this.clkPhase = 0;
      this.pwmPhase = 0;
      this.jitterWalk = 0;
      this.floatWalk = 2.5;
      this.adcInstantV = 2.5;

      // UART TX State Machine
      this.txQueue = [];
      this.txActiveFrame = null; // { bits: number[], bitIdx: number, bitTimerUs: number, bitDurUs: number }
      this.autoTxTimerUs = 0;

      // Real-time UART Receiver / Protocol Decoder State (runs over actual uartBuf samples)
      this.rxState = 'IDLE'; // IDLE | BITS
      this.rxLastSample = 1;
      this.rxElapsedUs = 0;
      this.rxBitDurUs = 1000000 / 9600;
      this.rxParityEnabled = false;
      this.rxTotalBits = 10; // start + 8 data + stop
      this.rxStartSampleIdx = 0;
      this.rxCapturedBits = []; // { bitIdx, val, sampleIdx, glitchCount }
      this.rxTransitionsInBit = 0;
      this.rxLastBitVal = 1;
      this.rxCurrentBitTarget = 0;

      // Decoded frames history (for Logic Analyzer overlay + Serial Terminal)
      this.decodedFrames = [];
      this.terminalLog = [];
      this.uartErrorCount = 0;
      this.lastDecodedByte = null;

      // Event callbacks
      this.onTerminalByte = null;
      this.onRegistersChanged = null;

      // Pre-seed initial buffer (~20ms) so scope is populated immediately on load
      this.enqueueText('SILICONLAB\n');
      this.stepSimulationUs(16000);
    }

    reset() {
      this.regs.SYS_CTRL = 0b11110100;
      this.regs.TCCR_PSC = 0x03;
      this.regs.OCR1A = 0x80;
      this.regs.UBRR0 = 0x0B;
      this.potValue = 128;
      this.regs.ADCH = 0x80;
      this.termBaud = 9600;

      this.faults.baudMismatch = false;
      this.faults.noiseGlitch = false;
      this.faults.floatingPin = false;
      this.faults.clkJitter = false;

      this.txQueue = [];
      this.txActiveFrame = null;
      this.autoTxTimerUs = 0;
      this.decodedFrames = [];
      this.terminalLog = [];
      this.uartErrorCount = 0;
      this.lastDecodedByte = null;

      this.rxState = 'IDLE';
      this.rxLastSample = 1;
      this.clkPhase = 0;
      this.pwmPhase = 0;

      this.enqueueText('RESET OK\n');
      if (this.onRegistersChanged) this.onRegistersChanged();
    }

    getBit(regName, bitIndex) {
      return (this.regs[regName] >> bitIndex) & 1;
    }

    setBit(regName, bitIndex, val) {
      if (val) {
        this.regs[regName] |= (1 << bitIndex);
      } else {
        this.regs[regName] &= ~(1 << bitIndex);
      }
      this.regs[regName] &= 0xff;
      if (this.onRegistersChanged) this.onRegistersChanged();
    }

    toggleBit(regName, bitIndex) {
      this.regs[regName] ^= (1 << bitIndex);
      this.regs[regName] &= 0xff;
      if (this.onRegistersChanged) this.onRegistersChanged();
    }

    setRegister(regName, value) {
      this.regs[regName] = value & 0xff;
      if (this.onRegistersChanged) this.onRegistersChanged();
    }

    getClkFreqHz() {
      const psc = this.regs.TCCR_PSC;
      const coarseIdx = psc & 0x07;
      const fineDiv = 1 + ((psc >> 3) & 0x1f) * 0.25;
      const baseTable = [16000, 8000, 4000, 2000, 1000, 500, 250, 125];
      return baseTable[coarseIdx] / fineDiv;
    }

    getPwmFreqHz() {
      return this.getClkFreqHz() / 2;
    }

    getDutyRatio() {
      const raw = this.regs.OCR1A / 255;
      return this.getBit('SYS_CTRL', SYS_BITS.INV_PWM) ? (1 - raw) : raw;
    }

    getMcuBaud() {
      return Math.round(115200 / (1 + this.regs.UBRR0));
    }

    getEffectiveTxBaud() {
      const nominal = this.getMcuBaud();
      return this.faults.baudMismatch ? Math.round(nominal * 0.72) : nominal;
    }

    enqueueText(str) {
      for (let i = 0; i < str.length; i++) {
        this.txQueue.push(str.charCodeAt(i) & 0xff);
      }
    }

    enqueueTelemetry() {
      const dutyPct = Math.round(this.getDutyRatio() * 100);
      const hexAdc = this.regs.ADCH.toString(16).toUpperCase().padStart(2, '0');
      this.enqueueText(`A:${hexAdc} P:${dutyPct}%\n`);
    }

    startNextTxFrame() {
      if (this.txQueue.length === 0) return;
      const byteVal = this.txQueue.shift();
      const parityOn = this.getBit('SYS_CTRL', SYS_BITS.PARITY_EN) === 1;
      const bits = [0]; // START bit (LOW)
      let ones = 0;
      for (let i = 0; i < 8; i++) {
        const b = (byteVal >> i) & 1;
        bits.push(b);
        ones += b;
      }
      if (parityOn) {
        bits.push(ones % 2); // Even parity
      }
      bits.push(1); // STOP bit (HIGH)

      const baud = Math.max(300, this.getEffectiveTxBaud());
      this.txActiveFrame = {
        bits,
        bitIdx: 0,
        bitTimerUs: 0,
        bitDurUs: 1000000 / baud
      };
    }

    stepRealTime(realDtSec) {
      if (!this.running) return;
      const clampedDt = Math.min(realDtSec, 0.05);
      this.stepSimulationUs(clampedDt * SIM_SPEED_US_PER_SEC);
    }

    stepSimulationUs(deltaUs) {
      const steps = Math.max(1, Math.round(deltaUs / SAMPLE_DT_US));
      const mcuOn = this.getBit('SYS_CTRL', SYS_BITS.MCU_EN) === 1;
      const pwmOn = mcuOn && this.getBit('SYS_CTRL', SYS_BITS.PWM_EN) === 1;
      const uartOn = mcuOn && this.getBit('SYS_CTRL', SYS_BITS.UART_EN) === 1;
      const adcOn = mcuOn && this.getBit('SYS_CTRL', SYS_BITS.ADC_EN) === 1;
      const adcLink = mcuOn && this.getBit('SYS_CTRL', SYS_BITS.ADC_PWM) === 1;
      const uartAuto = uartOn && this.getBit('SYS_CTRL', SYS_BITS.UART_AUTO) === 1;

      const clkFreq = this.getClkFreqHz();
      const pwmFreq = this.getPwmFreqHz();
      const duty = this.getDutyRatio();

      let regDirty = false;

      for (let s = 0; s < steps; s++) {
        this.simTimeUs += SAMPLE_DT_US;

        // 1. ADC Analog Voltage Calculation
        let targetV = (this.potValue / 255) * 5.0;
        if (this.faults.floatingPin) {
          // 60 Hz mains hum + random walk drift
          this.floatWalk += (Math.random() - 0.5) * 0.04;
          this.floatWalk = Math.max(0.4, Math.min(4.6, this.floatWalk));
          const hum = Math.sin(this.simTimeUs * 2 * Math.PI * 60 / 1e6) * 1.15;
          targetV = Math.max(0, Math.min(5.0, this.floatWalk + hum));
        }
        if (this.faults.noiseGlitch && Math.random() < 0.018) {
          targetV = Math.max(0, Math.min(5.0, targetV + (Math.random() - 0.5) * 2.8));
        }
        this.adcInstantV = targetV;

        if (adcOn && (this.totalSamples % 25 === 0)) {
          const quantized = Math.max(0, Math.min(255, Math.round((targetV / 5.0) * 255)));
          if (this.regs.ADCH !== quantized) {
            this.regs.ADCH = quantized;
            regDirty = true;
          }
          if (adcLink && this.regs.OCR1A !== quantized) {
            this.regs.OCR1A = quantized;
            regDirty = true;
          }
        }

        // 2. Clock & PWM Generation (with optional CLK JITTER)
        let jitterFactor = 1.0;
        if (this.faults.clkJitter) {
          this.jitterWalk += (Math.random() - 0.5) * 0.14;
          this.jitterWalk *= 0.92;
          jitterFactor = 1.0 + this.jitterWalk + Math.sin(this.simTimeUs * 0.004) * 0.18;
        }

        let clkBit = 0;
        let pwmBit = 0;
        if (mcuOn) {
          this.clkPhase = (this.clkPhase + (clkFreq * jitterFactor * SAMPLE_DT_US) / 1e6) % 1;
          clkBit = this.clkPhase < 0.5 ? 1 : 0;

          this.pwmPhase = (this.pwmPhase + (pwmFreq * jitterFactor * SAMPLE_DT_US) / 1e6) % 1;
          if (pwmOn) {
            const activeDuty = adcLink ? (this.getBit('SYS_CTRL', SYS_BITS.INV_PWM) ? (1 - this.regs.OCR1A / 255) : (this.regs.OCR1A / 255)) : duty;
            pwmBit = this.pwmPhase < activeDuty ? 1 : 0;
          }
        }

        // 3. UART TX Engine
        if (uartAuto) {
          this.autoTxTimerUs += SAMPLE_DT_US;
          if (this.autoTxTimerUs >= 9500) { // every 9.5ms virtual
            this.autoTxTimerUs = 0;
            if (this.txQueue.length < 24) {
              this.enqueueTelemetry();
            }
          }
        }

        let uartBit = 1; // Idle HIGH
        if (uartOn) {
          if (!this.txActiveFrame && this.txQueue.length > 0) {
            this.startNextTxFrame();
          }
          if (this.txActiveFrame) {
            uartBit = this.txActiveFrame.bits[this.txActiveFrame.bitIdx];
            this.txActiveFrame.bitTimerUs += SAMPLE_DT_US;
            if (this.txActiveFrame.bitTimerUs >= this.txActiveFrame.bitDurUs) {
              this.txActiveFrame.bitTimerUs -= this.txActiveFrame.bitDurUs;
              this.txActiveFrame.bitIdx++;
              if (this.txActiveFrame.bitIdx >= this.txActiveFrame.bits.length) {
                this.txActiveFrame = null;
              }
            }
          }
        } else {
          this.txActiveFrame = null;
        }

        // 4. Inject Digital EMI Noise / Glitch Faults
        let isGlitch = 0;
        if (this.faults.noiseGlitch) {
          if (Math.random() < 0.0085) {
            clkBit ^= 1;
            isGlitch = 1;
          }
          if (Math.random() < 0.0095) {
            pwmBit ^= 1;
            isGlitch = 1;
          }
          if (Math.random() < 0.007) {
            uartBit ^= 1;
            isGlitch = 1;
          }
        }

        // Write to Ring Buffers
        const idx = this.writeIdx;
        this.clkBuf[idx] = clkBit;
        this.pwmBuf[idx] = pwmBit;
        this.uartBuf[idx] = uartBit;
        this.adcBuf[idx] = targetV;
        this.glitchBuf[idx] = isGlitch;

        // Run Logic Analyzer UART Protocol Decoder on the actual written sample
        this.stepUartDecoder(uartBit, this.totalSamples, isGlitch);

        this.writeIdx = (idx + 1) % BUFFER_LEN;
        this.totalSamples++;
      }

      if (regDirty && this.onRegistersChanged) {
        this.onRegistersChanged();
      }
    }

    /**
     * Real-time Logic Analyzer UART RX Decoder.
     * Samples the actual uartBuf waveform at termBaud, catching start bits,
     * data bits, parity, stop bit framing errors, and mid-bit glitches!
     */
    stepUartDecoder(sampleVal, sampleNum, isGlitch) {
      if (this.rxState === 'IDLE') {
        if (this.rxLastSample === 1 && sampleVal === 0) {
          // Falling edge detected -> potential START bit
          this.rxParityEnabled = this.getBit('SYS_CTRL', SYS_BITS.PARITY_EN) === 1;
          this.rxBitDurUs = 1000000 / Math.max(300, this.termBaud);
          this.rxTotalBits = this.rxParityEnabled ? 11 : 10;
          this.rxState = 'BITS';
          this.rxElapsedUs = SAMPLE_DT_US * 0.5;
          this.rxStartSampleIdx = sampleNum;
          this.rxCapturedBits = [];
          this.rxCurrentBitTarget = 0;
          this.rxTransitionsInBit = 0;
          this.rxLastBitVal = sampleVal;
        }
      } else if (this.rxState === 'BITS') {
        this.rxElapsedUs += SAMPLE_DT_US;
        if (sampleVal !== this.rxLastBitVal) {
          this.rxTransitionsInBit++;
          this.rxLastBitVal = sampleVal;
        }

        const bitCenterUs = (this.rxCurrentBitTarget + 0.5) * this.rxBitDurUs;
        if (this.rxElapsedUs >= bitCenterUs) {
          this.rxCapturedBits.push({
            bitIdx: this.rxCurrentBitTarget,
            val: sampleVal,
            sampleNum,
            glitchCount: this.rxTransitionsInBit + (isGlitch ? 1 : 0)
          });
          this.rxCurrentBitTarget++;
          this.rxTransitionsInBit = 0;

          if (this.rxCurrentBitTarget >= this.rxTotalBits) {
            this.finalizeDecodedFrame(sampleNum);
            this.rxState = 'IDLE';
          }
        }
      }
      this.rxLastSample = sampleVal;
    }

    finalizeDecodedFrame(endSampleNum) {
      const bits = this.rxCapturedBits;
      const startBit = bits[0]?.val ?? 1;
      let byteVal = 0;
      let ones = 0;
      let hasGlitch = false;

      for (let i = 0; i < 8; i++) {
        const b = bits[1 + i];
        if (b) {
          byteVal |= (b.val << i);
          ones += b.val;
          if (b.glitchCount > 2) hasGlitch = true;
        }
      }

      let parityErr = false;
      let stopBit = 1;
      if (this.rxParityEnabled) {
        const parBit = bits[9]?.val ?? 0;
        if ((ones % 2) !== parBit) parityErr = true;
        stopBit = bits[10]?.val ?? 0;
      } else {
        stopBit = bits[9]?.val ?? 0;
      }

      const frameErr = (startBit !== 0) || (stopBit !== 1);
      const baudRatio = Math.abs(this.getEffectiveTxBaud() - this.termBaud) / this.termBaud;
      const baudSkewErr = frameErr && baudRatio > 0.06;

      let errorType = null;
      if (frameErr) {
        errorType = baudSkewErr ? 'BAUD ERR' : 'FRAME ERR';
      } else if (parityErr) {
        errorType = 'PARITY ERR';
      } else if (hasGlitch) {
        errorType = 'GLITCH';
      }

      // If noise was injected right on the start edge (spurious tiny glitch < 1/4 bit), mark as glitch
      const valid = errorType === null;
      if (!valid) {
        this.uartErrorCount++;
      }

      const ch = (byteVal >= 32 && byteVal <= 126) ? String.fromCharCode(byteVal) : null;
      const frame = {
        startSample: this.rxStartSampleIdx,
        endSample: endSampleNum + Math.round((this.rxBitDurUs * 0.5) / SAMPLE_DT_US),
        bitDurSamples: this.rxBitDurUs / SAMPLE_DT_US,
        parityEnabled: this.rxParityEnabled,
        bits,
        byteVal,
        char: ch,
        valid,
        errorType
      };

      this.lastDecodedByte = frame;
      this.decodedFrames.push(frame);
      if (this.decodedFrames.length > 80) {
        this.decodedFrames.shift();
      }

      if (this.onTerminalByte) {
        this.onTerminalByte(frame);
      }
    }

    /** Read sample at absolute sample index (returns default if outside history) */
    getSampleAt(absSampleNum) {
      const oldest = this.totalSamples - BUFFER_LEN;
      if (absSampleNum < oldest || absSampleNum >= this.totalSamples) {
        return { clk: 0, pwm: 0, uart: 1, adc: 2.5, glitch: 0 };
      }
      const idx = ((absSampleNum % BUFFER_LEN) + BUFFER_LEN) % BUFFER_LEN;
      return {
        clk: this.clkBuf[idx],
        pwm: this.pwmBuf[idx],
        uart: this.uartBuf[idx],
        adc: this.adcBuf[idx],
        glitch: this.glitchBuf[idx]
      };
    }

    isUartTransmitting() {
      return this.txActiveFrame !== null || this.txQueue.length > 0;
    }
  }

  SiliconLab.SYS_BITS = SYS_BITS;
  SiliconLab.Engine = SiliconLabEngine;
})(window.SiliconLab = window.SiliconLab || {});
