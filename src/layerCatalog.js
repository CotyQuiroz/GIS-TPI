/**
 * Catálogo temático, nombres legibles y orden de dibujo (zIndex)
 * para las capas PostGIS publicadas en GeoServer.
 *
 * Orden de dibujo:
 * - Polígonos: zIndex 10-15 (debajo)
 * - Líneas:    zIndex 20-25 (medio)
 * - Puntos:    zIndex 30-35 (arriba)
 *
 * Si agregás nuevas tablas en pgAdmin y las publicás en GeoServer,
 * aparecerán automáticamente en "Otras capas" sin tocar código.
 */

export const LAYER_CATEGORIES = [
  {id: 'usuario', label: 'Capas editables', color: '#ef4444'},
  {id: 'limites', label: 'Límites y División Política', color: '#3b82f6'},
  {id: 'hidrografia', label: 'Hidrografía', color: '#06b6d4'},
  {id: 'transporte', label: 'Transporte y Vialidad', color: '#f59e0b'},
  {id: 'edificaciones', label: 'Edificaciones e Infraestructura', color: '#8b5cf6'},
  {id: 'relieve', label: 'Relieve, Suelos y Vegetación', color: '#10b981'},
  {id: 'economia', label: 'Actividades Económicas', color: '#ec4899'},
  {id: 'otras', label: 'Otras capas', color: '#64748b'},
];

const LAYER_META = {
  // Capas editables (PostGIS WFS-T)
  puntos_interes: {label: 'Puntos de interés', category: 'usuario', zIndex: 40},

  // Límites y División Política
  pais_lim: {label: 'Límite nacional', category: 'limites', zIndex: 10},
  provincias: {label: 'Provincias', category: 'limites', zIndex: 11},
  ejido: {label: 'Ejidos urbanos', category: 'limites', zIndex: 13},
  isla: {label: 'Islas', category: 'limites', zIndex: 12},
  limite_politico_administrativo_lim: {
    label: 'Límites político-administrativos',
    category: 'limites',
    zIndex: 22,
  },
  localidades: {label: 'Localidades', category: 'limites', zIndex: 34},

  // Hidrografía
  espejo_de_agua_hid: {label: 'Espejos de agua', category: 'hidrografia', zIndex: 14},
  curso_de_agua_hid: {label: 'Cursos de agua', category: 'hidrografia', zIndex: 21},
  muro_embalse: {label: 'Muros y embalses', category: 'hidrografia', zIndex: 23},
  infraestructura_hidro: {label: 'Infraestructura hídrica', category: 'hidrografia', zIndex: 31},

  // Transporte y Vialidad
  red_vial: {label: 'Red vial principal', category: 'transporte', zIndex: 24},
  vias_secundarias: {label: 'Vías secundarias', category: 'transporte', zIndex: 23},
  red_ferroviaria: {label: 'Red ferroviaria', category: 'transporte', zIndex: 24},
  puente_red_vial_puntos: {label: 'Puentes viales', category: 'transporte', zIndex: 32},
  salvado_de_obstaculo: {label: 'Salvados de obstáculo', category: 'transporte', zIndex: 31},
  infraestructura_aeroportuaria_punto: {
    label: 'Aeropuertos y aeródromos',
    category: 'transporte',
    zIndex: 33,
  },
  estructuras_portuarias: {label: 'Estructuras portuarias', category: 'transporte', zIndex: 32},
  obra_portuaria: {label: 'Obras portuarias', category: 'transporte', zIndex: 32},
  edificios_ferroviarios: {label: 'Estaciones y edif. ferroviarios', category: 'transporte', zIndex: 32},
  senalizaciones: {label: 'Señalizaciones', category: 'transporte', zIndex: 30},
  marcas_y_senales: {label: 'Marcas y señales', category: 'transporte', zIndex: 30},

  // Edificaciones e Infraestructura
  edificio_de_salud_ips: {label: 'Edificios de salud', category: 'edificaciones', zIndex: 33},
  edif_educacion: {label: 'Edificios de educación', category: 'edificaciones', zIndex: 33},
  edificio_de_seguridad_ips: {label: 'Edificios de seguridad', category: 'edificaciones', zIndex: 33},
  edificio_publico_ips: {label: 'Edificios públicos', category: 'edificaciones', zIndex: 32},
  edif_construcciones_turisticas: {
    label: 'Construcciones turísticas',
    category: 'edificaciones',
    zIndex: 31,
  },
  edif_depor_y_esparcimiento: {
    label: 'Deportes y esparcimiento',
    category: 'edificaciones',
    zIndex: 31,
  },
  edif_religiosos: {label: 'Edificios religiosos', category: 'edificaciones', zIndex: 31},
  otras_edificaciones: {label: 'Otras edificaciones', category: 'edificaciones', zIndex: 30},
  complejo_de_energia_ene: {label: 'Complejos de energía', category: 'edificaciones', zIndex: 32},
  lineas_de_conduccion_ene: {
    label: 'Líneas de conducción eléctrica',
    category: 'edificaciones',
    zIndex: 22,
  },
  obra_de_comunicacion: {label: 'Obras de comunicación', category: 'edificaciones', zIndex: 31},

  // Relieve, Suelos y Vegetación
  curvas_de_nivel: {label: 'Curvas de nivel', category: 'relieve', zIndex: 20},
  puntos_de_alturas_topograficas: {
    label: 'Alturas topográficas',
    category: 'relieve',
    zIndex: 30,
  },
  puntos_del_terreno: {label: 'Puntos del terreno', category: 'relieve', zIndex: 30},
  sue_congelado: {label: 'Suelo congelado / glaciares', category: 'relieve', zIndex: 12},
  sue_consolidado: {label: 'Suelo consolidado', category: 'relieve', zIndex: 12},
  sue_costero: {label: 'Suelo costero', category: 'relieve', zIndex: 12},
  sue_hidromorfologico: {label: 'Suelo hidromorfológico', category: 'relieve', zIndex: 12},
  sue_no_consolidado: {label: 'Suelo no consolidado', category: 'relieve', zIndex: 12},
  veg_arborea: {label: 'Vegetación arbórea', category: 'relieve', zIndex: 13},
  veg_arbustiva: {label: 'Vegetación arbustiva', category: 'relieve', zIndex: 13},
  veg_cultivos: {label: 'Cultivos', category: 'relieve', zIndex: 13},
  veg_hidrofila: {label: 'Vegetación hidrófila', category: 'relieve', zIndex: 13},
  veg_suelo_desnudo: {label: 'Suelo desnudo', category: 'relieve', zIndex: 12},

  // Actividades Económicas
  actividades_agropecuarias: {
    label: 'Actividades agropecuarias',
    category: 'economia',
    zIndex: 32,
  },
  actividades_economicas: {
    label: 'Actividades económicas',
    category: 'economia',
    zIndex: 32,
  },
};

