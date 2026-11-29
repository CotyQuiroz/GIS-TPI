import Draw from 'ol/interaction/Draw';
import VectorLayer from 'ol/layer/Vector';
import VectorSource from 'ol/source/Vector';
import Overlay from 'ol/Overlay';
import {LineString, Polygon, MultiPoint} from 'ol/geom';
import {getLength, getArea} from 'ol/sphere';
import {unByKey} from 'ol/Observable';
import {Style, Stroke, Fill, Circle as CircleStyle} from 'ol/style';
import {animatePanel} from './panelMotion.js';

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
 * Formatea un área geodésica en m² según la unidad elegida ('auto' | 'km2' | 'ha' | 'm2').
 * @param {number} sqMeters
 * @param {'auto' | 'km2' | 'ha' | 'm2'} unit
 */
function formatArea(sqMeters, unit = 'auto') {
  if (!Number.isFinite(sqMeters) || sqMeters <= 0) {
    if (unit === 'km2') return '0 km²';
    if (unit === 'ha') return '0 ha';
    return '0 m²';
  }

  if (unit === 'm2' || (unit === 'auto' && sqMeters < 10000)) {
    return `${Math.round(sqMeters).toLocaleString('es-AR')} m²`;
  }

  if (unit === 'ha' || (unit === 'auto' && sqMeters < 1_000_000)) {
    const ha = sqMeters / 10000;
    const formatted = ha.toLocaleString('es-AR', {
      minimumFractionDigits: ha < 10 ? 2 : 1,
      maximumFractionDigits: ha < 10 ? 2 : 1,
    });
    return `${formatted} ha`;
  }

  const km2 = sqMeters / 1_000_000;
  const formatted = km2.toLocaleString('es-AR', {
    minimumFractionDigits: km2 < 10 ? 2 : km2 < 100 ? 1 : 0,
    maximumFractionDigits: km2 < 10 ? 2 : 1,
  });
  return `${formatted} km²`;
}

/**
 * Configura la herramienta de medición geodésica de distancias (línea) y áreas (polígono):
 * - Un único botón en el dock lateral abre la barra superior con selector Distancia | Área a la izquierda
 * - Cálculo geodésico real con ol/sphere (getLength y getArea)
 * - Lectura en vivo del total y del tramo/perímetro mientras se dibuja
 * - Etiquetas Clear Glass con botón × individual por cada medición
 * - Unidades dinámicas (Auto/km/m para distancia; Auto/km²/ha/m² para área)
 *
 * @param {import('ol/Map').default} map
 * @param {{ getMode: () => string, setMode: (mode: string, notify?: boolean) => void, showToast: (msg: string) => void, onModeChange: (fn: (mode: string) => void) => void }} navController
 */
