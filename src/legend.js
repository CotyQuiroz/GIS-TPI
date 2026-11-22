import {getPointResolution} from 'ol/proj';
import {GEOSERVER_CONFIG} from './config.js';
import {LAYER_CATEGORIES} from './layerCatalog.js';

// Estándar OGC para tamaño de píxel (0.28 mm = 0.00028 m, equivalente a ~90.7 DPI)
const OGC_PIXEL_SIZE_METERS = 0.00028;

const PRESET_SCALES = [
  {label: '1:20.000.000', value: 20000000},
  {label: '1:10.000.000', value: 10000000},
  {label: '1:5.000.000', value: 5000000},
  {label: '1:2.000.000', value: 2000000},
  {label: '1:1.000.000', value: 1000000},
  {label: '1:500.000', value: 500000},
  {label: '1:250.000', value: 250000},
  {label: '1:100.000', value: 100000},
  {label: '1:50.000', value: 50000},
  {label: '1:25.000', value: 25000},
  {label: '1:10.000', value: 10000},
];

/**
 * Calcula el denominador de escala cartográfica actual (1 : N) según latitud y resolución.
 * @param {import('ol/Map').default} map
 * @returns {number | null}
 */
export function getMapScaleDenominator(map) {
  const view = map.getView();
  const resolution = view.getResolution();
  const center = view.getCenter();
  if (!resolution || !center) return null;

  const metersPerPixel = getPointResolution(
    view.getProjection(),
    resolution,
    center,
    'm'
  );
  if (!metersPerPixel || !Number.isFinite(metersPerPixel)) return null;
  return Math.max(1, Math.round(metersPerPixel / OGC_PIXEL_SIZE_METERS));
}

/**
 * Formatea un denominador de escala al estilo cartográfico español (ej. "1 : 1.250.000").
 * @param {number | null} denominator
 */
export function formatScale(denominator) {
  if (!denominator || !Number.isFinite(denominator)) return '1:—';
  // Redondeo amigable para lectura limpia
  let rounded = denominator;
  if (denominator >= 1000000) {
    rounded = Math.round(denominator / 10000) * 10000;
  } else if (denominator >= 100000) {
    rounded = Math.round(denominator / 1000) * 1000;
  } else if (denominator >= 10000) {
    rounded = Math.round(denominator / 100) * 100;
  } else if (denominator >= 1000) {
    rounded = Math.round(denominator / 10) * 10;
  }
  return `1:${rounded.toLocaleString('es-AR')}`;
}

/**
 * Anima la vista del mapa hacia una escala cartográfica exacta (1 : N).
 * @param {import('ol/Map').default} map
 * @param {number} targetDenominator
 */
export function setMapScaleDenominator(map, targetDenominator) {
  const view = map.getView();
  const center = view.getCenter();
  if (!center || !targetDenominator) return;

  const metersPerUnit = getPointResolution(view.getProjection(), 1, center, 'm');
  if (!metersPerUnit) return;

  const targetResolution = (targetDenominator * OGC_PIXEL_SIZE_METERS) / metersPerUnit;
  view.animate({
    resolution: targetResolution,
    duration: 420,
  });
}

function formatScaleRange(minScale, maxScale) {
  const hasMin = Number.isFinite(minScale) && minScale > 0;
  const hasMax = Number.isFinite(maxScale) && maxScale > 0;
  if (!hasMin && !hasMax) return 'Todas las escalas';
  if (hasMin && hasMax) {
    return `${formatScale(Math.round(minScale))} – ${formatScale(Math.round(maxScale))}`;
  }
  if (hasMin) return `Desde ${formatScale(Math.round(minScale))}`;
  return `Hasta ${formatScale(Math.round(maxScale))}`;
}

function isInScale(currentScale, minScale, maxScale) {
  if (!currentScale) return true;
  if (Number.isFinite(minScale) && minScale > 0 && currentScale < minScale) return false;
  if (Number.isFinite(maxScale) && maxScale > 0 && currentScale > maxScale) return false;
  return true;
}

