import TileLayer from 'ol/layer/Tile';
import OSM from 'ol/source/OSM';
import XYZ from 'ol/source/XYZ';
import TileWMS from 'ol/source/TileWMS';
import WMSCapabilities from 'ol/format/WMSCapabilities';
import {transformExtent} from 'ol/proj';

import {GEOSERVER_CONFIG} from './config.js';
import {LAYER_CATEGORIES, getLayerMetadata} from './layerCatalog.js';

/**
 * Configura el gestor de capas base + capas dinámicas WMS desde GeoServer (PostGIS):
 * - Carga automática mediante WMS GetCapabilities
 * - Activación / desactivación individual
 * - Control de opacidad por capa activa
 * - Zoom a la extensión de cada capa
 * - Simbología en vivo (GetLegendGraphic)
 * - Agrupación temática, búsqueda y filtro de activas
 * - Selector de mapa base (OSM, Claro Esri sin API key, Sin mapa base)
 * - Lengüeta lateral con animación elástica para ocultar / mostrar el panel
 *
 * @param {import('ol/Map').default} map
 */
export function setupLayers(map) {
  // --- Capas base ---
  const basemaps = {
    osm: new TileLayer({
      source: new OSM(),
      visible: true,
      zIndex: 0,
      properties: {id: 'basemap-osm', isBasemap: true},
    }),
    satellite: new TileLayer({
      source: new XYZ({
        url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        attributions: 'Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics',
        maxZoom: 19,
      }),
      visible: false,
      zIndex: 0,
      properties: {id: 'basemap-satellite', isBasemap: true},
    }),
    plain: new TileLayer({
      className: 'ol-layer basemap-plain-layer',
      source: new XYZ({
        url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Terrain_Base/MapServer/tile/{z}/{y}/{x}',
        attributions: 'Tiles &copy; Esri &mdash; USGS, NOAA',
        maxZoom: 13,
      }),
      visible: false,
      zIndex: 0,
      properties: {id: 'basemap-plain', isBasemap: true},
    }),
  };

  map.addLayer(basemaps.osm);
  map.addLayer(basemaps.satellite);
  map.addLayer(basemaps.plain);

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
  /** @type {Array<{id: string, qualifiedName: string, label: string, category: string, bbox: number[] | null, minScaleDenominator: number | null, maxScaleDenominator: number | null, legendUrl: string, olLayer: TileLayer}>} */
  let managedLayers = [];
  let searchQuery = '';
  let onlyActive = false;
  let isPanelHidden = window.innerWidth < 820;
  const collapsedCategories = new Set();
  const listeners = new Set();

  function notifyListeners(didReload = false) {
    for (const fn of listeners) {
      fn(didReload);
    }
  }

  // --- Ocultar / mostrar panel con lengüeta elástica ---
  function applyPanelState(hidden, animate) {
    isPanelHidden = hidden;
    layersShell.classList.remove('is-hiding', 'is-showing');
    if (animate) {
      // Fuerza reflow para reiniciar la animación con rebote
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
    basemaps.plain.setVisible(key === 'plain');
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
    const activeCount = managedLayers.filter((item) => item.olLayer.getVisible()).length;
    if (activeCountBadge) {
      activeCountBadge.textContent = String(activeCount);
      activeCountBadge.hidden = activeCount === 0;
    }
    activeFilterCount.textContent = String(activeCount);
    btnClearAllLayers.disabled = activeCount === 0;
  }

  // --- URL de simbología (GetLegendGraphic) ---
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

  // --- Zoom a la extensión de una capa ---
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

  // --- Helper para progreso visual del slider de opacidad ---
  function updateSliderProgress(slider) {
    const min = Number(slider.min) || 0;
    const max = Number(slider.max) || 100;
    const val = Number(slider.value);
    const pct = ((val - min) / (max - min)) * 100;
    slider.style.setProperty('--slider-pct', `${pct}%`);
  }

  // --- Renderizado del árbol de capas (preservando el scroll) ---
  function renderLayersList() {
    // Guardar posiciones de scroll del contenedor general y de cada categoría
    const outerScrollTop = layersListEl.scrollTop;
    const categoryScrolls = new Map();
    layersListEl.querySelectorAll('.category-items[data-cat-id]').forEach((el) => {
      categoryScrolls.set(el.dataset.catId, el.scrollTop);
    });

    updateCounters();

    const normalizedQuery = searchQuery.trim().toLowerCase();
    const filtered = managedLayers.filter((item) => {
      if (onlyActive && !item.olLayer.getVisible()) return false;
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

    // Agrupar por categoría preservando el orden definido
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

      const activeInCat = items.filter((item) => item.olLayer.getVisible()).length;
      const isSearching = normalizedQuery.length > 0 || onlyActive;
      const isCollapsed = !isSearching && collapsedCategories.has(cat.id);

      const groupEl = document.createElement('section');
      groupEl.className = `layer-category${isCollapsed ? ' is-collapsed' : ''}`;
      groupEl.style.setProperty('--cat-color', cat.color);

      // Encabezado de categoría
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
        const isVisible = item.olLayer.getVisible();
        const opacityPercent = Math.round(item.olLayer.getOpacity() * 100);

        const rowEl = document.createElement('div');
        rowEl.className = `layer-row${isVisible ? ' is-visible' : ''}`;

        // Fila principal
        const mainEl = document.createElement('div');
        mainEl.className = 'layer-row-main';

        // Etiqueta clicable (toggle)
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
          notifyListeners();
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

        labelBtn.append(checkbox, switchTrack, swatch, nameSpan);
        mainEl.appendChild(labelBtn);

        // Botón "Zoom a la capa"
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
            if (!item.olLayer.getVisible()) {
              item.olLayer.setVisible(true);
              renderLayersList();
              notifyListeners();
            }
            zoomToLayer(item);
          });
          mainEl.appendChild(zoomBtn);
        }

        rowEl.appendChild(mainEl);

        // Control de opacidad (visible solo cuando la capa está activa)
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
            notifyListeners();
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

    // Restaurar posiciones de scroll sin saltos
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
          visible: item.olLayer.getVisible(),
          opacity: item.olLayer.getOpacity(),
        });
      }
    }

    btnRefreshLayers.classList.add('is-spinning');
    layersStatusEl.hidden = false;
    layersStatusEl.className = 'layers-status';
    layersStatusEl.textContent = 'Conectando con GeoServer (PostGIS)...';

    try {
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
        map.removeLayer(item.olLayer);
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
        const initialVisible = prev
          ? prev.visible
          : defaultVisibleSet.has(meta.shortName);
        const initialOpacity = prev ? prev.opacity : 1;

        const olLayer = new TileLayer({
          source: new TileWMS({
            url: GEOSERVER_CONFIG.wmsUrl,
            params: {
              LAYERS: qualifiedName,
              TILED: true,
              TRANSPARENT: true,
              FORMAT: 'image/png',
            },
            serverType: 'geoserver',
            crossOrigin: 'anonymous',
          }),
          visible: initialVisible,
          opacity: initialOpacity,
          zIndex: meta.zIndex,
          properties: {
            id: meta.shortName,
            qualifiedName,
            title: meta.label,
            category: meta.category,
          },
        });

        map.addLayer(olLayer);

        managedLayers.push({
          id: meta.shortName,
          qualifiedName,
          label: meta.label,
          category: meta.category,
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
          olLayer,
        });
      }

      managedLayers.sort((a, b) => a.label.localeCompare(b.label, 'es'));

      if (!preserveState) {
        collapsedCategories.clear();
        const activeCategories = new Set(
          managedLayers
            .filter((item) => item.olLayer.getVisible())
            .map((item) => item.category)
        );
        for (const cat of LAYER_CATEGORIES) {
          if (!activeCategories.has(cat.id) && cat.id !== 'limites') {
            collapsedCategories.add(cat.id);
          }
        }
      }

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
      item.olLayer.setVisible(false);
    }
    renderLayersList();
    notifyListeners();
  });

  btnRefreshLayers.addEventListener('click', () => loadGeoServerLayers(true));

  // Cargar capas al iniciar
  loadGeoServerLayers(false);

  return {
    getLayers: () => managedLayers,
    getActiveLayers: () => managedLayers.filter((item) => item.olLayer.getVisible()),
    isPanelOpen: () => !isPanelHidden,
    openPanel: () => {
      if (isPanelHidden) {
        applyPanelState(false, true);
      }
    },
    setLayerVisible: (id, visible) => {
      const target = managedLayers.find((item) => item.id === id);
      if (target && target.olLayer.getVisible() !== visible) {
        target.olLayer.setVisible(visible);
        renderLayersList();
        notifyListeners(false);
      }
    },
    refreshLayer: (id) => {
      const target = managedLayers.find((item) => item.id === id);
      if (!target) return;
      if (!target.olLayer.getVisible()) {
        target.olLayer.setVisible(true);
        renderLayersList();
        notifyListeners(false);
      }
      const src = target.olLayer.getSource();
      if (src && typeof src.updateParams === 'function') {
        src.updateParams({_t: Date.now()});
      }
    },
    reload: () => loadGeoServerLayers(true),
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}