/**
 * Visibilidad progresiva de las capas de líneas y polígonos más pesadas según el zoom:
 * con zoom alejado solo se dibujan los elementos principales y al acercarse se suman los demás.
 * Así GeoServer no dibuja cientos de miles de líneas que a esa escala no se distinguen
 * (medido: 8 capas juntas a escala país pasan de ~2,7 s a ~0,5 s por imagen).
 * Cada nivel aplica el filtro CQL mientras el zoom (de OpenLayers) sea menor que `belowZoom`.
 */
const GENERIC_WATER_NAMES = "'Arroyo','Acequia O Zanja','Canal De Riego','Quebrada'";

const ZOOM_FILTERS = {
  // Rutas: nacionales → + provinciales → + vecinales
  red_vial: [
    {belowZoom: 7.5, cql: "administra IN ('Nacional','Internacional')"},
    {belowZoom: 10, cql: "administra IN ('Nacional','Internacional','Provincial')"},
  ],
  vias_secundarias: [{belowZoom: 11, cql: 'EXCLUDE'}],
  // Cursos de agua: ríos → permanentes con nombre propio → todos (87.000 tramos)
  curso_de_agua_hid: [
    {belowZoom: 6, cql: "nombre LIKE 'Río %'"},
    {
      belowZoom: 8.5,
      cql: `regimen = 'Permanente' AND nombre IS NOT NULL AND nombre NOT IN (${GENERIC_WATER_NAMES})`,
    },
  ],
  // Espejos de agua: lagos y lagunas perennes → todos (incluye bañados e intermitentes)
  espejo_de_agua_hid: [{belowZoom: 7, cql: "tipo = 'Lago o Laguna Perenne'"}],
  // Curvas de nivel (120.000 líneas): solo con zoom cercano
  curvas_de_nivel: [{belowZoom: 8.5, cql: 'EXCLUDE'}],
};

/**
 * Filtro CQL a aplicar a una capa en el zoom actual, o null si se muestra completa.
 * @param {string} layerId
 * @param {number} zoom
 */
export function getZoomFilter(layerId, zoom) {
  const tiers = ZOOM_FILTERS[layerId];
  if (!tiers) return null;
  const tier = tiers.find((t) => zoom < t.belowZoom);
  return tier ? tier.cql : null;
}

function prettifyName(name) {
  const clean = name.replace(/^.*:/, '').replace(/_/g, ' ').trim();
  if (!clean) return name;
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

/**
 * Devuelve metadatos amigables para una capa WMS por su nombre.
 * @param {string} rawName
 * @param {string} [rawTitle]
 */
export function getLayerMetadata(rawName, rawTitle) {
  const shortName = rawName.includes(':') ? rawName.split(':')[1] : rawName;
  const known = LAYER_META[shortName];
  if (known) {
    return {
      shortName,
      ...known,
    };
  }
  return {
    shortName,
    label: prettifyName(rawTitle || shortName),
    category: 'otras',
    zIndex: 25,
  };
}