/**
 * Construye una muestra visual (SVG nítido) a partir de los symbolizers JSON de GeoServer.
 * Si el estilo usa un gráfico externo complejo, devuelve fallback a GetLegendGraphic PNG.
 */
function createRuleSwatchElement(rule, fallbackPngUrl) {
  const symbolizers = Array.isArray(rule.symbolizers) ? rule.symbolizers : [];
  const sym = symbolizers[0];

  if (!sym) {
    return createPngSwatch(fallbackPngUrl);
  }

  // Polígono
  if (sym.Polygon) {
    const p = sym.Polygon;
    const fill = p.fill || 'transparent';
    const fillOpacity = p['fill-opacity'] ?? 1;
    const stroke = p.stroke || '#3f3f46';
    const strokeWidth = Math.min(3, Math.max(1, Number(p['stroke-width']) || 1));
    const strokeOpacity = p['stroke-opacity'] ?? 1;
    const dash = Array.isArray(p['stroke-dasharray'])
      ? p['stroke-dasharray'].join(' ')
      : p['stroke-dasharray'] || '';

    const wrap = document.createElement('span');
    wrap.className = 'legend-swatch-svg';
    wrap.innerHTML = `
      <svg viewBox="0 0 26 18" aria-hidden="true">
        <rect x="2" y="2" width="22" height="14" rx="3"
          fill="${fill}" fill-opacity="${fillOpacity}"
          stroke="${stroke}" stroke-width="${strokeWidth}" stroke-opacity="${strokeOpacity}"
          ${dash ? `stroke-dasharray="${dash}"` : ''} />
      </svg>
    `;
    return wrap;
  }

  // Línea
  if (sym.Line) {
    const l = sym.Line;
    const stroke = l.stroke || '#3f3f46';
    const strokeWidth = Math.min(4.5, Math.max(1.8, (Number(l['stroke-width']) || 1.5) * 1.4));
    const strokeOpacity = l['stroke-opacity'] ?? 1;
    const dash = Array.isArray(l['stroke-dasharray'])
      ? l['stroke-dasharray'].join(' ')
      : l['stroke-dasharray'] || '';

    const wrap = document.createElement('span');
    wrap.className = 'legend-swatch-svg';
    wrap.innerHTML = `
      <svg viewBox="0 0 26 18" aria-hidden="true">
        <path d="M2 13 Q 9 4, 14 9 T 24 5" fill="none"
          stroke="${stroke}" stroke-width="${strokeWidth}" stroke-opacity="${strokeOpacity}"
          stroke-linecap="round"
          ${dash ? `stroke-dasharray="${dash}"` : ''} />
      </svg>
    `;
    return wrap;
  }

  // Punto
  if (sym.Point) {
    const pt = sym.Point;
    const g = Array.isArray(pt.graphics) ? pt.graphics[0] : null;
    if (g && g.mark) {
      const fill = g.fill || '#3f3f46';
      const fillOpacity = g['fill-opacity'] ?? 1;
      const stroke = g.stroke || '#18181b';
      const strokeWidth = Math.min(2, Math.max(0.8, Number(g['stroke-width']) || 0.8));
      const mark = String(g.mark).toLowerCase();

      let shapeSvg = `<circle cx="13" cy="9" r="5.5" fill="${fill}" fill-opacity="${fillOpacity}" stroke="${stroke}" stroke-width="${strokeWidth}" />`;
      if (mark === 'square') {
        shapeSvg = `<rect x="7.5" y="3.5" width="11" height="11" rx="1.5" fill="${fill}" fill-opacity="${fillOpacity}" stroke="${stroke}" stroke-width="${strokeWidth}" />`;
      } else if (mark === 'triangle') {
        shapeSvg = `<polygon points="13,3 19.5,14.5 6.5,14.5" fill="${fill}" fill-opacity="${fillOpacity}" stroke="${stroke}" stroke-width="${strokeWidth}" />`;
      } else if (mark === 'star') {
        shapeSvg = `<polygon points="13,2.5 15,7 19.8,7.4 16.1,10.6 17.3,15.3 13,12.8 8.7,15.3 9.9,10.6 6.2,7.4 11,7" fill="${fill}" fill-opacity="${fillOpacity}" stroke="${stroke}" stroke-width="${strokeWidth}" />`;
      } else if (mark === 'cross') {
        shapeSvg = `<path d="M13 3.5 V14.5 M7.5 9 H18.5" stroke="${stroke}" stroke-width="2.2" stroke-linecap="round" />`;
      }

      const wrap = document.createElement('span');
      wrap.className = 'legend-swatch-svg';
      wrap.innerHTML = `<svg viewBox="0 0 26 18" aria-hidden="true">${shapeSvg}</svg>`;
      return wrap;
    }
  }

  return createPngSwatch(fallbackPngUrl);
}

