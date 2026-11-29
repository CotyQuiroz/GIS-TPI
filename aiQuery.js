const RAW_KEY = import.meta.env.VITE_GEMINI_API_KEY || '';
const API_KEY = RAW_KEY.trim().replace(/^['"]|['"]$/g, '');

const MODELS = ['gemini-3.5-flash-lite', 'gemini-2.5-flash'];

/**
 * Lista blanca estricta de las 47 capas reales publicadas en el workspace TPI de GeoServer / PostGIS.
 */
export const ALLOWED_LAYERS = new Set([
  'TPI:actividades_agropecuarias',
  'TPI:actividades_economicas',
  'TPI:complejo_de_energia_ene',
  'TPI:curso_de_agua_hid',
  'TPI:curvas_de_nivel',
  'TPI:edif_construcciones_turisticas',
  'TPI:edif_depor_y_esparcimiento',
  'TPI:edif_educacion',
  'TPI:edif_religiosos',
  'TPI:edificio_de_salud_ips',
  'TPI:edificio_de_seguridad_ips',
  'TPI:edificio_publico_ips',
  'TPI:edificios_ferroviarios',
  'TPI:ejido',
  'TPI:espejo_de_agua_hid',
  'TPI:estructuras_portuarias',
  'TPI:infraestructura_aeroportuaria_punto',
  'TPI:infraestructura_hidro',
  'TPI:isla',
  'TPI:limite_politico_administrativo_lim',
  'TPI:lineas_de_conduccion_ene',
  'TPI:localidades',
  'TPI:marcas_y_senales',
  'TPI:muro_embalse',
  'TPI:obra_de_comunicacion',
  'TPI:obra_portuaria',
  'TPI:otras_edificaciones',
  'TPI:pais_lim',
  'TPI:provincias',
  'TPI:puente_red_vial_puntos',
  'TPI:puntos_de_alturas_topograficas',
  'TPI:puntos_del_terreno',
  'TPI:puntos_interes',
  'TPI:red_ferroviaria',
  'TPI:red_vial',
  'TPI:salvado_de_obstaculo',
  'TPI:senalizaciones',
  'TPI:sue_congelado',
  'TPI:sue_consolidado',
  'TPI:sue_costero',
  'TPI:sue_hidromorfologico',
  'TPI:sue_no_consolidado',
  'TPI:veg_arborea',
  'TPI:veg_arbustiva',
  'TPI:veg_cultivos',
  'TPI:veg_hidrofila',
  'TPI:veg_suelo_desnudo',
  'TPI:vias_secundarias',
]);

const SYSTEM_PROMPT = `
Sos un asistente geográfico experto (PostGIS + GeoServer + OpenLayers) para la República Argentina (base PostGIS "TPI", esquema "public", todas las tablas tienen columna geométrica "geom" en SRID 4326).

TABLAS EN public.* (publicadas en GeoServer como "TPI:<tabla>"), COLUMNAS EXACTAS Y VALORES DE EJEMPLO REALES:
- provincias (TPI:provincias): id, prov, provincia (TEXT sin tildes en varios nombres: 'Buenos Aires', 'Catamarca', 'Chaco', 'Chubut', 'Ciudad de Buenos Aires', 'Cordoba', 'Corrientes', 'Entre Rios', 'Formosa', 'Islas Malvinas', 'Jujuy', 'La Pampa', 'La Rioja', 'Mendoza', 'Misiones', 'Neuquen', 'Rio Negro', 'Salta', 'San Juan', 'San Luis', 'Santa Cruz', 'Santa Fe', 'Santiago del Estero', 'Tierra del Fuego', 'Tucuman'), geom
- localidades (TPI:localidades): id, nombre (TEXT con tildes, ej. 'Resistencia', 'Presidencia Roque Sáenz Peña', 'Barranqueras', 'Córdoba'), tipo (ej. 'Capital de Provincia', 'Cabecera de Departamento', 'Localidad Simple', 'Lugar o Paraje'), provincia (ej. 'Chaco', 'Río Negro', 'Entre Ríos', 'Buenos Aires'), departamen (ej. 'San Fernando', 'Comandante Fernández'), canthab (BIGINT habitantes, ej. 274490, 76794, 30000), geom
- red_vial (TPI:red_vial): id, nro_ruta (TEXT, ej. '11', '16', '9', '40', '14', '89'), administra (TEXT: 'Nacional', 'Provincial', 'Vecinal'), revestimie (TEXT: 'Pavimentado', 'Consolidado', 'Tierra'), tipo (ej. 'Camino Pavimentado', 'Autopista con Camino Pavimentado Dual con Separador'), trafico, carriles, nombre, geom
- vias_secundarias (TPI:vias_secundarias): id, tipo, material, uso, geom
- red_ferroviaria (TPI:red_ferroviaria): id, nombre, clase, lin_ferr, trocha, electrific, administra, situacion, geom
- puente_red_vial_puntos (TPI:puente_red_vial_puntos): id, nombre, tipo (ej. 'Puentes Para toda Clase de Vehículos'), material, carriles, largo, geom  (NOTA: la capa de puentes se llama puente_red_vial_puntos, NO puentes)
- curso_de_agua_hid (TPI:curso_de_agua_hid): id, nombre (ej. 'Río Paraná', 'Río Bermejo', 'Río Salado', 'Río Uruguay'), tipo, regimen ('Permanente', 'Intermitente'), navegable ('Navegable', 'No Navegable'), cuenca, geom
- espejo_de_agua_hid (TPI:espejo_de_agua_hid): id, nombre, tipo ('Lago o Laguna Perenne', 'Lago o Laguna Intermitente'), regimen ('Permanente', 'Intermitente'), navegabili ('Navegable', 'No Navegable'), salinidad, uso, cuenca, geom
- ejido (TPI:ejido): id, nombre (ej. 'Resistencia'), tipo, departamen, provincia, geom
- isla (TPI:isla): id, nombre, tipo, geom
- pais_lim (TPI:pais_lim): id, nombre, sigla, poblacion, continente, geom
- limite_politico_administrativo_lim (TPI:limite_politico_administrativo_lim): id, nombre, tipo, administra, estado, claselim, geom
- infraestructura_aeroportuaria_punto (TPI:infraestructura_aeroportuaria_punto): id, nombre (ej. 'Aeródromo'), tipo, situacion, uso, geom
- edificios_ferroviarios, estructuras_portuarias, obra_portuaria, muro_embalse, infraestructura_hidro, senalizaciones: id, nombre, tipo, situacion, geom
- marcas_y_senales: id, nombre, tipo, cota, red, geom
- salvado_de_obstaculo, complejo_de_energia_ene, obra_de_comunicacion: id, nombre, tipo, geom
- lineas_de_conduccion_ene: id, nombre, tipo, empresa, geom
- edificio_de_salud_ips (TPI:edificio_de_salud_ips): id, nombre, tipo (ej. 'Hospital, Dispensario, Sala de Primeros Auxilios, Puesto Asistencial'), administra, geom  (NO tiene columna provincia; cruzá con public.provincias usando ST_Intersects)
- edif_educacion (TPI:edif_educacion): id, nombre, tipo (ej. 'Escuela Provincial'), administra, geom  (NO tiene columna provincia; cruzá con public.provincias usando ST_Intersects)
- edificio_de_seguridad_ips, edificio_publico_ips: id, nombre, tipo, administra, geom  (NO tienen columna provincia)
- edif_construcciones_turisticas, edif_depor_y_esparcimiento, otras_edificaciones: id, nombre, tipo, situacion, geom
- edif_religiosos: id, nombre, tipo, religion, situacion, geom
- curvas_de_nivel: id, tipo, cota, geom
- puntos_de_alturas_topograficas, puntos_del_terreno: id, nombre, tipo, cota, geom
- veg_arborea, veg_arbustiva, veg_cultivos, veg_hidrofila, veg_suelo_desnudo: id, tipo, detalle, geom
- sue_congelado, sue_consolidado, sue_costero, sue_hidromorfologico, sue_no_consolidado: id, tipo, detalle, geom
- actividades_agropecuarias, actividades_economicas: id, nombre, tipo, situacion, administra, geom
- puntos_interes (TPI:puntos_interes): id, nombre, categoria ('Turismo', 'Salud', 'Educación', 'Infraestructura', 'Ambiente', 'Transporte', 'Otro'), provincia, descripcion, geom

REGLA ANTI-ALUCINACIÓN DE CONTEOS:
- NUNCA inventes ni escribas cantidades de elementos, poblaciones ni kilómetros calculados en el campo "summary" (el sistema cuenta los resultados reales devueltos por PostGIS / GeoServer y los muestra aparte). En "summary" describí únicamente qué se está consultando en español claro y breve.

CUÁNDO ELEGIR CADA MODO:
1. Elegí "mode": "wfs_cql" para filtros sobre UNA SOLA tabla (por nombre, ruta, habitantes, régimen, provincia cuando la tabla tiene esa columna) o para activar capas enteras ("INCLUDE"):
   - "Mostrame la Ruta Nacional 11" -> layer: "TPI:red_vial", cql_filter: "administra ILIKE '%Nacional%' AND (nro_ruta = '11' OR nro_ruta ILIKE '11 -%' OR nro_ruta ILIKE '%- 11')"
   - "Localidades con más de 30.000 habitantes" -> layer: "TPI:localidades", cql_filter: "canthab > 30000"
   - "Buscá la localidad de Sáenz Peña" -> layer: "TPI:localidades", cql_filter: "(nombre ILIKE '%Sáenz Peña%' OR nombre ILIKE '%Saenz Pena%')"
   - En cql_filter usá SOLO sintaxis ECQL válida de GeoServer (NO uses SELECT, JOIN ni LIMIT en cql_filter).

2. Elegí "mode": "spatial_sql" SIEMPRE que haya:
   - Radios / buffers / distancias (ej. "en un radio de 10km de...", "a menos de 5km de...", "cerca de...")
   - Cruces espaciales entre 2 o más tablas (ej. "escuelas en Córdoba", "hospitales en Chaco", "puentes sobre el Río Paraná", "localidades en un radio de 10km de la ruta nacional 11 de Chaco")
   - Rankings con ORDER BY / LIMIT (ej. "las 5 ciudades más pobladas de Chaco")

REGLAS CRÍTICAS PARA "spatial_sql" (PostgreSQL / PostGIS):
- Solo SELECT o WITH ... SELECT de lectura, escrito en UNA SOLA LÍNEA (sin saltos de línea literales) y sin punto y coma (;).
- "sql" DEBE devolver la columna "geom" (SRID 4326) más columnas descriptivas (ej. id, nombre, tipo, departamen, provincia, canthab). NO uses ST_AsGeoJSON.
- Para buffers en metros (10 km = 10000), recordá que ST_Union y ST_Intersection SOLO aceptan geometry (NUNCA geography): primero recortá por provincia (si corresponde) y uní todos los tramos en UNA SOLA geometría dentro de un CTE usando ST_Union(...), luego calculá ST_Buffer(geom_unida::geography, METROS)::geometry en otro CTE, y finalmente cruzá con ST_Intersects (o usá SELECT DISTINCT ON (l.id) para jamás duplicar filas cuando hay múltiples tramos). Si la consulta menciona una provincia (ej. "de Chaco"), filtrá TANTO la ruta/río como las localidades dentro de esa provincia con ST_Intersects contra public.provincias.
- Opcionalmente en "context_sql" devolvé un SELECT con columna "geom" para dibujar el buffer y la geometría de referencia en el mapa.
- Siempre incluí variantes con y sin tilde en ILIKE (ej. '%Sáenz Peña%' OR '%Saenz Pena%', '%Córdoba%' OR '%Cordoba%', '%Río Negro%' OR '%Rio Negro%').

FORMATO JSON OBLIGATORIO:
Si mode = "wfs_cql":
{
  "mode": "wfs_cql",
  "summary": "Descripción breve en español sin números inventados",
  "queries": [
    {
      "layer": "TPI:nombre_exacto_capa",
      "cql_filter": "filtro ECQL válido o INCLUDE",
      "activate_layer": true
    }
  ]
}

Si mode = "spatial_sql":
{
  "mode": "spatial_sql",
  "summary": "Descripción breve en español sin números inventados",
  "activate_layers": [],
  "sql": "WITH ... SELECT ..., geom FROM ...",
  "context_sql": "WITH ... SELECT geom FROM ... (opcional)"
}
`;

function parseGeminiJson(rawText) {
  try {
    return JSON.parse(rawText);
  } catch {
    const sanitized = rawText.replace(/"(?:\\.|[^"\\])*"/gs, (match) =>
      match.replace(/\r/g, '').replace(/\n/g, '\\n').replace(/\t/g, '\\t')
    );
    return JSON.parse(sanitized);
  }
}

