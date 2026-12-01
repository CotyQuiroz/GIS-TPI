import VectorLayer from 'ol/layer/Vector';
import VectorSource from 'ol/source/Vector';
import Feature from 'ol/Feature';
import Point from 'ol/geom/Point';
import GeoJSON from 'ol/format/GeoJSON';
import { fromLonLat, getPointResolution } from 'ol/proj';
import {
  Style,
  Fill,
  Stroke,
  Circle as CircleStyle,
  RegularShape,
  Text as TextStyle,
} from 'ol/style';

import { GEOSERVER_CONFIG } from './config.js';
import { LAYER_CATEGORIES } from './layerCatalog.js';
import { getMapScaleDenominator } from './legend.js';


// Capas puntuales conocidas por defecto (respaldo inmediato mientras responde /api/point-layers)
const KNOWN_POINT_LAYERS = new Set([
  'actividades_agropecuarias',
  'actividades_economicas',
  'complejo_de_energia_ene',
  'edif_construcciones_turisticas',
  'edif_depor_y_esparcimiento',
  'edif_educacion',
  'edif_religiosos',
  'edificio_de_salud_ips',
  'edificio_de_seguridad_ips',
  'edificio_publico_ips',
  'edificios_ferroviarios',
  'estructuras_portuarias',
  'infraestructura_aeroportuaria_punto',
  'infraestructura_hidro',
  'localidades',
  'marcas_y_senales',
  'obra_de_comunicacion',
  'obra_portuaria',
  'otras_edificaciones',
  'puente_red_vial_puntos',
  'puntos_de_alturas_topograficas',
  'puntos_del_terreno',
  'puntos_interes',
  'salvado_de_obstaculo',
  'senalizaciones',
]);

const PUNTOS_INTERES_COLORS = {
  Turismo: '#f59e0b',
  Salud: '#ef4444',
  Educación: '#3b82f6',
  Infraestructura: '#8b5cf6',
  Ambiente: '#10b981',
  Transporte: '#06b6d4',
  Otro: '#2c2c2e',
};

const CATEGORY_COLOR_MAP = new Map(LAYER_CATEGORIES.map((c) => [c.id, c.color]));

function parseHexRgb(hex) {
  const clean = String(hex || '').trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(clean)) {
    return [
      parseInt(clean[0] + clean[0], 16),
      parseInt(clean[1] + clean[1], 16),
      parseInt(clean[2] + clean[2], 16),
    ];
  }
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16),
    ];
  }
  return [59, 130, 246];
}

function hexToRgba(hex, alpha) {
  const [r, g, b] = parseHexRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * Calcula luminancia relativa WCAG para elegir texto oscuro o blanco con máximo contraste.
 */
function getContrastingTextColor(hex) {
  const [r, g, b] = parseHexRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luminance > 0.42 ? '#18181b' : '#ffffff';
}

  function getBadgeRadius(count) {
    if (count < 10) return 14;
    if (count < 50) return 16.5;
    if (count < 200) return 19;
    if (count < 1000) return 22;
    if (count < 10000) return 25;
    return 28;
  }

    function formatCount(count) {
      return count.toLocaleString('es-AR');
    }

      function extractIndividualViewportPoints(coords, pointColors, viewExtent, resolution) {
        const totalPairs = coords.length >>> 1;
        if (totalPairs === 0) return [];

        const pad = resolution * 64;
        const minX = viewExtent[0] - pad;
        const minY = viewExtent[1] - pad;
        const maxX = viewExtent[2] + pad;
        const maxY = viewExtent[3] + pad;

        const features = [];
        for (let i = 0; i < totalPairs; i++) {
          const x = coords[i * 2];
          const y = coords[i * 2 + 1];
          if (x < minX || x > maxX || y < minY || y > maxY) continue;
            const feat = new Feature(new Point([x, y]));
            feat.set('isProvinceBadge', false, true);
            if (pointColors && pointColors[i]) {
              feat.set('singleColor', pointColors[i], true);
            }
            features.push(feat);
          }
          return features;
        }

// --- Agrupamiento jerárquico (localidades por provincia, demás puntos por localidad) ---
// Distancia en píxeles por debajo de la cual dos puntos de la misma partición se agrupan
const LOCALITY_CLUSTER_PX = 70;
const CHILD_CLUSTER_PX = 60;
const LOCALITY_LAYER_ID = 'localidades';
// Los niveles se definen por ESCALA (el mismo denominador 1:N que muestra la barra inferior),
// así lo que se ve en pantalla coincide con estos valores.
//
// Todas las capas agrupadas:
// - escala mayor a COUNTRY_LEVEL_ABOVE_SCALE: UNA sola burbuja por capa en el centro de Argentina
//   (si hay varias capas, cada una en su lugar alrededor del centro, sin mezclarse)
//
// Localidades:
// - escala mayor a PROVINCE_LEVEL_ABOVE_SCALE: UNA burbuja por provincia
// - entre ambos valores: grupos por cercanía, cada vez más chicos al acercarse (sin mezclar provincias)
// - desde LOCALITY_SEPARATE_AT_SCALE: todas las localidades separadas
export const COUNTRY_LEVEL_ABOVE_SCALE = 15000000;
const ARGENTINA_CENTER = fromLonLat([-64.5, -37.5]);
const PROVINCE_LEVEL_ABOVE_SCALE = 8000000;
const LOCALITY_SEPARATE_AT_SCALE = 666000;

// Demás capas de puntos (edificios, escuelas, puentes...), cada capa por separado:
// - escala mayor a CHILD_SHOW_AT_SCALE: no se muestran (solo se ven las localidades)
// - hasta CHILD_LOCALITY_LEVEL_ABOVE_SCALE: UNA burbuja por localidad
// - entre ese valor y CHILD_SEPARATE_AT_SCALE: grupos por cercanía cada vez más chicos (dentro de la localidad)
// - desde CHILD_SEPARATE_AT_SCALE: todos los puntos separados
const CHILD_SHOW_AT_SCALE = LOCALITY_SEPARATE_AT_SCALE;
const CHILD_LOCALITY_LEVEL_ABOVE_SCALE = 170000;
const CHILD_SEPARATE_AT_SCALE = 2500;
// Tamaño de píxel estándar OGC (el mismo que usa getMapScaleDenominator para la escala de la barra)
const OGC_PIXEL_SIZE_METERS = 0.00028;

/**
 * Agrupa índices de puntos por cercanía en pantalla SIN mezclar particiones.
 * Recorre `order` por prioridad: cada punto libre absorbe a los vecinos libres de su misma
 * partición que estén a menos de `distancePx` píxeles. Devuelve listas de índices.
 *
 * @param {ArrayLike<number>} order índices a agrupar, en orden de prioridad
 * @param {(i: number) => number} getX
 * @param {(i: number) => number} getY
 * @param {(i: number) => number | string} getPart
 * @param {number} resolution metros por píxel
 * @param {number} distancePx
 */
export function clusterByPartition(order, getX, getY, getPart, resolution, distancePx) {
  const cell = distancePx * resolution;
  const maxDist2 = cell * cell;
  const grid = new Map();
  for (let k = 0; k < order.length; k++) {
    const i = order[k];
    const key = `${getPart(i)}|${Math.floor(getX(i) / cell)}|${Math.floor(getY(i) / cell)}`;
    const bucket = grid.get(key);
    if (bucket) bucket.push(i);
    else grid.set(key, [i]);
  }

  const used = new Set();
  const clusters = [];
  for (let k = 0; k < order.length; k++) {
    const i = order[k];
    if (used.has(i)) continue;
    used.add(i);
    const part = getPart(i);
    const sx = getX(i);
    const sy = getY(i);
    const cx = Math.floor(sx / cell);
    const cy = Math.floor(sy / cell);
    const members = [i];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const bucket = grid.get(`${part}|${cx + dx}|${cy + dy}`);
        if (!bucket) continue;
        for (const j of bucket) {
          if (used.has(j)) continue;
          const ddx = getX(j) - sx;
          const ddy = getY(j) - sy;
          if (ddx * ddx + ddy * ddy <= maxDist2) {
            used.add(j);
            members.push(j);
          }
        }
      }
    }
    clusters.push(members);
  }
  return clusters;
}

