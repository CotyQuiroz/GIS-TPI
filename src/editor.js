import VectorLayer from 'ol/layer/Vector';
import VectorSource from 'ol/source/Vector';
import Feature from 'ol/Feature';
import Point from 'ol/geom/Point';
import {fromLonLat, toLonLat} from 'ol/proj';
import {Style, Fill, Stroke, Circle as CircleStyle} from 'ol/style';

import {GEOSERVER_CONFIG} from './config.js';
import {animatePanel} from './panelMotion.js';

const CATEGORY_COLORS = {
  Turismo: '#f59e0b',
  Salud: '#ef4444',
  Educación: '#3b82f6',
  Infraestructura: '#8b5cf6',
  Ambiente: '#10b981',
  Transporte: '#06b6d4',
  Otro: '#2c2c2e',
};

const API_ENDPOINT = '/api/puntos-interes';

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Detecta automáticamente la provincia en PostGIS para un punto (lon, lat) usando WFS INTERSECTS.
 */
async function detectProvinceAtLonLat(lon, lat) {
  const eps = 0.002;
  const wkt = `POLYGON((${(lon - eps).toFixed(5)} ${(lat - eps).toFixed(5)}, ${(lon + eps).toFixed(5)} ${(lat - eps).toFixed(5)}, ${(lon + eps).toFixed(5)} ${(lat + eps).toFixed(5)}, ${(lon - eps).toFixed(5)} ${(lat + eps).toFixed(5)}, ${(lon - eps).toFixed(5)} ${(lat - eps).toFixed(5)}))`;
  const params = new URLSearchParams({
    service: 'WFS',
    version: '1.0.0',
    request: 'GetFeature',
    typeName: `${GEOSERVER_CONFIG.workspace}:provincias`,
    outputFormat: 'application/json',
    maxFeatures: '1',
    CQL_FILTER: `INTERSECTS(geom, ${wkt})`,
  });
  try {
    const res = await fetch(`${GEOSERVER_CONFIG.wfsUrl}?${params.toString()}`);
    if (!res.ok) return '';
    const data = await res.json();
    const prov = data?.features?.[0]?.properties?.provincia;
    return prov ? String(prov).trim() : '';
  } catch {
    return '';
  }
}

/**
 * Configura el gestor CRUD completo (Crear, Listar, Modificar geometría/atributos y Eliminar)
 * de elementos en `public.puntos_interes` a través del backend de Vite (compatible automáticamente
 * con PostGIS tanto en puerto 5433 como en puerto 5432 y auto-publicación en GeoServer).
 *
 * @param {import('ol/Map').default} map
 * @param {{ getLayers: () => any[], setLayerListed: (id: string, listed: boolean) => void, setLayerVisible: (id: string, visible: boolean) => void, refreshLayer: (id: string) => void, reload: () => Promise<void> }} layerManager
 * @param {{
 *   getMode: () => string,
 *   setMode: (mode: string, notify?: boolean) => void,
 *   showToast: (msg: string) => void,
 *   getLocationCapture: () => {coordinates: [number, number], capturedAt: string} | null,
 *   setLocationMarkerVisible: (visible: boolean) => void,
 *   onLocationCapture: (fn: () => void) => () => void,
 *   onModeChange: (fn: (mode: string) => void) => void
 * }} navController
 */
