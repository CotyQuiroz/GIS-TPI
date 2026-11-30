import VectorTileLayer from 'ol/layer/VectorTile';
import VectorTileSource from 'ol/source/VectorTile';
import MVT from 'ol/format/MVT';
import {Style, Fill, Stroke} from 'ol/style';

const OPENFREEMAP_TILEJSON_URL = 'https://tiles.openfreemap.org/planet';

let sharedSource = null;
let tileJsonLoaded = false;

/**
 * Devuelve una fuente compartida VectorTile de OpenStreetMap (vía OpenFreeMap, sin API key)
 * para reutilizar caché de teselas entre el mapa principal y el minimapa.
 */
function getSharedOsmVectorSource() {
  if (!sharedSource) {
    sharedSource = new VectorTileSource({
      format: new MVT(),
      maxZoom: 14,
      wrapX: true,
      transition: 0,
      attributions:
        '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors &middot; <a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a>',
    });

    if (!tileJsonLoaded) {
      tileJsonLoaded = true;
      fetch(OPENFREEMAP_TILEJSON_URL)
        .then((res) => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return res.json();
        })
        .then((tj) => {
          if (Array.isArray(tj?.tiles) && tj.tiles.length > 0) {
            sharedSource.setUrls(tj.tiles);
          }
        })
        .catch((err) => {
          console.warn('No se pudo cargar TileJSON de OpenFreeMap:', err);
        });
    }
  }
  return sharedSource;
}

// --- Estilos pre-instanciados para renderizado 60fps sin etiquetas ni nombres ---
const waterStyle = new Style({
  fill: new Fill({color: '#aad3df'}),
  stroke: new Stroke({color: '#8dbac8', width: 0.6}),
  zIndex: 2,
});

const glacierStyle = new Style({
  fill: new Fill({color: '#eef5f8'}),
  zIndex: 1,
});

const vegetationStyle = new Style({
  fill: new Fill({color: 'rgba(202, 230, 181, 0.34)'}),
  zIndex: 1,
});

const urbanAreaStyle = new Style({
  fill: new Fill({color: 'rgba(226, 222, 214, 0.45)'}),
  zIndex: 1,
});

const riverWideStyle = new Style({
  stroke: new Stroke({color: '#aad3df', width: 1.5}),
  zIndex: 3,
});

const riverThinStyle = new Style({
  stroke: new Stroke({color: '#aad3df', width: 0.85}),
  zIndex: 3,
});

const majorRoadOutlineStyle = new Style({
  stroke: new Stroke({color: 'rgba(214, 208, 198, 0.72)', width: 1.15}),
  zIndex: 4,
});

const minorStreetOutlineStyle = new Style({
  stroke: new Stroke({color: 'rgba(255, 255, 255, 0.82)', width: 1.1}),
  zIndex: 4,
});

const buildingOutlineStyle = new Style({
  fill: new Fill({color: 'rgba(217, 208, 201, 0.45)'}),
  stroke: new Stroke({color: 'rgba(196, 184, 174, 0.65)', width: 0.5}),
  zIndex: 5,
});

const provinceBorderStyle = new Style({
  stroke: new Stroke({
    color: 'rgba(158, 123, 158, 0.72)',
    width: 1,
    lineDash: [5, 3],
  }),
  zIndex: 8,
});

const countryBorderStyles = [
  new Style({
    stroke: new Stroke({
      color: 'rgba(232, 213, 232, 0.65)',
      width: 3,
    }),
    zIndex: 9,
  }),
  new Style({
    stroke: new Stroke({
      color: '#9c6f9c',
      width: 1.35,
    }),
    zIndex: 10,
  }),
];

/**
 * Estilo cartográfico OSM limpio: solo costas, cuerpos de agua y contornos políticos/urbanos,
 * omitiendo por completo nombres de países/ciudades, escudos de rutas y puntos de interés.
 */
function cleanOsmStyle(feature, resolution) {
  const layer = feature.get('layer');

  // Ignorar todas las capas de texto, nombres, etiquetas e íconos
  if (
    layer === 'place' ||
    layer === 'poi' ||
    layer === 'transportation_name' ||
    layer === 'water_name' ||
    layer === 'mountain_peak' ||
    layer === 'aerodrome_label' ||
    layer === 'housenumber'
  ) {
    return null;
  }

  if (layer === 'water') {
    return waterStyle;
  }

  if (layer === 'waterway') {
    const cls = feature.get('class');
    if (cls === 'river') {
      return resolution < 220 ? riverWideStyle : riverThinStyle;
    }
    if (resolution < 65) {
      return riverThinStyle;
    }
    return null;
  }

  if (layer === 'landcover' || layer === 'park') {
    const cls = feature.get('class');
    if (cls === 'ice' || cls === 'glacier') return glacierStyle;
    if (layer === 'park' || cls === 'wood' || cls === 'grass') {
      return vegetationStyle;
    }
    return null;
  }

  if (layer === 'landuse') {
    const cls = feature.get('class');
    if (cls === 'residential' || cls === 'suburb' || cls === 'commercial') {
      return resolution < 350 ? urbanAreaStyle : null;
    }
    return null;
  }

  if (layer === 'transportation') {
    // En escalas continentales/nacionales solo mostrar contornos geográficos puros sin rutas
    if (resolution >= 160) return null;
    const cls = feature.get('class');
    if (cls === 'motorway' || cls === 'trunk' || cls === 'primary') {
      return majorRoadOutlineStyle;
    }
    if (
      resolution < 22 &&
      (cls === 'secondary' || cls === 'tertiary' || cls === 'minor' || cls === 'service')
    ) {
      return minorStreetOutlineStyle;
    }
    return null;
  }

  if (layer === 'building') {
    return resolution < 5 ? buildingOutlineStyle : null;
  }

  if (layer === 'boundary') {
    if (feature.get('maritime') === 1) return null;
    // Ignorar áreas protegidas o tierras especiales para dibujar únicamente límites políticos limpios
    if (feature.get('class')) return null;

    const adminLevel = feature.get('admin_level');
    if (adminLevel === 2) {
      return countryBorderStyles;
    }
    if (adminLevel === 4 && resolution < 2600) {
      return provinceBorderStyle;
    }
    return null;
  }

  return null;
}

/**
 * Crea una capa base VectorTile de OpenStreetMap limpia (solo contornos y geografía, sin nombres ni datos).
 * @param {{ visible?: boolean, zIndex?: number, id?: string }} [options]
 */
export function createCleanOsmLayer(options = {}) {
  const {visible = true, zIndex = 0, id = 'basemap-osm-clean'} = options;

  return new VectorTileLayer({
    background: '#f2efe9',
    source: getSharedOsmVectorSource(),
    style: cleanOsmStyle,
    declutter: false,
    preload: Infinity,
    visible,
    zIndex,
    properties: {id, isBasemap: true},
  });
}
