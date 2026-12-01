import VectorLayer from 'ol/layer/Vector';
import VectorSource from 'ol/source/Vector';
import GeoJSON from 'ol/format/GeoJSON';
import {transformExtent} from 'ol/proj';
import {createEmpty, extend as extendExtent, isEmpty as isExtentEmpty} from 'ol/extent';
import Feature from 'ol/Feature';
import Point from 'ol/geom/Point';
import {Style, Stroke, Fill, Circle as CircleStyle, Text} from 'ol/style';

import {GEOSERVER_CONFIG} from './config.js';
import {ALLOWED_LAYERS, translateQueryToSpatialPlan} from '../aiQuery.js';
import {animatePanel} from './panelMotion.js';
import {clusterByPartition, COUNTRY_LEVEL_ABOVE_SCALE} from './pointCluster.js';
import {getMapScaleDenominator} from './legend.js';

const CATEGORY_COLORS = ['#e11d48', '#2563eb', '#16a34a', '#f59e0b', '#9333ea', '#0891b2', '#ea580c', '#db2777', '#65a30d', '#4f46e5'];
const categoryColorMap = new Map();
const categoryStyleCache = new Map();

function colorForCategory(name) {
  const key = name ? String(name) : '__default';
  if (!categoryColorMap.has(key)) {
    categoryColorMap.set(key, CATEGORY_COLORS[categoryColorMap.size % CATEGORY_COLORS.length]);
  }
  return categoryColorMap.get(key);
}

function hexToRgba(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return 'rgba(' + (n >> 16) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')';
}

function getCategoryStyles(name) {
  const color = colorForCategory(name);
  if (!categoryStyleCache.has(color)) {
    categoryStyleCache.set(color, [
      new Style({stroke: new Stroke({color: 'rgba(255,255,255,0.95)', width: 7, lineCap: 'round', lineJoin: 'round'})}),
      new Style({
        fill: new Fill({color: hexToRgba(color, 0.25)}),
        stroke: new Stroke({color, width: 3.8, lineCap: 'round', lineJoin: 'round'}),
        image: new CircleStyle({radius: 7.5, fill: new Fill({color}), stroke: new Stroke({color: '#ffffff', width: 2.6})}),
      }),
    ]);
  }
  return categoryStyleCache.get(color);
}
const MAX_AI_WFS_FEATURES = 600;

// Agrupación de resultados puntuales de la IA: si una consulta devuelve muchos puntos se muestran
// en burbujas (sin mezclar capas distintas) que se van abriendo al acercarse, igual que las capas.
const AI_CLUSTER_MIN_POINTS = 150;
const AI_CLUSTER_PX = 55;
const AI_SEPARATE_AT_SCALE = 20000;
const clusterStyleCache = new Map();

function getAiClusterStyle(name, count) {
  const color = colorForCategory(name);
  const label = count >= 1000 ? `${(count / 1000).toFixed(count >= 10000 ? 0 : 1)}k` : String(count);
  const radius = Math.round(Math.min(30, 12 + Math.log10(count) * 6));
  const key = `${color}|${label}|${radius}`;
  if (!clusterStyleCache.has(key)) {
    clusterStyleCache.set(
      key,
      new Style({
        image: new CircleStyle({
          radius,
          fill: new Fill({color: hexToRgba(color, 0.88)}),
          stroke: new Stroke({color: '#ffffff', width: 3}),
        }),
        text: new Text({
          text: label,
          font: '700 12px Inter, system-ui, sans-serif',
          fill: new Fill({color: '#ffffff'}),
          stroke: new Stroke({color, width: 2}),
        }),
      })
    );
  }
  return clusterStyleCache.get(key);
}

/** Coordenada de un elemento puntual (Point o MultiPoint), o null si es línea/polígono. */
function getPointCoordinate(feature) {
  const geom = feature.getGeometry();
  if (!geom) return null;
  const type = geom.getType();
  if (type === 'Point') return geom.getCoordinates();
  if (type === 'MultiPoint') {
    const coords = geom.getCoordinates();
    return coords.length > 0 ? coords[0] : null;
  }
  return null;
}

const HEAVY_WMS_ONLY_WHEN_INCLUDE = new Set([
  'red_vial',
  'vias_secundarias',
  'curso_de_agua_hid',
  'curvas_de_nivel',
  'espejo_de_agua_hid',
  'localidades',
  'puntos_de_alturas_topograficas',
  'puntos_del_terreno',
]);

function pickFeatureName(props) {
  if (!props) return null;
  for (const key of ['nombre', 'provincia', 'fna', 'nam', 'tipo']) {
    const val = props[key];
    if (val !== null && val !== undefined) {
      const s = String(val).trim();
      if (s && s.toLowerCase() !== 'sin nombre' && s !== '0') {
        return s;
      }
    }
  }
  return null;
}

