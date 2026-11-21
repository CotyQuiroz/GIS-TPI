import {fromLonLat, toLonLat} from 'ol/proj';
import TileLayer from 'ol/layer/Tile';
import OSM from 'ol/source/OSM';
import {ScaleLine, OverviewMap} from 'ol/control';
import {DragPan, DragZoom} from 'ol/interaction';
import {always} from 'ol/events/condition';
import {INITIAL_VIEW} from './config.js';

/**
 * Configura todas las herramientas e indicadores de navegación del mapa:
 * - Paneo (arrastre con inercia + flechas del teclado)
 * - Zoom animado (+ / -, rueda del mouse, doble clic, teclado)
 * - Zoom por ventana (caja de selección)
 * - Vista inicial (Home)
 * - Historial de vistas (Atrás / Adelante)
 * - Restablecer rotación (Brújula / Norte)
 * - Mi ubicación (Geolocalización)
 * - Pantalla completa
 * - Barra de escala, mapa de referencia (minimap) y coordenadas en vivo
 *
 * @param {import('ol/Map').default} map
 */
export function setupNavigation(map) {
  const view = map.getView();
  const mapElement = map.getTargetElement();
  const appElement = document.getElementById('app');

  // --- Referencias al DOM ---
  const btnPan = document.getElementById('btn-pan');
  const btnZoomBox = document.getElementById('btn-zoom-box');
  const btnZoomIn = document.getElementById('btn-zoom-in');
  const btnZoomOut = document.getElementById('btn-zoom-out');
  const btnHome = document.getElementById('btn-home');
  const btnPrev = document.getElementById('btn-prev');
  const btnNext = document.getElementById('btn-next');
  const btnLocate = document.getElementById('btn-locate');
  const btnNorth = document.getElementById('btn-north');
  const compassIcon = document.getElementById('compass-icon');
  const btnFullscreen = document.getElementById('btn-fullscreen');

  const zoomBadge = document.getElementById('zoom-badge');
  const hudCoords = document.getElementById('hud-coords');
  const hudZoom = document.getElementById('hud-zoom');
  const hudMode = document.getElementById('hud-mode');
  const toastEl = document.getElementById('toast');

  // --- Toast sutil para notificaciones ---
  let toastTimeout = null;
  function showToast(message) {
    if (!toastEl) return;
    toastEl.textContent = message;
    toastEl.classList.add('is-visible');
    clearTimeout(toastTimeout);
    toastTimeout = setTimeout(() => {
      toastEl.classList.remove('is-visible');
    }, 2400);
  }

  // --- Controles de OpenLayers (Escala gráfica + Mapa de referencia) ---
  const scaleLine = new ScaleLine({
    units: 'metric',
    bar: false,
    minWidth: 90,
  });
  map.addControl(scaleLine);

  const overviewMap = new OverviewMap({
    className: 'ol-overviewmap custom-overviewmap',
    layers: [
      new TileLayer({
        source: new OSM(),
      }),
    ],
    collapsed: window.innerWidth < 768,
    collapsible: true,
    tipLabel: 'Mapa de referencia',
    label: '🗺',
    collapseLabel: '×',
  });
  map.addControl(overviewMap);

  // --- Modos de interacción: Paneo vs Zoom por ventana ---
  const dragPanInteraction = map
    .getInteractions()
    .getArray()
    .find((interaction) => interaction instanceof DragPan);

  const boxZoomInteraction = new DragZoom({
    condition: always,
    className: 'custom-dragzoom',
    duration: INITIAL_VIEW.animationDuration,
  });
  boxZoomInteraction.setActive(false);
  map.addInteraction(boxZoomInteraction);

  let currentMode = 'pan';

  function setNavigationMode(mode, notify = false) {
    currentMode = mode;
    const isPan = mode === 'pan';

    if (dragPanInteraction) {
      dragPanInteraction.setActive(isPan);
    }
    boxZoomInteraction.setActive(!isPan);

    btnPan.classList.toggle('is-active', isPan);
    btnZoomBox.classList.toggle('is-active', !isPan);
    btnPan.setAttribute('aria-pressed', String(isPan));
    btnZoomBox.setAttribute('aria-pressed', String(!isPan));

    mapElement.classList.toggle('mode-zoom-box', !isPan);
    hudMode.textContent = isPan
      ? 'Paneo'
      : 'Zoom por ventana · Arrastrá un área (Esc para salir)';

    if (notify) {
      showToast(
        isPan
          ? 'Modo paneo activo'
          : 'Arrastrá un rectángulo para hacer zoom (Esc para volver)'
      );
    }
  }

  btnPan.addEventListener('click', () => setNavigationMode('pan'));
  btnZoomBox.addEventListener('click', () => {
    const nextMode = currentMode === 'zoom-box' ? 'pan' : 'zoom-box';
    setNavigationMode(nextMode, nextMode === 'zoom-box');
  });

  // Esc vuelve al modo Paneo
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && currentMode !== 'pan') {
      setNavigationMode('pan');
    }
  });

  // Feedback visual del cursor al arrastrar en modo paneo
  mapElement.addEventListener('pointerdown', () => {
    if (currentMode === 'pan') {
      mapElement.classList.add('is-grabbing');
    }
  });
  window.addEventListener('pointerup', () => {
    mapElement.classList.remove('is-grabbing');
  });

  // --- Controles de Zoom y Vista Inicial ---
  function animateZoom(delta) {
    const currentZoom = view.getZoom();
    if (currentZoom === undefined) return;
    const targetZoom = Math.min(
      INITIAL_VIEW.maxZoom,
      Math.max(INITIAL_VIEW.minZoom, Math.round(currentZoom) + delta)
    );
    view.animate({
      zoom: targetZoom,
      duration: INITIAL_VIEW.animationDuration,
    });
  }

  btnZoomIn.addEventListener('click', () => animateZoom(1));
  btnZoomOut.addEventListener('click', () => animateZoom(-1));

  btnHome.addEventListener('click', () => {
    view.animate({
      center: fromLonLat(INITIAL_VIEW.lonLat),
      zoom: INITIAL_VIEW.zoom,
      rotation: 0,
      duration: 500,
    });
  });

  // --- Historial de vistas (Atrás / Adelante) ---
  const history = [];
  let historyIndex = -1;
  let isNavigatingHistory = false;
  const MAX_HISTORY = 30;

  function updateHistoryButtons() {
    btnPrev.disabled = historyIndex <= 0;
    btnNext.disabled = historyIndex >= history.length - 1;
  }

  function isSameState(a, b) {
    if (!a || !b) return false;
    return (
      Math.abs(a.center[0] - b.center[0]) < 1 &&
      Math.abs(a.center[1] - b.center[1]) < 1 &&
      Math.abs(a.zoom - b.zoom) < 0.01 &&
      Math.abs(a.rotation - b.rotation) < 0.005
    );
  }

  function recordViewState() {
    if (isNavigatingHistory) {
      isNavigatingHistory = false;
      updateHistoryButtons();
      return;
    }

    const center = view.getCenter();
    const zoom = view.getZoom();
    const rotation = view.getRotation();
    if (!center || zoom === undefined) return;

    const snapshot = {
      center: [...center],
      zoom,
      rotation,
    };

    if (isSameState(history[historyIndex], snapshot)) {
      return;
    }

    // Descarta historial futuro si el usuario navegó manualmente
    if (historyIndex < history.length - 1) {
      history.splice(historyIndex + 1);
    }

    history.push(snapshot);
    if (history.length > MAX_HISTORY) {
      history.shift();
    } else {
      historyIndex += 1;
    }

    updateHistoryButtons();
  }

  function goToHistory(delta) {
    const nextIndex = historyIndex + delta;
    if (nextIndex < 0 || nextIndex >= history.length) return;

    historyIndex = nextIndex;
    isNavigatingHistory = true;
    const target = history[historyIndex];
    updateHistoryButtons();

    view.animate({
      center: target.center,
      zoom: target.zoom,
      rotation: target.rotation,
      duration: INITIAL_VIEW.animationDuration,
    });
  }

  map.on('moveend', recordViewState);
  btnPrev.addEventListener('click', () => goToHistory(-1));
  btnNext.addEventListener('click', () => goToHistory(1));

  // --- Brújula / Restablecer Norte ---
  function updateRotationUI() {
    const rotation = view.getRotation() || 0;
    const degrees = (rotation * 180) / Math.PI;
    compassIcon.style.transform = `rotate(${degrees}deg)`;
    const isRotated = Math.abs(rotation) > 0.01;
    btnNorth.classList.toggle('is-highlighted', isRotated);
  }

  view.on('change:rotation', updateRotationUI);
  btnNorth.addEventListener('click', () => {
    if (Math.abs(view.getRotation()) < 0.01) {
      showToast('El mapa ya está orientado al norte (Alt + Shift + arrastrar para rotar)');
      return;
    }
    view.animate({
      rotation: 0,
      duration: INITIAL_VIEW.animationDuration,
    });
  });

  // --- Nivel de Zoom en vivo ---
  function updateZoomUI() {
    const zoom = view.getZoom();
    if (zoom === undefined) return;
    const rounded = zoom.toFixed(1);
    zoomBadge.textContent = Math.round(zoom);
    hudZoom.textContent = `Zoom ${rounded}`;
    btnZoomIn.disabled = zoom >= INITIAL_VIEW.maxZoom - 0.01;
    btnZoomOut.disabled = zoom <= INITIAL_VIEW.minZoom + 0.01;
  }

  view.on('change:resolution', updateZoomUI);

  // --- Coordenadas del puntero (EPSG:4326) ---
  map.on('pointermove', (event) => {
    if (event.dragging) return;
    const [lon, lat] = toLonLat(event.coordinate);
    hudCoords.textContent = `${lat.toFixed(5)}°, ${lon.toFixed(5)}°`;
  });

  mapElement.addEventListener('pointerleave', () => {
    hudCoords.textContent = 'Mové el cursor sobre el mapa';
  });

  // --- Mi ubicación (Geolocalización) ---
  btnLocate.addEventListener('click', () => {
    if (!navigator.geolocation) {
      showToast('Tu navegador no soporta geolocalización');
      return;
    }

    btnLocate.classList.add('is-loading');
    navigator.geolocation.getCurrentPosition(
      (position) => {
        btnLocate.classList.remove('is-loading');
        const {longitude, latitude} = position.coords;
        view.animate({
          center: fromLonLat([longitude, latitude]),
          zoom: Math.max(view.getZoom() || 12, 14),
          duration: 600,
        });
        showToast('Centrado en tu ubicación actual');
      },
      () => {
        btnLocate.classList.remove('is-loading');
        showToast('No se pudo obtener tu ubicación (verificá los permisos)');
      },
      {enableHighAccuracy: true, timeout: 8000}
    );
  });

  // --- Pantalla completa ---
  function updateFullscreenUI() {
    const isFullscreen = Boolean(document.fullscreenElement);
    btnFullscreen.classList.toggle('is-fullscreen', isFullscreen);
    btnFullscreen.setAttribute(
      'data-tooltip',
      isFullscreen ? 'Salir de pantalla completa' : 'Pantalla completa'
    );
    btnFullscreen.setAttribute(
      'aria-label',
      isFullscreen ? 'Salir de pantalla completa' : 'Pantalla completa'
    );
  }

  btnFullscreen.addEventListener('click', async () => {
    try {
      if (!document.fullscreenElement) {
        await appElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      showToast('No se pudo cambiar el modo de pantalla completa');
    }
  });

  document.addEventListener('fullscreenchange', updateFullscreenUI);

  // --- Estado inicial ---
  setNavigationMode('pan');
  updateZoomUI();
  updateRotationUI();
  updateFullscreenUI();
  updateHistoryButtons();
}
