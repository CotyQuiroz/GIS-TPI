import VectorLayer from 'ol/layer/Vector';
import VectorSource from 'ol/source/Vector';
import GeoJSON from 'ol/format/GeoJSON';
import Feature from 'ol/Feature';
import Point from 'ol/geom/Point';
import {fromExtent as polygonFromExtent} from 'ol/geom/Polygon';
import DragBox from 'ol/interaction/DragBox';
import {always} from 'ol/events/condition';
import {transformExtent} from 'ol/proj';
import {Style, Fill, Stroke, Circle as CircleStyle} from 'ol/style';

import {GEOSERVER_CONFIG} from './config.js';
import {LAYER_CATEGORIES} from './layerCatalog.js';

const MAX_FEATURES_PER_LAYER = 50;
const POINT_TOLERANCE_PX = 10;

// Etiquetas amigables para campos habituales del catálogo IGN / PostGIS
const FIELD_LABELS = {
  fna: 'Nombre completo',
  nam: 'Nombre',
  gna: 'Tipo genérico',
  objeto: 'Objeto',
  fdc: 'Fuente de datos',
  sag: 'Autoridad de fuente',
  in1: 'Código INDEC',
  entidad: 'Entidad',
  tipo: 'Tipo',
  clase: 'Clase',
  categoria: 'Categoría',
  categoria_: 'Categoría',
  jurisdicc: 'Jurisdicción',
  estado: 'Estado',
  calzada: 'Calzada',
  ruta: 'Ruta',
  nro: 'Número',
  altitud: 'Altitud',
  cota: 'Cota',
  altura: 'Altura',
  longitud: 'Longitud',
  superficie: 'Superficie',
  area: 'Área',
  perimetro: 'Perímetro',
  provincia: 'Provincia',
  prov: 'Código provincia',
  gid: 'ID',
  id: 'ID',
};

const TITLE_CANDIDATES = [
  'provincia',
  'fna',
  'nam',
  'nombre',
  'name',
  'entidad',
  'gna',
  'objeto',
  'tipo',
  'clase',
  'ruta',
];

function formatFieldLabel(key) {
  const lower = key.toLowerCase();
  if (FIELD_LABELS[lower]) return FIELD_LABELS[lower];
  const clean = key.replace(/_/g, ' ').trim();
  return clean ? clean.charAt(0).toUpperCase() + clean.slice(1) : key;
}

function getFeatureTitle(props, fallbackId) {
  for (const key of TITLE_CANDIDATES) {
    const matchKey = Object.keys(props).find((k) => k.toLowerCase() === key);
    if (matchKey) {
      const val = props[matchKey];
      if (val !== null && val !== undefined && String(val).trim() !== '' && String(val).trim() !== '0') {
        return String(val).trim();
      }
    }
  }
  return fallbackId || 'Elemento';
}

function getCleanAttributes(props) {
  const entries = [];
  for (const [key, value] of Object.entries(props || {})) {
    if (key === 'geometry' || key === 'geom' || key === 'the_geom') continue;
    if (value === null || value === undefined) continue;
    const str = String(value).trim();
    if (str === '' || str.toLowerCase() === 'null') continue;
    entries.push({
      key,
      label: formatFieldLabel(key),
      value: str,
    });
  }
  return entries;
}