function extractOwsExceptionText(xmlText) {
  const match = xmlText.match(/<[^>]*ExceptionText[^>]*>([\s\S]*?)<\/[^>]*ExceptionText>/i);
  return match ? match[1].trim() : xmlText.slice(0, 240);
}

/**
 * Configura el asistente de chat IA espacial con guardrails de verificación:
 * - Lista blanca estricta de capas reales (ALLOWED_LAYERS)
 * - Detección de respuestas XML <ows:ExceptionReport> silenciosas (HTTP 200) de GeoServer
 * - Conteo real de elementos devueltos por PostGIS / GeoServer (sin inventar números)
 * - Transparencia completa en pantalla: muestra Capa + Filtro CQL o consulta SQL PostGIS verificable
 *
 * @param {import('ol/Map').default} map
 * @param {{ getLayers: () => any[], setLayerVisible: (id: string, visible: boolean) => void, isPanelOpen: () => boolean }} layerManager
 * @param {{ showToast: (msg: string) => void }} navController
 */
export function setupAIAssistant(map, layerManager, navController) {
  const view = map.getView();
  const geojsonFormat = new GeoJSON();

  // --- Referencias al DOM ---
  const aiShell = document.getElementById('ai-assistant');
  const aiForm = document.getElementById('ai-form');
  const aiInput = document.getElementById('ai-input');
  const aiSubmitBtn = document.getElementById('ai-submit-btn');
  const aiClearBtn = document.getElementById('ai-clear-btn');
  const aiToggleDrawerBtn = document.getElementById('ai-toggle-drawer-btn');
  const aiDrawer = document.getElementById('ai-drawer');
  const aiMessagesEl = document.getElementById('ai-messages');
  const aiSuggestions = document.querySelectorAll('[data-ai-prompt]');

  // --- Capa vectorial 1: Geometría de contexto (ej. buffer de 10 km + ruta de referencia) ---
  const aiContextSource = new VectorSource();
  const aiContextLayer = new VectorLayer({
    source: aiContextSource,
    zIndex: 94,
    style: [
      new Style({
        fill: new Fill({
          color: 'rgba(14, 165, 233, 0.12)',
        }),
        stroke: new Stroke({
          color: 'rgba(2, 132, 199, 0.78)',
          width: 2.2,
          lineDash: [7, 5],
          lineCap: 'round',
        }),
      }),
    ],
  });
  map.addLayer(aiContextLayer);

  // --- Capa vectorial 2: Resultados principales resaltados ---
  const aiHighlightSource = new VectorSource();
  const aiHighlightLayer = new VectorLayer({
    source: aiHighlightSource,
    zIndex: 96,
    style: (feature) => getCategoryStyles(feature.get('capa')),
  });
  map.addLayer(aiHighlightLayer);

  // --- Capa vectorial 3: Resultados puntuales numerosos, agrupados en burbujas ---
  // Marcada como isPointClusterLayer para reutilizar el cursor y el clic de acercamiento de pointCluster.js
  const aiClusterSource = new VectorSource();
  const aiClusterLayer = new VectorLayer({
    source: aiClusterSource,
    zIndex: 97,
    properties: {isPointClusterLayer: true},
    style: (feature) =>
      feature.get('isProvinceBadge')
        ? getAiClusterStyle(feature.get('capa'), feature.get('clusterCount') || 0)
        : getCategoryStyles(feature.get('capa')),
  });
  map.addLayer(aiClusterLayer);

  /** @type {Array<{feature: any, x: number, y: number, part: string}>} */
  let aiPointEntries = [];

  function renderAiClusters() {
    aiClusterSource.clear();
    if (aiPointEntries.length === 0) return;
    const scale = getMapScaleDenominator(map);
    const resolution = view.getResolution();
    if (!resolution || scale === null || scale <= AI_SEPARATE_AT_SCALE) {
      aiClusterSource.addFeatures(aiPointEntries.map((e) => e.feature));
      return;
    }
    const order = aiPointEntries.map((_, i) => i);
    let clusters;
    if (scale > COUNTRY_LEVEL_ABOVE_SCALE) {
      // Nivel país (igual que las capas): una sola burbuja por tipo de resultado
      const byPart = new Map();
      for (const i of order) {
        const part = aiPointEntries[i].part;
        if (byPart.has(part)) byPart.get(part).push(i);
        else byPart.set(part, [i]);
      }
      clusters = [...byPart.values()];
    } else {
      clusters = clusterByPartition(
        order,
        (i) => aiPointEntries[i].x,
        (i) => aiPointEntries[i].y,
        (i) => aiPointEntries[i].part,
        resolution,
        AI_CLUSTER_PX
      );
    }
    const out = [];
    for (const members of clusters) {
      if (members.length === 1) {
        out.push(aiPointEntries[members[0]].feature);
        continue;
      }
      let sx = 0;
      let sy = 0;
      const ext = [Infinity, Infinity, -Infinity, -Infinity];
      for (const i of members) {
        const {x, y} = aiPointEntries[i];
        sx += x;
        sy += y;
        if (x < ext[0]) ext[0] = x;
        if (y < ext[1]) ext[1] = y;
        if (x > ext[2]) ext[2] = x;
        if (y > ext[3]) ext[3] = y;
      }
      const badge = new Feature({geometry: new Point([sx / members.length, sy / members.length])});
      badge.set('isProvinceBadge', true, true);
      badge.set('clusterCount', members.length, true);
      badge.set('provinceExtent', ext, true);
      badge.set('capa', aiPointEntries[members[0]].part, true);
      out.push(badge);
    }
    aiClusterSource.addFeatures(out);
  }

  /** Agrega resultados al mapa: los puntos se agrupan si son muchos; líneas y polígonos se resaltan igual que antes. */
  function addHighlightFeatures(features) {
    const points = [];
    const others = [];
    for (const f of features) {
      const c = getPointCoordinate(f);
      if (c) points.push({feature: f, x: c[0], y: c[1], part: String(f.get('capa') ?? '')});
      else others.push(f);
    }
    if (aiPointEntries.length + points.length >= AI_CLUSTER_MIN_POINTS) {
      // Si ya había puntos sueltos resaltados de esta misma consulta, pasan también al agrupamiento
      for (const f of aiHighlightSource.getFeatures()) {
        const c = getPointCoordinate(f);
        if (c) {
          aiHighlightSource.removeFeature(f);
          aiPointEntries.push({feature: f, x: c[0], y: c[1], part: String(f.get('capa') ?? '')});
        }
      }
      aiPointEntries = aiPointEntries.concat(points);
      if (others.length) aiHighlightSource.addFeatures(others);
      renderAiClusters();
    } else {
      aiHighlightSource.addFeatures(features);
    }
  }

  function clearHighlights() {
    aiHighlightSource.clear();
    aiPointEntries = [];
    aiClusterSource.clear();
  }

  map.on('moveend', () => {
    if (aiPointEntries.length > 0) renderAiClusters();
  });

  // --- Estado ---
  /** @type {Array<{role: 'user' | 'model', text: string}>} */
  const chatHistory = [];
  let isBusy = false;
  let lastMatchedExtent = null;

  function setDrawerOpen(open) {
    animatePanel(aiDrawer, open, {durationMs: 280});
    aiToggleDrawerBtn.classList.toggle('is-open', open);
    aiToggleDrawerBtn.setAttribute('aria-expanded', String(open));
  }

  // Si se abre una herramienta como Medir distancia, plegamos la bandeja del chat para no superponer barras
  if (navController && typeof navController.onModeChange === 'function') {
    navController.onModeChange((mode) => {
      if (mode !== 'pan' && !aiDrawer.hidden) {
        setDrawerOpen(false);
      }
    });
  }

  function updateClearVisibility() {
    const hasHighlights =
      aiHighlightSource.getFeatures().length > 0 ||
      aiPointEntries.length > 0 ||
      aiContextSource.getFeatures().length > 0;
    const hasMessages = chatHistory.length > 0;
    aiClearBtn.hidden = !hasHighlights && !hasMessages;
    aiToggleDrawerBtn.hidden = !hasMessages;
  }

  function appendMessage(role, htmlContent, options = {}) {
    const {extentToZoom = null, sqlToInspect = ''} = options;
    const msg = document.createElement('div');
    msg.className = `ai-msg ai-msg-${role}`;

    const content = document.createElement('div');
    content.className = 'ai-msg-body';
    content.innerHTML = htmlContent;
    msg.appendChild(content);

    const hasZoom = extentToZoom && !isExtentEmpty(extentToZoom);
    const hasSql = Boolean(sqlToInspect);

    if (hasZoom || hasSql) {
      const actions = document.createElement('div');
      actions.className = 'ai-msg-actions';

      if (hasZoom) {
        const zoomBtn = document.createElement('button');
        zoomBtn.type = 'button';
        zoomBtn.className = 'ai-chip-btn';
        zoomBtn.textContent = 'Acercar al resultado';
        const savedExtent = [...extentToZoom];
        zoomBtn.addEventListener('click', () => {
          view.fit(savedExtent, {
            padding: [90, 90, 90, layerManager.isPanelOpen() ? 380 : 90],
            maxZoom: 13.5,
            duration: 650,
          });
        });
        actions.appendChild(zoomBtn);
      }

      if (hasSql) {
        const sqlBtn = document.createElement('button');
        sqlBtn.type = 'button';
        sqlBtn.className = 'ai-chip-btn';
        sqlBtn.textContent = 'Ver SQL PostGIS';

        const sqlPre = document.createElement('pre');
        sqlPre.className = 'ai-sql-preview';
        sqlPre.textContent = sqlToInspect;
        sqlPre.hidden = true;

        sqlBtn.addEventListener('click', () => {
          const willShow = sqlPre.hidden;
          sqlPre.hidden = !willShow;
          sqlBtn.textContent = willShow ? 'Ocultar SQL' : 'Ver SQL PostGIS';
        });

        actions.appendChild(sqlBtn);
        msg.appendChild(actions);
        msg.appendChild(sqlPre);
      } else {
        msg.appendChild(actions);
      }
    }

    aiMessagesEl.appendChild(msg);
    aiMessagesEl.scrollTop = aiMessagesEl.scrollHeight;
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function prettifyMetricLabel(rawCol) {
    const str = String(rawCol || '').trim();
    if (!str) return 'Valor';
    if (str.includes(' ') || /[A-ZÁÉÍÓÚÑ]/.test(str)) {
      return escapeHtml(str);
    }
    const clean = str.replace(/_/g, ' ');
    return escapeHtml(clean.charAt(0).toUpperCase() + clean.slice(1));
  }

  function formatMetricCell(colName, rawVal) {
    if (rawVal === null || rawVal === undefined || String(rawVal).trim() === '') {
      return {text: '—', isNum: false};
    }
    const trimmed = String(rawVal).trim();
    const isNumeric =
      (typeof rawVal === 'number' && Number.isFinite(rawVal)) ||
      /^-?\d+(\.\d+)?$/.test(trimmed);

    if (!isNumeric) {
      return {text: escapeHtml(trimmed), isNum: false};
    }

    if (/^(id|gid|cod|nro_ruta|ruta|anio|año)\b/i.test(String(colName).trim())) {
      return {text: escapeHtml(trimmed), isNum: true};
    }

    const num = Number(trimmed);
    if (!Number.isFinite(num)) {
      return {text: escapeHtml(trimmed), isNum: false};
    }

    const formatted = Number.isInteger(num)
      ? num.toLocaleString('es-AR')
      : num.toLocaleString('es-AR', {
          minimumFractionDigits: 0,
          maximumFractionDigits: 2,
        });
    return {text: escapeHtml(formatted), isNum: true};
  }

  function extractFallbackMetrics(rawFeatures) {
    if (!Array.isArray(rawFeatures) || rawFeatures.length !== 1) return null;
    const props = rawFeatures[0]?.properties;
    if (!props || typeof props !== 'object') return null;

    if (
      props.descripcion !== undefined &&
      props.descripcion !== null &&
      /^-?\d+(\.\d+)?$/.test(String(props.descripcion).trim())
    ) {
      const label = props.nombre ? String(props.nombre).trim() : 'Total calculado';
      return {
        columns: [label],
        rows: [{[label]: props.descripcion}],
      };
    }

    const aggKeys = Object.keys(props).filter(
      (k) =>
        !/^(id|gid)$/i.test(k) &&
        /(^total|^suma|^promedio|^avg_|^min_|^max_|^cant_|_total$|_km$|_km2$|_ha$)/i.test(k)
    );
    if (aggKeys.length > 0) {
      const row = {};
      for (const k of aggKeys) row[k] = props[k];
      return {columns: aggKeys, rows: [row]};
    }
    return null;
  }

  function buildMetricsHtml(metrics, options = {}) {
    if (
      !metrics ||
      !Array.isArray(metrics.columns) ||
      metrics.columns.length === 0 ||
      !Array.isArray(metrics.rows) ||
      metrics.rows.length === 0
    ) {
      return '';
    }

    const cols = metrics.columns;
    const rows = metrics.rows;

    if (rows.length === 1 && !options.forceTable) {
      const row = rows[0];
      const items = cols.map((col) => ({
        label: prettifyMetricLabel(col),
        ...formatMetricCell(col, row[col]),
      }));

      const primaryIdx = Math.max(
        0,
        items.findIndex((it) => it.isNum)
      );
      const primary = items[primaryIdx];
      const others = items.filter((_, idx) => idx !== primaryIdx);

      const subgridHtml =
        others.length > 0
          ? `<div class="ai-kpi-subgrid">
              ${others
                .map(
                  (it) => `
                <div class="ai-kpi-stat">
                  <span class="ai-kpi-stat-label">${it.label}</span>
                  <span class="ai-kpi-stat-val">${it.text}</span>
                </div>`
                )
                .join('')}
            </div>`
          : '';

      return `
        <div class="ai-kpi-card">
          <div class="ai-kpi-hero">
            <span class="ai-kpi-label">${primary.label}</span>
            <span class="ai-kpi-value">${primary.text}</span>
          </div>
          ${subgridHtml}
        </div>
      `;
    }

    return `
      <div class="ai-metrics-table-wrap">
        <table class="ai-metrics-table">
          <thead>
            <tr>
              ${cols
                .map((col) => {
                  const firstCell = formatMetricCell(col, rows[0]?.[col]);
                  return `<th class="${firstCell.isNum ? 'is-num' : ''}">${prettifyMetricLabel(col)}</th>`;
                })
                .join('')}
            </tr>
          </thead>
          <tbody>
            ${rows
              .map(
                (r) => `
              <tr>
                ${cols
                  .map((col) => {
                    const cell = formatMetricCell(col, r[col]);
                    return `<td class="${cell.isNum ? 'is-num' : ''}">${cell.text}</td>`;
                  })
                  .join('')}
              </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  async function fetchSpatialSql(
    sql,
    contextSql = '',
    metricsSql = '',
    detailsSql = ''
  ) {
    const res = await fetch('/api/spatial-sql', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({sql, contextSql, metricsSql, detailsSql}),
    });
    const payload = await res.json();
    if (!res.ok) {
      throw new Error(payload.error || `Error HTTP ${res.status} en PostGIS`);
    }
    return payload;
  }

  /**
   * Consulta GeoServer WFS validando lista blanca de capas y detectando XML ExceptionReport silenciosos.
   */
  async function fetchWfsFeatures(qualifiedLayer, cqlFilter) {
    if (!ALLOWED_LAYERS.has(qualifiedLayer)) {
      throw new Error(`Capa inexistente o no permitida: ${qualifiedLayer}`);
    }

    const params = new URLSearchParams({
      service: 'WFS',
      version: '1.0.0',
      request: 'GetFeature',
      typeName: qualifiedLayer,
      outputFormat: 'application/json',
      srsName: 'EPSG:4326',
      maxFeatures: String(MAX_AI_WFS_FEATURES),
    });

    if (cqlFilter && cqlFilter.trim().toUpperCase() !== 'INCLUDE') {
      params.set('CQL_FILTER', cqlFilter);
    }

    const res = await fetch(`${GEOSERVER_CONFIG.wfsUrl}?${params.toString()}`);
    const contentType = (res.headers.get('content-type') || '').toLowerCase();

    if (!res.ok || !contentType.includes('application/json')) {
      const errorBody = await res.text();
      const detail = extractOwsExceptionText(errorBody);
      console.error('GeoServer CQL Error:', errorBody);
      throw new Error(
        `GeoServer rechazó el filtro CQL (${cqlFilter}) en ${qualifiedLayer}: ${detail}`
      );
    }

    const geojson = await res.json();
    const features = geojsonFormat.readFeatures(geojson, {
      dataProjection: 'EPSG:4326',
      featureProjection: view.getProjection(),
    });

    const totalMatched =
      typeof geojson.totalFeatures === 'number'
        ? geojson.totalFeatures
        : features.length;

    return {features, rawFeatures: geojson.features || [], totalMatched};
  }

  function summarizeSampleNames(rawFeatures, maxNames = 6) {
    if (!Array.isArray(rawFeatures) || rawFeatures.length === 0) return '';
    const ordered =
      rawFeatures[0]?.properties?.canthab !== undefined
        ? [...rawFeatures].sort(
            (a, b) =>
              (Number(b?.properties?.canthab) || 0) -
              (Number(a?.properties?.canthab) || 0)
          )
        : rawFeatures;

    const unique = [];
    const seen = new Set();
    for (const f of ordered) {
      const name = pickFeatureName(f.properties);
      if (name && !seen.has(name.toLowerCase())) {
        seen.add(name.toLowerCase());
        unique.push(name);
        if (unique.length >= maxNames) break;
      }
    }
    if (!unique.length) return '';
    const extra = rawFeatures.length - unique.length;
    return `${unique.map(escapeHtml).join(', ')}${extra > 0 ? ` y ${extra} más` : ''}`;
  }

  async function executeSpatialSqlPlan(plan, originalQuestion) {
    let activePlan = plan;
    let sqlResult;

    try {
      sqlResult = await fetchSpatialSql(
        activePlan.sql,
        activePlan.context_sql,
        activePlan.metrics_sql,
        activePlan.details_sql
      );
    } catch (sqlErr) {
      const repairPrompt = `La consulta SQL anterior para "${originalQuestion}" falló en PostgreSQL con este error: "${sqlErr.message}". Corregí el SQL respetando las columnas reales del esquema y devolvé el JSON corregido.`;
      activePlan = await translateQueryToSpatialPlan(repairPrompt, [
        ...chatHistory,
        {role: 'user', text: originalQuestion},
        {role: 'model', text: JSON.stringify(activePlan)},
      ]);
      if (
        activePlan.mode !== 'spatial_sql' ||
        (!activePlan.sql && !activePlan.metrics_sql && !activePlan.details_sql)
      ) {
        throw sqlErr;
      }
      sqlResult = await fetchSpatialSql(
        activePlan.sql,
        activePlan.context_sql,
        activePlan.metrics_sql,
        activePlan.details_sql
      );
    }

    // Los resultados filtrados se dibujan solo como elementos resaltados: no se activan capas WMS completas.

    const mainGeojson = sqlResult.geojson || {features: [], totalFeatures: 0};
    const contextGeojson = sqlResult.contextGeojson;
    const resolvedMetrics =
      sqlResult.metrics?.rows?.length > 0
        ? sqlResult.metrics
        : extractFallbackMetrics(mainGeojson.features || []);
    const resolvedDetails =
      sqlResult.details?.rows?.length > 0 ? sqlResult.details : null;
    const metricsHtml =
      buildMetricsHtml(resolvedMetrics) +
      buildMetricsHtml(resolvedDetails, {forceTable: true});

    const features = geojsonFormat.readFeatures(mainGeojson, {
      dataProjection: 'EPSG:4326',
      featureProjection: view.getProjection(),
    });

    const contextFeatures = contextGeojson
      ? geojsonFormat.readFeatures(contextGeojson, {
          dataProjection: 'EPSG:4326',
          featureProjection: view.getProjection(),
        })
      : [];

    const combinedExtent = createEmpty();

    if (contextFeatures.length > 0) {
      aiContextSource.addFeatures(contextFeatures);
      for (const cf of contextFeatures) {
        const g = cf.getGeometry();
        if (g) extendExtent(combinedExtent, g.getExtent());
      }
    }

    if (features.length > 0) {
      addHighlightFeatures(features);
      for (const f of features) {
        const g = f.getGeometry();
        if (g) extendExtent(combinedExtent, g.getExtent());
      }
    }

    const totalMatched =
      typeof mainGeojson.totalFeatures === 'number'
        ? mainGeojson.totalFeatures
        : features.length;

    const sqlParts = [];
    if (activePlan.metrics_sql) {
      sqlParts.push(`-- Cálculo matemático (PostGIS):\n${activePlan.metrics_sql}`);
    }
    if (activePlan.details_sql) {
      sqlParts.push(`-- Listado detallado (PostGIS):\n${activePlan.details_sql}`);
    }
    if (activePlan.sql) {
      sqlParts.push(
        activePlan.metrics_sql || activePlan.details_sql
          ? `-- Geometrías en mapa (PostGIS):\n${activePlan.sql}`
          : activePlan.sql
      );
    }

    const showSamples =
      !resolvedDetails && (!resolvedMetrics || resolvedMetrics.rows.length <= 1);
    const rawFeaturesList = mainGeojson.features || [];
    const sampleNames =
      showSamples && !(resolvedMetrics && rawFeaturesList.length <= 1)
        ? summarizeSampleNames(rawFeaturesList)
        : '';

    const auditLineHtml = resolvedMetrics
      ? totalMatched > 0
        ? `Motor: <code>PostGIS Spatial SQL</code> · Cálculo verificado · Elementos en mapa: <strong>${totalMatched}</strong>`
        : `Motor: <code>PostGIS Spatial SQL</code> · Cálculo matemático verificado en PostGIS`
      : `Motor: <code>PostGIS Spatial SQL</code> · Resultados: <strong>${totalMatched}</strong>`;

    return {
      plan: activePlan,
      totalHighlighted: features.length + contextFeatures.length,
      totalMatched,
      activatedOnlyCount: 0,
      combinedExtent,
      metricsHtml,
      metricsRows: resolvedMetrics?.rows || null,
      sampleNames,
      auditLineHtml,
      sqlUsed: sqlParts.join('\n\n'),
    };
  }

  async function executeWfsPlanOnce(plan) {
    const queries = Array.isArray(plan.queries) ? plan.queries : [];
    const combinedExtent = createEmpty();
    let totalHighlighted = 0;
    let totalMatchedCount = 0;
    let activatedOnlyCount = 0;
    const allRawFeatures = [];
    const auditParts = [];

    for (const q of queries) {
      if (!q?.layer) continue;
      const qualified = q.layer.includes(':')
        ? q.layer
        : `${GEOSERVER_CONFIG.workspace}:${q.layer}`;
      const shortId = qualified.split(':')[1];
      const cql = (q.cql_filter || 'INCLUDE').trim();
      const isInclude = cql.toUpperCase() === 'INCLUDE';

      if (!ALLOWED_LAYERS.has(qualified)) {
        throw new Error(`Capa inexistente o no permitida: ${qualified}`);
      }

      const managed = layerManager.getLayers().find((l) => l.id === shortId);
      if (isInclude) {
        const activated = Boolean(managed) && q.activate_layer !== false;
        if (activated) {
          layerManager.setLayerVisible(shortId, true);
        }
        // Capa de puntos completa: ya se muestra con sus propias burbujas de agrupación, así que no
        // se descargan ni se dibujan todos sus puntos sueltos encima.
        const clusteredLayer = activated && Boolean(layerManager.isClusteredPointLayer?.(shortId));
        if (HEAVY_WMS_ONLY_WHEN_INCLUDE.has(shortId) || clusteredLayer) {
          activatedOnlyCount += 1;
          if (managed?.bbox?.length === 4) {
            const layerExt = transformExtent(
              managed.bbox,
              'EPSG:4326',
              view.getProjection()
            );
            extendExtent(combinedExtent, layerExt);
          }
          auditParts.push(
            `Capa: <code>${escapeHtml(qualified)}</code> · Filtro: <code>INCLUDE</code> ${
              clusteredLayer ? '(capa activada, agrupada en burbujas)' : '(WMS activo)'
            }`
          );
          continue;
        }
      }

      const {features, rawFeatures, totalMatched} = await fetchWfsFeatures(
        qualified,
        cql
      );
      totalHighlighted += features.length;
      totalMatchedCount += totalMatched;
      allRawFeatures.push(...rawFeatures);

      if (features.length > 0) {
        for (const f of features) f.set('capa', shortId);
        addHighlightFeatures(features);
        for (const f of features) {
          const g = f.getGeometry();
          if (g) extendExtent(combinedExtent, g.getExtent());
        }
      }

      const countStr =
        totalMatched > features.length
          ? `${features.length} mostrados de ${totalMatched}`
          : String(totalMatched);
      auditParts.push(
        `Capa: <code>${escapeHtml(qualified)}</code> · Filtro: <code>${escapeHtml(cql)}</code> · Resultados: <strong>${countStr}</strong>`
      );
    }

    return {
      plan,
      totalHighlighted,
      totalMatched: totalMatchedCount,
      activatedOnlyCount,
      combinedExtent,
      sampleNames: summarizeSampleNames(allRawFeatures),
      auditLineHtml: auditParts.join('<br/>'),
      sqlUsed: '',
    };
  }

  async function executeWfsPlan(plan, originalQuestion) {
    try {
      return await executeWfsPlanOnce(plan);
    } catch (wfsErr) {
      // Auto-corrección si GeoServer rechaza el CQL o la capa
      clearHighlights();
      const repairPrompt = `El filtro WFS anterior para "${originalQuestion}" falló con este error: "${wfsErr.message}". Corregí el nombre de capa o la sintaxis ECQL usando únicamente capas y columnas reales del esquema.`;
      const repaired = await translateQueryToSpatialPlan(repairPrompt, [
        ...chatHistory,
        {role: 'user', text: originalQuestion},
        {role: 'model', text: JSON.stringify(plan)},
      ]);
      if (repaired.mode === 'spatial_sql') {
        return executeSpatialSqlPlan(repaired, originalQuestion);
      }
      return executeWfsPlanOnce(repaired);
    }
  }

  /** Texto de la IA → HTML seguro: párrafos, listas con "- " y **negrita**. */
  function formatAnswerHtml(text) {
    const inline = (s) =>
      escapeHtml(s)
        .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
        .replace(/\*([^*\s][^*]*?)\*/g, '<em>$1</em>')
        .replace(/`([^`]+)`/g, '<code>$1</code>');
    const blocks = [];
    let listItems = [];
    const flushList = () => {
      if (listItems.length) blocks.push(`<ul>${listItems.join('')}</ul>`);
      listItems = [];
    };
    for (const rawLine of String(text).split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) {
        flushList();
        continue;
      }
      const item = line.match(/^[-*•]\s+(.*)$/);
      if (item) {
        listItems.push(`<li>${inline(item[1])}</li>`);
      } else {
        flushList();
        blocks.push(`<p>${inline(line)}</p>`);
      }
    }
    flushList();
    return blocks.join('');
  }

  async function runAISpatialQuery(questionText) {
    const question = questionText.trim();
    if (!question || isBusy) return;

    isBusy = true;
    aiSubmitBtn.disabled = true;
    aiShell.classList.add('is-loading');
    setDrawerOpen(true);

    appendMessage('user', escapeHtml(question));
    aiInput.value = '';

    const thinkingEl = document.createElement('div');
    thinkingEl.className = 'ai-msg ai-msg-model is-thinking';
    thinkingEl.innerHTML = `<div class="ai-msg-body">Ejecutando consulta espacial verificada…</div>`;
    aiMessagesEl.appendChild(thinkingEl);
    aiMessagesEl.scrollTop = aiMessagesEl.scrollHeight;

    try {
      const initialPlan = await translateQueryToSpatialPlan(question, chatHistory);

      // Pregunta conceptual (cómo funciona la app, metodología, datos): respuesta en texto,
      // sin consultar PostGIS ni tocar lo que ya está resaltado en el mapa.
      if (initialPlan.mode === 'answer') {
        thinkingEl.remove();
        chatHistory.push({role: 'user', text: question});
        chatHistory.push({role: 'model', text: JSON.stringify(initialPlan)});
        appendMessage(
          'model',
          `${initialPlan.summary ? `<strong>${escapeHtml(initialPlan.summary)}</strong>` : ''}
           <div class="ai-msg-answer">${formatAnswerHtml(initialPlan.answer)}</div>`
        );
        return;
      }

      clearHighlights();
      aiContextSource.clear();

      const outcome =
        initialPlan.mode === 'spatial_sql'
          ? await executeSpatialSqlPlan(initialPlan, question)
          : await executeWfsPlan(initialPlan, question);

      thinkingEl.remove();

      chatHistory.push({role: 'user', text: question});
      chatHistory.push({
        role: 'model',
        text: JSON.stringify(
          outcome.metricsRows
            ? {...outcome.plan, computed_result: outcome.metricsRows}
            : outcome.plan
        ),
      });

      const hasVisualOrMathResult =
        outcome.totalHighlighted > 0 ||
        outcome.activatedOnlyCount > 0 ||
        Boolean(outcome.metricsHtml);

      if (!hasVisualOrMathResult) {
        appendMessage(
          'model',
          `<strong>${escapeHtml(outcome.plan.summary)}</strong>
           <span class="ai-msg-meta">${outcome.auditLineHtml}</span>`,
          {sqlToInspect: outcome.sqlUsed}
        );
      } else {
        let zoomExtent = null;
        if (!isExtentEmpty(outcome.combinedExtent)) {
          lastMatchedExtent = [...outcome.combinedExtent];
          zoomExtent = lastMatchedExtent;
          view.fit(outcome.combinedExtent, {
            padding: [90, 90, 90, layerManager.isPanelOpen() ? 380 : 90],
            maxZoom: 13.5,
            duration: 700,
          });
        }

        const metricsBlock = outcome.metricsHtml || '';
        const namesLine = outcome.sampleNames
          ? `<span class="ai-msg-samples">${outcome.sampleNames}</span>`
          : '';

        appendMessage(
          'model',
          `<strong>${escapeHtml(outcome.plan.summary)}</strong>
           ${metricsBlock}
           ${namesLine}
           <span class="ai-msg-meta">${outcome.auditLineHtml}</span>`,
          {
            extentToZoom: zoomExtent,
            sqlToInspect: outcome.sqlUsed,
          }
        );
      }
    } catch (error) {
      console.error('AI Spatial Query Error:', error);
      thinkingEl.remove();
      appendMessage(
        'model',
        `<span class="ai-msg-error">${escapeHtml(
          error.message || 'Ocurrió un error al procesar la consulta espacial.'
        )}</span>`
      );
      navController.showToast('Error al ejecutar la consulta espacial');
    } finally {
      isBusy = false;
      aiSubmitBtn.disabled = false;
      aiShell.classList.remove('is-loading');
      updateClearVisibility();
    }
  }

  // --- Eventos de interfaz ---
  aiForm.addEventListener('submit', (event) => {
    event.preventDefault();
    runAISpatialQuery(aiInput.value);
  });

  aiInput.addEventListener('focus', () => {
    if (chatHistory.length > 0 || aiDrawer.hidden) {
      setDrawerOpen(true);
    }
  });

  aiToggleDrawerBtn.addEventListener('click', () => {
    setDrawerOpen(aiDrawer.hidden);
  });

  aiClearBtn.addEventListener('click', () => {
    clearHighlights();
    aiContextSource.clear();
    chatHistory.length = 0;
    lastMatchedExtent = null;
    aiMessagesEl.innerHTML = '';
    aiInput.value = '';
    setDrawerOpen(false);
    updateClearVisibility();
  });

  aiSuggestions.forEach((chip) => {
    chip.addEventListener('click', () => {
      const prompt = chip.dataset.aiPrompt || '';
      if (prompt) {
        runAISpatialQuery(prompt);
      }
    });
  });

  map.on('pointerdown', () => {
    if (!aiDrawer.hidden && !isBusy) {
      setDrawerOpen(false);
    }
  });

  updateClearVisibility();
}
