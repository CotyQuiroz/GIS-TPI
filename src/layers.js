import TileLayer from 'ol/layer/Tile';
import ImageLayer from 'ol/layer/Image';
import XYZ from 'ol/source/XYZ';
import ImageWMS from 'ol/source/ImageWMS';
import WMSCapabilities from 'ol/format/WMSCapabilities';
import {transformExtent} from 'ol/proj';

import {GEOSERVER_CONFIG} from './config.js';
import {LAYER_CATEGORIES, getLayerMetadata, getZoomFilter} from './layerCatalog.js';
import {createCleanOsmLayer} from './cleanOsmLayer.js';
import {createPointClusterManager} from './pointCluster.js';

// La imagen WMS se pide un 40% más grande que la pantalla: los desplazamientos cortos del mapa
// se resuelven con la imagen ya descargada, sin pedirle una nueva a GeoServer
const WMS_IMAGE_RATIO = 1.4;
// Espera para juntar en un solo pedido varios cambios de capas seguidos
const COMPOSITE_DEBOUNCE_MS = 180;
// Ventana para distinguir clic simple de doble clic sobre el nombre de una capa de puntos
const NAME_DOUBLE_CLICK_MS = 260;

/**
 * Configura el gestor de capas base + renderizado optimizado de capas WMS desde GeoServer (PostGIS):
 * - Capa base OSM limpia en VectorTile (solo costas, cuerpos de agua y contornos sin nombres ni etiquetas),
 *   Satélite (Esri World Imagery) y modo Ninguno (lienzo limpio mostrando únicamente las capas de GeoServer)
 * - Motor de agrupación espacial automática (clustering) para capas de puntos en vistas alejadas,
 *   desagrupándose progresivamente al hacer zoom in hasta mostrar todos los elementos en detalle
 * - Motor compuesto `ImageWMS` (`image/png8`, con margen `WMS_IMAGE_RATIO`): fusiona todas las capas de polígonos y líneas al 100% de opacidad
 *   en UNA SOLA petición HTTP a GeoServer (evitando el cuello de botella de cientos de teselas sueltas y huecos rotos),
 *   y desacopla automáticamente cualquier capa a la que se le ajuste una opacidad personalizada (< 100%)
 * - Indicador sutil de carga en el borde superior mientras GeoServer renderiza vistas pesadas
 *
 * @param {import('ol/Map').default} map
 * @param {{ getMode?: () => string }} [navController]
 */
