(function () {
  'use strict';

  document.addEventListener('DOMContentLoaded', () => {
    const engine = new SiliconLab.Engine();

    let regPanel = null;
    let scope = null;
    let canvasNodes = null;

    const handleChannelHighlight = (ch) => {
      regPanel?.setHighlightedChannel(ch);
      scope?.setHighlightedChannel(ch);
    };

    canvasNodes = new SiliconLab.CanvasNodesController(engine, handleChannelHighlight);
    regPanel = new SiliconLab.RegisterPanelController(engine);
    scope = new SiliconLab.ScopeRenderer(engine);

    // Populate initial pre-seeded UART boot frames in Serial Terminal
    for (const fr of engine.decodedFrames) {
      canvasNodes.appendTerminalFrame(fr);
    }

    engine.onTerminalByte = (frame) => {
      canvasNodes.appendTerminalFrame(frame);
    };

    engine.onRegistersChanged = () => {
      regPanel.refresh();
    };

    // Topbar Simulation Controls
    const btnSimToggle = document.getElementById('btn-sim-toggle');
    const btnResetMcu = document.getElementById('btn-reset-mcu');
    const errCountEl = document.getElementById('readout-err-count');
    const faultButtons = document.querySelectorAll('.fault-switch[data-fault]');

    const syncTopbarControls = () => {
      btnSimToggle.classList.toggle('active', engine.running);
      btnSimToggle.classList.toggle('paused', !engine.running);
      btnSimToggle.querySelector('.btn-label').textContent = engine.running ? 'RUNNING' : 'PAUSED';

      faultButtons.forEach((btn) => {
        const key = btn.dataset.fault;
        btn.setAttribute('aria-pressed', engine.faults[key] ? 'true' : 'false');
      });

      errCountEl.textContent = engine.uartErrorCount;
      errCountEl.className = `pill-val ${engine.uartErrorCount > 0 ? 'err' : 'ok'}`;
    };

    btnSimToggle.addEventListener('click', () => {
      engine.running = !engine.running;
      syncTopbarControls();
    });

    btnResetMcu.addEventListener('click', () => {
      document.getElementById('uart-console').innerHTML = '';
      document.getElementById('uart-term-baud').value = '9600';
      engine.reset();
      syncTopbarControls();
      regPanel.refresh();
    });

    faultButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.fault;
        engine.faults[key] = !engine.faults[key];
        syncTopbarControls();
        regPanel.refresh();
        // Immediately trigger a fresh UART packet when toggling UART-affecting faults so user sees impact right away
        if (engine.faults[key] && (key === 'baudMismatch' || key === 'noiseGlitch')) {
          engine.enqueueTelemetry();
        }
      });
    });

    // Spacebar toggles scope pause (when not typing in an input)
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Space' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) {
        e.preventDefault();
        scope.togglePause();
      }
    });

    syncTopbarControls();

    // Main 60fps animation loop
    let lastTs = performance.now();
    const frame = (now) => {
      const dtSec = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
      lastTs = now;

      engine.stepRealTime(dtSec);
      canvasNodes.updateDOM(dtSec);
      canvasNodes.renderWires();
      scope.render();

      errCountEl.textContent = engine.uartErrorCount;
      errCountEl.className = `pill-val ${engine.uartErrorCount > 0 ? 'err' : 'ok'}`;

      requestAnimationFrame(frame);
    };

    requestAnimationFrame(frame);
  });
})();