/**
 * Configura la consulta gráfica por punto y por rectángulo para cada capa (WFS GeoJSON).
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
  const querySummaryEl = document.getElementById('query-summary');
  const queryResultsEl = document.getElementById('query-results');
  const queryBadge = document.getElementById('query-results-badge');

  // --- Capas vectoriales para feedback gráfico (geometría de consulta + resultados) ---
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
    style: new Style({
      fill: new Fill({color: 'rgba(24, 24, 27, 0.36)'}),
      stroke: new Stroke({color: '#ffffff', width: 4.5}),
      image: new CircleStyle({
        radius: 9,
        fill: new Fill({color: '#18181b'}),
        stroke: new Stroke({color: '#ffffff', width: 3}),
      }),
    }),
  });

  // Doble trazo en elemento enfocado para que resalte sobre cualquier mapa base
  focusedLayer.setStyle([
    new Style({
      stroke: new Stroke({color: 'rgba(255, 255, 255, 0.92)', width: 5.5}),
    }),
    new Style({
      fill: new Fill({color: 'rgba(24, 24, 27, 0.3)'}),
      stroke: new Stroke({color: '#18181b', width: 2.6}),
      image: new CircleStyle({
        radius: 8.5,
        fill: new Fill({color: '#18181b'}),
        stroke: new Stroke({color: '#ffffff', width: 2.8}),
      }),
    }),
  ]);

  map.addLayer(queryAreaLayer);
  map.addLayer(highlightLayer);
  map.addLayer(focusedLayer);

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

    // Restaurar selección previa si todavía existe
    const exists = Array.from(queryLayerSelect.options).some(
      (o) => o.value === previousValue
    );
    queryLayerSelect.value = exists ? previousValue : '__active__';
  }

  layerManager.subscribe(() => {
    populateLayerSelect();
  });

  // --- Limpiar consulta y destacados ---
  function clearResults(showEmptyState = true) {
    queryAreaSource.clear();
    highlightSource.clear();
    focusedSource.clear();
    btnClearQuery.disabled = true;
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
        <span>Usá <strong>Punto</strong> para hacer clic sobre un elemento o <strong>Rectángulo</strong> para arrastrar un área y consultar sus atributos.</span>
      </div>
    `;
  }

  btnClearQuery.addEventListener('click', () => clearResults(true));

  // --- Consultar una capa vía WFS GeoJSON ---
  async function fetchLayerFeaturesByBbox(layerItem, bbox4326) {
    const params = new URLSearchParams({
      service: 'WFS',
      version: '1.0.0',
      request: 'GetFeature',
      typeName: layerItem.qualifiedName,
      outputFormat: 'application/json',
      srsName: 'EPSG:4326',
      maxFeatures: String(MAX_FEATURES_PER_LAYER),
      bbox: bbox4326.map((n) => n.toFixed(6)).join(','),
    });

    const response = await fetch(`${GEOSERVER_CONFIG.wfsUrl}?${params.toString()}`);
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
      features: rawFeatures.map((raw, idx) => ({
        raw,
        olFeature: olFeatures[idx] || null,
      })),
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
        // Si la capa seleccionada estaba apagada, la activamos para verla junto al resultado
        if (!found.olLayer.getVisible()) {
          layerManager.setLayerVisible(found.id, true);
        }
      }
    }

    // Ordenar capas (puntos → líneas → polígonos)
    targetLayers = [...targetLayers].sort(
      (a, b) => (b.olLayer.getZIndex() || 0) - (a.olLayer.getZIndex() || 0)
    );

    // Dibujar geometría de consulta en el mapa
    queryAreaSource.clear();
    highlightSource.clear();
    focusedSource.clear();

    if (kind === 'point' && clickCoord3857) {
      queryAreaSource.addFeature(new Feature(new Point(clickCoord3857)));
    } else {
      queryAreaSource.addFeature(new Feature(polygonFromExtent(extent3857)));
    }

    // Mostrar pestaña Consulta y abrir panel si estaba oculto
    dashboardTabs.setActiveTab('query');
    layerManager.openPanel();

    btnClearQuery.disabled = false;
    querySummaryEl.hidden = false;
    querySummaryEl.textContent = `Consultando ${targetLayers.length} ${targetLayers.length === 1 ? 'capa' : 'capas'}…`;
    queryResultsEl.innerHTML = `<div class="query-loading">Buscando elementos en GeoServer (WFS)…</div>`;

    const bbox4326 = transformExtent(extent3857, view.getProjection(), 'EPSG:4326');

    const settled = await Promise.allSettled(
      targetLayers.map((layerItem) => fetchLayerFeaturesByBbox(layerItem, bbox4326))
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
              : 'Probá acercarte un poco más o seleccionar otra capa para consultar.'
          }</span>
        </div>
      `;
      return;
    }

    const cappedNote =
      totalMatchedAll > totalReturned ? ` (mostrando ${totalReturned} de ${totalMatchedAll})` : '';
    querySummaryEl.textContent = `Consulta por ${modeWord} · ${totalReturned} ${totalReturned === 1 ? 'elemento' : 'elementos'}${cappedNote}`;

    renderResultGroups(groupsWithMatches);
  }

  // --- Renderizar resultados agrupados por capa ---
  function renderResultGroups(groups) {
    queryResultsEl.innerHTML = '';
    const fragment = document.createDocumentFragment();
    let activeCardEl = null;

    for (const group of groups) {
      const cat = categoryMap.get(group.layer.category) || {
        label: 'Otras capas',
        color: '#64748b',
      };

      const section = document.createElement('section');
      section.className = 'query-layer-group';

      const header = document.createElement('div');
      header.className = 'query-group-header';
      const countLabel =
        group.totalMatched > group.features.length
          ? `${group.features.length}/${group.totalMatched}`
          : String(group.features.length);

      header.innerHTML = `
        <span class="query-group-title">
          <span class="category-dot" style="background: ${cat.color}"></span>
          <span>${group.layer.label}</span>
        </span>
        <span class="category-active-pill" style="background: ${cat.color}">${countLabel}</span>
      `;
      section.appendChild(header);

      const itemsWrap = document.createElement('div');
      itemsWrap.className = 'query-group-items';

      group.features.forEach((entry, idx) => {
        const props = entry.raw.properties || {};
        const title = getFeatureTitle(props, entry.raw.id || `#${idx + 1}`);
        const attrs = getCleanAttributes(props);

        const card = document.createElement('article');
        card.className = 'query-feature-card';

        const cardHead = document.createElement('div');
        cardHead.className = 'query-feature-head';

        const titleBtn = document.createElement('button');
        titleBtn.type = 'button';
        titleBtn.className = 'query-feature-title';
        titleBtn.textContent = title;
        titleBtn.title = 'Resaltar en el mapa';

        const zoomBtn = document.createElement('button');
        zoomBtn.type = 'button';
        zoomBtn.className = 'layer-action-btn';
        zoomBtn.title = 'Acercar a este elemento';
        zoomBtn.setAttribute('aria-label', `Acercar a ${title}`);
        zoomBtn.innerHTML = `
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="11" cy="11" r="7" />
            <line x1="21" y1="21" x2="16.65" y2="16.65" />
            <line x1="11" y1="8" x2="11" y2="14" />
            <line x1="8" y1="11" x2="14" y2="11" />
          </svg>
        `;

        const selectCard = (shouldZoom) => {
          if (activeCardEl && activeCardEl !== card) {
            activeCardEl.classList.remove('is-selected');
          }
          card.classList.add('is-selected');
          activeCardEl = card;
          focusFeature(entry.olFeature, shouldZoom);
        };

        titleBtn.addEventListener('click', () => selectCard(false));
        zoomBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          selectCard(true);
        });

        cardHead.append(titleBtn, zoomBtn);
        card.appendChild(cardHead);

        // Tabla limpia de atributos
        if (attrs.length > 0) {
          const table = document.createElement('dl');
          table.className = 'query-attr-list';
          for (const attr of attrs) {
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

        itemsWrap.appendChild(card);
      });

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
