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

function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Construye XML estándar OGC WFS-T 1.1.0 Insert para GeoServer -> PostGIS.
 */
function buildWfsInsertXml({nombre, categoria, provincia, descripcion, creadoEn, lon, lat}) {
  const ws = GEOSERVER_CONFIG.workspace;
  const ns = GEOSERVER_CONFIG.featureNS;
  const layer = GEOSERVER_CONFIG.editableLayer;

  const optionalTags = [
    provincia ? `<${ws}:provincia>${escapeXml(provincia)}</${ws}:provincia>` : '',
    descripcion ? `<${ws}:descripcion>${escapeXml(descripcion)}</${ws}:descripcion>` : '',
    creadoEn ? `<${ws}:creado_en>${escapeXml(creadoEn)}</${ws}:creado_en>` : '',
  ]
    .filter(Boolean)
    .join('\n      ');

  return `<?xml version="1.0" encoding="UTF-8"?>
<wfs:Transaction service="WFS" version="1.1.0"
  xmlns:wfs="http://www.opengis.net/wfs"
  xmlns:gml="http://www.opengis.net/gml"
  xmlns:${ws}="${ns}">
  <wfs:Insert>
    <${ws}:${layer}>
      <${ws}:nombre>${escapeXml(nombre)}</${ws}:nombre>
      <${ws}:categoria>${escapeXml(categoria)}</${ws}:categoria>
      ${optionalTags}
      <${ws}:geom>
        <gml:Point srsName="http://www.opengis.net/gml/srs/epsg.xml#4326">
          <gml:pos>${lon.toFixed(6)} ${lat.toFixed(6)}</gml:pos>
        </gml:Point>
      </${ws}:geom>
    </${ws}:${layer}>
  </wfs:Insert>
</wfs:Transaction>`;
}

/**
 * Construye XML estándar OGC WFS-T 1.1.0 Update (atributos + geometría) por FeatureId.
 */
