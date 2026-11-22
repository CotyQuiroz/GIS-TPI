import Draw from 'ol/interaction/Draw';
import VectorLayer from 'ol/layer/Vector';
import VectorSource from 'ol/source/Vector';
import Overlay from 'ol/Overlay';
import {LineString, MultiPoint} from 'ol/geom';
import {getLength} from 'ol/sphere';
import {unByKey} from 'ol/Observable';
import {Style, Stroke, Fill, Circle as CircleStyle} from 'ol/style';

/**
 * Formatea una longitud geodésica en metros según la unidad elegida ('auto' | 'km' | 'm').
 * @param {number} meters
 * @param {'auto' | 'km' | 'm'} unit
 */
function formatDistance(meters, unit = 'auto') {
  if (!Number.isFinite(meters) || meters <= 0) {
    return unit === 'km' ? '0 km' : '0 m';
  }

  if (unit === 'm' || (unit === 'auto' && meters < 1000)) {
    const rounded = meters < 10 ? meters.toFixed(1) : Math.round(meters).toLocaleString('es-AR');
    return `${rounded} m`;
  }

  const km = meters / 1000;
  const formatted = km.toLocaleString('es-AR', {
    minimumFractionDigits: km < 10 ? 2 : km < 100 ? 1 : 0,
    maximumFractionDigits: km < 10 ? 2 : 1,
  });
  return `${formatted} km`;
}

/**
 * Configura la herramienta de medición geodésica de distancias:
 * - Polilíneas multi-tramo con cálculo geodésico real (ol/sphere getLength)
 * - Lectura en vivo del total y del último tramo mientras se dibuja
 * - Etiquetas Clear Glass por tramo y total (con botón × para borrar cada medición individual)
 * - Selector de unidades (Auto / km / m), deshacer último vértice (Backspace / botón) y limpiar todo
 *
 * @param {import('ol/Map').default} map
 * @param {{ getMode: () => string, setMode: (mode: string, notify?: boolean) => void, showToast: (msg: string) => void, onModeChange: (fn: (mode: string) => void) => void }} navController
 */
