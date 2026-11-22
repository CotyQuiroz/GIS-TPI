import Overlay from 'ol/Overlay';
import VectorLayer from 'ol/layer/Vector';
import VectorSource from 'ol/source/Vector';
import GeoJSON from 'ol/format/GeoJSON';
import Feature from 'ol/Feature';
import Point from 'ol/geom/Point';
import {fromExtent as polygonFromExtent} from 'ol/geom/Polygon';
import {getCenter as getExtentCenter} from 'ol/extent';
import DragBox from 'ol/interaction/DragBox';
import {always} from 'ol/events/condition';
import {transformExtent} from 'ol/proj';
import {Style, Fill, Stroke, Circle as CircleStyle} from 'ol/style';

import {GEOSERVER_CONFIG} from './config.js';
import {LAYER_CATEGORIES} from './layerCatalog.js';

const MAX_FEATURES_PER_LAYER = 50;
const POINT_TOLERANCE_PX = 10;

// Etiquetas legibles para columnas reales de las tablas PostGIS (IGN)
const FIELD_LABELS = {
  nombre: 'Nombre',
  fna: 'Nombre completo',
  nam: 'Nombre',
  tipo: 'Tipo',
  provincia: 'Provincia',
  prov: 'Código provincia',
  departamen: 'Departamento',
  coddepto: 'Código depto.',
  codloc: 'Código localidad',
  canthab: 'Habitantes',
  fclass: 'Clase',
  dataset: 'Conjunto',
  gna: 'Tipo genérico',
  objeto: 'Objeto',
  entidad: 'Entidad',
  categoria: 'Categoría',
  categoria_: 'Categoría',
  jurisdicc: 'Jurisdicción',
  administra: 'Administración',
  situacion: 'Situación',
  estado: 'Estado',
  revestimie: 'Revestimiento',
  calzada: 'Calzada',
  carriles: 'Carriles',
  trafico: 'Tráfico',
  de_carga: 'De carga',
  nro_ruta: 'N° de ruta',
  ruta: 'Ruta',
  km_inicial: 'Km inicial',
  regimen: 'Régimen',
  navegable: 'Navegabilidad',
  navegabili: 'Navegabilidad',
  cuenca: 'Cuenca',
  profundida: 'Profundidad',
  salinidad: 'Salinidad',
  uso: 'Uso',
  contenido: 'Contenido',
  descripcion: 'Descripción',
  creado_en: 'Fecha de carga',
  detalle: 'Detalle',
  precision: 'Precisión',
  escala: 'Escala origen',
  fuente: 'Fuente',
  fdc: 'Fuente de datos',
  sag: 'Autoridad',
  altitud: 'Altitud',
  cota: 'Cota',
  altura: 'Altura',
  longitud: 'Longitud',
  superficie: 'Superficie',
  area: 'Área',
  perimetro: 'Perímetro',
  responsabl: 'Responsable',
  cargo: 'Cargo',
  operador: 'Operador',
  signo: 'Código signo',
  datum: 'Datum',
  sp: 'Sistema proy.',
  actualizac: 'Actualización',
  length: 'Long. geom.',
  shape_area: 'Área geom.',
  gid: 'ID',
  id: 'ID',
};

// Orden prioritario de campos principales al mostrar atributos
const PRIORITY_FIELDS = [
  'nombre',
  'fna',
  'nam',
  'categoria',
  'tipo',
  'provincia',
  'departamen',
  'descripcion',
  'creado_en',
  'fclass',
  'dataset',
  'administra',
  'nro_ruta',
  'revestimie',
  'trafico',
  'carriles',
  'regimen',
  'navegable',
  'navegabili',
  'cuenca',
  'canthab',
  'uso',
  'salinidad',
  'situacion',
  'precision',
  'escala',
  'fuente',
  'prov',
];

// Campos técnicos / metadatos CAD del IGN que se ocultan bajo "Ver metadatos"
const TECHNICAL_FIELDS = new Set([
  'igds_style',
  'igds_type',
  'igds_weigh',
  'igds_color',
  'igds_level',
  'rotation',
  'group',
  'cell_name',
  'responsabl',
  'cargo',
  'operador',
  'signo',
  'sp',
  'datum',
  'ac',
  'actualizac',
  'progreso',
  't_act',
  'coord',
  'coincide',
  'cante_div',
  'km_inicial',
  'de_carga',
  'length',
  'shape_area',
  'gid',
  'id',
]);