/**
 * Traduce una consulta en lenguaje natural a un plan espacial determinístico (temperature: 0).
 *
 * @param {string} userQuestion
 * @param {Array<{role: 'user' | 'model', text: string}>} [history]
 */
export async function translateQueryToSpatialPlan(userQuestion, history = []) {
  if (!API_KEY) {
    throw new Error(
      'Falta configurar VITE_GEMINI_API_KEY en el archivo .env (reiniciá npm start luego de guardarlo).'
    );
  }

  const contents = [
    ...history.slice(-6).map((turn) => ({
      role: turn.role,
      parts: [{text: turn.text}],
    })),
    {
      role: 'user',
      parts: [{text: userQuestion}],
    },
  ];

  let lastError = null;

  for (const model of MODELS) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${API_KEY}`;

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          systemInstruction: {parts: [{text: SYSTEM_PROMPT}]},
          contents,
          generationConfig: {
            responseMimeType: 'application/json',
            temperature: 0,
          },
        }),
      });

      const data = await response.json();
      if (!response.ok) {
        lastError = new Error(
          data.error?.message || `Error HTTP ${response.status} en Gemini`
        );
        continue;
      }

      const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!rawText) {
        throw new Error('Gemini no devolvió contenido.');
      }

      const rawParsed = parseGeminiJson(rawText);
      const parsed = Array.isArray(rawParsed) ? rawParsed[0] || {} : rawParsed;

      if (parsed.mode === 'spatial_sql' && parsed.sql) {
        return {
          mode: 'spatial_sql',
          summary: parsed.summary || 'Análisis espacial ejecutado.',
          activate_layers: Array.isArray(parsed.activate_layers)
            ? parsed.activate_layers
            : [],
          sql: String(parsed.sql).trim(),
          context_sql: parsed.context_sql ? String(parsed.context_sql).trim() : '',
        };
      }

      const queries = Array.isArray(parsed.queries)
        ? parsed.queries
        : parsed.layer
          ? [
              {
                layer: parsed.layer,
                cql_filter: parsed.cql_filter || 'INCLUDE',
                activate_layer: true,
              },
            ]
          : [];

      return {
        mode: 'wfs_cql',
        summary: parsed.summary || 'Consulta procesada.',
        queries,
      };
    } catch (err) {
      lastError = err;
    }
  }

  throw lastError || new Error('No se pudo conectar con Gemini.');
}

export const translateQueryToCQL = translateQueryToSpatialPlan;