export function setupMeasure(map, navController) {
  const view = map.getView();

  // --- Referencias al DOM ---
  const btnDockMeasure = document.getElementById('btn-measure-distance');
  const measureBar = document.getElementById('measure-bar');
  const measureTotalEl = document.getElementById('measure-total-value');
  const measureSegmentWrap = document.getElementById('measure-segment-wrap');
  const measureSegmentEl = document.getElementById('measure-segment-value');
  const measureCountEl = document.getElementById('measure-count-badge');
  const unitButtons = document.querySelectorAll('[data-measure-unit]');
  const btnUndoPoint = document.getElementById('btn-measure-undo');
  const btnClearMeasure = document.getElementById('btn-measure-clear');
  const btnExitMeasure = document.getElementById('btn-measure-exit');

  // --- Estado ---
  /** @type {'auto' | 'km' | 'm'} */
  let currentUnit = 'auto';
  /** @type {Array<{id: number, feature: any, totalMeters: number, segments: Array<{meters: number, overlay: Overlay, el: HTMLElement}>, totalOverlay: Overlay, totalLabelEl: HTMLElement}>} */
  let completedMeasurements = [];
  let nextMeasurementId = 1;
  let activeSketch = null;
  let sketchListenerKey = null;
  let liveTotalMeters = 0;
  let liveSegmentMeters = 0;

  // --- Capa vectorial para mediciones terminadas ---
  const measureSource = new VectorSource();

  const completedStyles = [
    // Halo blanco suave para legibilidad sobre cualquier fondo
    new Style({
      stroke: new Stroke({
        color: 'rgba(255, 255, 255, 0.9)',
        width: 5.5,
        lineCap: 'round',
        lineJoin: 'round',
      }),
    }),
    // Trazo principal en gris grafito oscuro
    new Style({
      stroke: new Stroke({
        color: '#2c2c2e',
        width: 2.8,
        lineCap: 'round',
        lineJoin: 'round',
      }),
    }),
    // Puntos en cada vértice de la polilínea
    new Style({
      geometry: (feature) => {
        const geom = feature.getGeometry();
        if (geom instanceof LineString) {
          return new MultiPoint(geom.getCoordinates());
        }
        return null;
      },
      image: new CircleStyle({
        radius: 4.5,
        fill: new Fill({color: '#ffffff'}),
        stroke: new Stroke({color: '#2c2c2e', width: 2.2}),
      }),
    }),
  ];

  const measureLayer = new VectorLayer({
    source: measureSource,
    zIndex: 92,
    style: completedStyles,
  });
  map.addLayer(measureLayer);

  // --- Interacción Draw para dibujar polilíneas de medición ---
  const drawStyle = [
    new Style({
      stroke: new Stroke({
        color: 'rgba(255, 255, 255, 0.85)',
        width: 5,
        lineCap: 'round',
      }),
    }),
    new Style({
      stroke: new Stroke({
        color: '#2c2c2e',
        width: 2.5,
        lineDash: [8, 6],
        lineCap: 'round',
      }),
      image: new CircleStyle({
        radius: 5.5,
        fill: new Fill({color: 'rgba(255, 255, 255, 0.92)'}),
        stroke: new Stroke({color: '#18181b', width: 2.2}),
      }),
    }),
  ];

  const drawInteraction = new Draw({
    source: measureSource,
    type: 'LineString',
    style: drawStyle,
  });
  drawInteraction.setActive(false);
  map.addInteraction(drawInteraction);

  // --- Tooltip flotante que sigue el dibujo en tiempo real ---
  const liveTooltipEl = document.createElement('div');
  liveTooltipEl.className = 'measure-tooltip measure-tooltip-live';
  liveTooltipEl.hidden = true;

  const liveTooltipOverlay = new Overlay({
    element: liveTooltipEl,
    offset: [0, -14],
    positioning: 'bottom-center',
    stopEvent: false,
  });
  map.addOverlay(liveTooltipOverlay);

  // --- Actualizar barra superior y etiquetas ---
  function updateMeasureBarUI() {
    const isMeasureMode = navController.getMode() === 'measure-distance';
    const hasCompleted = completedMeasurements.length > 0;
    const isDrawing = Boolean(activeSketch);

    measureBar.hidden = !isMeasureMode && !hasCompleted;

    // Mostrar valor vivo si está dibujando, o el total de la última medición (o suma si hay varias)
    if (isDrawing) {
      measureTotalEl.textContent = formatDistance(liveTotalMeters, currentUnit);
      measureSegmentWrap.hidden = liveSegmentMeters <= 0;
      measureSegmentEl.textContent = formatDistance(liveSegmentMeters, currentUnit);
    } else if (hasCompleted) {
      const latest = completedMeasurements[completedMeasurements.length - 1];
      measureTotalEl.textContent = formatDistance(latest.totalMeters, currentUnit);
      measureSegmentWrap.hidden = true;
    } else {
      measureTotalEl.textContent = formatDistance(0, currentUnit);
      measureSegmentWrap.hidden = true;
    }

    if (measureCountEl) {
      measureCountEl.textContent = String(completedMeasurements.length);
      measureCountEl.hidden = completedMeasurements.length <= 1;
    }

    btnUndoPoint.disabled = !isDrawing;
    btnClearMeasure.disabled = !hasCompleted && !isDrawing;
  }

  function refreshAllLabels() {
    for (const record of completedMeasurements) {
      record.totalLabelEl.textContent = formatDistance(record.totalMeters, currentUnit);
      for (const seg of record.segments) {
        seg.el.textContent = formatDistance(seg.meters, currentUnit);
      }
    }
    if (activeSketch) {
      liveTooltipEl.innerHTML = buildLiveTooltipHtml(liveTotalMeters, liveSegmentMeters);
    }
    updateMeasureBarUI();
  }

  function buildLiveTooltipHtml(totalM, segM) {
    const totalStr = formatDistance(totalM, currentUnit);
    const hasSeg = segM > 0 && Math.abs(totalM - segM) > 0.5;
    return `
      <span class="mt-total">${totalStr}</span>
      ${hasSeg ? `<span class="mt-seg">+${formatDistance(segM, currentUnit)}</span>` : ''}
      <span class="mt-hint">Doble clic para finalizar</span>
    `;
  }

  function removeMeasurementById(id) {
    const idx = completedMeasurements.findIndex((m) => m.id === id);
    if (idx === -1) return;
    const [record] = completedMeasurements.splice(idx, 1);

    measureSource.removeFeature(record.feature);
    map.removeOverlay(record.totalOverlay);
    for (const seg of record.segments) {
      map.removeOverlay(seg.overlay);
    }

    updateMeasureBarUI();
  }

  function clearAllMeasurements() {
    if (activeSketch) {
      drawInteraction.abortDrawing();
    }
    measureSource.clear();
    for (const record of completedMeasurements) {
      map.removeOverlay(record.totalOverlay);
      for (const seg of record.segments) {
        map.removeOverlay(seg.overlay);
      }
    }
    completedMeasurements = [];
    liveTotalMeters = 0;
    liveSegmentMeters = 0;
    liveTooltipEl.hidden = true;
    liveTooltipOverlay.setPosition(undefined);
    updateMeasureBarUI();
  }

  // --- Eventos de Draw ---
  drawInteraction.on('drawstart', (event) => {
    activeSketch = event.feature;
    liveTotalMeters = 0;
    liveSegmentMeters = 0;
    liveTooltipEl.hidden = false;
    updateMeasureBarUI();

    const geom = activeSketch.getGeometry();
    sketchListenerKey = geom.on('change', (evt) => {
      const line = evt.target;
      const coords = line.getCoordinates();
      const proj = view.getProjection();

      liveTotalMeters = getLength(line, {projection: proj});
      if (coords.length >= 2) {
        const lastSeg = new LineString([
          coords[coords.length - 2],
          coords[coords.length - 1],
        ]);
        liveSegmentMeters = getLength(lastSeg, {projection: proj});
      } else {
        liveSegmentMeters = 0;
      }

      liveTooltipEl.innerHTML = buildLiveTooltipHtml(liveTotalMeters, liveSegmentMeters);
      liveTooltipOverlay.setPosition(line.getLastCoordinate());
      updateMeasureBarUI();
    });
  });

  drawInteraction.on('drawabort', () => {
    if (sketchListenerKey) {
      unByKey(sketchListenerKey);
      sketchListenerKey = null;
    }
    activeSketch = null;
    liveTotalMeters = 0;
    liveSegmentMeters = 0;
    liveTooltipEl.hidden = true;
    liveTooltipOverlay.setPosition(undefined);
    updateMeasureBarUI();
  });

  drawInteraction.on('drawend', (event) => {
    if (sketchListenerKey) {
      unByKey(sketchListenerKey);
      sketchListenerKey = null;
    }

    const feature = event.feature;
    const line = feature.getGeometry();
    const coords = line.getCoordinates();
    const proj = view.getProjection();
    const totalMeters = getLength(line, {projection: proj});

    activeSketch = null;
    liveTotalMeters = 0;
    liveSegmentMeters = 0;
    liveTooltipEl.hidden = true;
    liveTooltipOverlay.setPosition(undefined);

    // Descartar clics accidentales sin desplazamiento
    if (coords.length < 2 || totalMeters < 0.05) {
      setTimeout(() => measureSource.removeFeature(feature), 0);
      updateMeasureBarUI();
      return;
    }

    const measurementId = nextMeasurementId++;
    const segments = [];

    // Si hay más de 1 tramo, agregar etiquetas sutiles en el punto medio de cada tramo
    if (coords.length > 2) {
      for (let i = 0; i < coords.length - 1; i++) {
        const segLine = new LineString([coords[i], coords[i + 1]]);
        const segMeters = getLength(segLine, {projection: proj});
        if (segMeters < 0.5) continue;

        const midCoord = segLine.getCoordinateAt(0.5);
        const segEl = document.createElement('div');
        segEl.className = 'measure-segment-tag';
        segEl.textContent = formatDistance(segMeters, currentUnit);

        const segOverlay = new Overlay({
          element: segEl,
          position: midCoord,
          positioning: 'center-center',
          stopEvent: false,
        });
        map.addOverlay(segOverlay);
        segments.push({meters: segMeters, overlay: segOverlay, el: segEl});
      }
    }

    // Etiqueta total fija al final de la línea con botón × individual
    const totalWrap = document.createElement('div');
    totalWrap.className = 'measure-tooltip measure-tooltip-final';

    const totalLabelEl = document.createElement('span');
    totalLabelEl.className = 'mt-total';
    totalLabelEl.textContent = formatDistance(totalMeters, currentUnit);

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'mt-remove-btn';
    removeBtn.title = 'Eliminar esta medición';
    removeBtn.setAttribute('aria-label', 'Eliminar medición');
    removeBtn.textContent = '×';
    removeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      removeMeasurementById(measurementId);
    });

    totalWrap.append(totalLabelEl, removeBtn);

    const totalOverlay = new Overlay({
      element: totalWrap,
      position: line.getLastCoordinate(),
      offset: [0, -12],
      positioning: 'bottom-center',
      stopEvent: true,
    });
    map.addOverlay(totalOverlay);

    completedMeasurements.push({
      id: measurementId,
      feature,
      totalMeters,
      segments,
      totalOverlay,
      totalLabelEl,
    });

    updateMeasureBarUI();
  });

  // --- Sincronización con el controlador de modos ---
  navController.onModeChange((mode) => {
    const isMeasure = mode === 'measure-distance';
    if (!isMeasure && activeSketch) {
      drawInteraction.abortDrawing();
    }
    drawInteraction.setActive(isMeasure);

    if (btnDockMeasure) {
      btnDockMeasure.classList.toggle('is-active', isMeasure);
      btnDockMeasure.setAttribute('aria-pressed', String(isMeasure));
    }

    updateMeasureBarUI();
  });

  if (btnDockMeasure) {
    btnDockMeasure.addEventListener('click', () => {
      const next =
        navController.getMode() === 'measure-distance' ? 'pan' : 'measure-distance';
      navController.setMode(next, true);
    });
  }

  // --- Controles de la barra de medición ---
  unitButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      currentUnit = btn.dataset.measureUnit;
      unitButtons.forEach((b) => {
        const active = b.dataset.measureUnit === currentUnit;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-pressed', String(active));
      });
      refreshAllLabels();
    });
  });

  btnUndoPoint.addEventListener('click', () => {
    if (activeSketch) {
      drawInteraction.removeLastPoint();
    }
  });

  btnClearMeasure.addEventListener('click', () => {
    clearAllMeasurements();
  });

  btnExitMeasure.addEventListener('click', () => {
    if (navController.getMode() === 'measure-distance') {
      navController.setMode('pan');
    } else {
      clearAllMeasurements();
    }
  });

  // Backspace o Ctrl+Z deshace el último punto mientras se mide
  document.addEventListener('keydown', (event) => {
    if (!activeSketch) return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    if (
      event.key === 'Backspace' ||
      ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z')
    ) {
      event.preventDefault();
      drawInteraction.removeLastPoint();
    }
  });

  updateMeasureBarUI();
}
