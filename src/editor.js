import VectorLayer from 'ol/layer/Vector';
import VectorSource from 'ol/source/Vector';
import Feature from 'ol/Feature';
import Point from 'ol/geom/Point';
import {toLonLat} from 'ol/proj';
import {Style, Fill, Stroke, Circle as CircleStyle} from 'ol/style';

import {GEOSERVER_CONFIG} from './config.js';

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
 * Construye el payload XML estándar OGC WFS-T 1.1.0 Insert para GeoServer -> PostGIS.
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
 * Configura la herramienta de ingreso de nuevos elementos (geometría + atributos)
 * en la capa vectorial PostGIS `puntos_interes` mediante GeoServer WFS-T.
 *
 * @param {import('ol/Map').default} map
 * @param {{ setLayerVisible: (id: string, visible: boolean) => void, refreshLayer: (id: string) => void }} layerManager
 * @param {{ getMode: () => string, setMode: (mode: string, notify?: boolean) => void, showToast: (msg: string) => void, onModeChange: (fn: (mode: string) => void) => void }} navController
 */
export function setupFeatureEditor(map, layerManager, navController) {
  // --- Referencias al DOM ---
  const btnDockAdd = document.getElementById('btn-add-feature');
  const editorPanel = document.getElementById('editor-panel');
  const btnEditorClose = document.getElementById('btn-editor-close');
  const editorForm = document.getElementById('editor-form');
  const coordsBox = document.getElementById('editor-coords-box');
  const coordsText = document.getElementById('editor-coords-text');
  const inputNombre = document.getElementById('editor-nombre');
  const selectCategoria = document.getElementById('editor-categoria');
  const inputProvincia = document.getElementById('editor-provincia');
  const inputDescripcion = document.getElementById('editor-descripcion');
  const editorFeedback = document.getElementById('editor-feedback');
  const btnEditorCancel = document.getElementById('btn-editor-cancel');
  const btnEditorSave = document.getElementById('btn-editor-save');

  // --- Capa temporal para el marcador borrador ---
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
  /** @type {[number, number] | null} [lon, lat] */
  let selectedLonLat = null;
  let isSaving = false;
  let provinceTicket = 0;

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
  }

  function clearDraft() {
    draftSource.clear();
    selectedLonLat = null;
    coordsBox.classList.remove('has-point');
    coordsText.textContent = 'Hacé clic en el mapa para ubicar el punto';
    editorForm.reset();
    setFeedback('');
    updateSubmitState();
  }

  // --- Sincronización con el controlador de modos ---
  navController.onModeChange((mode) => {
    const isAdd = mode === 'add-feature';
    editorPanel.hidden = !isAdd;

    if (btnDockAdd) {
      btnDockAdd.classList.toggle('is-active', isAdd);
      btnDockAdd.setAttribute('aria-pressed', String(isAdd));
    }

    if (isAdd) {
      layerManager.setLayerVisible(GEOSERVER_CONFIG.editableLayer, true);
      updateSubmitState();
    } else {
      draftSource.clear();
      selectedLonLat = null;
      coordsBox.classList.remove('has-point');
      coordsText.textContent = 'Hacé clic en el mapa para ubicar el punto';
      setFeedback('');
    }
  });

  if (btnDockAdd) {
    btnDockAdd.addEventListener('click', () => {
      const next = navController.getMode() === 'add-feature' ? 'pan' : 'add-feature';
      navController.setMode(next, next === 'add-feature');
    });
  }

  const closeEditor = () => {
    clearDraft();
    if (navController.getMode() === 'add-feature') {
      navController.setMode('pan');
    }
  };

  btnEditorClose.addEventListener('click', closeEditor);
  btnEditorCancel.addEventListener('click', closeEditor);

  inputNombre.addEventListener('input', updateSubmitState);
  selectCategoria.addEventListener('change', () => {
    draftLayer.changed();
  });

  // --- Ubicar punto haciendo clic en el mapa ---
  map.on('singleclick', async (event) => {
    if (navController.getMode() !== 'add-feature' || isSaving) return;

    const coord3857 = event.coordinate;
    const [lon, lat] = toLonLat(coord3857);
    selectedLonLat = [lon, lat];

    draftSource.clear();
    draftSource.addFeature(new Feature(new Point(coord3857)));

    coordsBox.classList.add('has-point');
    coordsText.textContent = `${lat.toFixed(5)}°, ${lon.toFixed(5)}°`;
    setFeedback('');
    updateSubmitState();

    // Autocompletar provincia desde PostGIS si el campo aún está vacío o fue autocompletado
    const ticket = ++provinceTicket;
    const detected = await detectProvinceAtLonLat(lon, lat);
    if (ticket === provinceTicket && detected) {
      inputProvincia.value = detected;
    }

    if (!inputNombre.value.trim()) {
      inputNombre.focus();
    }
  });

  // --- Guardar elemento en PostGIS vía GeoServer WFS-T ---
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

    isSaving = true;
    btnEditorSave.textContent = 'Guardando…';
    updateSubmitState();
    setFeedback('');

    try {
      const xmlBody = buildWfsInsertXml({
        nombre,
        categoria,
        provincia,
        descripcion,
        creadoEn,
        lon,
        lat,
      });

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

      const insertedMatch = responseText.match(/<[^>]*totalInserted[^>]*>(\d+)</i);
      const totalInserted = insertedMatch ? Number(insertedMatch[1]) : 0;

      if (totalInserted < 1) {
        throw new Error('GeoServer no confirmó la inserción del elemento.');
      }

      // Refrescar inmediatamente la capa WMS en el mapa sin caché
      layerManager.refreshLayer(GEOSERVER_CONFIG.editableLayer);
      navController.showToast(`«${nombre}» guardado en PostGIS`);

      // Limpiar borrador para permitir cargar otro elemento o salir
      clearDraft();
    } catch (error) {
      console.error('Error al insertar elemento WFS-T:', error);
      setFeedback(
        'No se pudo guardar en PostGIS. Verificá que GeoServer y PostGIS estén activos.',
        true
      );
    } finally {
      isSaving = false;
      btnEditorSave.textContent = 'Guardar en PostGIS';
      updateSubmitState();
    }
  });
}