export function setupFeatureEditor(map, layerManager, navController) {
  const view = map.getView();

  // --- Referencias al DOM ---
  const btnDockAdd = document.getElementById('btn-add-feature');
  const editorPanel = document.getElementById('editor-panel');
  const editorPanelTitle = document.getElementById('editor-panel-title');
  const btnEditorClose = document.getElementById('btn-editor-close');

  const btnTabForm = document.getElementById('btn-editor-tab-form');
  const btnTabList = document.getElementById('btn-editor-tab-list');
  const savedCountEl = document.getElementById('editor-saved-count');

  const editorForm = document.getElementById('editor-form');
  const coordsBox = document.getElementById('editor-coords-box');
  const coordsText = document.getElementById('editor-coords-text');
  const inputNombre = document.getElementById('editor-nombre');
  const selectCategoria = document.getElementById('editor-categoria');
  const inputProvincia = document.getElementById('editor-provincia');
  const inputDescripcion = document.getElementById('editor-descripcion');
  const editorFeedback = document.getElementById('editor-feedback');
  const btnEditorDelete = document.getElementById('btn-editor-delete');
  const btnEditorCancel = document.getElementById('btn-editor-cancel');
  const btnEditorSave = document.getElementById('btn-editor-save');

  const savedPane = document.getElementById('editor-saved-pane');
  const savedListEl = document.getElementById('editor-saved-list');

  // --- Capa temporal para el marcador borrador / en edición ---
  const draftSource = new VectorSource();
  const draftLayer = new VectorLayer({
    source: draftSource,
    zIndex: 98,
    style: () => {
      const color = CATEGORY_COLORS[selectCategoria.value] || '#2c2c2e';
      return [
        new Style({
          image: new CircleStyle({
            radius: 13,
            fill: new Fill({color: 'rgba(255, 255, 255, 0.45)'}),
            stroke: new Stroke({color, width: 1.5}),
          }),
        }),
        new Style({
          image: new CircleStyle({
            radius: 7,
            fill: new Fill({color}),
            stroke: new Stroke({color: '#ffffff', width: 2.5}),
          }),
        }),
      ];
    },
  });
  map.addLayer(draftLayer);

  // --- Estado ---
  /** @type {'form' | 'list'} */
  let editorTab = 'form';
  /** @type {string | null} FeatureId ej. "puntos_interes.1" */
  let editingFid = null;
  /** @type {[number, number] | null} [lon, lat] */
  let selectedLonLat = null;
  let isSaving = false;
  let confirmDeleteInForm = false;
  let provinceTicket = 0;
  let savedFeatures = [];
  const mutationListeners = new Set();

  function notifyMutation(detail) {
    for (const fn of mutationListeners) {
      fn(detail);
    }
  }

  function setFeedback(message = '', isError = false) {
    if (!message) {
      editorFeedback.hidden = true;
      editorFeedback.textContent = '';
      editorFeedback.classList.remove('is-error');
      return;
    }
    editorFeedback.hidden = false;
    editorFeedback.textContent = message;
    editorFeedback.classList.toggle('is-error', isError);
  }

  function locationsMatch(first, second) {
    return (
      Math.abs(first[0] - second[0]) < 1e-7 &&
      Math.abs(first[1] - second[1]) < 1e-7
    );
  }

  function updateLocationMarkerVisibility() {
    const capture = navController.getLocationCapture();
    const draftShowsCapture =
      navController.getMode() === 'add-feature' &&
      editorTab === 'form' &&
      selectedLonLat &&
      capture &&
      locationsMatch(selectedLonLat, capture.coordinates);
    navController.setLocationMarkerVisible(!draftShowsCapture);
  }

  async function detectAndSetProvince(lon, lat) {
    const ticket = ++provinceTicket;
    const detected = await detectProvinceAtLonLat(lon, lat);
    if (
      ticket === provinceTicket &&
      detected &&
      selectedLonLat &&
      locationsMatch(selectedLonLat, [lon, lat])
    ) {
      inputProvincia.value = detected;
    }
  }

  function prefillFromLocationCapture() {
    if (editingFid || editorTab !== 'form') return;

    const capture = navController.getLocationCapture();
    if (!capture) {
      updateLocationMarkerVisibility();
      return;
    }

    const [lon, lat] = capture.coordinates;
    selectedLonLat = [lon, lat];
    draftSource.clear();
    draftSource.addFeature(new Feature(new Point(fromLonLat(selectedLonLat))));

    coordsBox.classList.add('has-point');
    coordsText.textContent = `${lat.toFixed(5)}°, ${lon.toFixed(5)}°`;
    inputProvincia.value = '';
    inputDescripcion.value = `Fecha y hora de captura: ${capture.capturedAt}\n`;
    setFeedback('');
    updateSubmitState();
    updateLocationMarkerVisibility();
    void detectAndSetProvince(lon, lat);
  }

  function updateSubmitState() {
    const hasPoint = Boolean(selectedLonLat);
    const hasName = inputNombre.value.trim().length > 0;
    btnEditorSave.disabled = isSaving || !hasPoint || !hasName;
    btnEditorDelete.disabled = isSaving;
  }

  function resetFormToCreate() {
    editingFid = null;
    confirmDeleteInForm = false;
    provinceTicket += 1;
    draftSource.clear();
    selectedLonLat = null;
    editorForm.reset();
    selectCategoria.value = 'Turismo';

    editorPanelTitle.textContent = 'Nuevo elemento';
    btnTabForm.textContent = 'Nuevo';
    btnEditorSave.textContent = 'Guardar';
    btnEditorDelete.hidden = true;
    btnEditorDelete.textContent = 'Eliminar';
    btnEditorDelete.classList.remove('is-confirming');

    coordsBox.classList.remove('has-point');
    coordsText.textContent = 'Hacé clic en el mapa para ubicar el punto';
    setFeedback('');
    updateSubmitState();
    updateLocationMarkerVisibility();
  }

  function setEditorTab(tab) {
    editorTab = tab;
    const isForm = tab === 'form';
    btnTabForm.classList.toggle('is-active', isForm);
    btnTabList.classList.toggle('is-active', !isForm);
    btnTabForm.setAttribute('aria-pressed', String(isForm));
    btnTabList.setAttribute('aria-pressed', String(!isForm));
    editorForm.hidden = !isForm;
    savedPane.hidden = isForm;

    if (!isForm) {
      draftSource.clear();
      editorPanelTitle.textContent = 'Elementos guardados';
      loadSavedFeatures();
    } else {
      editorPanelTitle.textContent = editingFid ? 'Editar elemento' : 'Nuevo elemento';
      if (selectedLonLat) {
        draftSource.clear();
        draftSource.addFeature(new Feature(new Point(fromLonLat(selectedLonLat))));
      }
    }
    updateLocationMarkerVisibility();
  }

  btnTabForm.addEventListener('click', () => {
    if (editorTab !== 'form') {
      resetFormToCreate();
      setEditorTab('form');
      prefillFromLocationCapture();
    }
  });
  btnTabList.addEventListener('click', () => setEditorTab('list'));

  // --- Cargar un elemento existente en modo edición ---
  function startEditingFeature(rawFeature) {
    if (!rawFeature) return;
    const props = rawFeature.properties || {};
    const fid =
      rawFeature.id ||
      (props.id !== undefined ? `${GEOSERVER_CONFIG.editableLayer}.${props.id}` : null);
    if (!fid) return;

    const coords = rawFeature.geometry?.coordinates;
    if (!Array.isArray(coords) || coords.length < 2) return;
    const [lon, lat] = [Number(coords[0]), Number(coords[1])];

    editingFid = String(fid);
    confirmDeleteInForm = false;
    selectedLonLat = [lon, lat];

    inputNombre.value = props.nombre || '';
    selectCategoria.value = CATEGORY_COLORS[props.categoria] ? props.categoria : 'Otro';
    inputProvincia.value = props.provincia || '';
    inputDescripcion.value = props.descripcion || '';

    editorPanelTitle.textContent = 'Editar elemento';
    btnTabForm.textContent = 'Editar';
    btnEditorSave.textContent = 'Guardar';
    btnEditorDelete.hidden = false;
    btnEditorDelete.textContent = 'Eliminar';
    btnEditorDelete.classList.remove('is-confirming');

    const coord3857 = fromLonLat([lon, lat]);
    draftSource.clear();
    draftSource.addFeature(new Feature(new Point(coord3857)));
    draftLayer.changed();

    coordsBox.classList.add('has-point');
    coordsText.textContent = `${lat.toFixed(5)}°, ${lon.toFixed(5)}° · Clic para mover`;
    setFeedback('');

    if (navController.getMode() !== 'add-feature') {
      navController.setMode('add-feature', false);
    }
    setEditorTab('form');
    updateSubmitState();
    updateLocationMarkerVisibility();

    view.animate({
      center: coord3857,
      zoom: Math.max(view.getZoom() || 8, 10),
      duration: 420,
    });
  }

  // --- Consultar lista actualizada directamente desde PostGIS (/api/puntos-interes) ---
  async function loadSavedFeatures() {
    try {
      const res = await fetch(`${API_ENDPOINT}?_t=${Date.now()}`);
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      savedFeatures = Array.isArray(data.features) ? data.features : [];
      savedCountEl.textContent = String(savedFeatures.length);

      layerManager.setLayerListed(
        GEOSERVER_CONFIG.editableLayer,
        savedFeatures.length > 0
      );

      if (editorTab === 'list') {
        renderSavedList();
      }
    } catch (error) {
      console.error('Error al cargar elementos guardados:', error);
      if (editorTab === 'list') {
        savedListEl.innerHTML = `<div class="editor-empty">${escapeHtml(
          error.message || 'No se pudieron cargar los elementos desde PostGIS.'
        )}</div>`;
      }
    }
  }

  // Asegura que GeoServer WMS ya tenga registrada la capa en el administrador tras el primer alta en una PC nueva
  async function syncWmsCatalogAndRefresh() {
    layerManager.setLayerListed(GEOSERVER_CONFIG.editableLayer, true);
    const known = layerManager
      .getLayers()
      .some((l) => l.id === GEOSERVER_CONFIG.editableLayer);
    if (!known && typeof layerManager.reload === 'function') {
      await layerManager.reload();
    }
    layerManager.refreshLayer(GEOSERVER_CONFIG.editableLayer);
  }

  async function deleteFeatureByFid(fid, label) {
    isSaving = true;
    updateSubmitState();
    try {
      const res = await fetch(
        `${API_ENDPOINT}?fid=${encodeURIComponent(fid)}`,
        {method: 'DELETE'}
      );
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }

      layerManager.refreshLayer(GEOSERVER_CONFIG.editableLayer);
      notifyMutation({
        action: 'delete',
        layerId: GEOSERVER_CONFIG.editableLayer,
        fid,
      });
      navController.showToast(`«${label}» eliminado de PostGIS`);

      if (editingFid === fid) {
        resetFormToCreate();
      }
      await loadSavedFeatures();
      if (editorTab === 'form' && !editingFid) {
        setEditorTab('list');
      }
    } catch (error) {
      console.error('Error al eliminar elemento:', error);
      setFeedback(error.message || 'No se pudo eliminar el elemento en PostGIS.', true);
      navController.showToast('Error al eliminar el elemento');
    } finally {
      isSaving = false;
      updateSubmitState();
    }
  }

  function renderSavedList() {
    savedListEl.innerHTML = '';

    if (savedFeatures.length === 0) {
      savedListEl.innerHTML = `
        <div class="editor-empty">
          <p>Todavía no hay elementos guardados.</p>
          <span>Usá la pestaña <strong>Nuevo</strong> para agregar puntos a <code>public.puntos_interes</code>.</span>
        </div>
      `;
      return;
    }

    const fragment = document.createDocumentFragment();
    const sorted = [...savedFeatures].reverse();

    for (const raw of sorted) {
      const props = raw.properties || {};
      const fid =
        raw.id ||
        (props.id !== undefined ? `${GEOSERVER_CONFIG.editableLayer}.${props.id}` : '');
      const nombre = props.nombre || 'Sin nombre';
      const categoria = props.categoria || 'Otro';
      const provincia = props.provincia || '';
      const color = CATEGORY_COLORS[categoria] || '#2c2c2e';
      const coords = raw.geometry?.coordinates;

      const card = document.createElement('article');
      card.className = 'saved-item-card';

      const info = document.createElement('div');
      info.className = 'saved-item-info';
      info.innerHTML = `
        <div class="saved-item-title-row">
          <span class="category-dot" style="background: ${color}"></span>
          <span class="saved-item-name">${escapeHtml(nombre)}</span>
        </div>
        <span class="saved-item-meta">${escapeHtml(categoria)}${provincia ? ` · ${escapeHtml(provincia)}` : ''}</span>
      `;

      const actions = document.createElement('div');
      actions.className = 'saved-item-actions';

      if (Array.isArray(coords) && coords.length >= 2) {
        const zoomBtn = document.createElement('button');
        zoomBtn.type = 'button';
        zoomBtn.className = 'layer-action-btn';
        zoomBtn.title = 'Ubicar en el mapa';
        zoomBtn.setAttribute('aria-label', `Ubicar ${nombre}`);
        zoomBtn.innerHTML = `
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="11" cy="11" r="7" />
            <line x1="21" y1="21" x2="16.65" y2="16.65" />
            <line x1="11" y1="8" x2="11" y2="14" />
            <line x1="8" y1="11" x2="14" y2="11" />
          </svg>
        `;
        zoomBtn.addEventListener('click', () => {
          layerManager.setLayerVisible(GEOSERVER_CONFIG.editableLayer, true);
          view.animate({
            center: fromLonLat([Number(coords[0]), Number(coords[1])]),
            zoom: Math.max(view.getZoom() || 8, 11),
            duration: 450,
          });
        });
        actions.appendChild(zoomBtn);
      }

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'layer-action-btn';
      editBtn.title = 'Editar geometría y atributos';
      editBtn.setAttribute('aria-label', `Editar ${nombre}`);
      editBtn.innerHTML = `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 20h9" />
          <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
        </svg>
      `;
      editBtn.addEventListener('click', () => startEditingFeature(raw));
      actions.appendChild(editBtn);

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'layer-action-btn saved-delete-btn';
      delBtn.title = 'Eliminar de PostGIS';
      delBtn.setAttribute('aria-label', `Eliminar ${nombre}`);
      delBtn.innerHTML = `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="3 6 5 6 21 6" />
          <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
        </svg>
      `;
      let armed = false;
      let resetTimer = null;
      delBtn.addEventListener('click', () => {
        if (!armed) {
          armed = true;
          delBtn.classList.add('is-confirming');
          delBtn.textContent = '¿Borrar?';
          resetTimer = setTimeout(() => {
            armed = false;
            delBtn.classList.remove('is-confirming');
            delBtn.innerHTML = `
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="3 6 5 6 21 6" />
                <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
              </svg>
            `;
          }, 3000);
          return;
        }
        clearTimeout(resetTimer);
        deleteFeatureByFid(fid, nombre);
      });
      actions.appendChild(delBtn);

      card.append(info, actions);
      fragment.appendChild(card);
    }

    savedListEl.appendChild(fragment);
  }

  // --- Sincronización con el controlador de modos ---
  navController.onLocationCapture(updateLocationMarkerVisibility);

  navController.onModeChange((mode) => {
    const isAdd = mode === 'add-feature';
    animatePanel(editorPanel, isAdd, {durationMs: 520});

    if (btnDockAdd) {
      btnDockAdd.classList.toggle('is-active', isAdd);
      btnDockAdd.setAttribute('aria-pressed', String(isAdd));
    }

    if (isAdd) {
      if (savedFeatures.length > 0) {
        layerManager.setLayerVisible(GEOSERVER_CONFIG.editableLayer, true);
      }
      prefillFromLocationCapture();
      loadSavedFeatures();
      updateSubmitState();
    } else {
      draftSource.clear();
      resetFormToCreate();
      setEditorTab('form');
    }
  });

  if (btnDockAdd) {
    btnDockAdd.addEventListener('click', () => {
      const next = navController.getMode() === 'add-feature' ? 'pan' : 'add-feature';
      navController.setMode(next, next === 'add-feature');
    });
  }

  const closeEditor = () => {
    resetFormToCreate();
    if (navController.getMode() === 'add-feature') {
      navController.setMode('pan');
    }
  };

  btnEditorClose.addEventListener('click', closeEditor);
  btnEditorCancel.addEventListener('click', () => {
    if (editingFid) {
      resetFormToCreate();
      setEditorTab('list');
    } else {
      closeEditor();
    }
  });

  btnEditorDelete.addEventListener('click', () => {
    if (!editingFid || isSaving) return;
    if (!confirmDeleteInForm) {
      confirmDeleteInForm = true;
      btnEditorDelete.textContent = '¿Confirmar?';
      btnEditorDelete.classList.add('is-confirming');
      return;
    }
    deleteFeatureByFid(editingFid, inputNombre.value.trim() || 'Elemento');
  });

  inputNombre.addEventListener('input', updateSubmitState);
  selectCategoria.addEventListener('change', () => {
    draftLayer.changed();
  });

  // --- Ubicar o reubicar el punto haciendo clic en el mapa ---
  map.on('singleclick', async (event) => {
    if (navController.getMode() !== 'add-feature' || editorTab !== 'form' || isSaving) {
      return;
    }

    const coord3857 = event.coordinate;
    const [lon, lat] = toLonLat(coord3857);
    selectedLonLat = [lon, lat];

    draftSource.clear();
    draftSource.addFeature(new Feature(new Point(coord3857)));

    coordsBox.classList.add('has-point');
    coordsText.textContent = editingFid
      ? `${lat.toFixed(5)}°, ${lon.toFixed(5)}° · Nueva ubicación`
      : `${lat.toFixed(5)}°, ${lon.toFixed(5)}°`;
    setFeedback('');
    updateSubmitState();
    updateLocationMarkerVisibility();
    await detectAndSetProvince(lon, lat);

    if (!inputNombre.value.trim()) {
      inputNombre.focus();
    }
  });

  // --- Guardar (POST o PUT) en PostGIS ---
  editorForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!selectedLonLat || isSaving) return;

    const nombre = inputNombre.value.trim();
    if (!nombre) {
      setFeedback('Ingresá un nombre para el elemento.', true);
      inputNombre.focus();
      return;
    }

    const categoria = selectCategoria.value || 'Otro';
    const provincia = inputProvincia.value.trim();
    const descripcion = inputDescripcion.value.trim();
    const creadoEn = new Date().toISOString().slice(0, 10);
    const [lon, lat] = selectedLonLat;
    const isUpdate = Boolean(editingFid);

    isSaving = true;
    btnEditorSave.textContent = 'Guardando…';
    updateSubmitState();
    setFeedback('');

    try {
      if (isUpdate) {
        const res = await fetch(API_ENDPOINT, {
          method: 'PUT',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            fid: editingFid,
            nombre,
            categoria,
            provincia,
            descripcion,
            lon,
            lat,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || `HTTP ${res.status}`);
        }

        await syncWmsCatalogAndRefresh();
        notifyMutation({
          action: 'update',
          layerId: GEOSERVER_CONFIG.editableLayer,
          fid: editingFid,
        });
        navController.showToast(`«${nombre}» actualizado en PostGIS`);
        resetFormToCreate();
        await loadSavedFeatures();
        setEditorTab('list');
      } else {
        const res = await fetch(API_ENDPOINT, {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            nombre,
            categoria,
            provincia,
            descripcion,
            creadoEn,
            lon,
            lat,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || `HTTP ${res.status}`);
        }

        await syncWmsCatalogAndRefresh();
        navController.showToast(`«${nombre}» guardado en PostGIS`);
        resetFormToCreate();
        await loadSavedFeatures();
      }
    } catch (error) {
      console.error('Error al guardar en PostGIS:', error);
      setFeedback(
        error.message ||
          'No se pudo guardar en PostGIS. Verificá que Docker (postgis y geoserver) esté activo.',
        true
      );
    } finally {
      isSaving = false;
      btnEditorSave.textContent = 'Guardar';
      updateSubmitState();
    }
  });

  // Precargar contador inicial de elementos guardados
  loadSavedFeatures();

  return {
    openForEdit: startEditingFeature,
    reloadSaved: loadSavedFeatures,
    onMutation: (fn) => {
      mutationListeners.add(fn);
      return () => mutationListeners.delete(fn);
    },
  };
}