function createPngSwatch(url) {
  const img = document.createElement('img');
  img.className = 'legend-swatch-img';
  img.src = url;
  img.alt = '';
  img.loading = 'lazy';
  return img;
}

function inferGeometryType(rule) {
  const sym = Array.isArray(rule.symbolizers) ? rule.symbolizers[0] : null;
  if (!sym) return '';
  if (sym.Polygon) return 'Polígono';
  if (sym.Line) return 'Línea';
  if (sym.Point) return 'Punto';
  if (sym.Raster) return 'Ráster';
  return '';
}

function getFriendlyRuleLabel(rule, layerLabel, totalRules) {
  const raw = (rule.title || rule.name || '').trim();
  const isGeneric =
    !raw ||
    raw.toLowerCase() === 'single symbol' ||
    raw.toLowerCase() === 'default';

  const geomType = inferGeometryType(rule);
  if (isGeneric) {
    if (totalRules === 1) {
      return geomType ? `${layerLabel} (${geomType})` : layerLabel;
    }
    return geomType || 'Clase';
  }
  return raw;
}

/**
 * Configura la pestaña "Leyenda" (clases de simbología de GeoServer + escala de visualización).
 *
 * @param {import('ol/Map').default} map
 * @param {{ getLayers: () => any[], getActiveLayers: () => any[], subscribe: (fn: () => void) => void }} layerManager
 */