/** Índice de grilla para encontrar la localidad más cercana a una coordenada (EPSG:3857). */
export function buildNearestLocalityIndex(xs, ys, cellSize = 20000) {
  const grid = new Map();
  for (let i = 0; i < xs.length; i++) {
    const key = `${Math.floor(xs[i] / cellSize)}|${Math.floor(ys[i] / cellSize)}`;
    const bucket = grid.get(key);
    if (bucket) bucket.push(i);
    else grid.set(key, [i]);
  }
  return function nearest(x, y) {
    const cx = Math.floor(x / cellSize);
    const cy = Math.floor(y / cellSize);
    let best = -1;
    let bestD2 = Infinity;
    for (let r = 0; r <= 30; r++) {
      for (let dx = -r; dx <= r; dx++) {
        for (let dy = -r; dy <= r; dy++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          const bucket = grid.get(`${cx + dx}|${cy + dy}`);
          if (!bucket) continue;
          for (const i of bucket) {
            const d2 = (xs[i] - x) ** 2 + (ys[i] - y) ** 2;
            if (d2 < bestD2) {
              bestD2 = d2;
              best = i;
            }
          }
        }
      }
      if (best >= 0 && Math.sqrt(bestD2) <= r * cellSize) break;
    }
    return best;
  };
}

        /**
         * Gestor de agrupación jerárquica para capas puntuales:
         * - Localidades: grupos por cercanía que nunca mezclan provincias distintas.
         * - Demás capas de puntos: cada elemento se agrupa solo con los de su misma localidad (la más
         *   cercana) y recién se muestra cuando esa localidad aparece separada (no agrupada).
         * - Puntos de interés (capa editable): siempre individuales.
         * - Clic sobre un grupo: acerca hasta separar sus elementos.
         *
         * @param {import('ol/Map').default} map
         * @param {{ onLoadStart?: () => void, onLoadEnd?: () => void, onFallbackChange?: () => void, getMode?: () => string, isPanelOpen?: () => boolean }} [hooks]
         */
        export function createPointClusterManager(map, hooks = {}) {
          const view = map.getView();
          const geojsonFormat = new GeoJSON();

          const pointLayerIds = new Set(KNOWN_POINT_LAYERS);

          /**
           * @type {Map<string, {
           *   id: string,
           *   qualifiedName: string,
           *   category: string,
           *   zIndex: number,
           *   visible: boolean,
           *   opacity: number,
           *   coords: Float32Array | null,
           *   pointColors: string[] | null,
           *   provinceSummary: Array<{provId: number, provincia: string, count: number, x: number, y: number, extent: number[]}> | null,
           *   loadingPromise: Promise<void> | null,
           *   failed: boolean,
           *   styleMeta: {fill: string, stroke: string, strokeWidth: number, radius: number, mark: string},
           *   styleLoaded: boolean,
           *   source: VectorSource,
           *   layer: VectorLayer,
           *   singleStyleCache: Map<string, Style>,
           *   badgeStyleCache: Map<string, Style[]>
           * }>}
           */
          const entries = new Map();

          // --- Etiquetas con el nombre de las localidades (cuando ya están todas separadas) ---
          // Capa aparte con "declutter": si dos nombres se pisan se oculta el de la localidad menos
          // poblada (se agregan en orden de población); los puntos nunca se ocultan.
          const localityLabelSource = new VectorSource();
          const localityLabelStyleCache = new Map();
          const localityLabelLayer = new VectorLayer({
            source: localityLabelSource,
            declutter: 'localidades-nombres',
            zIndex: 60,
            updateWhileAnimating: false,
            updateWhileInteracting: false,
            properties: {id: 'cluster-localidades-labels'},
            style: (feature) => {
              const name = feature.get('name');
              let style = localityLabelStyleCache.get(name);
              if (!style) {
                style = new Style({
                  text: new TextStyle({
                    text: name,
                    font: '600 12px Inter, system-ui, sans-serif',
                    fill: new Fill({color: '#1f2937'}),
                    stroke: new Stroke({color: 'rgba(255,255,255,0.95)', width: 3.5}),
                    offsetY: -13,
                    padding: [2, 4, 2, 4],
                  }),
                });
                localityLabelStyleCache.set(name, style);
              }
              return style;
            },
          });
          map.addLayer(localityLabelLayer);

          let rafPending = false;

          async function discoverPointLayers(forceRefresh = false) {
            try {
              const url = forceRefresh ? '/api/point-layers?refresh=1' : '/api/point-layers';
              const res = await fetch(url);
              if (!res.ok) return;
              const data = await res.json();
              if (Array.isArray(data?.layers)) {
                for (const id of data.layers) {
                  pointLayerIds.add(id);
                }
              }
            } catch {
              // Respaldo silencioso con KNOWN_POINT_LAYERS
            }
          }

          discoverPointLayers(false);

          async function fetchLayerPointStyle(entry) {
            if (entry.styleLoaded) return;
            entry.styleLoaded = true;

            if (entry.id === GEOSERVER_CONFIG.editableLayer) {
              entry.styleMeta = {
                fill: CATEGORY_COLOR_MAP.get('usuario') || '#ef4444',
                stroke: '#ffffff',
                strokeWidth: 2,
                radius: 6,
                mark: 'circle',
              };
              return;
            }

            try {
              const params = new URLSearchParams({
                SERVICE: 'WMS',
                VERSION: '1.1.1',
                REQUEST: 'GetLegendGraphic',
                FORMAT: 'application/json',
                LAYER: entry.qualifiedName,
              });
              const res = await fetch(`${GEOSERVER_CONFIG.wmsUrl}?${params.toString()}`);
              if (!res.ok) return;
              const data = await res.json();
              const rule = data?.Legend?.[0]?.rules?.[0];
              const pt = rule?.symbolizers?.[0]?.Point;
              const g = Array.isArray(pt?.graphics) ? pt.graphics[0] : null;
              if (g) {
                const rawSize = Number(pt?.size);
                entry.styleMeta = {
                  fill: g.fill || entry.styleMeta.fill,
                  stroke: g.stroke || '#232323',
                  strokeWidth: Math.min(2.2, Math.max(1, Number(g['stroke-width']) || 1.1)),
                  radius: Number.isFinite(rawSize) && rawSize > 0 ? Math.max(4, rawSize * 0.6) : 4.4,
                  mark: String(g.mark || 'circle').toLowerCase(),
                };
                entry.singleStyleCache.clear();
                entry.badgeStyleCache.clear();
                entry.layer.changed();
              }
            } catch {
              // Mantiene color de categoría de respaldo
            }
          }

          async function loadFallbackFromWfs(qualifiedName) {
            const params = new URLSearchParams({
              service: 'WFS',
              version: '1.0.0',
              request: 'GetFeature',
              typeName: qualifiedName,
              propertyName: 'geom',
              outputFormat: 'application/json',
              srsName: 'EPSG:4326',
            });
            const res = await fetch(`${GEOSERVER_CONFIG.wfsUrl}?${params.toString()}`);
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const geojson = await res.json();
            const feats = geojsonFormat.readFeatures(geojson, {
              dataProjection: 'EPSG:4326',
              featureProjection: 'EPSG:3857',
            });
            const list = [];
            for (const f of feats) {
              const geom = f.getGeometry();
              if (!geom) continue;
              const type = geom.getType();
              if (type === 'Point') {
                const [x, y] = geom.getCoordinates();
                list.push(x, y);
              } else if (type === 'MultiPoint') {
                for (const [x, y] of geom.getCoordinates()) {
                  list.push(x, y);
                }
              }
            }
            return new Float32Array(list);
          }

          async function loadEditablePointsWithColors() {
            const res = await fetch('/api/puntos-interes');
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const geojson = await res.json();
            const rawFeatures = Array.isArray(geojson?.features) ? geojson.features : [];
            const coords = new Float32Array(rawFeatures.length * 2);
            const colors = [];
            let outIdx = 0;
            for (const f of rawFeatures) {
              const c = f?.geometry?.coordinates;
              if (!Array.isArray(c) || c.length < 2) continue;
              const [mx, my] = fromLonLat([Number(c[0]), Number(c[1])]);
              if (!Number.isFinite(mx) || !Number.isFinite(my)) continue;
              coords[outIdx * 2] = mx;
              coords[outIdx * 2 + 1] = my;
              const cat = f?.properties?.categoria || 'Otro';
              colors.push(PUNTOS_INTERES_COLORS[cat] || '#2c2c2e');
              outIdx += 1;
            }
            return {
              coords: outIdx === rawFeatures.length ? coords : coords.subarray(0, outIdx * 2),
              colors,
            };
          }

          async function ensureLayerLoaded(entry, forceBust = false) {
            if (entry.coords && !forceBust) return;
            if (entry.loadingPromise) return entry.loadingPromise;

            if (hooks.onLoadStart) hooks.onLoadStart();

            entry.loadingPromise = (async () => {
              try {
                fetchLayerPointStyle(entry);

                const qs = new URLSearchParams({ layer: entry.id });
                if (forceBust) qs.set('bust', String(Date.now()));

                  // Cargar en paralelo el conteo exacto por provincia y las coordenadas individuales
                  const provPromise = fetch(`/api/layer-province-counts?${qs.toString()}`)
                    .then((r) => (r.ok ? r.json() : null))
                    .then((d) => (Array.isArray(d?.provinces) ? d.provinces : null))
                    .catch(() => null);

                  const ptsPromise =
                    entry.id === GEOSERVER_CONFIG.editableLayer
                      ? loadEditablePointsWithColors()
                      : fetch(`/api/layer-points?${qs.toString()}`).then(async (res) => {
                        if (res.ok) {
                          const buf = await res.arrayBuffer();
                          return { coords: new Float32Array(buf), colors: null };
                        }
                        return {
                          coords: await loadFallbackFromWfs(entry.qualifiedName),
                          colors: null,
                        };
                      });

                  const [provSummary, ptsData] = await Promise.all([provPromise, ptsPromise]);
                  // El resumen provincial es opcional: el agrupamiento se calcula en el navegador

                  entry.provinceSummary = provSummary;
                  entry.coords = ptsData.coords;
                  entry.pointColors = ptsData.colors;
                  entry.failed = false;
                } catch (err) {
                  console.warn(`Respaldo WMS para capa puntual ${entry.id}:`, err);
                  entry.failed = true;
                  if (hooks.onFallbackChange) hooks.onFallbackChange();
                } finally {
                  entry.loadingPromise = null;
                  if (hooks.onLoadEnd) hooks.onLoadEnd();
                  scheduleRefresh();
                }
              }) ();

              return entry.loadingPromise;
            }

  function buildSinglePointStyle(entry, customColor = null) {
              const fill = customColor || entry.styleMeta.fill;
              const cacheKey = `${fill}|${entry.styleMeta.stroke}|${entry.styleMeta.mark}|${entry.styleMeta.radius}`;
              let cached = entry.singleStyleCache.get(cacheKey);
              if (cached) return cached;

              const fillObj = new Fill({ color: fill });
              const strokeObj = new Stroke({
                color: customColor ? '#ffffff' : entry.styleMeta.stroke,
                width: customColor ? 2 : entry.styleMeta.strokeWidth,
              });
              const r = customColor ? 6.2 : entry.styleMeta.radius;
              const mark = entry.styleMeta.mark;

              let image;
              if (mark === 'square') {
                image = new RegularShape({
                  points: 4,
                  radius: r * 1.25,
                  angle: Math.PI / 4,
                  fill: fillObj,
                  stroke: strokeObj,
                });
              } else if (mark === 'triangle') {
                image = new RegularShape({
                  points: 3,
                  radius: r * 1.35,
                  fill: fillObj,
                  stroke: strokeObj,
                });
              } else if (mark === 'star') {
                image = new RegularShape({
                  points: 5,
                  radius: r * 1.45,
                  radius2: r * 0.65,
                  fill: fillObj,
                  stroke: strokeObj,
                });
              } else {
                image = new CircleStyle({
                  radius: r,
                  fill: fillObj,
                  stroke: strokeObj,
                });
              }

              cached = new Style({ image });
              entry.singleStyleCache.set(cacheKey, cached);
              return cached;
            }

              function buildProvinceBadgeStyle(entry, count) {
                const label = formatCount(count);
                const cacheKey = `${entry.styleMeta.fill}|${label}`;
                let cached = entry.badgeStyleCache.get(cacheKey);
                if (cached) return cached;

                const fillHex = entry.styleMeta.fill;
                const textColor = getContrastingTextColor(fillHex);
                const radius = getBadgeRadius(count);
                const fontSize = label.length >= 6 ? 10.5 : label.length >= 4 ? 11.5 : 12.5;

                cached = [
                  new Style({
                    image: new CircleStyle({
                      radius: radius + 5,
                      fill: new Fill({ color: hexToRgba(fillHex, 0.28) }),
                      stroke: new Stroke({ color: hexToRgba(fillHex, 0.48), width: 1 }),
                    }),
                  }),
                  new Style({
                    image: new CircleStyle({
                      radius,
                      fill: new Fill({ color: fillHex }),
                      stroke: new Stroke({ color: '#ffffff', width: 2.2 }),
                    }),
                    text: new TextStyle({
                      text: label,
                      font: `700 ${fontSize}px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`,
                      fill: new Fill({ color: textColor }),
                      offsetY: 0.5,
                    }),
                  }),
                ];

                entry.badgeStyleCache.set(cacheKey, cached);
                return cached;
              }

              function getOrCreateEntry(item) {
                let entry = entries.get(item.id);
                if (entry) {
                  entry.qualifiedName = item.qualifiedName;
                  entry.category = item.category;
                  entry.zIndex = item.zIndex;
                  entry.layer.setZIndex(item.zIndex);
                  return entry;
                }

                const fallbackColor = CATEGORY_COLOR_MAP.get(item.category) || '#3b82f6';
                const source = new VectorSource();
                const newEntry = {
                  id: item.id,
                  qualifiedName: item.qualifiedName,
                  category: item.category,
                  zIndex: item.zIndex,
                  visible: false,
                  opacity: item.opacity ?? 1,
                  coords: null,
                  pointColors: null,
                  provinceSummary: null,
                  loadingPromise: null,
                  failed: false,
                  styleMeta: {
                    fill: fallbackColor,
                    stroke: '#232323',
                    strokeWidth: 1.1,
                    radius: 4.4,
                    mark: 'circle',
                  },
                  styleLoaded: false,
                  source,
                  layer: null,
                  singleStyleCache: new Map(),
                  badgeStyleCache: new Map(),
                };

                const vectorLayer = new VectorLayer({
                  source,
                  visible: false,
                  opacity: newEntry.opacity,
                  zIndex: item.zIndex,
                  updateWhileAnimating: false,
                  updateWhileInteracting: false,
                  properties: {
                    id: `cluster-${item.id}`,
                    isPointClusterLayer: true,
                    layerId: item.id,
                  },
                  style: (feature) => {
                      if (feature.get('isProvinceBadge')) {
                        return buildProvinceBadgeStyle(newEntry, feature.get('clusterCount') || 0);
                      }
                      return buildSinglePointStyle(newEntry, feature.get('singleColor') || null);
                    },
                  });

                newEntry.layer = vectorLayer;
                map.addLayer(vectorLayer);
                entries.set(item.id, newEntry);
                return newEntry;
              }

  // --- Localidades con su provincia (base de la jerarquía de agrupamiento) ---
  /** @type {{xs: Float64Array, ys: Float64Array, prov: Int32Array, nearest: (x: number, y: number) => number} | null} */
  let localities = null;
  let localitiesPromise = null;

  /** Localidades en formato compacto desde PostGIS (/api/localities-compact, ya ordenadas por población). */
  async function fetchLocalitiesCompact() {
    const res = await fetch('/api/localities-compact');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    return {
      xs: Float64Array.from(data.x),
      ys: Float64Array.from(data.y),
      prov: Int32Array.from(data.p),
      names: Array.isArray(data.n) ? data.n : [],
    };
  }

  /** Respaldo: las mismas localidades por WFS de GeoServer (GeoJSON, más pesado). */
  async function fetchLocalitiesFromWfs() {
    const params = new URLSearchParams({
      service: 'WFS',
      version: '1.1.0',
      request: 'GetFeature',
      typeName: `${GEOSERVER_CONFIG.workspace}:${LOCALITY_LAYER_ID}`,
      propertyName: 'nombre,provincia,canthab,geom',
      outputFormat: 'application/json',
      srsName: 'EPSG:3857',
    });
    const res = await fetch(`${GEOSERVER_CONFIG.wfsUrl}?${params.toString()}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const geojson = await res.json();
    const rows = (geojson.features || [])
      .filter((f) => f?.geometry?.type === 'Point')
      .map((f) => ({
        x: f.geometry.coordinates[0],
        y: f.geometry.coordinates[1],
        provincia: f.properties?.provincia || 'Sin provincia',
        nombre: f.properties?.nombre || '',
        canthab: Number(f.properties?.canthab) || 0,
      }))
      // Las localidades más pobladas actúan como centro de cada grupo
      .sort((a, b) => b.canthab - a.canthab);
    const provIds = new Map();
    const xs = new Float64Array(rows.length);
    const ys = new Float64Array(rows.length);
    const prov = new Int32Array(rows.length);
    const names = new Array(rows.length);
    rows.forEach((r, i) => {
      names[i] = r.nombre;
      xs[i] = r.x;
      ys[i] = r.y;
      if (!provIds.has(r.provincia)) provIds.set(r.provincia, provIds.size);
      prov[i] = provIds.get(r.provincia);
    });
    return {xs, ys, prov, names};
  }

  function ensureLocalities() {
    if (localities) return Promise.resolve(localities);
    if (!localitiesPromise) {
      localitiesPromise = fetchLocalitiesCompact()
        .catch((err) => {
          console.warn('Localidades compactas no disponibles, se usa WFS:', err);
          return fetchLocalitiesFromWfs();
        })
        .then(({xs, ys, prov, names}) => {
          localities = {xs, ys, prov, names: names || [], nearest: buildNearestLocalityIndex(xs, ys)};
          scheduleRefresh();
          return localities;
        })
        .catch((err) => {
          console.warn('No se pudieron cargar las localidades para el agrupamiento:', err);
          localitiesPromise = null;
          throw err;
        });
    }
    return localitiesPromise;
  }

  /** Localidad más cercana de cada punto de la capa (se calcula una vez por carga de datos). */
  function getLocalityIndexForEntry(entry) {
    if (entry.localityIdx && entry.localityIdxFor === entry.coords) return entry.localityIdx;
    const total = entry.coords.length >>> 1;
    const idx = new Int32Array(total);
    for (let i = 0; i < total; i++) {
      idx[i] = localities.nearest(entry.coords[i * 2], entry.coords[i * 2 + 1]);
    }
    entry.localityIdx = idx;
    entry.localityIdxFor = entry.coords;
    return idx;
  }

  function buildClusterFeatures(entry, clusters, getX, getY) {
    const features = [];
    for (const members of clusters) {
      if (members.length === 1) {
        const i = members[0];
        const feat = new Feature(new Point([getX(i), getY(i)]));
        feat.set('isProvinceBadge', false, true);
        features.push(feat);
        continue;
      }
      let sx = 0;
      let sy = 0;
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const i of members) {
        const x = getX(i);
        const y = getY(i);
        sx += x;
        sy += y;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
      const feat = new Feature(new Point([sx / members.length, sy / members.length]));
      // Se reutiliza el estilo de "badge" existente para dibujar los grupos
      feat.set('isProvinceBadge', true, true);
      feat.set('clusterCount', members.length, true);
      feat.set('provinceExtent', [minX, minY, maxX, maxY], true);
      feat.set('layerId', entry.id, true);
      features.push(feat);
    }
    return features;
  }

  /**
   * Una burbuja por provincia con el total de localidades, ubicada en el centro visual de la provincia
   * (resumen calculado en PostGIS por /api/layer-province-counts; si no está, el centroide de sus
   * localidades). Las burbujas que se superponen (ej. CABA y Buenos Aires) se separan levemente.
   */
  function buildProvinceBadges(entry, resolution) {
    let badges;
    if (Array.isArray(entry.provinceSummary) && entry.provinceSummary.length) {
      badges = entry.provinceSummary.map((p) => ({
        x: p.x,
        y: p.y,
        count: p.count,
        extent: p.extent,
      }));
    } else {
      // Sin resumen de PostGIS: se agrupa por la provincia de cada punto (para las demás capas,
      // la provincia de su localidad más cercana)
      const isLocalityLayer = entry.id === LOCALITY_LAYER_ID;
      const localityIdx = isLocalityLayer ? null : getLocalityIndexForEntry(entry);
      const total = isLocalityLayer ? localities.xs.length : entry.coords.length >>> 1;
      const byProv = new Map();
      for (let i = 0; i < total; i++) {
        const x = isLocalityLayer ? localities.xs[i] : entry.coords[i * 2];
        const y = isLocalityLayer ? localities.ys[i] : entry.coords[i * 2 + 1];
        const provId = isLocalityLayer ? localities.prov[i] : localities.prov[localityIdx[i]];
        if (provId === undefined) continue;
        let acc = byProv.get(provId);
        if (!acc) {
          acc = {sx: 0, sy: 0, count: 0, extent: [Infinity, Infinity, -Infinity, -Infinity]};
          byProv.set(provId, acc);
        }
        acc.sx += x;
        acc.sy += y;
        acc.count += 1;
        acc.extent = [
          Math.min(acc.extent[0], x),
          Math.min(acc.extent[1], y),
          Math.max(acc.extent[2], x),
          Math.max(acc.extent[3], y),
        ];
      }
      badges = [...byProv.values()].map((a) => ({
        x: a.sx / a.count,
        y: a.sy / a.count,
        count: a.count,
        extent: a.extent,
      }));
    }

    // Separar suavemente las burbujas que se pisan
    for (let pass = 0; pass < 3; pass++) {
      for (let i = 0; i < badges.length; i++) {
        for (let j = i + 1; j < badges.length; j++) {
          const a = badges[i];
          const b = badges[j];
          const minSep = (getBadgeRadius(a.count) + getBadgeRadius(b.count) + 8) * 0.92 * resolution;
          let dx = b.x - a.x;
          let dy = b.y - a.y;
          let dist = Math.hypot(dx, dy);
          if (dist >= minSep) continue;
          if (dist < 1e-3) {
            dx = 1;
            dy = 0;
            dist = 1;
          }
          const push = ((minSep - dist) * 0.5) / dist;
          a.x -= dx * push;
          a.y -= dy * push;
          b.x += dx * push;
          b.y += dy * push;
        }
      }
    }

    return badges.map((b) => {
      const feat = new Feature(new Point([b.x, b.y]));
      feat.set('isProvinceBadge', true, true);
      feat.set('clusterCount', b.count, true);
      feat.set('provinceExtent', b.extent, true);
      feat.set('layerId', entry.id, true);
      return feat;
    });
  }

  /**
   * Nivel país: una sola burbuja con el total de elementos de la capa, en el centro de Argentina.
   * Al hacer clic acerca a la extensión de todos sus puntos (y pasa al nivel por provincia).
   */
  function buildCountryBadge(entry) {
    const isLocalityLayer = entry.id === LOCALITY_LAYER_ID;
    const total = isLocalityLayer ? localities.xs.length : entry.coords.length >>> 1;
    if (total === 0) return [];
    if (!entry.countryExtent || entry.countryExtentFor !== entry.coords) {
      const ext = [Infinity, Infinity, -Infinity, -Infinity];
      for (let i = 0; i < total; i++) {
        const x = isLocalityLayer ? localities.xs[i] : entry.coords[i * 2];
        const y = isLocalityLayer ? localities.ys[i] : entry.coords[i * 2 + 1];
        if (x < ext[0]) ext[0] = x;
        if (y < ext[1]) ext[1] = y;
        if (x > ext[2]) ext[2] = x;
        if (y > ext[3]) ext[3] = y;
      }
      entry.countryExtent = ext;
      entry.countryExtentFor = entry.coords;
    }
    const feat = new Feature(new Point([...ARGENTINA_CENTER]));
    feat.set('isProvinceBadge', true, true);
    feat.set('clusterCount', total, true);
    feat.set('provinceExtent', entry.countryExtent, true);
    feat.set('layerId', entry.id, true);
    return [feat];
  }

  /**
   * Recalcula los grupos de todas las capas puntuales visibles:
   * 1) Localidades agrupadas por cercanía sin mezclar provincias.
   * 2) Demás capas: cada punto pertenece a su localidad más cercana; solo se muestran los puntos cuya
   *    localidad está separada (no agrupada) y se agrupan únicamente con puntos de la misma localidad.
   * 3) Puntos de interés (capa editable): siempre individuales, con su color por categoría.
   */
  function refreshAllVisibleLayers() {
    rafPending = false;
    // Las etiquetas se vuelven a armar en cada refresco (solo las de la vista actual)
    localityLabelSource.clear(true);
    localityLabelSource.changed();
    const size = map.getSize();
    const resolution = view.getResolution();
    if (!size || !resolution) return;

    const activeEntries = [];
    for (const entry of entries.values()) {
      if (entry.visible && !entry.failed && entry.coords) {
        activeEntries.push(entry);
      }
    }
    if (activeEntries.length === 0) return;

    if (!localities) {
      ensureLocalities().catch(() => {});
      return;
    }

    const rawExtent = view.calculateExtent(size);
    const pad = resolution * 64;
    const minX = rawExtent[0] - pad;
    const minY = rawExtent[1] - pad;
    const maxX = rawExtent[2] + pad;
    const maxY = rawExtent[3] + pad;
    const inView = (x, y) => x >= minX && x <= maxX && y >= minY && y <= maxY;

    // 1) Localidades: se calcula siempre, porque define qué elementos de las demás capas se muestran.
    //    Con el zoom alejado se resumen en una burbuja por provincia (y ningún edificio se muestra);
    //    al acercarse se dividen por cercanía, siempre dentro de su provincia.
    const scale = getMapScaleDenominator(map) ?? Infinity;
    const countryLevel = scale > COUNTRY_LEVEL_ABOVE_SCALE;
    const provinceLevel = scale > PROVINCE_LEVEL_ABOVE_SCALE;
    const locX = (i) => localities.xs[i];
    const locY = (i) => localities.ys[i];
    const standaloneLocality = new Uint8Array(localities.xs.length);
    let locClusters = [];
    if (!provinceLevel && scale > LOCALITY_SEPARATE_AT_SCALE) {
      const locOrder = new Int32Array(localities.xs.length).map((_, i) => i);
      locClusters = clusterByPartition(
        locOrder,
        locX,
        locY,
        (i) => localities.prov[i],
        resolution,
        LOCALITY_CLUSTER_PX
      );
      for (const members of locClusters) {
        if (members.length === 1) standaloneLocality[members[0]] = 1;
      }
    } else if (!provinceLevel) {
      // Detalle: todas las localidades separadas
      for (let i = 0; i < localities.xs.length; i++) {
        locClusters.push([i]);
        standaloneLocality[i] = 1;
      }
    }

    const childEntries = [];
    for (const entry of activeEntries) {
      let features;

      if (entry.id === GEOSERVER_CONFIG.editableLayer) {
        features = extractIndividualViewportPoints(entry.coords, entry.pointColors, rawExtent, resolution);
      } else if (entry.id === LOCALITY_LAYER_ID) {
        if (countryLevel) {
          features = buildCountryBadge(entry);
        } else if (provinceLevel) {
          features = buildProvinceBadges(entry, resolution);
        } else {
          const visibleClusters = locClusters.filter((members) => {
            const i = members[0];
            return inView(localities.xs[i], localities.ys[i]);
          });
          features = buildClusterFeatures(entry, visibleClusters, locX, locY);

          // Todas las localidades separadas: nombre de cada una (en orden de población)
          if (scale <= LOCALITY_SEPARATE_AT_SCALE && localities.names.length) {
            const labels = [];
            for (const members of visibleClusters) {
              const i = members[0];
              const name = localities.names[i];
              if (!name) continue;
              const label = new Feature(new Point([localities.xs[i], localities.ys[i]]));
              label.set('name', name, true);
              labels.push(label);
            }
            localityLabelLayer.setOpacity(entry.opacity ?? 1);
            localityLabelSource.addFeatures(labels);
          }
        }
      } else {
        // Las demás capas de puntos se agrupan todas juntas más abajo
        childEntries.push(entry);
        continue;
      }

      entry.source.clear(true);
      entry.source.addFeatures(features);
      entry.source.changed();
    }

    // 2) Demás capas de puntos (edificios, escuelas, puentes...): cada capa se agrupa POR SEPARADO
    //    (nunca se mezclan tipos). Para que las burbujas de distintas capas en un mismo lugar no se
    //    encimen, cada capa ocupa una posición fija en un círculo alrededor del centro del grupo.
    //    - Con Localidades encendida: aparecen cuando las localidades se separan, agrupadas por localidad.
    //    - Sin Localidades: se comportan como ellas (burbuja por provincia → grupos cada vez más chicos
    //      sin mezclar provincias → puntos sueltos).
    const localitiesActive = activeEntries.some((entry) => entry.id === LOCALITY_LAYER_ID);
    const sortedChildren = [...childEntries].sort((a, b) => a.zIndex - b.zIndex || a.id.localeCompare(b.id));
    const applySlotOffset = (features, slot) => {
      if (sortedChildren.length < 2) return;
      const [ox, oy] = layerSlotOffset(slot, sortedChildren.length, resolution, countryLevel);
      for (const feat of features) {
        if (feat.get('isProvinceBadge')) feat.getGeometry().translate(ox, oy);
      }
    };

    sortedChildren.forEach((entry, slot) => {
      let features = [];
      if (!localitiesActive) {
        if (countryLevel) {
          // Una sola burbuja (de esta capa) en el centro del país
          features = buildCountryBadge(entry);
        } else if (provinceLevel) {
          // Una burbuja por provincia (de esta capa)
          features = buildProvinceBadges(entry, resolution);
        } else {
          const localityIdx = getLocalityIndexForEntry(entry);
          const getX = (i) => entry.coords[i * 2];
          const getY = (i) => entry.coords[i * 2 + 1];
          const provOf = (i) => (localityIdx[i] >= 0 ? localities.prov[localityIdx[i]] : -1);
          const candidates = [];
          const total = entry.coords.length >>> 1;
          for (let i = 0; i < total; i++) {
            if (inView(getX(i), getY(i))) candidates.push(i);
          }
          const clusters =
            scale <= CHILD_SEPARATE_AT_SCALE
              ? candidates.map((i) => [i])
              : clusterByPartition(candidates, getX, getY, provOf, resolution, CHILD_CLUSTER_PX);
          features = buildClusterFeatures(entry, clusters, getX, getY);
        }
        applySlotOffset(features, slot);
      } else if (scale <= CHILD_SHOW_AT_SCALE) {
        const localityIdx = getLocalityIndexForEntry(entry);
        const getX = (i) => entry.coords[i * 2];
        const getY = (i) => entry.coords[i * 2 + 1];
        const candidates = [];
        const total = entry.coords.length >>> 1;
        for (let i = 0; i < total; i++) {
          const loc = localityIdx[i];
          if (loc >= 0 && standaloneLocality[loc] && inView(getX(i), getY(i))) {
            candidates.push(i);
          }
        }

        let clusters;
        if (scale <= CHILD_SEPARATE_AT_SCALE) {
          // Detalle: todos los puntos separados
          clusters = candidates.map((i) => [i]);
        } else if (scale > CHILD_LOCALITY_LEVEL_ABOVE_SCALE) {
          // Agrupación más grande: una burbuja por localidad (de esta capa)
          const byLocality = new Map();
          for (const i of candidates) {
            const group = byLocality.get(localityIdx[i]);
            if (group) group.push(i);
            else byLocality.set(localityIdx[i], [i]);
          }
          clusters = [...byLocality.values()];
        } else {
          // Grupos por cercanía cada vez más chicos, sin mezclar localidades
          clusters = clusterByPartition(candidates, getX, getY, (i) => localityIdx[i], resolution, CHILD_CLUSTER_PX);
        }
        features = buildClusterFeatures(entry, clusters, getX, getY);
        applySlotOffset(features, slot);
      }
      entry.source.clear(true);
      entry.source.addFeatures(features);
      entry.source.changed();
    });
  }

  /**
   * Desplazamiento (en metros del mapa) de las burbujas de una capa según su posición entre las capas
   * activas: hasta 8 capas en un primer anillo y las siguientes en anillos más grandes.
   */
  function layerSlotOffset(slot, totalSlots, resolution, largeBadges = false) {
    const perRing = 8;
    const ring = Math.floor(slot / perRing);
    const inRing = Math.min(perRing, totalSlots - ring * perRing);
    const angle = ((slot % perRing) / inRing) * 2 * Math.PI - Math.PI / 2;
    // A nivel país las burbujas son grandes (radio ~28 px): el anillo se agranda para que no se pisen
    const radiusPx = largeBadges
      ? Math.max(40, 31 / Math.sin(Math.PI / Math.max(2, inRing))) + ring * 64
      : 26 + ring * 24;
    return [Math.cos(angle) * radiusPx * resolution, Math.sin(angle) * radiusPx * resolution];
  }

                function scheduleRefresh() {
                  if (rafPending) return;
                  rafPending = true;
                  requestAnimationFrame(refreshAllVisibleLayers);
                }

                view.on('change:resolution', scheduleRefresh);
                map.on('moveend', scheduleRefresh);

                // --- Interacción en modo Paneo: cursor pointer + clic sobre el resumen provincial para acercarse a esa provincia y ver sus elementos en detalle ---
                map.on('pointermove', (event) => {
                  const targetEl = map.getTargetElement();
                  if (!targetEl) return;

                  if (event.dragging || (hooks.getMode && hooks.getMode() !== 'pan')) {
                    if (targetEl.style.cursor === 'pointer') {
                      targetEl.style.cursor = '';
                    }
                    return;
                  }

                  let overBadge = false;
                  map.forEachFeatureAtPixel(
                    event.pixel,
                    (feature) => {
                        if (feature.get('isProvinceBadge')) {
                          overBadge = true;
                          return true;
                        }
                        return false;
                      },
                      {
                        layerFilter: (l) => Boolean(l.get('isPointClusterLayer')),
                          hitTolerance: 3,
      }
    );

                  targetEl.style.cursor = overBadge ? 'pointer' : '';
                });

  // Clic sobre un grupo (en modo Paneo): acercar hasta que sus elementos se separen
  map.on('singleclick', (event) => {
    if (hooks.getMode && hooks.getMode() !== 'pan') return;

    let clickedBadge = null;
    map.forEachFeatureAtPixel(
      event.pixel,
      (feature) => {
        if (feature.get('isProvinceBadge')) {
          clickedBadge = feature;
          return true;
        }
        return false;
      },
      {
        layerFilter: (l) => Boolean(l.get('isPointClusterLayer')),
        hitTolerance: 4,
      }
    );
    if (!clickedBadge) return;

    const extent = clickedBadge.get('provinceExtent');
    const center = clickedBadge.getGeometry().getCoordinates();
    const currentZoom = view.getZoom() || 0;
    const sizeMap = Array.isArray(extent) ? Math.max(extent[2] - extent[0], extent[3] - extent[1]) : 0;

    if (!sizeMap || sizeMap < view.getResolution() * 4) {
      view.animate({center, zoom: currentZoom + 2, duration: 450});
      return;
    }
    const leftPad = hooks.isPanelOpen && hooks.isPanelOpen() ? 370 : 80;
    const mapSize = map.getSize() || [1280, 720];
    const fitRes = view.getResolutionForExtent(
      [extent[0] - sizeMap * 0.1, extent[1] - sizeMap * 0.1, extent[2] + sizeMap * 0.1, extent[3] + sizeMap * 0.1],
      [Math.max(200, mapSize[0] - leftPad - 80), Math.max(200, mapSize[1] - 160)]
    );
    // Siempre al menos un paso más de zoom; desde el resumen provincial, directo al nivel de división
    // Desde el resumen provincial, saltar al menos 1,5 niveles para que la burbuja se divida
    const atProvinceLevel = (getMapScaleDenominator(map) ?? 0) > PROVINCE_LEVEL_ABOVE_SCALE;
    const minZoom = currentZoom + (atProvinceLevel ? 1.5 : 1);
    const targetZoom = Math.min(16, Math.max(view.getZoomForResolution(fitRes) || 0, minZoom));
    view.animate({
      center: [(extent[0] + extent[2]) / 2, (extent[1] + extent[3]) / 2],
      zoom: targetZoom,
      duration: 450,
    });
  });

                return {
                  /**
                   * Lleva el mapa a la escala donde los puntos de la capa se ven todos separados,
                   * centrado en el punto de esa capa más cercano a lo que se está mirando.
                   * @returns {Promise<boolean>} false si la capa no es de puntos agrupados
                   */
                  async zoomToSeparation(layerId) {
                    if (!pointLayerIds.has(layerId) || layerId === GEOSERVER_CONFIG.editableLayer) {
                      return false;
                    }
                    const entry = entries.get(layerId);
                    if (entry && entry.loadingPromise) {
                      await entry.loadingPromise;
                    }

                    const isLocalityLayer = layerId === LOCALITY_LAYER_ID;
                    const targetScale = isLocalityLayer ? LOCALITY_SEPARATE_AT_SCALE : CHILD_SEPARATE_AT_SCALE;

                    // Centro: el punto de la capa más cercano al centro actual (para no caer en una zona vacía)
                    let center = view.getCenter();
                    let coords = entry && entry.coords;
                    if (isLocalityLayer && localities) {
                      coords = null;
                      let best = Infinity;
                      for (let i = 0; i < localities.xs.length; i++) {
                        const d2 = (localities.xs[i] - center[0]) ** 2 + (localities.ys[i] - center[1]) ** 2;
                        if (d2 < best) {
                          best = d2;
                          center = [localities.xs[i], localities.ys[i]];
                        }
                      }
                    }
                    if (coords && coords.length >= 2) {
                      const [cx, cy] = center;
                      let best = Infinity;
                      let target = center;
                      for (let i = 0; i < coords.length; i += 2) {
                        const d2 = (coords[i] - cx) ** 2 + (coords[i + 1] - cy) ** 2;
                        if (d2 < best) {
                          best = d2;
                          target = [coords[i], coords[i + 1]];
                        }
                      }
                      center = target;
                    }

                    // Resolución que corresponde a esa escala en esta latitud (algo más cerca para pasar el umbral)
                    const metersPerUnit = getPointResolution(view.getProjection(), 1, center, 'm');
                    const resolution = ((targetScale * OGC_PIXEL_SIZE_METERS) / metersPerUnit) * 0.95;
                    view.animate({center, resolution, duration: 700});
                    return true;
                  },

                  shouldClusterLayer(layerId) {
                    if (!pointLayerIds.has(layerId)) return false;
                    const entry = entries.get(layerId);
                    if (entry && entry.failed) return false;
                    return true;
                  },

                  syncLayers(managedLayers, forceBust = false) {
                    const seenIds = new Set();

                    for (const item of managedLayers) {
                      if (!pointLayerIds.has(item.id)) continue;
                      seenIds.add(item.id);

                      if (!item.visible) {
                        const existing = entries.get(item.id);
                        if (existing) {
                          existing.visible = false;
                          existing.layer.setVisible(false);
                          existing.source.clear(true);
                        }
                        continue;
                      }

                      const entry = getOrCreateEntry(item);
                      entry.visible = true;
                      entry.opacity = item.opacity;
                      entry.layer.setOpacity(item.opacity);
                      entry.layer.setZIndex(item.zIndex);
                      entry.layer.setVisible(!entry.failed);

                      if (forceBust) {
                        entry.coords = null;
                        entry.provinceSummary = null;
                        entry.failed = false;
                      }

                      ensureLayerLoaded(entry, forceBust);
                    }

                    for (const [id, entry] of entries.entries()) {
                      if (!seenIds.has(id)) {
                        entry.visible = false;
                        entry.layer.setVisible(false);
                        entry.source.clear(true);
                      }
                    }

                    scheduleRefresh();
                  },

                  invalidateLayer(layerId) {
                    const entry = entries.get(layerId);
                    if (!entry) return;
                    entry.coords = null;
                    entry.pointColors = null;
                    entry.provinceSummary = null;
                    entry.failed = false;
                    if (entry.visible) {
                      ensureLayerLoaded(entry, true);
                    }
                  },

                  async reloadCatalog() {
                    await discoverPointLayers(true);
                    for (const entry of entries.values()) {
                      entry.coords = null;
                      entry.pointColors = null;
                      entry.provinceSummary = null;
                      entry.failed = false;
                      entry.styleLoaded = false;
                    }
                  },

                  destroy() {
                    for (const entry of entries.values()) {
                      map.removeLayer(entry.layer);
                    }
                    entries.clear();
                  },
                };
              }
