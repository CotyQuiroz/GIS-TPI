import VectorLayer from 'ol/layer/Vector';
import VectorSource from 'ol/source/Vector';
import Feature from 'ol/Feature';
import Point from 'ol/geom/Point';
import GeoJSON from 'ol/format/GeoJSON';
import { fromLonLat } from 'ol/proj';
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

// Nivel de zoom a partir del cual se pasa del resumen por provincia a todos los elementos individuales
const DETAIL_UNCLUSTER_ZOOM = 6.4;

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

        /**
         * Gestor de agrupación provincial + detalle individual para capas puntuales:
         * - En vistas generales (zoom < 6.4): muestra 1 elemento agrupado por provincia en el centro visual
         *   de cada provincia con la cantidad exacta de elementos de esa capa en esa provincia.
         * - Al acercarse (zoom >= 6.4) o hacer clic sobre una provincia: muestra todos los puntos individuales en detalle.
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
            if (entry.coords && entry.provinceSummary && !forceBust) return;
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
                  if (!provSummary) {
                    throw new Error('No se pudo obtener el resumen provincial de PostGIS.');
                  }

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

                function getLayerUnclusterZoom(entry) {
                  const totalPts = entry.coords ? entry.coords.length >>> 1 : 0;
                  return totalPts > 30000 ? DETAIL_UNCLUSTER_ZOOM + 0.8 : DETAIL_UNCLUSTER_ZOOM;
                }

                function refreshAllVisibleLayers() {
                  rafPending = false;
                  const size = map.getSize();
                  const resolution = view.getResolution();
                  const zoom = view.getZoom();
                  if (!size || !resolution || !Number.isFinite(zoom)) return;

                  const viewExtent = view.calculateExtent(size);

                  const activeEntries = [];
                  for (const entry of entries.values()) {
                      if (entry.visible && !entry.failed && entry.coords && entry.provinceSummary) {
                        activeEntries.push(entry);
                      }
                    }

                    if (activeEntries.length === 0) return;

                    /** @type {Array<{entry: any, badges: Array<{x: number, y: number, count: number, provincia: string, extent: number[], radiusPx: number}>} >} */
                    const badgeLayers = [];

                      for (const entry of activeEntries) {
                        const unclusterZoom = getLayerUnclusterZoom(entry);

                        if (zoom >= unclusterZoom) {
                          // Vista cercana: mostrar todos los elementos individuales en sus coordenadas exactas
                          const pointFeatures = extractIndividualViewportPoints(
                            entry.coords,
                            entry.pointColors,
                            viewExtent,
                            resolution
                          );
                          entry.source.clear(true);
                          entry.source.addFeatures(pointFeatures);
                          entry.source.changed();
                        } else {
                          // Vista general: 1 elemento agrupado por provincia con el total provincial exacto
                          const badges = entry.provinceSummary.map((p) => ({
                            x: p.x,
                            y: p.y,
                            count: p.count,
                            provincia: p.provincia,
                            extent: p.extent,
                            radiusPx: getBadgeRadius(p.count) + 4,
                          }));
                          badgeLayers.push({ entry, badges });
                        }
                      }

                        if (badgeLayers.length === 0) return;

                        // Separar suavemente badges si hay varias capas activas en la misma provincia o jurisdicciones pegadas (ej. CABA/PBA a zoom muy lejano)
                        const allBadges = [];
                        badgeLayers.forEach(({ badges }, layerIdx) => {
                          for (const b of badges) {
                            allBadges.push({ b, layerIdx });
                          }
                        });

                                if (allBadges.length > 1) {
                                  for (let pass = 0; pass < 3; pass++) {
                                    for (let i = 0; i < allBadges.length; i++) {
                                      for (let j = i + 1; j < allBadges.length; j++) {
                                        const a = allBadges[i];
                                        const b = allBadges[j];
                                        const minSepMap = (a.b.radiusPx + b.b.radiusPx) * 0.92 * resolution;
                                        let dx = b.b.x - a.b.x;
                                        let dy = b.b.y - a.b.y;
                                        let dist = Math.hypot(dx, dy);
                                        if (dist >= minSepMap) continue;

                                        if (dist < 1e-3) {
                                          const angle = ((b.layerIdx - a.layerIdx) * Math.PI) / 3;
                                          dx = Math.cos(angle);
                                          dy = Math.sin(angle);
                                          dist = 1;
                                        }
                                        const push = ((minSepMap - dist) * 0.5) / dist;
                                        a.b.x -= dx * push;
                                        a.b.y -= dy * push;
                                        b.b.x += dx * push;
                                        b.b.y += dy * push;
                                      }
                                    }
                                  }
                                }

                                    for (const { entry, badges } of badgeLayers) {
                                      const features = badges.map((b) => {
                                        const feat = new Feature(new Point([b.x, b.y]));
                                        feat.set('isProvinceBadge', true, true);
                                        feat.set('clusterCount', b.count, true);
                                        feat.set('provincia', b.provincia, true);
                                        feat.set('provinceExtent', b.extent, true);
                                        feat.set('layerId', entry.id, true);
        feat.set('unclusterZoom', getLayerUnclusterZoom(entry), true);
                                      return feat;
                                    });
                    entry.source.clear(true);
                    entry.source.addFeatures(features);
                    entry.source.changed();
                  }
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

                  const provinceExtent = clickedBadge.get('provinceExtent');
                  const targetDetailZoom = (clickedBadge.get('unclusterZoom') || DETAIL_UNCLUSTER_ZOOM) + 0.3;
                  const leftPad = hooks.isPanelOpen && hooks.isPanelOpen() ? 370 : 80;

                      if(Array.isArray(provinceExtent) && provinceExtent.length === 4) {
                      const size = map.getSize() || [1280, 720];
                      const fitRes = view.getResolutionForExtent(provinceExtent, [
                        size[0] - leftPad - 80,
                        size[1] - 160,
                      ]);
                      const fitZoom = view.getZoomForResolution(fitRes) || targetDetailZoom;
                      const finalZoom = Math.max(targetDetailZoom, Math.min(10, fitZoom));
                      const cx = (provinceExtent[0] + provinceExtent[2]) * 0.5;
                      const cy = (provinceExtent[1] + provinceExtent[3]) * 0.5;

                      view.animate({
                        center: [cx, cy],
                        zoom: finalZoom,
                        duration: 450,
                      });
                    } else {
                      view.animate({
                        center: clickedBadge.getGeometry().getCoordinates(),
                        zoom: targetDetailZoom,
                        duration: 450,
                      });
                    }
                  });

                return {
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