export function setupLegend(map, layerManager, dashboardTabs) {
  const view = map.getView();

  // --- Referencias al DOM ---
  const legendBadge = document.getElementById('legend-active-badge');
  const legendScaleReadout = document.getElementById('legend-scale-readout');
  const legendScaleSelect = document.getElementById('legend-scale-select');
  const legendListEl = document.getElementById('legend-list');
  const hudScaleEl = document.getElementById('hud-scale');

  // --- Mapa de categorías para mostrar color y título ---
  const categoryMap = new Map(LAYER_CATEGORIES.map((c) => [c.id, c]));

  // --- Cache de reglas JSON por capa ---
  /** @type {Map<string, Promise<any[] | null>>} */
  const legendJsonCache = new Map();

  function fetchLayerRules(qualifiedName) {
    if (legendJsonCache.has(qualifiedName)) {
      return legendJsonCache.get(qualifiedName);
    }
    const params = new URLSearchParams({
      SERVICE: 'WMS',
      VERSION: '1.1.1',
      REQUEST: 'GetLegendGraphic',
      FORMAT: 'application/json',
      LAYER: qualifiedName,
    });
    const promise = fetch(`${GEOSERVER_CONFIG.wmsUrl}?${params.toString()}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        const rules = data?.Legend?.[0]?.rules;
        return Array.isArray(rules) ? rules : null;
      })
      .catch(() => null);

    legendJsonCache.set(qualifiedName, promise);
    return promise;
  }

  // --- Poblar selector de escalas predefinidas ---
  if (legendScaleSelect) {
    for (const preset of PRESET_SCALES) {
      const opt = document.createElement('option');
      opt.value = String(preset.value);
      opt.textContent = preset.label;
      legendScaleSelect.appendChild(opt);
    }

    legendScaleSelect.addEventListener('change', () => {
      const value = Number(legendScaleSelect.value);
      if (value > 0) {
        setMapScaleDenominator(map, value);
        legendScaleSelect.value = '';
      }
    });
  }

  // --- Actualización en vivo de la escala de visualización ---
  let currentScale = getMapScaleDenominator(map);

  function updateScaleDisplays() {
    currentScale = getMapScaleDenominator(map);
    const formatted = formatScale(currentScale);

    if (hudScaleEl) {
      hudScaleEl.textContent = formatted;
    }
    if (legendScaleReadout) {
      legendScaleReadout.textContent = formatted;
    }

    if (dashboardTabs.getActiveTab() === 'legend') {
      updateScaleStatusBadges();
    }
  }

  function updateScaleStatusBadges() {
    legendListEl.querySelectorAll('[data-min-scale]').forEach((el) => {
      const minScale = Number(el.dataset.minScale) || 0;
      const maxScale = Number(el.dataset.maxScale) || 0;
      const visibleAtScale = isInScale(currentScale, minScale, maxScale);
      el.classList.toggle('is-out-of-scale', !visibleAtScale);
      const badge = el.querySelector('.scale-state-badge');
      if (badge) {
        badge.textContent = visibleAtScale ? 'Visible' : 'Fuera de escala';
        badge.classList.toggle('is-out', !visibleAtScale);
      }
    });
  }

  view.on('change:resolution', updateScaleDisplays);
  view.on('change:center', updateScaleDisplays);
  map.on('change:size', updateScaleDisplays);

  // --- Renderizado de la leyenda de capas activas ---
  let renderTicket = 0;

  async function renderLegend() {
    const ticket = ++renderTicket;
    const activeLayers = layerManager.getActiveLayers();

    if (legendBadge) {
      legendBadge.textContent = String(activeLayers.length);
      legendBadge.hidden = activeLayers.length === 0;
    }

    if (dashboardTabs.getActiveTab() !== 'legend') {
      return;
    }

    const savedScroll = legendListEl.scrollTop;

    if (activeLayers.length === 0) {
      legendListEl.innerHTML = '';
      const empty = document.createElement('div');
      empty.className = 'legend-empty';
      empty.innerHTML = `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
          <polygon points="12 2 2 7 12 12 22 7 12 2" />
          <polyline points="2 12 12 17 22 12" />
          <polyline points="2 17 12 22 22 17" />
        </svg>
        <p>No hay capas activas.</p>
        <span>Activá una o más capas para consultar sus clases de simbología y escala.</span>
        <button type="button" class="retry-btn" id="btn-go-layers">Explorar capas</button>
      `;
      legendListEl.appendChild(empty);
      const goBtn = document.getElementById('btn-go-layers');
      if (goBtn) {
        goBtn.addEventListener('click', () => dashboardTabs.setActiveTab('layers'));
      }
      return;
    }

    // Ordenar de arriba hacia abajo según orden de dibujo (puntos → líneas → polígonos)
    const sorted = [...activeLayers].sort(
      (a, b) => (b.olLayer.getZIndex() || 0) - (a.olLayer.getZIndex() || 0)
    );

    // Cargar reglas JSON en paralelo (cacheadas)
    const rulesList = await Promise.all(
      sorted.map((item) => fetchLayerRules(item.qualifiedName))
    );

    // Evita race conditions si el usuario cambió algo mientras cargaba
    if (ticket !== renderTicket) return;

    const fragment = document.createDocumentFragment();

    sorted.forEach((item, index) => {
      const cat = categoryMap.get(item.category) || {
        label: 'Otras capas',
        color: '#64748b',
      };
      const rules = rulesList[index];
      const opacityPct = Math.round(item.olLayer.getOpacity() * 100);

      const layerMinScale = item.minScaleDenominator || 0;
      const layerMaxScale = item.maxScaleDenominator || 0;
      const layerInScale = isInScale(currentScale, layerMinScale, layerMaxScale);

      const card = document.createElement('article');
      card.className = `legend-card${layerInScale ? '' : ' is-out-of-scale'}`;
      card.dataset.minScale = String(layerMinScale);
      card.dataset.maxScale = String(layerMaxScale);

      // Cabecera de capa
      const header = document.createElement('div');
      header.className = 'legend-card-header';
      header.innerHTML = `
        <div class="legend-card-title-wrap">
          <span class="category-dot" style="background: ${cat.color}"></span>
          <div class="legend-card-titles">
            <span class="legend-layer-name">${item.label}</span>
            <span class="legend-layer-cat">${cat.label}${opacityPct < 100 ? ` · ${opacityPct}%` : ''}</span>
          </div>
        </div>
        <span class="scale-state-badge${layerInScale ? '' : ' is-out'}">
          ${layerInScale ? 'Visible' : 'Fuera de escala'}
        </span>
      `;
      card.appendChild(header);

      // Clases de simbología (reglas SLD)
      const rulesContainer = document.createElement('div');
      rulesContainer.className = 'legend-rules';

      if (rules && rules.length > 0) {
        for (const rule of rules) {
          const ruleMin = Number(rule.minScaleDenominator) || layerMinScale || 0;
          const ruleMax = Number(rule.maxScaleDenominator) || layerMaxScale || 0;
          const ruleInScale = isInScale(currentScale, ruleMin, ruleMax);

          const ruleRow = document.createElement('div');
          ruleRow.className = `legend-rule-row${ruleInScale ? '' : ' is-out-of-scale'}`;
          ruleRow.dataset.minScale = String(ruleMin);
          ruleRow.dataset.maxScale = String(ruleMax);

          const swatchEl = createRuleSwatchElement(rule, item.legendUrl);
          const infoEl = document.createElement('div');
          infoEl.className = 'legend-rule-info';

          const labelEl = document.createElement('span');
          labelEl.className = 'legend-rule-label';
          labelEl.textContent = getFriendlyRuleLabel(rule, item.label, rules.length);
          infoEl.appendChild(labelEl);

          if (ruleMin > 0 || ruleMax > 0) {
            const scaleTag = document.createElement('span');
            scaleTag.className = 'legend-rule-scale';
            scaleTag.textContent = formatScaleRange(ruleMin, ruleMax);
            infoEl.appendChild(scaleTag);
          }

          ruleRow.append(swatchEl, infoEl);
          rulesContainer.appendChild(ruleRow);
        }
      } else {
        // Fallback directo a imagen completa GetLegendGraphic PNG de GeoServer
        const fallbackImg = document.createElement('img');
        fallbackImg.className = 'legend-full-png';
        fallbackImg.src = `${GEOSERVER_CONFIG.wmsUrl}?REQUEST=GetLegendGraphic&VERSION=1.0.0&FORMAT=image/png&LAYER=${encodeURIComponent(item.qualifiedName)}&TRANSPARENT=true`;
        fallbackImg.alt = `Leyenda de ${item.label}`;
        rulesContainer.appendChild(fallbackImg);
      }

      card.appendChild(rulesContainer);

      // Pie con rango de escala de visualización de la capa
      const footer = document.createElement('div');
      footer.className = 'legend-card-footer';
      footer.innerHTML = `
        <span class="legend-scale-label">Escala de visualización:</span>
        <span class="legend-scale-range">${formatScaleRange(layerMinScale, layerMaxScale)}</span>
      `;
      card.appendChild(footer);

      fragment.appendChild(card);
    });

    legendListEl.innerHTML = '';
    legendListEl.appendChild(fragment);
    legendListEl.scrollTop = savedScroll;
  }

  // Suscribirse a cambios de capas (si se recargan desde GeoServer, limpia la caché de simbología)
  layerManager.subscribe((didReload) => {
    if (didReload) {
      legendJsonCache.clear();
    }
    renderLegend();
  });

  dashboardTabs.onTabChange((tab) => {
    if (tab === 'legend') {
      renderLegend();
    }
  });

  // Inicializar
  updateScaleDisplays();
}