// Candidatos en orden inteligente para el título de cada elemento
const TITLE_CANDIDATES = [
  'nombre',
  'fna',
  'nam',
  'name',
  'entidad',
  'provincia',
  'tipo',
  'fclass',
  'gna',
  'objeto',
  'ruta',
  'nro_ruta',
];

const IGNORED_TITLE_VALUES = new Set([
  '',
  '0',
  'null',
  'sin nombre',
  's/n',
  'desconocido',
  'no definido',
]);

function formatFieldLabel(key) {
  const lower = key.toLowerCase();
  if (FIELD_LABELS[lower]) return FIELD_LABELS[lower];
  const clean = key.replace(/_/g, ' ').trim();
  return clean ? clean.charAt(0).toUpperCase() + clean.slice(1) : key;
}

function formatAttributeValue(key, rawValue) {
  const lower = key.toLowerCase();
  const str = String(rawValue).trim();

  // Formatear fechas YYYYMMDD de IGN (ej. 20100503 -> 03/05/2010)
  if (lower === 'actualizac' && /^\d{8}$/.test(str)) {
    return `${str.slice(6, 8)}/${str.slice(4, 6)}/${str.slice(0, 4)}`;
  }

  // Formatear números decimales muy largos
  if (typeof rawValue === 'number' && !Number.isInteger(rawValue)) {
    return rawValue.toLocaleString('es-AR', {maximumFractionDigits: 4});
  }

  if (lower === 'canthab' && /^\d+$/.test(str)) {
    const n = Number(str);
    return n > 0 ? n.toLocaleString('es-AR') : null;
  }

  return str;
}

function getFeatureTitle(props, layerLabel, fallbackId) {
  for (const key of TITLE_CANDIDATES) {
    const matchKey = Object.keys(props || {}).find((k) => k.toLowerCase() === key);
    if (matchKey) {
      const val = props[matchKey];
      if (val !== null && val !== undefined) {
        const str = String(val).trim();
        if (!IGNORED_TITLE_VALUES.has(str.toLowerCase())) {
          return str;
        }
      }
    }
  }
  return fallbackId ? `${layerLabel} · ${fallbackId}` : layerLabel;
}

function splitAttributes(props) {
  const primary = [];
  const metadata = [];

  for (const [key, rawValue] of Object.entries(props || {})) {
    const lower = key.toLowerCase();
    if (lower === 'geometry' || lower === 'geom' || lower === 'the_geom') continue;
    if (rawValue === null || rawValue === undefined) continue;

    const formatted = formatAttributeValue(key, rawValue);
    if (!formatted || formatted.toLowerCase() === 'null') continue;

    // Omitir campos técnicos CAD con valor 0 sin significado
    if (TECHNICAL_FIELDS.has(lower) && formatted === '0') continue;

    const entry = {
      key,
      lower,
      label: formatFieldLabel(key),
      value: formatted,
    };

    if (TECHNICAL_FIELDS.has(lower)) {
      metadata.push(entry);
    } else {
      primary.push(entry);
    }
  }

  // Ordenar atributos principales según relevancia GIS
  primary.sort((a, b) => {
    const ia = PRIORITY_FIELDS.indexOf(a.lower);
    const ib = PRIORITY_FIELDS.indexOf(b.lower);
    if (ia === -1 && ib === -1) return a.label.localeCompare(b.label, 'es');
    if (ia === -1) return 1;
    if (ib === -1) return -1;
    return ia - ib;
  });

  // Si una capa solo tiene campos técnicos (ej. provincias con id/gid), mostrarlos directo
  if (primary.length === 0 && metadata.length > 0) {
    return {primary: metadata, metadata: []};
  }

  return {primary, metadata};
}

function buildWktPolygonFromBbox([minLon, minLat, maxLon, maxLat]) {
  const x1 = minLon.toFixed(6);
  const y1 = minLat.toFixed(6);
  const x2 = maxLon.toFixed(6);
  const y2 = maxLat.toFixed(6);
  return `POLYGON((${x1} ${y1}, ${x2} ${y1}, ${x2} ${y2}, ${x1} ${y2}, ${x1} ${y1}))`;
}

