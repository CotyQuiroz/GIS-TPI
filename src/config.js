/**
 * Configuración inicial del mapa y conexión con GeoServer / PostGIS.
 */
export const INITIAL_VIEW = {
  // [longitud, latitud] en EPSG:4326 (Argentina)
  lonLat: [-63.6167, -38.4161],
  zoom: 4,
  minZoom: 2,
  maxZoom: 20,
  animationDuration: 300,
};

export const GEOSERVER_CONFIG = {
  // Endpoint WMS del workspace conectado a la base PostGIS "TPI" en Docker
  wmsUrl: 'http://localhost:8080/geoserver/TPI/wms',
  // Endpoint WFS global para consultas gráficas (GeoJSON por punto y rectángulo)
  wfsUrl: 'http://localhost:8080/geoserver/wfs',
  workspace: 'TPI',
  // Capas que se activan automáticamente al iniciar
  defaultVisibleLayers: ['provincias'],
};
