(function (global) {
  'use strict';

  const REGISTER_DEFS = [
    {
      key: 'SYS_CTRL',
      addr: '0x80',
      desc: 'System & Peripheral Enable Bits',
      channel: 'clk',
      bitClass: '',
      bitLabels: ['INV', 'PAR', 'AUT', 'LNK', 'ADC', 'TX', 'PWM', 'MCU'],
      bitTitles: [
        'Bit 0: INV_PWM (Invert PWM polarity)',
        'Bit 1: PARITY_EN (UART Even Parity bit)',
        'Bit 2: UART_AUTO (Auto telemetry stream)',
        'Bit 3: ADC_PWM (Couple ADC0 -> OCR1A)',
        'Bit 4: ADC_EN (Enable ADC sampler)',
        'Bit 5: UART_EN (Enable UART TX)',
        'Bit 6: PWM_EN (Enable OC1A PWM output)',
        'Bit 7: MCU_EN (Master CPU Clock Enable)'
      ],
      getEffect: (eng) => {
        const mcu = eng.getBit('SYS_CTRL', 7);
        const pwm = eng.getBit('SYS_CTRL', 6);
        const tx = eng.getBit('SYS_CTRL', 5);
        return mcu ? `MCU:ON PWM:${pwm ? 'ON' : 'OFF'} TX:${tx ? 'ON' : 'OFF'}` : 'CPU HALTED';
      },
      presets: [
        { label: 'ALL ON', val: 0b11110100 },
        { label: '+PARITY', val: 0b11110110 },
        { label: 'ADC→PWM', val: 0b11111100 },
        { label: 'HALT', val: 0b01110100 }
      ]
    },
    {
      key: 'TCCR_PSC',
      addr: '0x81',
      desc: 'Timer Clock Prescaler (DIV[4:0] | CS[2:0])',
      channel: 'clk',
      bitClass: '',
      bitLabels: ['CS0', 'CS1', 'CS2', 'DV0', 'DV1', 'DV2', 'DV3', 'DV4'],
      bitTitles: [
        'CS0: Coarse Prescaler bit 0',
        'CS1: Coarse Prescaler bit 1',
        'CS2: Coarse Prescaler bit 2',
        'DV0: Fine Divider bit 0',
        'DV1: Fine Divider bit 1',
        'DV2: Fine Divider bit 2',
        'DV3: Fine Divider bit 3',
        'DV4: Fine Divider bit 4'
      ],
      getEffect: (eng) => {
        const clk = eng.getClkFreqHz();
        const pwm = eng.getPwmFreqHz();
        const fmt = (hz) => hz >= 1000 ? `${(hz / 1000).toFixed(2)}k` : `${Math.round(hz)}Hz`;
        return `CLK ${fmt(clk)} • PWM ${fmt(pwm)}`;
      },
      presets: [
        { label: '8kHz', val: 0x01 },
        { label: '2kHz', val: 0x03 },
        { label: '1kHz', val: 0x04 },
        { label: '500Hz', val: 0x05 },
        { label: '250Hz', val: 0x06 }
      ]
    },
    {
      key: 'OCR1A',
      addr: '0x82',
      desc: 'PWM Output Compare Duty Cycle',
      channel: 'pwm',
      bitClass: 'pwm-bit',
      bitLabels: ['b0', 'b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7'],
      bitTitles: Array.from({ length: 8 }, (_, i) => `OCR1A Bit ${i} (weight ${1 << i})`),
      getEffect: (eng) => `Duty ${(eng.getDutyRatio() * 100).toFixed(1)}% • ${Math.round(eng.getDutyRatio() * 180)}°`,
      presets: [
        { label: '10%', val: 26 },
        { label: '25%', val: 64 },
        { label: '50%', val: 128 },
        { label: '75%', val: 191 },
        { label: '90%', val: 230 }
      ]
    },
    {
      key: 'UBRR0',
      addr: '0x84',
      desc: 'UART Baud Rate Generator Divider',
      channel: 'uart',
      bitClass: 'uart-bit',
      bitLabels: ['b0', 'b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7'],
      bitTitles: Array.from({ length: 8 }, (_, i) => `UBRR0 Bit ${i} (weight ${1 << i})`),
      getEffect: (eng) => {
        const nom = eng.getMcuBaud();
        const eff = eng.getEffectiveTxBaud();
        return eng.faults.baudMismatch ? `${nom} → ${eff} bps (DRIFT!)` : `${nom} bps`;
      },
      presets: [
        { label: '2400', val: 0x2f },
        { label: '4800', val: 0x17 },
        { label: '9600', val: 0x0b },
        { label: '19.2k', val: 0x05 },
        { label: '38.4k', val: 0x02 },
        { label: '115.2k', val: 0x00 }
      ]
    },
    {
      key: 'ADCH',
      addr: '0x86',
      desc: 'ADC0 Conversion Data High Byte',
      channel: 'adc',
      bitClass: 'adc-bit',
      bitLabels: ['b0', 'b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7'],
      bitTitles: Array.from({ length: 8 }, (_, i) => `ADCH Bit ${i} (live from ADC0, click to test)`),
      getEffect: (eng) => `${((eng.regs.ADCH / 255) * 5).toFixed(2)} V (POT ${eng.potValue})`,
      presets: null
    }
  ];

  class RegisterPanelController {
    constructor(engine) {
      this.engine = engine;
      this.container = document.getElementById('register-list');
      this.cards = {};
      this.highlightedChannel = null;

      this.buildDOM();
      this.refresh();
    }

    buildDOM() {
      this.container.innerHTML = '';

      for (const def of REGISTER_DEFS) {
        const card = document.createElement('section');
        card.className = 'reg-card';
        card.dataset.reg = def.key;
        card.dataset.channel = def.channel;

        const top = document.createElement('div');
        top.className = 'reg-top';
        top.innerHTML = `
          <div class="reg-name-wrap">
            <span class="reg-name">${def.key}</span>
            <span class="reg-addr">${def.addr}</span>
          </div>
          <div class="reg-values">
            <span class="reg-hex">0x00</span>
            <span class="reg-dec">0</span>
          </div>
        `;

        const desc = document.createElement('div');
        desc.className = 'reg-desc';
        desc.innerHTML = `<span>${def.desc}</span><span class="reg-effect"></span>`;

        const bitGrid = document.createElement('div');
        bitGrid.className = 'bit-grid';

        const bitButtons = [];
        // Render MSB (Bit 7) -> LSB (Bit 0)
        for (let b = 7; b >= 0; b--) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = `bit-btn ${def.bitClass}`;
          btn.title = def.bitTitles[b];
          btn.innerHTML = `
            <span class="bit-idx">${b}</span>
            <span class="bit-val">0</span>
            <span class="bit-lbl">${def.bitLabels[b]}</span>
          `;
          btn.addEventListener('click', () => {
            if (def.key === 'ADCH') {
              // Toggling ADCH sets potentiometer value if ADC_EN is active so user can test bits directly
              const next = this.engine.regs.ADCH ^ (1 << b);
              this.engine.potValue = next;
              this.engine.setRegister('ADCH', next);
            } else {
              this.engine.toggleBit(def.key, b);
            }
            this.refresh();
          });
          bitGrid.appendChild(btn);
          bitButtons[b] = btn;
        }

        card.appendChild(top);
        card.appendChild(desc);
        card.appendChild(bitGrid);

        if (def.presets) {
          const presetsRow = document.createElement('div');
          presetsRow.className = 'reg-presets';
          for (const p of def.presets) {
            const pill = document.createElement('button');
            pill.type = 'button';
            pill.className = 'preset-pill';
            pill.textContent = p.label;
            pill.addEventListener('click', () => {
              this.engine.setRegister(def.key, p.val);
              this.refresh();
            });
            presetsRow.appendChild(pill);
          }
          card.appendChild(presetsRow);
        }

        this.container.appendChild(card);
        this.cards[def.key] = {
          def,
          card,
          hexEl: top.querySelector('.reg-hex'),
          decEl: top.querySelector('.reg-dec'),
          effectEl: desc.querySelector('.reg-effect'),
          bitButtons
        };
      }
    }

    setHighlightedChannel(ch) {
      this.highlightedChannel = ch;
      for (const entry of Object.values(this.cards)) {
        entry.card.classList.toggle('highlighted', Boolean(ch && entry.def.channel === ch));
      }
    }

    refresh() {
      for (const entry of Object.values(this.cards)) {
        const val = this.engine.regs[entry.def.key] & 0xff;
        entry.hexEl.textContent = `0x${val.toString(16).toUpperCase().padStart(2, '0')}`;
        entry.decEl.textContent = val;
        entry.effectEl.textContent = entry.def.getEffect(this.engine);

        for (let b = 0; b < 8; b++) {
          const isOn = ((val >> b) & 1) === 1;
          const btn = entry.bitButtons[b];
          btn.classList.toggle('on', isOn);
          btn.querySelector('.bit-val').textContent = isOn ? '1' : '0';
        }
      }
    }
  }

  SiliconLab.RegisterPanelController = RegisterPanelController;
})(window.SiliconLab = window.SiliconLab || {});