export function setupLayers(map, navController = null) {
  const mapTargetEl = map.getTargetElement();

  // --- Capas base ---
  const basemaps = {
    osm: createCleanOsmLayer({
      visible: true,
      zIndex: 0,
      id: 'basemap-osm',
    }),
    satellite: new TileLayer({
      preload: Infinity,
      source: new XYZ({
        url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        attributions: 'Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics',
        maxZoom: 19,
        cacheSize: 512,
      }),
      visible: false,
      zIndex: 0,
      properties: {id: 'basemap-satellite', isBasemap: true},
    }),
  };

  map.addLayer(basemaps.osm);
  map.addLayer(basemaps.satellite);

  // --- Indicador sutil de carga de imágenes WMS ---
  const loadingBarEl = document.getElementById('map-loading-bar');
  let pendingLoads = 0;

  function trackImageSource(source) {
    source.on('imageloadstart', () => {
      pendingLoads += 1;
      if (loadingBarEl) loadingBarEl.classList.add('is-active');
    });
    const onDone = () => {
      pendingLoads = Math.max(0, pendingLoads - 1);
      if (pendingLoads === 0 && loadingBarEl) {
        loadingBarEl.classList.remove('is-active');
      }
    };
    source.on('imageloadend', onDone);
    source.on('imageloaderror', onDone);
  }

  // --- Capa compuesta principal (1 sola petición ImageWMS png8 para todas las capas al 100% de opacidad) ---
  const compositeSource = new ImageWMS({
    url: GEOSERVER_CONFIG.wmsUrl,
    params: {
      LAYERS: '',
      FORMAT: 'image/png8',
      VERSION: '1.1.1',
      TRANSPARENT: true,
    },
    ratio: WMS_IMAGE_RATIO,
    serverType: 'geoserver',
    crossOrigin: 'anonymous',
  });
  trackImageSource(compositeSource);

  const compositeWmsLayer = new ImageLayer({
    source: compositeSource,
    visible: false,
    zIndex: 25,
    properties: {id: 'wms-composite'},
  });
  map.addLayer(compositeWmsLayer);

  // Al cambiar el zoom se recalculan los filtros de visibilidad progresiva de las rutas
  // (solo se pide una imagen nueva si el filtro efectivamente cambió)
  map.on('moveend', () => syncWmsRendering(false));

  // --- Referencias al DOM ---
  const layersShell = document.getElementById('layers-shell');
  const btnLayersTongue = document.getElementById('btn-layers-tongue');
  const activeCountBadge = document.getElementById('layers-active-badge');
  const basemapButtons = document.querySelectorAll('[data-basemap]');

  const searchInput = document.getElementById('layer-search');
  const btnClearSearch = document.getElementById('btn-clear-search');
  const btnFilterAll = document.getElementById('btn-filter-all');
  const btnFilterActive = document.getElementById('btn-filter-active');
  const activeFilterCount = document.getElementById('active-filter-count');
  const btnClearAllLayers = document.getElementById('btn-clear-layers');
  const btnRefreshLayers = document.getElementById('btn-refresh-layers');
  const layersListEl = document.getElementById('layers-list');
  const layersStatusEl = document.getElementById('layers-status');

  // --- Estado ---
  /** @type {Array<{id: string, qualifiedName: string, label: string, category: string, zIndex: number, visible: boolean, opacity: number, soloLayer: ImageLayer | null, bbox: number[] | null, minScaleDenominator: number | null, maxScaleDenominator: number | null, legendUrl: string, olLayer: any}>} */
  let managedLayers = [];
  let searchQuery = '';
  let onlyActive = false;
  let isPanelHidden = window.innerWidth < 820;
  let lastCompositeParam = '';
  let cacheBustToken = 0;
  let nameClickTimer = null;
  const collapsedCategories = new Set();
  const hiddenLayerIds = new Set([GEOSERVER_CONFIG.editableLayer]);
  const listeners = new Set();

  function getListedLayers() {
    return managedLayers.filter((item) => !hiddenLayerIds.has(item.id));
  }

  function notifyListeners(didReload = false) {
    for (const fn of listeners) {
      fn(didReload);
    }
  }

  // --- Motor de agrupación espacial (clustering) para capas puntuales ---
  const pointClusterManager = createPointClusterManager(map, {
    onLoadStart: () => {
      pendingLoads += 1;
      if (loadingBarEl) loadingBarEl.classList.add('is-active');
    },
    onLoadEnd: () => {
      pendingLoads = Math.max(0, pendingLoads - 1);
      if (pendingLoads === 0 && loadingBarEl) {
        loadingBarEl.classList.remove('is-active');
      }
    },
    onFallbackChange: () => syncWmsRendering(false),
    getMode: () => (navController && typeof navController.getMode === 'function' ? navController.getMode() : 'pan'),
    isPanelOpen: () => !isPanelHidden,
  });

  // --- Sincronizador del motor compuesto ImageWMS + Clustering puntual ---
  function ensureSoloLayer(item) {
    if (item.soloLayer) return item.soloLayer;
    const soloSrc = new ImageWMS({
      url: GEOSERVER_CONFIG.wmsUrl,
      params: {
        LAYERS: item.qualifiedName,
        FORMAT: 'image/png8',
        VERSION: '1.1.1',
        TRANSPARENT: true,
      },
      ratio: WMS_IMAGE_RATIO,
      serverType: 'geoserver',
      crossOrigin: 'anonymous',
    });
    trackImageSource(soloSrc);

    const soloLayer = new ImageLayer({
      source: soloSrc,
      visible: false,
      opacity: item.opacity,
      zIndex: item.zIndex,
      properties: {id: `solo-${item.id}`},
    });
    map.addLayer(soloLayer);
    item.soloLayer = soloLayer;
    return soloLayer;
  }

  function syncWmsRendering(forceBust = false) {
    if (forceBust) {
      cacheBustToken = Date.now();
    }

    const listedLayers = getListedLayers();
    pointClusterManager.syncLayers(listedLayers, forceBust);
    const zoom = map.getView().getZoom() ?? 0;

    // Excluir del renderizado WMS las capas puntuales gestionadas por el motor de clustering
    const wmsActiveListed = listedLayers.filter(
      (item) => item.visible && !pointClusterManager.shouldClusterLayer(item.id)
    );

    // Capas con opacidad 100% van fusionadas en una única petición HTTP ordenada por zIndex (abajo -> arriba)
    const opaqueItems = wmsActiveListed
      .filter((item) => item.opacity >= 0.995)
      .sort((a, b) => a.zIndex - b.zIndex || a.label.localeCompare(b.label, 'es'));

    const translucentIds = new Set(
      wmsActiveListed.filter((item) => item.opacity < 0.995).map((item) => item.id)
    );

    // Gestionar capas individuales solo para las que tienen opacidad < 100%
    for (const item of managedLayers) {
      if (translucentIds.has(item.id)) {
        const solo = ensureSoloLayer(item);
        solo.setOpacity(item.opacity);
        solo.setVisible(true);
        const soloFilter = getZoomFilter(item.id, zoom) || undefined;
        if (forceBust || soloFilter !== item.lastSoloFilter) {
          solo.getSource().updateParams({
            CQL_FILTER: soloFilter,
            ...(forceBust ? {_t: cacheBustToken} : {}),
          });
          item.lastSoloFilter = soloFilter;
        }
      } else if (item.soloLayer) {
        item.soloLayer.setVisible(false);
      }
    }

    // Actualizar la capa compuesta principal
    if (opaqueItems.length === 0) {
      cancelCompositeUpdate();
      compositeWmsLayer.setVisible(false);
      lastCompositeParam = '';
    } else {
      const joinedNames = opaqueItems.map((item) => item.qualifiedName).join(',');
      // Un filtro CQL por capa (en el mismo orden que LAYERS) para la visibilidad progresiva de rutas
      const filters = opaqueItems.map((item) => getZoomFilter(item.id, zoom) || 'INCLUDE');
      const cqlFilter = filters.some((f) => f !== 'INCLUDE') ? filters.join(';') : undefined;
      const compositeKey = `${joinedNames}|${cqlFilter || ''}`;
      if (compositeKey !== lastCompositeParam || forceBust) {
        const nextParams = {LAYERS: joinedNames, CQL_FILTER: cqlFilter};
        if (cacheBustToken) {
          nextParams._t = cacheBustToken;
        }
        // Si la imagen estaba oculta (o hay que refrescar datos editados) se pide ya; si no, se espera
        // un instante para juntar en UN pedido varios cambios seguidos (ej. encender varias capas)
        const immediate = forceBust || !compositeWmsLayer.getVisible();
        scheduleCompositeUpdate(nextParams, immediate);
        lastCompositeParam = compositeKey;
      }
      compositeWmsLayer.setVisible(true);
    }
  }

  // --- Agrupar en un solo pedido a GeoServer los cambios de capas hechos en ráfaga ---
  let pendingCompositeParams = null;
  let compositeTimer = null;

  function flushCompositeUpdate() {
    compositeTimer = null;
    const params = pendingCompositeParams;
    pendingCompositeParams = null;
    if (params) compositeSource.updateParams(params);
  }

  function scheduleCompositeUpdate(params, immediate) {
    pendingCompositeParams = params;
    clearTimeout(compositeTimer);
    if (immediate) {
      flushCompositeUpdate();
    } else {
      compositeTimer = setTimeout(flushCompositeUpdate, COMPOSITE_DEBOUNCE_MS);
    }
  }

  function cancelCompositeUpdate() {
    clearTimeout(compositeTimer);
    compositeTimer = null;
    pendingCompositeParams = null;
  }

  // --- Ocultar / mostrar panel con lengüeta elástica ---
  function applyPanelState(hidden, animate) {
    isPanelHidden = hidden;
    layersShell.classList.remove('is-hiding', 'is-showing');
    if (animate) {
      void layersShell.offsetWidth;
      layersShell.classList.add(hidden ? 'is-hiding' : 'is-showing');
    }
    layersShell.classList.toggle('is-hidden', hidden);
    btnLayersTongue.setAttribute('aria-expanded', String(!hidden));
    btnLayersTongue.setAttribute(
      'aria-label',
      hidden ? 'Mostrar panel de capas' : 'Ocultar panel de capas'
    );
    btnLayersTongue.title = hidden
      ? 'Mostrar panel de capas'
      : 'Ocultar panel de capas';
  }

  applyPanelState(isPanelHidden, false);

  btnLayersTongue.addEventListener('click', () => {
    applyPanelState(!isPanelHidden, true);
  });

  // --- Selector de mapa base ---
  function setBasemap(key) {
    basemaps.osm.setVisible(key === 'osm');
    basemaps.satellite.setVisible(key === 'satellite');
    if (mapTargetEl) {
      mapTargetEl.classList.toggle('is-basemap-none', key === 'none');
    }
    basemapButtons.forEach((btn) => {
      const active = btn.dataset.basemap === key;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }

  basemapButtons.forEach((btn) => {
    btn.addEventListener('click', () => setBasemap(btn.dataset.basemap));
  });

  // --- Contadores y barra de acciones ---
  function updateCounters() {
    const activeCount = getListedLayers().filter((item) => item.visible).length;
    if (activeCountBadge) {
      activeCountBadge.textContent = String(activeCount);
      activeCountBadge.hidden = activeCount === 0;
    }
    activeFilterCount.textContent = String(activeCount);
    btnClearAllLayers.disabled = activeCount === 0;
  }

  function buildLegendUrl(qualifiedName) {
    const params = new URLSearchParams({
      REQUEST: 'GetLegendGraphic',
      VERSION: '1.0.0',
      FORMAT: 'image/png',
      WIDTH: '20',
      HEIGHT: '20',
      LAYER: qualifiedName,
      TRANSPARENT: 'true',
      LEGEND_OPTIONS: 'forceLabels:off;hideEmptyRules:true',
    });
    return `${GEOSERVER_CONFIG.wmsUrl}?${params.toString()}`;
  }

  function zoomToLayer(item) {
    if (!item.bbox || item.bbox.length !== 4) return;
    const view = map.getView();
    const extent = transformExtent(item.bbox, 'EPSG:4326', view.getProjection());
    view.fit(extent, {
      padding: [60, 70, 80, !isPanelHidden ? 370 : 60],
      duration: 500,
      maxZoom: 15,
    });
  }

  function updateSliderProgress(slider) {
    const min = Number(slider.min) || 0;
    const max = Number(slider.max) || 100;
    const val = Number(slider.value);
    const pct = ((val - min) / (max - min)) * 100;
    slider.style.setProperty('--slider-pct', `${pct}%`);
  }

  // --- Renderizado del árbol de capas (preservando el scroll) ---
  function renderLayersList() {
    const outerScrollTop = layersListEl.scrollTop;
    const categoryScrolls = new Map();
    layersListEl.querySelectorAll('.category-items[data-cat-id]').forEach((el) => {
      categoryScrolls.set(el.dataset.catId, el.scrollTop);
    });

    updateCounters();

    const normalizedQuery = searchQuery.trim().toLowerCase();
    const filtered = getListedLayers().filter((item) => {
      if (onlyActive && !item.visible) return false;
      if (!normalizedQuery) return true;
      return (
        item.label.toLowerCase().includes(normalizedQuery) ||
        item.id.toLowerCase().includes(normalizedQuery)
      );
    });

    layersListEl.innerHTML = '';

    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'layers-empty';
      empty.textContent = onlyActive
        ? 'No hay capas activas en este momento.'
        : 'No se encontraron capas con ese criterio.';
      layersListEl.appendChild(empty);
      return;
    }

    const byCategory = new Map();
    for (const cat of LAYER_CATEGORIES) {
      byCategory.set(cat.id, []);
    }
    for (const item of filtered) {
      const bucket = byCategory.get(item.category) || byCategory.get('otras');
      bucket.push(item);
    }

    const fragment = document.createDocumentFragment();

    for (const cat of LAYER_CATEGORIES) {
      const items = byCategory.get(cat.id);
      if (!items || items.length === 0) continue;

      const activeInCat = items.filter((item) => item.visible).length;
      const isSearching = normalizedQuery.length > 0 || onlyActive;
      const isCollapsed = !isSearching && collapsedCategories.has(cat.id);

      const groupEl = document.createElement('section');
      groupEl.className = `layer-category${isCollapsed ? ' is-collapsed' : ''}`;
      groupEl.style.setProperty('--cat-color', cat.color);

      const headerBtn = document.createElement('button');
      headerBtn.type = 'button';
      headerBtn.className = 'category-header';
      headerBtn.setAttribute('aria-expanded', String(!isCollapsed));
      headerBtn.innerHTML = `
        <span class="category-title">
          <span class="category-dot" style="background: ${cat.color}"></span>
          <span>${cat.label}</span>
        </span>
        <span class="category-meta">
          ${activeInCat > 0 ? `<span class="category-active-pill">${activeInCat}</span>` : ''}
          <span class="category-total">${items.length}</span>
          <svg class="category-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="6 9 12 15 18 9" />
          </svg>
        </span>
      `;
      headerBtn.addEventListener('click', () => {
        if (collapsedCategories.has(cat.id)) {
          collapsedCategories.delete(cat.id);
        } else {
          collapsedCategories.add(cat.id);
        }
        renderLayersList();
      });

      const bodyEl = document.createElement('div');
      bodyEl.className = 'category-items';
      bodyEl.dataset.catId = cat.id;

      for (const item of items) {
        const isVisible = item.visible;
        const opacityPercent = Math.round(item.opacity * 100);

        const rowEl = document.createElement('div');
        rowEl.className = `layer-row${isVisible ? ' is-visible' : ''}`;

        const mainEl = document.createElement('div');
        mainEl.className = 'layer-row-main';

        const labelBtn = document.createElement('label');
        labelBtn.className = 'layer-toggle-label';
        labelBtn.title = `Tabla PostGIS: ${item.id}`;

        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.className = 'layer-checkbox';
        checkbox.checked = isVisible;
        checkbox.addEventListener('change', () => {
          item.olLayer.setVisible(checkbox.checked);
          renderLayersList();
          notifyListeners(false);
        });

        const switchTrack = document.createElement('span');
        switchTrack.className = 'switch-track';
        switchTrack.setAttribute('aria-hidden', 'true');

        const swatch = document.createElement('img');
        swatch.className = 'layer-swatch';
        swatch.src = item.legendUrl;
        swatch.alt = '';
        swatch.loading = 'lazy';
        swatch.addEventListener('error', () => {
          swatch.style.display = 'none';
        });

        const nameSpan = document.createElement('span');
        nameSpan.className = 'layer-name';
        nameSpan.textContent = item.label;

        // Capas de puntos agrupados: doble clic en el nombre → ir a la escala donde se separan.
        // El clic simple sobre el nombre espera un instante (por si llega el segundo clic) antes de
        // prender/apagar la capa; el interruptor sigue respondiendo al instante.
        if (pointClusterManager.shouldClusterLayer(item.id) && item.id !== GEOSERVER_CONFIG.editableLayer) {
          nameSpan.title = 'Doble clic: ir a la escala donde se ven todos los puntos separados';
          nameSpan.addEventListener('click', (event) => {
            event.preventDefault();
            if (nameClickTimer) {
              clearTimeout(nameClickTimer);
              nameClickTimer = null;
              if (!item.visible) {
                item.olLayer.setVisible(true);
                renderLayersList();
                notifyListeners(false);
              }
              pointClusterManager.zoomToSeparation(item.id);
              return;
            }
            nameClickTimer = setTimeout(() => {
              nameClickTimer = null;
              checkbox.click();
            }, NAME_DOUBLE_CLICK_MS);
          });
        }

        labelBtn.append(checkbox, switchTrack, swatch, nameSpan);
        mainEl.appendChild(labelBtn);

        if (item.bbox) {
          const zoomBtn = document.createElement('button');
          zoomBtn.type = 'button';
          zoomBtn.className = 'layer-action-btn';
          zoomBtn.title = 'Zoom a la extensión de esta capa';
          zoomBtn.setAttribute('aria-label', `Zoom a ${item.label}`);
          zoomBtn.innerHTML = `
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="11" cy="11" r="7" />
              <line x1="21" y1="21" x2="16.65" y2="16.65" />
              <line x1="11" y1="8" x2="11" y2="14" />
              <line x1="8" y1="11" x2="14" y2="11" />
            </svg>
          `;
          zoomBtn.addEventListener('click', (event) => {
            event.stopPropagation();
            if (!item.visible) {
              item.olLayer.setVisible(true);
              renderLayersList();
              notifyListeners(false);
            }
            zoomToLayer(item);
          });
          mainEl.appendChild(zoomBtn);
        }

        rowEl.appendChild(mainEl);

        if (isVisible) {
          const opacityWrap = document.createElement('div');
          opacityWrap.className = 'layer-opacity';

          const opacityLabel = document.createElement('span');
          opacityLabel.className = 'opacity-label';
          opacityLabel.textContent = 'Opacidad';

          const slider = document.createElement('input');
          slider.type = 'range';
          slider.min = '10';
          slider.max = '100';
          slider.value = String(opacityPercent);
          slider.className = 'opacity-slider';
          slider.setAttribute('aria-label', `Opacidad de ${item.label}`);
          updateSliderProgress(slider);

          const valueSpan = document.createElement('span');
          valueSpan.className = 'opacity-value';
          valueSpan.textContent = `${opacityPercent}%`;

          slider.addEventListener('input', () => {
            const val = Number(slider.value);
            item.olLayer.setOpacity(val / 100);
            valueSpan.textContent = `${val}%`;
            updateSliderProgress(slider);
            notifyListeners(false);
          });

          opacityWrap.append(opacityLabel, slider, valueSpan);
          rowEl.appendChild(opacityWrap);
        }

        bodyEl.appendChild(rowEl);
      }

      groupEl.append(headerBtn, bodyEl);
      fragment.appendChild(groupEl);
    }

    layersListEl.appendChild(fragment);

    layersListEl.scrollTop = outerScrollTop;
    layersListEl.querySelectorAll('.category-items[data-cat-id]').forEach((el) => {
      const saved = categoryScrolls.get(el.dataset.catId);
      if (saved !== undefined) {
        el.scrollTop = saved;
      }
    });
  }

  // --- Carga dinámica desde GeoServer (WMS GetCapabilities) ---
  async function loadGeoServerLayers(preserveState = false) {
    const previousState = new Map();
    if (preserveState) {
      for (const item of managedLayers) {
        previousState.set(item.id, {
          visible: item.visible,
          opacity: item.opacity,
        });
      }
    }

    btnRefreshLayers.classList.add('is-spinning');
    layersStatusEl.hidden = false;
    layersStatusEl.className = 'layers-status';
    layersStatusEl.textContent = 'Conectando con GeoServer (PostGIS)...';

    try {
      if (preserveState) {
        await pointClusterManager.reloadCatalog();
      }
      const capUrl = `${GEOSERVER_CONFIG.wmsUrl}?service=WMS&version=1.3.0&request=GetCapabilities`;
      const response = await fetch(capUrl);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const xmlText = await response.text();
      const parser = new WMSCapabilities();
      const capabilities = parser.read(xmlText);
      const rawLayers = capabilities?.Capability?.Layer?.Layer || [];

      for (const item of managedLayers) {
        if (item.soloLayer) {
          map.removeLayer(item.soloLayer);
        }
      }
      managedLayers = [];

      const defaultVisibleSet = new Set(GEOSERVER_CONFIG.defaultVisibleLayers);

      for (const raw of rawLayers) {
        if (!raw.Name) continue;
        const meta = getLayerMetadata(raw.Name, raw.Title);
        const qualifiedName = raw.Name.includes(':')
          ? raw.Name
          : `${GEOSERVER_CONFIG.workspace}:${raw.Name}`;

        const prev = previousState.get(meta.shortName);
        const isHidden = hiddenLayerIds.has(meta.shortName);
        const isUnlockedEditable =
          meta.shortName === GEOSERVER_CONFIG.editableLayer && !isHidden;
        if (isUnlockedEditable) {
          collapsedCategories.delete(meta.category);
        }
        const initialVisible = isHidden
          ? false
          : prev
            ? prev.visible
            : defaultVisibleSet.has(meta.shortName) || isUnlockedEditable;
        const initialOpacity = prev ? prev.opacity : 1;

        const item = {
          id: meta.shortName,
          qualifiedName,
          label: meta.label,
          category: meta.category,
          zIndex: meta.zIndex,
          visible: initialVisible,
          opacity: initialOpacity,
          soloLayer: null,
          bbox: Array.isArray(raw.EX_GeographicBoundingBox)
            ? raw.EX_GeographicBoundingBox
            : null,
          minScaleDenominator: Number.isFinite(raw.MinScaleDenominator)
            ? raw.MinScaleDenominator
            : null,
          maxScaleDenominator: Number.isFinite(raw.MaxScaleDenominator)
            ? raw.MaxScaleDenominator
            : null,
          legendUrl: buildLegendUrl(qualifiedName),
          olLayer: null,
        };

        // Adaptador compatible con el resto de los módulos (Legend, Query, Editor, AI)
        item.olLayer = {
          getVisible: () => item.visible,
          setVisible: (v) => {
            const boolVal = Boolean(v);
            if (item.visible === boolVal) return;
            item.visible = boolVal;
            syncWmsRendering(false);
          },
          getOpacity: () => item.opacity,
          setOpacity: (o) => {
            const clamped = Math.max(0, Math.min(1, Number(o)));
            if (Math.abs(item.opacity - clamped) < 0.001) return;
            item.opacity = clamped;
            syncWmsRendering(false);
          },
          getZIndex: () => item.zIndex,
        };

        managedLayers.push(item);
      }

      managedLayers.sort((a, b) => a.label.localeCompare(b.label, 'es'));

      if (!preserveState) {
        collapsedCategories.clear();
        const activeCategories = new Set(
          getListedLayers()
            .filter((item) => item.visible)
            .map((item) => item.category)
        );
        for (const cat of LAYER_CATEGORIES) {
          if (!activeCategories.has(cat.id) && cat.id !== 'limites') {
            collapsedCategories.add(cat.id);
          }
        }
      }

      syncWmsRendering(preserveState);
      layersStatusEl.hidden = true;
      renderLayersList();
      notifyListeners(true);
    } catch (error) {
      console.error('Error al cargar capas desde GeoServer:', error);
      layersStatusEl.hidden = false;
      layersStatusEl.className = 'layers-status is-error';
      layersStatusEl.innerHTML = `
        <strong>No se pudo conectar con GeoServer</strong>
        <span>Verificá que los contenedores Docker (<code>geoserver</code> y <code>postgis</code>) estén activos en <code>localhost:8080</code>.</span>
        <button type="button" class="retry-btn" id="btn-retry-layers">Reintentar</button>
      `;
      const retryBtn = document.getElementById('btn-retry-layers');
      if (retryBtn) {
        retryBtn.addEventListener('click', () => loadGeoServerLayers(preserveState));
      }
      layersListEl.innerHTML = '';
      updateCounters();
    } finally {
      btnRefreshLayers.classList.remove('is-spinning');
    }
  }

  // --- Eventos de búsqueda, filtros y acciones ---
  searchInput.addEventListener('input', () => {
    searchQuery = searchInput.value;
    btnClearSearch.hidden = searchQuery.length === 0;
    renderLayersList();
  });

  btnClearSearch.addEventListener('click', () => {
    searchInput.value = '';
    searchQuery = '';
    btnClearSearch.hidden = true;
    searchInput.focus();
    renderLayersList();
  });

  btnFilterAll.addEventListener('click', () => {
    onlyActive = false;
    btnFilterAll.classList.add('is-active');
    btnFilterActive.classList.remove('is-active');
    renderLayersList();
  });

  btnFilterActive.addEventListener('click', () => {
    onlyActive = true;
    btnFilterActive.classList.add('is-active');
    btnFilterAll.classList.remove('is-active');
    renderLayersList();
  });

  btnClearAllLayers.addEventListener('click', () => {
    for (const item of managedLayers) {
      item.visible = false;
    }
    syncWmsRendering(false);
    renderLayersList();
    notifyListeners(false);
  });

  btnRefreshLayers.addEventListener('click', () => loadGeoServerLayers(true));

  // Cargar capas al iniciar
  loadGeoServerLayers(false);

  return {
    getLayers: () => getListedLayers(),
    getActiveLayers: () => getListedLayers().filter((item) => item.visible),
    isPanelOpen: () => !isPanelHidden,
    /** true si la capa se dibuja con burbujas de agrupación (capas de puntos, salvo la editable) */
    isClusteredPointLayer: (id) =>
      id !== GEOSERVER_CONFIG.editableLayer && pointClusterManager.shouldClusterLayer(id),
    openPanel: () => {
      if (isPanelHidden) {
        applyPanelState(false, true);
      }
    },
    setLayerListed: (id, listed) => {
      const wasHidden = hiddenLayerIds.has(id);
      if (listed) {
        hiddenLayerIds.delete(id);
      } else {
        hiddenLayerIds.add(id);
      }

      const target = managedLayers.find((item) => item.id === id);
      if (target) {
        if (listed && wasHidden) {
          target.visible = true;
          collapsedCategories.delete(target.category);
        } else if (!listed) {
          target.visible = false;
        }
      }

      syncWmsRendering(false);
      if (wasHidden === listed) {
        renderLayersList();
        notifyListeners(false);
      }
    },
    setLayerVisible: (id, visible) => {
      if (hiddenLayerIds.has(id)) return;
      const target = managedLayers.find((item) => item.id === id);
      const boolVal = Boolean(visible);
      if (target && target.visible !== boolVal) {
        target.visible = boolVal;
        syncWmsRendering(false);
        renderLayersList();
        notifyListeners(false);
      }
    },
    refreshLayer: (id) => {
      const target = managedLayers.find((item) => item.id === id);
      if (!target) return;
      let visibilityChanged = false;
      if (!hiddenLayerIds.has(id) && !target.visible) {
        target.visible = true;
        visibilityChanged = true;
      }
      pointClusterManager.invalidateLayer(id);
      syncWmsRendering(true);
      if (visibilityChanged) {
        renderLayersList();
        notifyListeners(false);
      }
    },
    reload: () => loadGeoServerLayers(true),
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}
