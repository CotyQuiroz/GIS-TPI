import {fromLonLat, toLonLat} from 'ol/proj';
import {ScaleLine, OverviewMap} from 'ol/control';
import {DragPan, DragZoom, DoubleClickZoom} from 'ol/interaction';
import {always} from 'ol/events/condition';
import VectorLayer from 'ol/layer/Vector';
import VectorSource from 'ol/source/Vector';
import Feature from 'ol/Feature';
import Point from 'ol/geom/Point';
import {Style, Fill, Stroke, Circle as CircleStyle} from 'ol/style';
import {INITIAL_VIEW} from './config.js';
import {createCleanOsmLayer} from './cleanOsmLayer.js';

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

  const locationMarkerSource = new VectorSource();
  const locationMarkerLayer = new VectorLayer({
    source: locationMarkerSource,
    zIndex: 97,
    style: [
      new Style({
        image: new CircleStyle({
          radius: 10,
          fill: new Fill({color: 'rgba(37, 99, 235, 0.18)'}),
          stroke: new Stroke({color: '#2563eb', width: 2}),
        }),
      }),
      new Style({
        image: new CircleStyle({
          radius: 4,
          fill: new Fill({color: '#2563eb'}),
          stroke: new Stroke({color: '#ffffff', width: 1.5}),
        }),
      }),
    ],
  });
  map.addLayer(locationMarkerLayer);

  let locationCapture = null;
  let locationRequestId = 0;
  const locationCaptureListeners = new Set();

  // --- Referencias al DOM ---
  const btnPan = document.getElementById('btn-pan');
  const btnZoomBox = document.getElementById('btn-zoom-box');
  const btnZoomIn = document.getElementById('btn-zoom-in');
  const btnZoomOut = document.getElementById('btn-zoom-out');
  const btnHome = document.getElementById('btn-home');
  const btnPrev = document.getElementById('btn-prev');
  const btnNext = document.getElementById('btn-next');
  const btnLocate = document.getElementById('btn-locate');
  const btnClearLocation = document.getElementById('btn-clear-location');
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

  function notifyLocationCapture() {
    for (const listener of locationCaptureListeners) {
      listener();
    }
  }

  function clearLocationCapture() {
    locationCapture = null;
    locationMarkerSource.clear();
    locationMarkerLayer.setVisible(true);
    btnClearLocation.hidden = true;
    notifyLocationCapture();
  }

  // --- Controles de OpenLayers (Escala gráfica + Mapa de referencia) ---
  const scaleLine = new ScaleLine({
    target: document.getElementById('scale-line-target') || undefined,
    units: 'metric',
    bar: false,
    minWidth: 90,
  });
  map.addControl(scaleLine);

  const overviewMapTarget = document.getElementById('overview-map-target');
  const minimapShell = document.getElementById('minimap-shell');
  const btnMinimapTongue = document.getElementById('btn-minimap-tongue');

  const overviewMap = new OverviewMap({
    className: 'ol-overviewmap custom-overviewmap',
    target: overviewMapTarget || undefined,
    layers: [
      createCleanOsmLayer({
        visible: true,
        id: 'overview-osm-clean',
      }),
    ],
    collapsed: false,
    collapsible: false,
  });
  map.addControl(overviewMap);

  // Ocultar / mostrar mapa de referencia con lengüeta y animación elástica
  if (minimapShell && btnMinimapTongue) {
    let isMinimapHidden = window.innerWidth < 768;

    function applyMinimapState(hidden, animate) {
      isMinimapHidden = hidden;
      minimapShell.classList.remove('is-hiding', 'is-showing');
      if (animate) {
        // Reinicia keyframes para reproducir el rebote en cada clic
        void minimapShell.offsetWidth;
        minimapShell.classList.add(hidden ? 'is-hiding' : 'is-showing');
      }
      minimapShell.classList.toggle('is-hidden', hidden);
      btnMinimapTongue.setAttribute('aria-expanded', String(!hidden));
      btnMinimapTongue.setAttribute(
        'aria-label',
        hidden ? 'Mostrar mapa de referencia' : 'Ocultar mapa de referencia'
      );
      btnMinimapTongue.title = hidden
        ? 'Mostrar mapa de referencia'
        : 'Ocultar mapa de referencia';
    }

    applyMinimapState(isMinimapHidden, false);

    btnMinimapTongue.addEventListener('click', () => {
      applyMinimapState(!isMinimapHidden, true);
    });
  }

  // --- Modos de interacción: Paneo, Zoom por ventana, Consultas y Medición ---
  const dragPanInteraction = map
    .getInteractions()
    .getArray()
    .find((interaction) => interaction instanceof DragPan);

  const doubleClickZoomInteraction = map
    .getInteractions()
    .getArray()
    .find((interaction) => interaction instanceof DoubleClickZoom);

  const boxZoomInteraction = new DragZoom({
    condition: always,
    className: 'custom-dragzoom',
    duration: INITIAL_VIEW.animationDuration,
  });
  boxZoomInteraction.setActive(false);
  map.addInteraction(boxZoomInteraction);

  const modeListeners = new Set();
  let currentMode = 'pan';

  const MODE_LABELS = {
    pan: 'Paneo',
    'zoom-box': 'Zoom por ventana · Arrastrá un área (Esc para salir)',
    'query-point': 'Consulta por punto · Hacé clic en el mapa (Esc para salir)',
    'query-box': 'Consulta por rectángulo · Arrastrá un área (Esc para salir)',
    'measure-distance': 'Medir distancia · Clic para agregar puntos, doble clic para finalizar',
    'add-feature': 'Nuevo elemento · Hacé clic en el mapa para ubicar el punto (Esc para salir)',
  };

  function setNavigationMode(mode, notify = false) {
    currentMode = mode;
    const isPan = mode === 'pan';
    const isZoomBox = mode === 'zoom-box';
    const isQueryPoint = mode === 'query-point';
    const isQueryBox = mode === 'query-box';
    const isMeasure = mode === 'measure-distance';
    const isAddFeature = mode === 'add-feature';

    // En paneo, consulta por punto, medición y alta de elemento se puede arrastrar el mapa
    if (dragPanInteraction) {
      dragPanInteraction.setActive(isPan || isQueryPoint || isMeasure || isAddFeature);
    }
    // En medición desactivamos DoubleClickZoom para que doble clic finalice la línea sin hacer zoom
    if (doubleClickZoomInteraction) {
      doubleClickZoomInteraction.setActive(!isMeasure);
    }
    boxZoomInteraction.setActive(isZoomBox);

    btnPan.classList.toggle('is-active', isPan);
    btnZoomBox.classList.toggle('is-active', isZoomBox);
    btnPan.setAttribute('aria-pressed', String(isPan));
    btnZoomBox.setAttribute('aria-pressed', String(isZoomBox));

    mapElement.classList.toggle('mode-zoom-box', isZoomBox || isQueryBox || isMeasure || isAddFeature);
    mapElement.classList.toggle('mode-query-point', isQueryPoint);
    hudMode.textContent = MODE_LABELS[mode] || 'Paneo';

    if (notify) {
      if (isPan) {
        showToast('Modo paneo activo');
      } else if (isZoomBox) {
        showToast('Arrastrá un rectángulo para hacer zoom (Esc para volver)');
      } else if (isQueryPoint) {
        showToast('Hacé clic en el mapa para consultar atributos (Esc para volver)');
      } else if (isQueryBox) {
        showToast('Arrastrá un rectángulo para consultar elementos (Esc para volver)');
      } else if (isMeasure) {
        showToast('Hacé clic para trazar puntos y doble clic para finalizar (Esc para salir)');
      } else if (isAddFeature) {
        showToast('Hacé clic en el mapa para ubicar el nuevo punto');
      }
    }

    for (const listener of modeListeners) {
      listener(mode);
    }
  }

  btnPan.addEventListener('click', () => setNavigationMode('pan'));
  btnZoomBox.addEventListener('click', () => {
    const nextMode = currentMode === 'zoom-box' ? 'pan' : 'zoom-box';
    setNavigationMode(nextMode, nextMode === 'zoom-box');
  });

  // Esc vuelve al modo Paneo desde cualquier herramienta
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
  function getEffectiveMinZoom() {
    const z = view.getConstrainedZoom(INITIAL_VIEW.minZoom);
    return z !== undefined ? z : INITIAL_VIEW.minZoom;
  }

  function getEffectiveMaxZoom() {
    const z = view.getConstrainedZoom(INITIAL_VIEW.maxZoom);
    return z !== undefined ? z : INITIAL_VIEW.maxZoom;
  }

  function animateZoom(delta) {
    const currentZoom = view.getZoom();
    if (currentZoom === undefined) return;
    const minZ = getEffectiveMinZoom();
    const maxZ = getEffectiveMaxZoom();
    // Pasos enteros exactos relativos al zoom mínimo visible (1, 2, 3, ...)
    const currentStep = Math.round(currentZoom - minZ);
    const targetZoom = Math.min(maxZ, Math.max(minZ, minZ + currentStep + delta));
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

  // --- Nivel de Zoom en vivo (normalizado para que el zoom más alejado sea 1) ---
  function updateZoomUI() {
    const zoom = view.getZoom();
    if (zoom === undefined) return;
    const minZ = getEffectiveMinZoom();
    const maxZ = getEffectiveMaxZoom();
    const displayZoom = Math.max(1, zoom - minZ + 1);
    const displayInt = Math.max(1, Math.round(displayZoom));

    zoomBadge.textContent = String(displayInt);
    hudZoom.textContent = `Zoom ${displayZoom.toFixed(1)}`;
    btnZoomIn.disabled = zoom >= maxZ - 0.05;
    btnZoomOut.disabled = zoom <= minZ + 0.05;
  }

  view.on('change:resolution', updateZoomUI);
  map.on('change:size', updateZoomUI);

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
    const requestId = ++locationRequestId;
    const capturedAt = new Date();
    const capturedAtLabel = new Intl.DateTimeFormat('es-AR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).format(capturedAt);

    clearLocationCapture();

    if (!navigator.geolocation) {
      showToast('Tu navegador no soporta geolocalización');
      return;
    }

    btnLocate.classList.add('is-loading');
    navigator.geolocation.getCurrentPosition(
      (position) => {
        if (requestId !== locationRequestId) return;

        btnLocate.classList.remove('is-loading');
        const {longitude, latitude} = position.coords;
        if (
          !Number.isFinite(longitude) ||
          !Number.isFinite(latitude) ||
          longitude < -180 ||
          longitude > 180 ||
          latitude < -90 ||
          latitude > 90
        ) {
          showToast('No se pudo obtener una ubicación válida');
          return;
        }

        const coordinates = [longitude, latitude];
        locationCapture = {coordinates, capturedAt: capturedAtLabel};
        locationMarkerSource.addFeature(
          new Feature(new Point(fromLonLat(coordinates)))
        );
        btnClearLocation.hidden = false;
        notifyLocationCapture();

        view.animate({
          center: fromLonLat(coordinates),
          zoom: Math.max(view.getZoom() || 12, 14),
          duration: 600,
        });
        showToast('Centrado en tu ubicación actual');
      },
      () => {
        if (requestId !== locationRequestId) return;

        btnLocate.classList.remove('is-loading');
        showToast('No se pudo obtener tu ubicación (verificá los permisos)');
      },
      {enableHighAccuracy: true, timeout: 8000}
    );
  });

  btnClearLocation.addEventListener('click', () => {
    locationRequestId += 1;
    btnLocate.classList.remove('is-loading');
    clearLocationCapture();
    showToast('Marcador de ubicación quitado');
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

  return {
    getMode: () => currentMode,
    setMode: setNavigationMode,
    showToast,
    getLocationCapture: () =>
      locationCapture
        ? {
            coordinates: [...locationCapture.coordinates],
            capturedAt: locationCapture.capturedAt,
          }
        : null,
    setLocationMarkerVisible: (visible) => locationMarkerLayer.setVisible(visible),
    onLocationCapture: (fn) => {
      locationCaptureListeners.add(fn);
      return () => locationCaptureListeners.delete(fn);
    },
    onModeChange: (fn) => {
      modeListeners.add(fn);
      return () => modeListeners.delete(fn);
    },
  };
}
