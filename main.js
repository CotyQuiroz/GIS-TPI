import 'ol/ol.css';
import './style.css';

import { Map, View } from 'ol';
import { fromLonLat } from 'ol/proj';
import { defaults as defaultControls, Attribution } from 'ol/control';
import { defaults as defaultInteractions } from 'ol/interaction';

import { INITIAL_VIEW } from './src/config.js';
import { setupNavigation } from './src/navigation.js';
import { setupLayers } from './src/layers.js';
import { setupLegend } from './src/legend.js';
import { setupQuery } from './src/query.js';
import { setupMeasure } from './src/measure.js';
import { setupFeatureEditor } from './src/editor.js';
import { setupCustomSelects } from './src/customSelect.js';
import { setupAIAssistant } from './src/aiAssistant.js';

/**
 * Controlador compartido para las pestañas del panel izquierdo (Capas | Leyenda | Consulta).
 */
function setupDashboardTabs() {
  const layersPanelEl = document.getElementById('layers-panel');
  const tabs = [
    {
      id: 'layers',
      btn: document.getElementById('tab-btn-layers'),
      pane: document.getElementById('tab-pane-layers'),
    },
    {
      id: 'legend',
      btn: document.getElementById('tab-btn-legend'),
      pane: document.getElementById('tab-pane-legend'),
    },
    {
      id: 'query',
      btn: document.getElementById('tab-btn-query'),
      pane: document.getElementById('tab-pane-query'),
    },
  ];

  let activeTab = 'layers';
  const listeners = new Set();

  function setActiveTab(tabId) {
    const didChange = activeTab !== tabId;
    activeTab = tabId;
    for (const tab of tabs) {
      const isActive = tab.id === tabId;
      tab.btn.classList.toggle('is-active', isActive);
      tab.btn.setAttribute('aria-selected', String(isActive));
      tab.pane.hidden = !isActive;
    }
    if (didChange && layersPanelEl) {
      layersPanelEl.scrollTop = 0;
    }
    for (const fn of listeners) {
      fn(tabId);
    }
  }

  for (const tab of tabs) {
    tab.btn.addEventListener('click', () => setActiveTab(tab.id));
  }

  setActiveTab('layers');

  return {
    getActiveTab: () => activeTab,
    setActiveTab,
    onTabChange: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

const map = new Map({
  target: 'map',
  keyboardEventTarget: document,
  layers: [],
  view: new View({
    center: fromLonLat(INITIAL_VIEW.lonLat),
    zoom: INITIAL_VIEW.zoom,
    minZoom: INITIAL_VIEW.minZoom,
    maxZoom: INITIAL_VIEW.maxZoom,
  }),
  controls: defaultControls({
    zoom: false,
    rotate: false,
    attribution: false,
  }).extend([
    new Attribution({
      target: document.getElementById('attribution-target') || undefined,
      collapsible: true,
      collapsed: true,
    }),
  ]),
  interactions: defaultInteractions(),
});

const dashboardTabs = setupDashboardTabs();
const navController = setupNavigation(map);
const layerManager = setupLayers(map, navController);
setupLegend(map, layerManager, dashboardTabs);
const editorController = setupFeatureEditor(map, layerManager, navController);
setupQuery(map, layerManager, navController, dashboardTabs, editorController);
setupMeasure(map, navController);
setupCustomSelects();
setupAIAssistant(map, layerManager, navController);

/**
 * Oculta con fundido suave la pantalla de carga inicial cuando el mapa y el catálogo de capas están listos.
 */
(function setupAppLoader() {
  const appEl = document.getElementById('app');
  const loaderEl = document.getElementById('app-loader');
  if (appEl) appEl.classList.add('is-ready');
  if (!loaderEl) return;

  const MIN_DISPLAY_MS = 220;
  const MAX_WAIT_MS = 1500;
  const startTime = performance.now();
  let dismissed = false;

  function dismissLoader() {
    if (dismissed) return;
    dismissed = true;
    if (appEl) appEl.classList.add('is-ready');
    loaderEl.classList.add('is-leaving');
    setTimeout(() => {
      loaderEl.hidden = true;
    }, 380);
  }

  const mapReadyPromise = new Promise((resolve) => {
    map.once('postrender', resolve);
    setTimeout(resolve, 450);
  });

  const layersBoundedPromise = Promise.race([
    layerManager.whenReady(),
    new Promise((resolve) => setTimeout(resolve, 1200)),
  ]);

  const minDelayPromise = new Promise((resolve) => {
    const elapsed = performance.now() - startTime;
    setTimeout(resolve, Math.max(0, MIN_DISPLAY_MS - elapsed));
  });

  const safetyTimer = setTimeout(dismissLoader, MAX_WAIT_MS);

  Promise.allSettled([
    layersBoundedPromise,
    mapReadyPromise,
    minDelayPromise,
  ]).then(() => {
    clearTimeout(safetyTimer);
    dismissLoader();
  });
})();