/**
 * Configura la consulta gráfica por punto y por rectángulo para cada capa (WFS GeoJSON + INTERSECTS real en PostGIS).
 *
 * @param {import('ol/Map').default} map
 * @param {{ getLayers: () => any[], getActiveLayers: () => any[], openPanel: () => void, isPanelOpen: () => boolean, setLayerVisible: (id: string, visible: boolean) => void, subscribe: (fn: (didReload?: boolean) => void) => void }} layerManager
 * @param {{ getMode: () => string, setMode: (mode: string, notify?: boolean) => void, showToast: (msg: string) => void, onModeChange: (fn: (mode: string) => void) => void }} navController
 * @param {{ getActiveTab: () => string, setActiveTab: (tab: string) => void }} dashboardTabs
 */
export function setupQuery(map, layerManager, navController, dashboardTabs) {
  const view = map.getView();
  const geojsonFormat = new GeoJSON();
  const categoryMap = new Map(LAYER_CATEGORIES.map((c) => [c.id, c]));

  // --- Referencias al DOM ---
  const btnDockQueryPoint = document.getElementById('btn-query-point');
  const btnDockQueryBox = document.getElementById('btn-query-box');
  const btnTabQueryPoint = document.getElementById('btn-panel-query-point');
  const btnTabQueryBox = document.getElementById('btn-panel-query-box');
  const queryLayerSelect = document.getElementById('query-layer-select');
  const btnClearQuery = document.getElementById('btn-clear-query');
  const btnExportCsv = document.getElementById('btn-export-csv');
  const querySummaryEl = document.getElementById('query-summary');
  const queryResultsEl = document.getElementById('query-results');
  const queryBadge = document.getElementById('query-results-badge');

  // --- Popup flotante Clear Glass sobre el mapa ---
  const popupEl = document.getElementById('map-popup');
  const popupLayerDot = document.getElementById('popup-layer-dot');
  const popupLayerName = document.getElementById('popup-layer-name');
  const popupTitle = document.getElementById('popup-title');
  const popupAttrs = document.getElementById('popup-attrs');
  const popupNav = document.getElementById('popup-nav');
  const popupCounter = document.getElementById('popup-counter');
  const btnPopupPrev = document.getElementById('btn-popup-prev');
  const btnPopupNext = document.getElementById('btn-popup-next');
  const btnPopupZoom = document.getElementById('btn-popup-zoom');
  const btnPopupPanel = document.getElementById('btn-popup-panel');
  const btnPopupClose = document.getElementById('btn-popup-close');

  const popupOverlay = new Overlay({
    element: popupEl,
    positioning: 'bottom-center',
    offset: [0, -14],
    autoPan: {
      animation: {duration: 240},
      margin: 56,
    },
  });
  map.addOverlay(popupOverlay);

  // --- Capas vectoriales para feedback gráfico ---
  const queryAreaSource = new VectorSource();
  const queryAreaLayer = new VectorLayer({
    source: queryAreaSource,
    zIndex: 85,
    style: new Style({
      fill: new Fill({color: 'rgba(44, 44, 46, 0.1)'}),
      stroke: new Stroke({
        color: '#2c2c2e',
        width: 2,
        lineDash: [6, 5],
      }),
      image: new CircleStyle({
        radius: 7,
        fill: new Fill({color: 'rgba(44, 44, 46, 0.85)'}),
        stroke: new Stroke({color: '#ffffff', width: 2.5}),
      }),
    }),
  });

  const highlightSource = new VectorSource();
  const focusedSource = new VectorSource();

  const highlightLayer = new VectorLayer({
    source: highlightSource,
    zIndex: 90,
    style: new Style({
      fill: new Fill({color: 'rgba(44, 44, 46, 0.22)'}),
      stroke: new Stroke({color: '#18181b', width: 2.2}),
      image: new CircleStyle({
        radius: 6.5,
        fill: new Fill({color: '#2c2c2e'}),
        stroke: new Stroke({color: '#ffffff', width: 2}),
      }),
    }),
  });

  const focusedLayer = new VectorLayer({
    source: focusedSource,
    zIndex: 95,
    style: [
      new Style({
        stroke: new Stroke({color: 'rgba(255, 255, 255, 0.94)', width: 5.5}),
      }),
      new Style({
        fill: new Fill({color: 'rgba(24, 24, 27, 0.32)'}),
        stroke: new Stroke({color: '#18181b', width: 2.6}),
        image: new CircleStyle({
          radius: 8.5,
          fill: new Fill({color: '#18181b'}),
          stroke: new Stroke({color: '#ffffff', width: 2.8}),
        }),
      }),
    ],
  });

  map.addLayer(queryAreaLayer);
  map.addLayer(highlightLayer);
  map.addLayer(focusedLayer);

  // --- Estado de resultados actuales ---
  /** @type {Array<{layer: any, raw: any, olFeature: any, title: string, primary: any[], metadata: any[], cardEl?: HTMLElement}>} */
  let flatResults = [];
  let popupIndex = 0;
  let lastPopupCoord = null;
  let activeCardEl = null;

  // --- Popup helpers ---
  function hidePopup() {
    popupOverlay.setPosition(undefined);
    popupEl.hidden = true;
  }

  function showPopupForIndex(index, anchorCoord = null) {
    if (!flatResults.length) {
      hidePopup();
      return;
    }
    popupIndex = (index + flatResults.length) % flatResults.length;
    const item = flatResults[popupIndex];
    const cat = categoryMap.get(item.layer.category) || {color: '#64748b'};

    popupLayerDot.style.background = cat.color;
    popupLayerName.textContent = item.layer.label;
    popupTitle.textContent = item.title;

    // Mostrar hasta 5 atributos principales más relevantes en el popup
    popupAttrs.innerHTML = '';
    const previewAttrs = item.primary.slice(0, 5);
    for (const attr of previewAttrs) {
      const row = document.createElement('div');
      row.className = 'popup-attr-row';
      const dt = document.createElement('dt');
      dt.textContent = attr.label;
      const dd = document.createElement('dd');
      dd.textContent = attr.value;
      row.append(dt, dd);
      popupAttrs.appendChild(row);
    }

    const hasMultiple = flatResults.length > 1;
    popupNav.hidden = !hasMultiple;
    if (hasMultiple) {
      popupCounter.textContent = `${popupIndex + 1} / ${flatResults.length}`;
    }

    // Determinar coordenada del popup
    let coord = anchorCoord || lastPopupCoord;
    if (!coord && item.olFeature?.getGeometry()) {
      coord = getExtentCenter(item.olFeature.getGeometry().getExtent());
    }
    lastPopupCoord = coord;

    focusFeature(item.olFeature, false);
    highlightCardInPanel(item.cardEl);

    popupEl.hidden = false;
    popupOverlay.setPosition(coord);
  }

  btnPopupPrev.addEventListener('click', () => {
    showPopupForIndex(popupIndex - 1, lastPopupCoord);
  });

  btnPopupNext.addEventListener('click', () => {
    showPopupForIndex(popupIndex + 1, lastPopupCoord);
  });

  btnPopupZoom.addEventListener('click', () => {
    const item = flatResults[popupIndex];
    if (item?.olFeature) {
      focusFeature(item.olFeature, true);
    }
  });

  btnPopupPanel.addEventListener('click', () => {
    dashboardTabs.setActiveTab('query');
    layerManager.openPanel();
    const item = flatResults[popupIndex];
    if (item?.cardEl) {
      item.cardEl.scrollIntoView({behavior: 'smooth', block: 'nearest'});
    }
  });

  btnPopupClose.addEventListener('click', hidePopup);

  // --- Interacción DragBox para consulta por rectángulo ---
  const queryBoxInteraction = new DragBox({
    condition: always,
    className: 'custom-querybox',
  });
  queryBoxInteraction.setActive(false);
  map.addInteraction(queryBoxInteraction);

  // --- Sincronización de botones de modo (Dock derecho + Pestaña Consulta) ---
  function syncModeButtons(mode) {
    const isPoint = mode === 'query-point';
    const isBox = mode === 'query-box';

    queryBoxInteraction.setActive(isBox);

    [btnDockQueryPoint, btnTabQueryPoint].forEach((btn) => {
      if (!btn) return;
      btn.classList.toggle('is-active', isPoint);
      btn.setAttribute('aria-pressed', String(isPoint));
    });

    [btnDockQueryBox, btnTabQueryBox].forEach((btn) => {
      if (!btn) return;
      btn.classList.toggle('is-active', isBox);
      btn.setAttribute('aria-pressed', String(isBox));
    });
  }

  navController.onModeChange(syncModeButtons);

  function toggleQueryMode(targetMode) {
    const next = navController.getMode() === targetMode ? 'pan' : targetMode;
    navController.setMode(next, true);
    if (next !== 'pan') {
      dashboardTabs.setActiveTab('query');
      layerManager.openPanel();
    }
  }

  [btnDockQueryPoint, btnTabQueryPoint].forEach((btn) => {
    if (btn) btn.addEventListener('click', () => toggleQueryMode('query-point'));
  });

  [btnDockQueryBox, btnTabQueryBox].forEach((btn) => {
    if (btn) btn.addEventListener('click', () => toggleQueryMode('query-box'));
  });

  // --- Poblar selector de capa objetivo ("Todas las activas" o cada capa individual) ---
  function populateLayerSelect() {
    const previousValue = queryLayerSelect.value || '__active__';
    const allLayers = layerManager.getLayers();
    const activeLayers = layerManager.getActiveLayers();

    queryLayerSelect.innerHTML = '';

    const optActive = document.createElement('option');
    optActive.value = '__active__';
    optActive.textContent = `Todas las capas activas (${activeLayers.length})`;
    queryLayerSelect.appendChild(optActive);

    const byCategory = new Map();
    for (const cat of LAYER_CATEGORIES) {
      byCategory.set(cat.id, []);
    }
    for (const item of allLayers) {
      const bucket = byCategory.get(item.category) || byCategory.get('otras');
      bucket.push(item);
    }

    for (const cat of LAYER_CATEGORIES) {
      const items = byCategory.get(cat.id);
      if (!items || items.length === 0) continue;
      const optgroup = document.createElement('optgroup');
      optgroup.label = cat.label;
      for (const item of items) {
        const opt = document.createElement('option');
        opt.value = item.id;
        opt.textContent = item.olLayer.getVisible()
          ? `● ${item.label}`
          : item.label;
        optgroup.appendChild(opt);
      }
      queryLayerSelect.appendChild(optgroup);
    }

    const exists = Array.from(queryLayerSelect.options).some(
      (o) => o.value === previousValue
    );
    queryLayerSelect.value = exists ? previousValue : '__active__';
  }

  layerManager.subscribe(() => {
    populateLayerSelect();
  });

  // --- Exportar resultados actuales a CSV ---
  function exportResultsToCsv() {
    if (!flatResults.length) return;

    const allKeys = new Set();
    for (const item of flatResults) {
      for (const attr of [...item.primary, ...item.metadata]) {
        allKeys.add(attr.key);
      }
    }
    const orderedKeys = Array.from(allKeys);
    const headers = ['Capa', 'Elemento', ...orderedKeys.map(formatFieldLabel)];

    const escapeCsv = (val) => {
      const str = val === null || val === undefined ? '' : String(val);
      return /[",\n\r;]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
    };

    const rows = [headers.map(escapeCsv).join(',')];
    for (const item of flatResults) {
      const props = item.raw.properties || {};
      const row = [
        item.layer.label,
        item.title,
        ...orderedKeys.map((k) => {
          const v = props[k];
          return v === null || v === undefined ? '' : formatAttributeValue(k, v) ?? '';
        }),
      ];
      rows.push(row.map(escapeCsv).join(','));
    }

    const blob = new Blob(['\uFEFF' + rows.join('\r\n')], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `consulta-gis-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    navController.showToast(`Exportados ${flatResults.length} registros a CSV`);
  }

  if (btnExportCsv) {
    btnExportCsv.addEventListener('click', exportResultsToCsv);
  }

  // --- Limpiar consulta y destacados ---
  function clearResults(showEmptyState = true) {
    queryAreaSource.clear();
    highlightSource.clear();
    focusedSource.clear();
    hidePopup();
    flatResults = [];
    activeCardEl = null;
    lastPopupCoord = null;
    btnClearQuery.disabled = true;
    if (btnExportCsv) btnExportCsv.disabled = true;
    if (queryBadge) {
      queryBadge.textContent = '0';
      queryBadge.hidden = true;
    }
    if (querySummaryEl) {
      querySummaryEl.hidden = true;
    }
    if (showEmptyState) {
      renderEmptyPrompt();
    }
  }

  function renderEmptyPrompt() {
    queryResultsEl.innerHTML = `
      <div class="query-empty">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="11" cy="11" r="8" />
          <line x1="21" y1="21" x2="16.65" y2="16.65" />
        </svg>
        <p>Seleccioná un modo de consulta</p>
        <span>Usá <strong>Por punto</strong> para hacer clic sobre un elemento o <strong>Por rectángulo</strong> para arrastrar un área y consultar sus atributos.</span>
      </div>
    `;
  }

  btnClearQuery.addEventListener('click', () => clearResults(true));

  // --- Consultar una capa vía WFS GeoJSON usando intersección geométrica real (CQL INTERSECTS) ---
  async function fetchLayerFeaturesByGeometry(layerItem, bbox4326) {
    const wkt = buildWktPolygonFromBbox(bbox4326);

    const buildParams = (useCql) => {
      const params = new URLSearchParams({
        service: 'WFS',
        version: '1.0.0',
        request: 'GetFeature',
        typeName: layerItem.qualifiedName,
        outputFormat: 'application/json',
        srsName: 'EPSG:4326',
        maxFeatures: String(MAX_FEATURES_PER_LAYER),
      });
      if (useCql) {
        params.set('CQL_FILTER', `INTERSECTS(geom, ${wkt})`);
      } else {
        params.set('bbox', bbox4326.map((n) => n.toFixed(6)).join(','));
      }
      return params;
    };

    let response = await fetch(`${GEOSERVER_CONFIG.wfsUrl}?${buildParams(true).toString()}`);
    // Fallback a BBOX si una tabla futura usa otro nombre de columna geométrica
    if (!response.ok) {
      response = await fetch(`${GEOSERVER_CONFIG.wfsUrl}?${buildParams(false).toString()}`);
    }
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const data = await response.json();
    const rawFeatures = Array.isArray(data.features) ? data.features : [];
    const totalMatched =
      typeof data.totalFeatures === 'number'
        ? data.totalFeatures
        : rawFeatures.length;

    const olFeatures = geojsonFormat.readFeatures(data, {
      dataProjection: 'EPSG:4326',
      featureProjection: view.getProjection(),
    });

    return {
      layer: layerItem,
      features: rawFeatures.map((raw, idx) => {
        const props = raw.properties || {};
        const {primary, metadata} = splitAttributes(props);
        return {
          layer: layerItem,
          raw,
          olFeature: olFeatures[idx] || null,
          title: getFeatureTitle(props, layerItem.label, raw.id || `#${idx + 1}`),
          primary,
          metadata,
        };
      }),
      totalMatched,
    };
  }

  // --- Enfocar / hacer zoom a un elemento concreto ---
  function focusFeature(olFeature, zoomTo = false) {
    focusedSource.clear();
    if (!olFeature) return;
    focusedSource.addFeature(olFeature.clone());

    if (zoomTo) {
      const geom = olFeature.getGeometry();
      if (!geom) return;
      const extent = geom.getExtent();
      view.fit(extent, {
        padding: [80, 90, 90, layerManager.isPanelOpen() ? 380 : 80],
        duration: 480,
        maxZoom: 15,
      });
    }
  }

  function highlightCardInPanel(cardEl) {
    if (activeCardEl && activeCardEl !== cardEl) {
      activeCardEl.classList.remove('is-selected');
    }
    if (cardEl) {
      cardEl.classList.add('is-selected');
      activeCardEl = cardEl;
    }
  }

  // --- Ejecutar consulta gráfica (punto o rectángulo) ---
  let queryTicket = 0;

  async function executeGraphicalQuery(kind, extent3857, clickCoord3857 = null) {
    const ticket = ++queryTicket;
    const selectedTarget = queryLayerSelect.value || '__active__';

    let targetLayers = [];
    if (selectedTarget === '__active__') {
      targetLayers = layerManager.getActiveLayers();
      if (targetLayers.length === 0) {
        navController.showToast('Activá al menos una capa o elegí una capa en el selector');
        dashboardTabs.setActiveTab('query');
        layerManager.openPanel();
        return;
      }
    } else {
      const found = layerManager.getLayers().find((l) => l.id === selectedTarget);
      if (found) {
        targetLayers = [found];
        if (!found.olLayer.getVisible()) {
          layerManager.setLayerVisible(found.id, true);
        }
      }
    }

    targetLayers = [...targetLayers].sort(
      (a, b) => (b.olLayer.getZIndex() || 0) - (a.olLayer.getZIndex() || 0)
    );

    // Dibujar geometría de consulta en el mapa
    queryAreaSource.clear();
    highlightSource.clear();
    focusedSource.clear();
    hidePopup();
    flatResults = [];
    activeCardEl = null;

    if (kind === 'point' && clickCoord3857) {
      queryAreaSource.addFeature(new Feature(new Point(clickCoord3857)));
    } else {
      queryAreaSource.addFeature(new Feature(polygonFromExtent(extent3857)));
    }

    // En rectángulo abrimos el panel; en punto cambiamos pestaña si ya está abierto y mostramos popup en el mapa
    dashboardTabs.setActiveTab('query');
    if (kind === 'box') {
      layerManager.openPanel();
    }

    btnClearQuery.disabled = false;
    if (btnExportCsv) btnExportCsv.disabled = true;
    querySummaryEl.hidden = false;
    querySummaryEl.textContent = `Consultando ${targetLayers.length} ${targetLayers.length === 1 ? 'capa' : 'capas'}…`;
    queryResultsEl.innerHTML = `<div class="query-loading">Consultando geometrías en PostGIS (WFS)…</div>`;

    const bbox4326 = transformExtent(extent3857, view.getProjection(), 'EPSG:4326');

    const settled = await Promise.allSettled(
      targetLayers.map((layerItem) => fetchLayerFeaturesByGeometry(layerItem, bbox4326))
    );

    if (ticket !== queryTicket) return;

    const groupsWithMatches = [];
    let totalReturned = 0;
    let totalMatchedAll = 0;
    let failedCount = 0;

    for (const outcome of settled) {
      if (outcome.status === 'fulfilled') {
        const group = outcome.value;
        if (group.features.length > 0) {
          groupsWithMatches.push(group);
          totalReturned += group.features.length;
          totalMatchedAll += group.totalMatched;
          for (const entry of group.features) {
            flatResults.push(entry);
            if (entry.olFeature) {
              highlightSource.addFeature(entry.olFeature);
            }
          }
        }
      } else {
        failedCount += 1;
        console.error('Error en consulta WFS:', outcome.reason);
      }
    }

    if (queryBadge) {
      queryBadge.textContent = String(totalReturned);
      queryBadge.hidden = totalReturned === 0;
    }

    const modeWord = kind === 'point' ? 'punto' : 'rectángulo';

    if (groupsWithMatches.length === 0) {
      querySummaryEl.textContent = `Consulta por ${modeWord} · 0 resultados`;
      queryResultsEl.innerHTML = `
        <div class="query-empty">
          <p>Sin resultados en esta área</p>
          <span>${
            failedCount > 0
              ? 'Verificá que GeoServer esté activo en localhost:8080.'
              : 'No se interceptó ningún elemento. Probá acercarte o elegir otra capa.'
          }</span>
        </div>
      `;
      if (kind === 'point' && !layerManager.isPanelOpen()) {
        navController.showToast('Sin resultados en el punto seleccionado');
      }
      return;
    }

    if (btnExportCsv) btnExportCsv.disabled = false;

    const cappedNote =
      totalMatchedAll > totalReturned ? ` (mostrando ${totalReturned} de ${totalMatchedAll})` : '';
    querySummaryEl.textContent = `Consulta por ${modeWord} · ${totalReturned} ${totalReturned === 1 ? 'elemento' : 'elementos'}${cappedNote}`;

    renderResultGroups(groupsWithMatches);

    // En consulta por punto, mostrar popup flotante Clear Glass directo sobre el punto
    if (kind === 'point' && flatResults.length > 0) {
      showPopupForIndex(0, clickCoord3857);
    }
  }

  // --- Renderizar resultados agrupados por capa ---
  function renderResultGroups(groups) {
    queryResultsEl.innerHTML = '';
    const fragment = document.createDocumentFragment();
    let flatIdx = 0;

    for (const group of groups) {
      const cat = categoryMap.get(group.layer.category) || {
        label: 'Otras capas',
        color: '#64748b',
      };

      const section = document.createElement('section');
      section.className = 'query-layer-group';

      const headerBtn = document.createElement('button');
      headerBtn.type = 'button';
      headerBtn.className = 'query-group-header';
      headerBtn.setAttribute('aria-expanded', 'true');

      const countLabel =
        group.totalMatched > group.features.length
          ? `${group.features.length}/${group.totalMatched}`
          : String(group.features.length);

      headerBtn.innerHTML = `
        <span class="query-group-title">
          <span class="category-dot" style="background: ${cat.color}"></span>
          <span>${group.layer.label}</span>
        </span>
        <span class="category-meta">
          <span class="category-active-pill" style="background: ${cat.color}">${countLabel}</span>
          <svg class="category-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="6 9 12 15 18 9" />
          </svg>
        </span>
      `;

      headerBtn.addEventListener('click', () => {
        const collapsed = section.classList.toggle('is-collapsed');
        headerBtn.setAttribute('aria-expanded', String(!collapsed));
      });

      section.appendChild(headerBtn);

      const itemsWrap = document.createElement('div');
      itemsWrap.className = 'query-group-items';

      for (const entry of group.features) {
        const currentFlatIndex = flatIdx++;

        const card = document.createElement('article');
        card.className = 'query-feature-card';
        entry.cardEl = card;

        const cardHead = document.createElement('div');
        cardHead.className = 'query-feature-head';

        const titleBtn = document.createElement('button');
        titleBtn.type = 'button';
        titleBtn.className = 'query-feature-title';
        titleBtn.textContent = entry.title;
        titleBtn.title = 'Resaltar y ver en el mapa';

        const zoomBtn = document.createElement('button');
        zoomBtn.type = 'button';
        zoomBtn.className = 'layer-action-btn';
        zoomBtn.title = 'Acercar a este elemento';
        zoomBtn.setAttribute('aria-label', `Acercar a ${entry.title}`);
        zoomBtn.innerHTML = `
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="11" cy="11" r="7" />
            <line x1="21" y1="21" x2="16.65" y2="16.65" />
            <line x1="11" y1="8" x2="11" y2="14" />
            <line x1="8" y1="11" x2="14" y2="11" />
          </svg>
        `;

        const selectEntry = (shouldZoom) => {
          highlightCardInPanel(card);
          const geom = entry.olFeature?.getGeometry();
          const anchor = geom ? getExtentCenter(geom.getExtent()) : null;
          lastPopupCoord = anchor;
          showPopupForIndex(currentFlatIndex, anchor);
          if (shouldZoom) {
            focusFeature(entry.olFeature, true);
          }
        };

        titleBtn.addEventListener('click', () => selectEntry(false));
        zoomBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          selectEntry(true);
        });

        cardHead.append(titleBtn, zoomBtn);
        card.appendChild(cardHead);

        // Atributos principales limpios
        if (entry.primary.length > 0) {
          const table = document.createElement('dl');
          table.className = 'query-attr-list';
          for (const attr of entry.primary) {
            const row = document.createElement('div');
            row.className = 'query-attr-row';
            const dt = document.createElement('dt');
            dt.textContent = attr.label;
            const dd = document.createElement('dd');
            dd.textContent = attr.value;
            row.append(dt, dd);
            table.appendChild(row);
          }
          card.appendChild(table);
        }

        // Metadatos técnicos opcionales (colapsados por defecto para mantener limpia la tarjeta)
        if (entry.metadata.length > 0) {
          const metaWrap = document.createElement('div');
          metaWrap.className = 'query-meta-extra';

          const metaToggle = document.createElement('button');
          metaToggle.type = 'button';
          metaToggle.className = 'meta-toggle-btn';
          metaToggle.textContent = `Ver metadatos (${entry.metadata.length})`;

          const metaTable = document.createElement('dl');
          metaTable.className = 'query-attr-list query-meta-table';
          metaTable.hidden = true;

          for (const attr of entry.metadata) {
            const row = document.createElement('div');
            row.className = 'query-attr-row';
            const dt = document.createElement('dt');
            dt.textContent = attr.label;
            const dd = document.createElement('dd');
            dd.textContent = attr.value;
            row.append(dt, dd);
            metaTable.appendChild(row);
          }

          metaToggle.addEventListener('click', () => {
            const willShow = metaTable.hidden;
            metaTable.hidden = !willShow;
            metaToggle.textContent = willShow
              ? 'Ocultar metadatos'
              : `Ver metadatos (${entry.metadata.length})`;
          });

          metaWrap.append(metaToggle, metaTable);
          card.appendChild(metaWrap);
        }

        itemsWrap.appendChild(card);
      }

      section.appendChild(itemsWrap);
      fragment.appendChild(section);
    }

    queryResultsEl.appendChild(fragment);
  }

  // --- Eventos del mapa para Punto y Rectángulo ---
  map.on('singleclick', (event) => {
    if (navController.getMode() !== 'query-point') return;
    const resolution = view.getResolution();
    if (!resolution) return;
    const [x, y] = event.coordinate;
    const delta = resolution * POINT_TOLERANCE_PX;
    const extent = [x - delta, y - delta, x + delta, y + delta];
    executeGraphicalQuery('point', extent, [x, y]);
  });

  queryBoxInteraction.on('boxend', () => {
    if (navController.getMode() !== 'query-box') return;
    const extent = queryBoxInteraction.getGeometry().getExtent();
    if (!extent) return;
    executeGraphicalQuery('box', extent);
  });

  // Inicializar estado visual
  populateLayerSelect();
  renderEmptyPrompt();
}