export function setupMeasure(map, navController) {
  const view = map.getView();

  // --- Referencias al DOM ---
  const btnDockMeasure = document.getElementById('btn-measure-distance');
  const measureBar = document.getElementById('measure-bar');
  const measureModeTitleEl = document.getElementById('measure-mode-title');
  const measureTotalEl = document.getElementById('measure-total-value');
  const measureSegmentWrap = document.getElementById('measure-segment-wrap');
  const measureSegmentPrefix = document.getElementById('measure-segment-prefix');
  const measureSegmentEl = document.getElementById('measure-segment-value');
  const measureCountEl = document.getElementById('measure-count-badge');
  const kindButtons = document.querySelectorAll('[data-measure-kind]');
  const unitsDistanceWrap = document.getElementById('measure-units-distance');
  const unitsAreaWrap = document.getElementById('measure-units-area');
  const distanceUnitButtons = document.querySelectorAll('[data-measure-unit]');
  const areaUnitButtons = document.querySelectorAll('[data-area-unit]');
  const btnUndoPoint = document.getElementById('btn-measure-undo');
  const btnClearMeasure = document.getElementById('btn-measure-clear');
  const btnExitMeasure = document.getElementById('btn-measure-exit');
  const hudModeEl = document.getElementById('hud-mode');

  // --- Estado ---
  /** @type {'distance' | 'area'} */
  let measureKind = 'distance';
  /** @type {'auto' | 'km' | 'm'} */
  let distanceUnit = 'auto';
  /** @type {'auto' | 'km2' | 'ha' | 'm2'} */
  let areaUnit = 'auto';
  /** @type {Array<{id: number, kind: 'distance' | 'area', feature: any, totalValue: number, secondaryMeters: number, segments: Array<{meters: number, overlay: Overlay, el: HTMLElement}>, totalOverlay: Overlay, totalLabelEl: HTMLElement}>} */
  let completedMeasurements = [];
  let nextMeasurementId = 1;
  let activeSketch = null;
  let sketchListenerKey = null;
  let livePrimaryValue = 0;
  let liveSecondaryMeters = 0;

  // --- Capa vectorial para mediciones terminadas ---
  const measureSource = new VectorSource();

  const completedStyles = [
    // Relleno suave para polígonos de área
    new Style({
      fill: new Fill({
        color: 'rgba(44, 44, 46, 0.16)',
      }),
    }),
    // Halo blanco suave para legibilidad sobre cualquier mapa base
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
    // Vértices de líneas y polígonos
    new Style({
      geometry: (feature) => {
        const geom = feature.getGeometry();
        if (geom instanceof LineString) {
          return new MultiPoint(geom.getCoordinates());
        }
        if (geom instanceof Polygon) {
          const ring = geom.getLinearRing(0);
          return ring ? new MultiPoint(ring.getCoordinates()) : null;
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

  // --- Estilo de dibujo en vivo (línea o polígono) ---
  const drawStyle = [
    new Style({
      fill: new Fill({
        color: 'rgba(44, 44, 46, 0.13)',
      }),
    }),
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

  const drawLine = new Draw({
    source: measureSource,
    type: 'LineString',
    style: drawStyle,
  });
  drawLine.setActive(false);
  map.addInteraction(drawLine);

  const drawPolygon = new Draw({
    source: measureSource,
    type: 'Polygon',
    style: drawStyle,
  });
  drawPolygon.setActive(false);
  map.addInteraction(drawPolygon);

  function getActiveDraw() {
    return measureKind === 'area' ? drawPolygon : drawLine;
  }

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
    const isArea = measureKind === 'area';
    const shouldShowBar = isMeasureMode || hasCompleted;

    animatePanel(measureBar, shouldShowBar, {durationMs: 460});
    measureModeTitleEl.textContent = isArea ? 'Área' : 'Distancia';
    unitsDistanceWrap.hidden = isArea;
    unitsAreaWrap.hidden = !isArea;

    if (isDrawing) {
      if (isArea) {
        measureTotalEl.textContent = formatArea(livePrimaryValue, areaUnit);
        measureSegmentWrap.hidden = liveSecondaryMeters <= 0;
        measureSegmentPrefix.textContent = 'Perímetro';
        measureSegmentEl.textContent = formatDistance(liveSecondaryMeters, distanceUnit);
      } else {
        measureTotalEl.textContent = formatDistance(livePrimaryValue, distanceUnit);
        measureSegmentWrap.hidden = liveSecondaryMeters <= 0;
        measureSegmentPrefix.textContent = 'Tramo';
        measureSegmentEl.textContent = formatDistance(liveSecondaryMeters, distanceUnit);
      }
    } else if (hasCompleted) {
      // Mostrar la última medición del tipo activo, o la más reciente en general
      const matching = completedMeasurements.filter((m) => m.kind === measureKind);
      const latest =
        matching[matching.length - 1] ||
        completedMeasurements[completedMeasurements.length - 1];

      if (latest.kind === 'area') {
        measureTotalEl.textContent = formatArea(latest.totalValue, areaUnit);
        measureSegmentWrap.hidden = latest.secondaryMeters <= 0;
        measureSegmentPrefix.textContent = 'Perímetro';
        measureSegmentEl.textContent = formatDistance(latest.secondaryMeters, distanceUnit);
      } else {
        measureTotalEl.textContent = formatDistance(latest.totalValue, distanceUnit);
        measureSegmentWrap.hidden = true;
      }
    } else {
      measureTotalEl.textContent = isArea
        ? formatArea(0, areaUnit)
        : formatDistance(0, distanceUnit);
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
      record.totalLabelEl.textContent =
        record.kind === 'area'
          ? formatArea(record.totalValue, areaUnit)
          : formatDistance(record.totalValue, distanceUnit);
      for (const seg of record.segments) {
        seg.el.textContent = formatDistance(seg.meters, distanceUnit);
      }
    }
    if (activeSketch) {
      liveTooltipEl.innerHTML = buildLiveTooltipHtml(
        measureKind,
        livePrimaryValue,
        liveSecondaryMeters
      );
    }
    updateMeasureBarUI();
  }

  function buildLiveTooltipHtml(kind, primaryVal, secondaryM) {
    if (kind === 'area') {
      const areaStr = formatArea(primaryVal, areaUnit);
      const perimStr = secondaryM > 0 ? formatDistance(secondaryM, distanceUnit) : '';
      return `
        <span class="mt-total">${areaStr}</span>
        ${perimStr ? `<span class="mt-seg">Perímetro ${perimStr}</span>` : ''}
        <span class="mt-hint">Doble clic para cerrar el polígono</span>
      `;
    }

    const totalStr = formatDistance(primaryVal, distanceUnit);
    const hasSeg = secondaryM > 0 && Math.abs(primaryVal - secondaryM) > 0.5;
    return `
      <span class="mt-total">${totalStr}</span>
      ${hasSeg ? `<span class="mt-seg">+${formatDistance(secondaryM, distanceUnit)}</span>` : ''}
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
      getActiveDraw().abortDrawing();
    }
    measureSource.clear();
    for (const record of completedMeasurements) {
      map.removeOverlay(record.totalOverlay);
      for (const seg of record.segments) {
        map.removeOverlay(seg.overlay);
      }
    }
    completedMeasurements = [];
    livePrimaryValue = 0;
    liveSecondaryMeters = 0;
    liveTooltipEl.hidden = true;
    liveTooltipOverlay.setPosition(undefined);
    updateMeasureBarUI();
  }

  // --- Conectar eventos de dibujo tanto para Línea como para Polígono ---
  function wireDrawInteraction(drawInst, kind) {
    drawInst.on('drawstart', (event) => {
      activeSketch = event.feature;
      livePrimaryValue = 0;
      liveSecondaryMeters = 0;
      liveTooltipEl.hidden = false;
      updateMeasureBarUI();

      const geom = activeSketch.getGeometry();
      sketchListenerKey = geom.on('change', (evt) => {
        const targetGeom = evt.target;
        const proj = view.getProjection();
        let tooltipCoord = null;

        if (kind === 'area' && targetGeom instanceof Polygon) {
          livePrimaryValue = getArea(targetGeom, {projection: proj});
          const ring = targetGeom.getLinearRing(0);
          liveSecondaryMeters = ring
            ? getLength(new LineString(ring.getCoordinates()), {projection: proj})
            : 0;
          tooltipCoord = targetGeom.getInteriorPoint().getCoordinates();
        } else if (targetGeom instanceof LineString) {
          const coords = targetGeom.getCoordinates();
          livePrimaryValue = getLength(targetGeom, {projection: proj});
          if (coords.length >= 2) {
            const lastSeg = new LineString([
              coords[coords.length - 2],
              coords[coords.length - 1],
            ]);
            liveSecondaryMeters = getLength(lastSeg, {projection: proj});
          } else {
            liveSecondaryMeters = 0;
          }
          tooltipCoord = targetGeom.getLastCoordinate();
        }

        liveTooltipEl.innerHTML = buildLiveTooltipHtml(
          kind,
          livePrimaryValue,
          liveSecondaryMeters
        );
        if (tooltipCoord) {
          liveTooltipOverlay.setPosition(tooltipCoord);
        }
        updateMeasureBarUI();
      });
    });

    drawInst.on('drawabort', () => {
      if (sketchListenerKey) {
        unByKey(sketchListenerKey);
        sketchListenerKey = null;
      }
      activeSketch = null;
      livePrimaryValue = 0;
      liveSecondaryMeters = 0;
      liveTooltipEl.hidden = true;
      liveTooltipOverlay.setPosition(undefined);
      updateMeasureBarUI();
    });

    drawInst.on('drawend', (event) => {
      if (sketchListenerKey) {
        unByKey(sketchListenerKey);
        sketchListenerKey = null;
      }

      const feature = event.feature;
      const geom = feature.getGeometry();
      const proj = view.getProjection();

      activeSketch = null;
      livePrimaryValue = 0;
      liveSecondaryMeters = 0;
      liveTooltipEl.hidden = true;
      liveTooltipOverlay.setPosition(undefined);

      const measurementId = nextMeasurementId++;
      const segments = [];
      let totalValue = 0;
      let secondaryMeters = 0;
      let anchorCoord = null;

      if (kind === 'area' && geom instanceof Polygon) {
        totalValue = getArea(geom, {projection: proj});
        const ring = geom.getLinearRing(0);
        secondaryMeters = ring
          ? getLength(new LineString(ring.getCoordinates()), {projection: proj})
          : 0;
        if (!ring || ring.getCoordinates().length < 4 || totalValue < 0.5) {
          setTimeout(() => measureSource.removeFeature(feature), 0);
          updateMeasureBarUI();
          return;
        }
        anchorCoord = geom.getInteriorPoint().getCoordinates();
      } else if (geom instanceof LineString) {
        const coords = geom.getCoordinates();
        totalValue = getLength(geom, {projection: proj});
        if (coords.length < 2 || totalValue < 0.05) {
          setTimeout(() => measureSource.removeFeature(feature), 0);
          updateMeasureBarUI();
          return;
        }
        anchorCoord = geom.getLastCoordinate();

        // Etiquetas sutiles por tramo cuando hay más de 1 tramo
        if (coords.length > 2) {
          for (let i = 0; i < coords.length - 1; i++) {
            const segLine = new LineString([coords[i], coords[i + 1]]);
            const segMeters = getLength(segLine, {projection: proj});
            if (segMeters < 0.5) continue;

            const midCoord = segLine.getCoordinateAt(0.5);
            const segEl = document.createElement('div');
            segEl.className = 'measure-segment-tag';
            segEl.textContent = formatDistance(segMeters, distanceUnit);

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
      } else {
        return;
      }

      // Etiqueta total Clear Glass con botón × individual
      const totalWrap = document.createElement('div');
      totalWrap.className = 'measure-tooltip measure-tooltip-final';

      const totalLabelEl = document.createElement('span');
      totalLabelEl.className = 'mt-total';
      totalLabelEl.textContent =
        kind === 'area'
          ? formatArea(totalValue, areaUnit)
          : formatDistance(totalValue, distanceUnit);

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
        position: anchorCoord,
        offset: kind === 'area' ? [0, 0] : [0, -12],
        positioning: kind === 'area' ? 'center-center' : 'bottom-center',
        stopEvent: true,
      });
      map.addOverlay(totalOverlay);

      completedMeasurements.push({
        id: measurementId,
        kind,
        feature,
        totalValue,
        secondaryMeters,
        segments,
        totalOverlay,
        totalLabelEl,
      });

      updateMeasureBarUI();
    });
  }

  wireDrawInteraction(drawLine, 'distance');
  wireDrawInteraction(drawPolygon, 'area');

  // --- Cambiar entre Distancia y Área desde el botón izquierdo de la barra superior ---
  function syncActiveDrawInteraction() {
    const isMeasureMode = navController.getMode() === 'measure-distance';
    drawLine.setActive(isMeasureMode && measureKind === 'distance');
    drawPolygon.setActive(isMeasureMode && measureKind === 'area');

    if (isMeasureMode && hudModeEl) {
      hudModeEl.textContent =
        measureKind === 'area'
          ? 'Medir área · Clic para trazar vértices, doble clic para cerrar el polígono'
          : 'Medir distancia · Clic para agregar puntos, doble clic para finalizar';
    }
  }

  function setMeasureKind(nextKind) {
    if (nextKind === measureKind) return;
    if (activeSketch) {
      getActiveDraw().abortDrawing();
    }
    measureKind = nextKind;

    kindButtons.forEach((btn) => {
      const active = btn.dataset.measureKind === measureKind;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });

    // Si el usuario estaba en modo paneo pero la barra seguía abierta, reactivar el modo medición
    if (navController.getMode() !== 'measure-distance') {
      navController.setMode('measure-distance', false);
    }

    syncActiveDrawInteraction();
    updateMeasureBarUI();
  }

  kindButtons.forEach((btn) => {
    btn.addEventListener('click', () => setMeasureKind(btn.dataset.measureKind));
  });

  // --- Sincronización con el controlador de modos ---
  navController.onModeChange((mode) => {
    const isMeasure = mode === 'measure-distance';
    if (!isMeasure && activeSketch) {
      getActiveDraw().abortDrawing();
    }
    syncActiveDrawInteraction();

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

  // --- Controles de unidades y acciones ---
  distanceUnitButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      distanceUnit = btn.dataset.measureUnit;
      distanceUnitButtons.forEach((b) => {
        const active = b.dataset.measureUnit === distanceUnit;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-pressed', String(active));
      });
      refreshAllLabels();
    });
  });

  areaUnitButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      areaUnit = btn.dataset.areaUnit;
      areaUnitButtons.forEach((b) => {
        const active = b.dataset.areaUnit === areaUnit;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-pressed', String(active));
      });
      refreshAllLabels();
    });
  });

  btnUndoPoint.addEventListener('click', () => {
    if (activeSketch) {
      getActiveDraw().removeLastPoint();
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

  // Backspace o Ctrl+Z deshace el último vértice mientras se mide
  document.addEventListener('keydown', (event) => {
    if (!activeSketch) return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    if (
      event.key === 'Backspace' ||
      ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z')
    ) {
      event.preventDefault();
      getActiveDraw().removeLastPoint();
    }
  });

  updateMeasureBarUI();
}