function buildWfsUpdateXml(fid, {nombre, categoria, provincia, descripcion, lon, lat}) {
  const ws = GEOSERVER_CONFIG.workspace;
  const ns = GEOSERVER_CONFIG.featureNS;
  const layer = GEOSERVER_CONFIG.editableLayer;

  const propXml = (name, value) =>
    value !== '' && value !== null && value !== undefined
      ? `<wfs:Property><wfs:Name>${name}</wfs:Name><wfs:Value>${escapeXml(value)}</wfs:Value></wfs:Property>`
      : `<wfs:Property><wfs:Name>${name}</wfs:Name></wfs:Property>`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<wfs:Transaction service="WFS" version="1.1.0"
  xmlns:wfs="http://www.opengis.net/wfs"
  xmlns:ogc="http://www.opengis.net/ogc"
  xmlns:gml="http://www.opengis.net/gml"
  xmlns:${ws}="${ns}">
  <wfs:Update typeName="${ws}:${layer}">
    ${propXml('nombre', nombre)}
    ${propXml('categoria', categoria)}
    ${propXml('provincia', provincia)}
    ${propXml('descripcion', descripcion)}
    <wfs:Property>
      <wfs:Name>geom</wfs:Name>
      <wfs:Value>
        <gml:Point srsName="http://www.opengis.net/gml/srs/epsg.xml#4326">
          <gml:pos>${lon.toFixed(6)} ${lat.toFixed(6)}</gml:pos>
        </gml:Point>
      </wfs:Value>
    </wfs:Property>
    <ogc:Filter>
      <ogc:FeatureId fid="${escapeXml(fid)}"/>
    </ogc:Filter>
  </wfs:Update>
</wfs:Transaction>`;
}

/**
 * Construye XML estándar OGC WFS-T 1.1.0 Delete por FeatureId.
 */
function buildWfsDeleteXml(fid) {
  const ws = GEOSERVER_CONFIG.workspace;
  const ns = GEOSERVER_CONFIG.featureNS;
  const layer = GEOSERVER_CONFIG.editableLayer;

  return `<?xml version="1.0" encoding="UTF-8"?>
<wfs:Transaction service="WFS" version="1.1.0"
  xmlns:wfs="http://www.opengis.net/wfs"
  xmlns:ogc="http://www.opengis.net/ogc"
  xmlns:${ws}="${ns}">
  <wfs:Delete typeName="${ws}:${layer}">
    <ogc:Filter>
      <ogc:FeatureId fid="${escapeXml(fid)}"/>
    </ogc:Filter>
  </wfs:Delete>
</wfs:Transaction>`;
}

/**
 * Envía una transacción WFS-T a GeoServer vía el proxy Vite y verifica el conteo esperado.
 */
async function sendWfsTransaction(xmlBody, expectedTag) {
  const response = await fetch(GEOSERVER_CONFIG.wfstUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'text/xml; charset=utf-8',
    },
    body: xmlBody,
  });

  const responseText = await response.text();
  if (!response.ok || /ExceptionReport/i.test(responseText)) {
    throw new Error(responseText || `HTTP ${response.status}`);
  }

  const re = new RegExp(`<[^>]*${expectedTag}[^>]*>(\\d+)<`, 'i');
  const match = responseText.match(re);
  const count = match ? Number(match[1]) : 0;
  if (count < 1) {
    throw new Error(`GeoServer no confirmó la operación (${expectedTag}=0).`);
  }
  return count;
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
 * de elementos en la capa vectorial PostGIS `public.puntos_interes` mediante GeoServer WFS-T.
 *
 * @param {import('ol/Map').default} map
 * @param {{ setLayerVisible: (id: string, visible: boolean) => void, refreshLayer: (id: string) => void }} layerManager
 * @param {{ getMode: () => string, setMode: (mode: string, notify?: boolean) => void, showToast: (msg: string) => void, onModeChange: (fn: (mode: string) => void) => void }} navController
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
  /** @type {string | null} FeatureId de GeoServer cuando se está editando (ej. "puntos_interes.1") */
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

  function updateSubmitState() {
    const hasPoint = Boolean(selectedLonLat);
    const hasName = inputNombre.value.trim().length > 0;
    btnEditorSave.disabled = isSaving || !hasPoint || !hasName;
    btnEditorDelete.disabled = isSaving;
  }

  function resetFormToCreate() {
    editingFid = null;
    confirmDeleteInForm = false;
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
  }

  btnTabForm.addEventListener('click', () => {
    if (editorTab !== 'form') {
      resetFormToCreate();
      setEditorTab('form');
    }
  });
  btnTabList.addEventListener('click', () => setEditorTab('list'));

  // --- Cargar un elemento existente en modo edición (atributos + geometría movible) ---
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

    // Centrar suavemente en el elemento a editar
    view.animate({
      center: coord3857,
      zoom: Math.max(view.getZoom() || 8, 10),
      duration: 420,
    });
  }

  // --- Consultar lista actualizada de elementos guardados en PostGIS ---
  async function loadSavedFeatures() {
    const params = new URLSearchParams({
      service: 'WFS',
      version: '1.0.0',
      request: 'GetFeature',
      typeName: `${GEOSERVER_CONFIG.workspace}:${GEOSERVER_CONFIG.editableLayer}`,
      outputFormat: 'application/json',
      srsName: 'EPSG:4326',
      _t: String(Date.now()),
    });

    try {
      const res = await fetch(`${GEOSERVER_CONFIG.wfsUrl}?${params.toString()}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      savedFeatures = Array.isArray(data.features) ? data.features : [];
      savedCountEl.textContent = String(savedFeatures.length);
      // Mostrar "Puntos de interés" en el dashboard solo si tiene al menos 1 elemento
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
        savedListEl.innerHTML = `<div class="editor-empty">No se pudieron cargar los elementos desde GeoServer.</div>`;
      }
    }
  }

  async function deleteFeatureByFid(fid, label) {
    isSaving = true;
    updateSubmitState();
    try {
      const xml = buildWfsDeleteXml(fid);
      await sendWfsTransaction(xml, 'totalDeleted');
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
      console.error('Error al eliminar elemento WFS-T:', error);
      setFeedback('No se pudo eliminar el elemento en PostGIS.', true);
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
    // Mostrar los más recientes primero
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
          <span class="saved-item-name">${escapeXml(nombre)}</span>
        </div>
        <span class="saved-item-meta">${escapeXml(categoria)}${provincia ? ` · ${escapeXml(provincia)}` : ''}</span>
      `;

      const actions = document.createElement('div');
      actions.className = 'saved-item-actions';

      // Zoom al elemento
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

      // Editar elemento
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

      // Eliminar elemento (confirmación segura en 2 clics)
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

    const ticket = ++provinceTicket;
    const detected = await detectProvinceAtLonLat(lon, lat);
    if (ticket === provinceTicket && detected) {
      inputProvincia.value = detected;
    }

    if (!inputNombre.value.trim()) {
      inputNombre.focus();
    }
  });

  // --- Guardar (Insert o Update) en PostGIS vía GeoServer WFS-T ---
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
        const xmlBody = buildWfsUpdateXml(editingFid, {
          nombre,
          categoria,
          provincia,
          descripcion,
          lon,
          lat,
        });
        await sendWfsTransaction(xmlBody, 'totalUpdated');
        layerManager.refreshLayer(GEOSERVER_CONFIG.editableLayer);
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
        const xmlBody = buildWfsInsertXml({
          nombre,
          categoria,
          provincia,
          descripcion,
          creadoEn,
          lon,
          lat,
        });
        await sendWfsTransaction(xmlBody, 'totalInserted');
        layerManager.setLayerListed(GEOSERVER_CONFIG.editableLayer, true);
        layerManager.refreshLayer(GEOSERVER_CONFIG.editableLayer);
        navController.showToast(`«${nombre}» guardado en PostGIS`);
        resetFormToCreate();
        await loadSavedFeatures();
      }
    } catch (error) {
      console.error('Error en transacción WFS-T:', error);
      setFeedback(
        'No se pudo guardar en PostGIS. Verificá que GeoServer y PostGIS estén activos.',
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
