import os from 'node:os';
import path from 'node:path';
import {defineConfig, loadEnv} from 'vite';
import pg from 'pg';

const {Pool} = pg;

const PUNTOS_INTERES_SLD = `<?xml version="1.0" encoding="UTF-8"?>
<StyledLayerDescriptor version="1.0.0"
  xmlns="http://www.opengis.net/sld"
  xmlns:ogc="http://www.opengis.net/ogc"
  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <NamedLayer>
    <Name>puntos_interes</Name>
    <UserStyle>
      <Title>Puntos de interés por categoría</Title>
      <FeatureTypeStyle>
        <Rule>
          <Name>Turismo</Name>
          <Title>Turismo</Title>
          <ogc:Filter><ogc:PropertyIsEqualTo><ogc:PropertyName>categoria</ogc:PropertyName><ogc:Literal>Turismo</ogc:Literal></ogc:PropertyIsEqualTo></ogc:Filter>
          <PointSymbolizer><Graphic><Mark><WellKnownName>circle</WellKnownName><Fill><CssParameter name="fill">#f59e0b</CssParameter></Fill><Stroke><CssParameter name="stroke">#ffffff</CssParameter><CssParameter name="stroke-width">2</CssParameter></Stroke></Mark><Size>12</Size></Graphic></PointSymbolizer>
        </Rule>
        <Rule>
          <Name>Salud</Name>
          <Title>Salud</Title>
          <ogc:Filter><ogc:PropertyIsEqualTo><ogc:PropertyName>categoria</ogc:PropertyName><ogc:Literal>Salud</ogc:Literal></ogc:PropertyIsEqualTo></ogc:Filter>
          <PointSymbolizer><Graphic><Mark><WellKnownName>circle</WellKnownName><Fill><CssParameter name="fill">#ef4444</CssParameter></Fill><Stroke><CssParameter name="stroke">#ffffff</CssParameter><CssParameter name="stroke-width">2</CssParameter></Stroke></Mark><Size>12</Size></Graphic></PointSymbolizer>
        </Rule>
        <Rule>
          <Name>Educacion</Name>
          <Title>Educación</Title>
          <ogc:Filter><ogc:PropertyIsEqualTo><ogc:PropertyName>categoria</ogc:PropertyName><ogc:Literal>Educación</ogc:Literal></ogc:PropertyIsEqualTo></ogc:Filter>
          <PointSymbolizer><Graphic><Mark><WellKnownName>circle</WellKnownName><Fill><CssParameter name="fill">#3b82f6</CssParameter></Fill><Stroke><CssParameter name="stroke">#ffffff</CssParameter><CssParameter name="stroke-width">2</CssParameter></Stroke></Mark><Size>12</Size></Graphic></PointSymbolizer>
        </Rule>
        <Rule>
          <Name>Infraestructura</Name>
          <Title>Infraestructura</Title>
          <ogc:Filter><ogc:PropertyIsEqualTo><ogc:PropertyName>categoria</ogc:PropertyName><ogc:Literal>Infraestructura</ogc:Literal></ogc:PropertyIsEqualTo></ogc:Filter>
          <PointSymbolizer><Graphic><Mark><WellKnownName>circle</WellKnownName><Fill><CssParameter name="fill">#8b5cf6</CssParameter></Fill><Stroke><CssParameter name="stroke">#ffffff</CssParameter><CssParameter name="stroke-width">2</CssParameter></Stroke></Mark><Size>12</Size></Graphic></PointSymbolizer>
        </Rule>
        <Rule>
          <Name>Ambiente</Name>
          <Title>Ambiente</Title>
          <ogc:Filter><ogc:PropertyIsEqualTo><ogc:PropertyName>categoria</ogc:PropertyName><ogc:Literal>Ambiente</ogc:Literal></ogc:PropertyIsEqualTo></ogc:Filter>
          <PointSymbolizer><Graphic><Mark><WellKnownName>circle</WellKnownName><Fill><CssParameter name="fill">#10b981</CssParameter></Fill><Stroke><CssParameter name="stroke">#ffffff</CssParameter><CssParameter name="stroke-width">2</CssParameter></Stroke></Mark><Size>12</Size></Graphic></PointSymbolizer>
        </Rule>
        <Rule>
          <Name>Transporte</Name>
          <Title>Transporte</Title>
          <ogc:Filter><ogc:PropertyIsEqualTo><ogc:PropertyName>categoria</ogc:PropertyName><ogc:Literal>Transporte</ogc:Literal></ogc:PropertyIsEqualTo></ogc:Filter>
          <PointSymbolizer><Graphic><Mark><WellKnownName>circle</WellKnownName><Fill><CssParameter name="fill">#06b6d4</CssParameter></Fill><Stroke><CssParameter name="stroke">#ffffff</CssParameter><CssParameter name="stroke-width">2</CssParameter></Stroke></Mark><Size>12</Size></Graphic></PointSymbolizer>
        </Rule>
        <Rule>
          <Name>Otro</Name>
          <Title>Otro</Title>
          <ElseFilter/>
          <PointSymbolizer><Graphic><Mark><WellKnownName>circle</WellKnownName><Fill><CssParameter name="fill">#2c2c2e</CssParameter></Fill><Stroke><CssParameter name="stroke">#ffffff</CssParameter><CssParameter name="stroke-width">2</CssParameter></Stroke></Mark><Size>12</Size></Graphic></PointSymbolizer>
        </Rule>
      </FeatureTypeStyle>
    </UserStyle>
  </NamedLayer>
</StyledLayerDescriptor>`;

const FORBIDDEN_SQL_REGEX =
  /\b(insert|update|delete|drop|alter|truncate|create|grant|revoke|copy|pg_sleep|execute|call|do)\b/i;

function sanitizeSelectSql(rawSql) {
  if (!rawSql || typeof rawSql !== 'string') {
    throw new Error('Consulta SQL vacía.');
  }
  const cleaned = rawSql.trim().replace(/;+\s*$/, '').trim();
  if (!/^(select|with)\b/i.test(cleaned)) {
    throw new Error('Solo se permiten consultas SELECT o WITH de lectura.');
  }
  if (cleaned.includes(';')) {
    throw new Error('No se permiten múltiples sentencias SQL.');
  }
  if (FORBIDDEN_SQL_REGEX.test(cleaned)) {
    throw new Error('La consulta contiene palabras clave no permitidas.');
  }
  return cleaned;
}

function quoteIdent(ident) {
  return `"${String(ident).replace(/"/g, '""')}"`;
}

async function runTabularMetricsSql(client, selectSql, maxRows = 25) {
  const safeSql = sanitizeSelectSql(selectSql);
  const probe = await client.query(`SELECT * FROM (${safeSql}) AS _mprobe LIMIT 0`);
  const nonGeomCols = probe.fields
    .map((f) => f.name)
    .filter((name) => !/^(geom|the_geom|geometry)$/i.test(name));

  if (nonGeomCols.length === 0) {
    return {columns: [], rows: []};
  }

  const colList = nonGeomCols.map((c) => `_mrow.${quoteIdent(c)}`).join(', ');
  const res = await client.query(
    `SELECT ${colList} FROM (${safeSql}) AS _mrow LIMIT ${Number(maxRows)}`
  );
  return {
    columns: nonGeomCols,
    rows: res.rows || [],
  };
}

async function runSqlAsGeoJSON(client, selectSql, maxRows = 800) {
  const safeSql = sanitizeSelectSql(selectSql);
  const emptyCollection = {
    type: 'FeatureCollection',
    totalFeatures: 0,
    features: [],
  };

  const probe = await client.query(`SELECT * FROM (${safeSql}) AS _probe LIMIT 0`);
  const geomField = probe.fields.find((f) => f.name.toLowerCase() === 'geom');

  // Si la consulta es puramente matemática/tabular sin columna geom, devolver métricas sin fallar
  if (!geomField) {
    const fallbackMetrics = await runTabularMetricsSql(client, safeSql, 25);
    return {geojson: emptyCollection, fallbackMetrics};
  }

  const geomCol = quoteIdent(geomField.name);
  const wrapped = `
    WITH _ai_raw AS (
      ${safeSql}
    ),
    _ai_limited AS (
      SELECT * FROM _ai_raw LIMIT ${Number(maxRows)}
    )
    SELECT json_build_object(
      'type', 'FeatureCollection',
      'totalFeatures', (SELECT COUNT(*)::int FROM _ai_raw),
      'features', COALESCE(
        json_agg(
          json_build_object(
            'type', 'Feature',
            'geometry', ST_AsGeoJSON(
              CASE
                WHEN ST_SRID(_ai_limited.${geomCol}) = 0 THEN ST_SetSRID(_ai_limited.${geomCol}, 4326)
                WHEN ST_SRID(_ai_limited.${geomCol}) <> 4326 THEN ST_Transform(_ai_limited.${geomCol}, 4326)
                ELSE _ai_limited.${geomCol}
              END
            )::json,
            'properties', to_jsonb(_ai_limited) - '${geomField.name.replace(/'/g, "''")}'
          )
        ) FILTER (WHERE _ai_limited.${geomCol} IS NOT NULL AND NOT ST_IsEmpty(_ai_limited.${geomCol})),
        '[]'::json
      )
    ) AS geojson
    FROM _ai_limited;
  `;

  const result = await client.query(wrapped);
  return {
    geojson: result.rows[0]?.geojson || emptyCollection,
    fallbackMetrics: null,
  };
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let rawBody = '';
    req.on('data', (chunk) => {
      rawBody += chunk;
      if (rawBody.length > 100_000) {
        req.destroy();
        reject(new Error('Payload demasiado grande.'));
      }
    });
    req.on('end', () => {
      try {
        resolve(rawBody ? JSON.parse(rawBody) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, data) {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(data));
}

/**
 * Plugin backend de Vite que:
 * 1. Detecta automáticamente el puerto de PostGIS en Docker (5433 o 5432) y la base TPI
 * 2. Crea automáticamente `public.puntos_interes` y la publica con su simbología SLD en GeoServer
 *    para que funcione en la computadora de cualquier compañero sin pasos manuales
 * 3. Expone `/api/puntos-interes` (CRUD directo en PostGIS) y `/api/spatial-sql` (consultas IA READ ONLY)
 */
function postgisBackendPlugin(env) {
  const host = env.PGHOST || process.env.PGHOST || 'localhost';
  const user = env.PGUSER || process.env.PGUSER || 'postgres';
  const password = env.PGPASSWORD || process.env.PGPASSWORD || 'postgres';
  const explicitPort = env.PGPORT || process.env.PGPORT;
  const explicitDb = env.PGDATABASE || process.env.PGDATABASE;

  const gsRestUrl = 'http://localhost:8080/geoserver/rest';
  const gsAuth = `Basic ${Buffer.from('admin:geoserver').toString('base64')}`;

  /** @type {pg.Pool | null} */
  let activePool = null;
  let activeDbName = 'TPI';
  let geoServerPublished = false;
  let initPromise = null;

  /** @type {Map<string, Buffer>} */
  const binaryPointsCache = new Map();
  /** @type {Map<string, any[]>} */
  const provinceCountsCache = new Map();
  /** @type {Map<number, {provId: number, provincia: string, x: number, y: number, extent: number[]}> | null} */
  let cachedProvincesMap = null;
  /** @type {Set<string> | null} */
  let cachedPointTableSet = null;

  function lonLatToMercator(lonRaw, latRaw) {
    const DEG2RAD = Math.PI / 180;
    const R = 6378137;
    const lon = Number(lonRaw);
    const lat = Math.max(-85.05112878, Math.min(85.05112878, Number(latRaw)));
    return [
      lon * DEG2RAD * R,
      Math.log(Math.tan(Math.PI / 4 + (lat * DEG2RAD) / 2)) * R,
    ];
  }

  async function getProvincesCatalogMap(pool) {
    if (cachedProvincesMap) return cachedProvincesMap;
    const res = await pool.query(`
      SELECT
        id,
        provincia,
        ST_X((ST_MaximumInscribedCircle(geom)).center) AS cx,
        ST_Y((ST_MaximumInscribedCircle(geom)).center) AS cy,
        ST_XMin(geom) AS minx,
        ST_YMin(geom) AS miny,
        ST_XMax(geom) AS maxx,
        ST_YMax(geom) AS maxy
      FROM public.provincias
      WHERE geom IS NOT NULL
      ORDER BY id ASC
    `);
    const map = new Map();
    for (const r of res.rows) {
      const [x, y] = lonLatToMercator(r.cx, r.cy);
      const [minX, minY] = lonLatToMercator(r.minx, r.miny);
      const [maxX, maxY] = lonLatToMercator(r.maxx, r.maxy);
      map.set(Number(r.id), {
        provId: Number(r.id),
        provincia: String(r.provincia || '').trim(),
        x,
        y,
        extent: [minX, minY, maxX, maxY],
      });
    }
    cachedProvincesMap = map;
    return map;
  }

  async function computeLayerProvinceSummary(pool, rawLayer) {
    const provMap = await getProvincesCatalogMap(pool);
    const safeTable = quoteIdent(rawLayer);

    const totalRes = await pool.query(
      `SELECT COUNT(*)::int AS c FROM public.${safeTable} WHERE geom IS NOT NULL AND NOT ST_IsEmpty(geom)`
    );
    const totalCount = totalRes.rows[0]?.c || 0;
    if (totalCount === 0) return [];

    let countRows;
    if (totalCount <= 3500) {
      // Tablas chicas/medianas (puertos, balizas, salud, puntos_interes, etc.): asignación 100% exacta incluyendo puntos costeros
      const q = await pool.query(`
        SELECT pr.id AS prov_id, COUNT(*)::int AS cnt
        FROM public.${safeTable} pt
        CROSS JOIN LATERAL (
          SELECT p.id
          FROM public.provincias p
          ORDER BY p.geom <-> pt.geom
          LIMIT 1
        ) pr
        WHERE pt.geom IS NOT NULL AND NOT ST_IsEmpty(pt.geom)
        GROUP BY pr.id
      `);
      countRows = q.rows;
    } else if (totalCount <= 15000) {
      // Tablas de ~4k-15k (ej. localidades, marcas_y_senales, puente_red_vial_puntos): GIST + rescate costero exacto
      const q = await pool.query(`
        WITH hits AS (
          SELECT DISTINCT ON (pt.ctid) pt.ctid AS rid, p.id AS prov_id
          FROM public.provincias p
          JOIN public.${safeTable} pt ON ST_Intersects(p.geom, pt.geom)
        ),
        missed_rids AS (
          SELECT ctid AS rid FROM public.${safeTable} WHERE geom IS NOT NULL AND NOT ST_IsEmpty(geom)
          EXCEPT
          SELECT rid FROM hits
        ),
        nearest_hits AS (
          SELECT (
            SELECT p.id FROM public.provincias p
            ORDER BY p.geom <-> pt.geom LIMIT 1
          ) AS prov_id
          FROM missed_rids m
          JOIN public.${safeTable} pt ON pt.ctid = m.rid
        ),
        all_assigned AS (
          SELECT prov_id FROM hits
          UNION ALL
          SELECT prov_id FROM nearest_hits WHERE prov_id IS NOT NULL
        )
        SELECT prov_id, COUNT(*)::int AS cnt FROM all_assigned GROUP BY prov_id
      `);
      countRows = q.rows;
    } else {
      // Tablas masivas (>15k, ej. otras_edificaciones con 96k): escaneo directo por índice GIST
      const q = await pool.query(`
        SELECT p.id AS prov_id, COUNT(*)::int AS cnt
        FROM public.provincias p
        JOIN public.${safeTable} pt ON ST_Intersects(p.geom, pt.geom)
        GROUP BY p.id
      `);
      countRows = q.rows;
    }

    const out = [];
    for (const r of countRows) {
      const cnt = Number(r.cnt) || 0;
      if (cnt <= 0) continue;
      const meta = provMap.get(Number(r.prov_id));
      if (!meta) continue;
      out.push({
        provId: meta.provId,
        provincia: meta.provincia,
        count: cnt,
        x: meta.x,
        y: meta.y,
        extent: meta.extent,
      });
    }
    out.sort((a, b) => b.count - a.count);
    return out;
  }

  async function getPointTablesSet(pool) {
    const res = await pool.query(`
      SELECT f_table_name AS tbl
      FROM geometry_columns
      WHERE f_table_schema = 'public'
        AND UPPER(type) IN ('POINT', 'MULTIPOINT')
      ORDER BY f_table_name ASC
    `);
    cachedPointTableSet = new Set(res.rows.map((r) => r.tbl));
    return cachedPointTableSet;
  }

  function encodeRowsToMercatorBuffer(rows) {
    const buf = new Float32Array(rows.length * 2);
    const DEG2RAD = Math.PI / 180;
    const R = 6378137;
    let outIdx = 0;
    for (let i = 0; i < rows.length; i++) {
      const lon = Number(rows[i].x);
      const latRaw = Number(rows[i].y);
      if (!Number.isFinite(lon) || !Number.isFinite(latRaw)) continue;
      const lat = Math.max(-85.05112878, Math.min(85.05112878, latRaw));
      buf[outIdx++] = lon * DEG2RAD * R;
      buf[outIdx++] = Math.log(Math.tan(Math.PI / 4 + (lat * DEG2RAD) / 2)) * R;
    }
    const trimmed = outIdx === buf.length ? buf : buf.subarray(0, outIdx);
    return Buffer.from(trimmed.buffer, trimmed.byteOffset, trimmed.byteLength);
  }

  async function probeCandidate(port, database) {
    const testPool = new Pool({
      host,
      port,
      database,
      user,
      password,
      max: 5,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 2500,
    });
    try {
      const client = await testPool.connect();
      try {
        await client.query('SELECT PostGIS_Version()');
        return testPool;
      } finally {
        client.release();
      }
    } catch {
      await testPool.end().catch(() => {});
      return null;
    }
  }

  async function ensureEditableTableInPostgis(pool) {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS public.puntos_interes (
        id SERIAL PRIMARY KEY,
        nombre VARCHAR(150) NOT NULL,
        categoria VARCHAR(80) NOT NULL DEFAULT 'Otro',
        provincia VARCHAR(100),
        descripcion TEXT,
        creado_en VARCHAR(32),
        geom geometry(Point, 4326) NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_puntos_interes_geom
        ON public.puntos_interes USING GIST (geom);
    `);
  }

  async function ensurePublishedInGeoServer(dbName) {
    if (geoServerPublished) return true;
    const jsonHeaders = {
      Authorization: gsAuth,
      'Content-Type': 'application/json; charset=utf-8',
      Accept: 'application/json',
    };

    try {
      // 1. Verificar si TPI:puntos_interes ya existe en GeoServer
      const checkRes = await fetch(`${gsRestUrl}/layers/TPI:puntos_interes.json`, {
        headers: {Authorization: gsAuth, Accept: 'application/json'},
        signal: AbortSignal.timeout(3000),
      });
      if (checkRes.ok) {
        geoServerPublished = true;
        return true;
      }

      // 2. Asegurar workspace TPI
      await fetch(`${gsRestUrl}/workspaces`, {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({workspace: {name: 'TPI'}}),
      });

      // 3. Buscar datastore PostGIS existente en TPI o crear tpi_postgis_store
      let datastoreName = 'tpi_postgis_store';
      const dsRes = await fetch(`${gsRestUrl}/workspaces/TPI/datastores.json`, {
        headers: {Authorization: gsAuth, Accept: 'application/json'},
      });
      if (dsRes.ok) {
        const dsJson = await dsRes.json();
        const stores = dsJson?.dataStores?.dataStore;
        if (Array.isArray(stores) && stores.length > 0 && stores[0].name) {
          datastoreName = stores[0].name;
        } else {
          await fetch(`${gsRestUrl}/workspaces/TPI/datastores`, {
            method: 'POST',
            headers: jsonHeaders,
            body: JSON.stringify({
              dataStore: {
                name: datastoreName,
                connectionParameters: {
                  entry: [
                    {'@key': 'host', $: 'postgis'},
                    {'@key': 'port', $: '5432'},
                    {'@key': 'database', $: dbName},
                    {'@key': 'user', $: user},
                    {'@key': 'passwd', $: password},
                    {'@key': 'dbtype', $: 'postgis'},
                    {'@key': 'schema', $: 'public'},
                    {'@key': 'Expose primary keys', $: 'true'},
                  ],
                },
              },
            }),
          });
        }
      }

      // Refrescar caché de esquemas/tablas de GeoServer para que detecte public.puntos_interes recién creada
      await fetch(`${gsRestUrl}/reset`, {
        method: 'POST',
        headers: {Authorization: gsAuth},
      }).catch(() => {});

      // 4. Publicar featureType puntos_interes con extensión de Argentina
      const pubRes = await fetch(
        `${gsRestUrl}/workspaces/TPI/datastores/${encodeURIComponent(datastoreName)}/featuretypes`,
        {
          method: 'POST',
          headers: jsonHeaders,
          body: JSON.stringify({
            featureType: {
              name: 'puntos_interes',
              nativeName: 'puntos_interes',
              title: 'Puntos de interés',
              srs: 'EPSG:4326',
              projectionPolicy: 'FORCE_DECLARED',
              enabled: true,
              nativeBoundingBox: {
                minx: -73.6,
                maxx: -53.6,
                miny: -55.2,
                maxy: -21.7,
                crs: 'EPSG:4326',
              },
              latLonBoundingBox: {
                minx: -73.6,
                maxx: -53.6,
                miny: -55.2,
                maxy: -21.7,
                crs: 'EPSG:4326',
              },
            },
          }),
        }
      );

      if (!pubRes.ok && pubRes.status !== 409) {
        return false;
      }

      // 5. Subir estilo SLD categorizado y asignarlo como estilo por defecto
      const sldHeaders = {
        Authorization: gsAuth,
        'Content-Type': 'application/vnd.ogc.sld+xml; charset=utf-8',
      };
      const stylePost = await fetch(
        `${gsRestUrl}/workspaces/TPI/styles?name=puntos_interes`,
        {
          method: 'POST',
          headers: sldHeaders,
          body: PUNTOS_INTERES_SLD,
        }
      );
      if (!stylePost.ok) {
        await fetch(`${gsRestUrl}/workspaces/TPI/styles/puntos_interes`, {
          method: 'PUT',
          headers: sldHeaders,
          body: PUNTOS_INTERES_SLD,
        });
      }

      await fetch(`${gsRestUrl}/layers/TPI:puntos_interes`, {
        method: 'PUT',
        headers: jsonHeaders,
        body: JSON.stringify({
          layer: {defaultStyle: {name: 'TPI:puntos_interes'}},
        }),
      });

      geoServerPublished = true;
      console.log(
        "✓ [GIS-TPI] Capa 'TPI:puntos_interes' publicada automáticamente en GeoServer."
      );
      return true;
    } catch {
      return false;
    }
  }

  async function getReadyPool() {
    if (activePool) {
      if (!geoServerPublished) {
        await ensurePublishedInGeoServer(activeDbName);
      }
      return activePool;
    }

    if (initPromise) return initPromise;

    initPromise = (async () => {
      const candidatePorts = explicitPort
        ? [Number(explicitPort), 5433, 5432]
        : [5433, 5432];
      const uniquePorts = [...new Set(candidatePorts.filter(Boolean))];

      const candidateDbs = explicitDb
        ? [explicitDb, 'TPI', 'tpi']
        : ['TPI', 'tpi'];
      const uniqueDbs = [...new Set(candidateDbs.filter(Boolean))];

      for (const port of uniquePorts) {
        for (const db of uniqueDbs) {
          const found = await probeCandidate(port, db);
          if (found) {
            activePool = found;
            activeDbName = db;
            console.log(
              `✓ [GIS-TPI] Conectado a PostGIS en ${host}:${port} (base: ${db})`
            );
            await ensureEditableTableInPostgis(activePool);
            await ensurePublishedInGeoServer(activeDbName);
            initPromise = null;
            return activePool;
          }
        }
      }

      initPromise = null;
      throw new Error(
        `No se pudo conectar a la base PostGIS "TPI" en ${host} (puertos probados: ${uniquePorts.join(', ')}). Verificá que el contenedor postgis esté corriendo en Docker.`
      );
    })();

    return initPromise;
  }

  const registerMiddlewares = (middlewares) => {
    // Inicializar en segundo plano al levantar Vite para dejar todo listo desde el arranque
    getReadyPool().catch((err) => {
      console.warn(`⚠ [GIS-TPI] ${err.message}`);
    });

    // --- Endpoint CRUD directo en PostGIS para public.puntos_interes ---
    middlewares.use('/api/puntos-interes', async (req, res) => {
      try {
        const pool = await getReadyPool();

        if (req.method === 'GET') {
          const result = await pool.query(`
            SELECT json_build_object(
              'type', 'FeatureCollection',
              'features', COALESCE(
                json_agg(
                  json_build_object(
                    'type', 'Feature',
                    'id', 'puntos_interes.' || p.id,
                    'geometry', ST_AsGeoJSON(p.geom)::json,
                    'properties', json_build_object(
                      'id', p.id,
                      'nombre', p.nombre,
                      'categoria', p.categoria,
                      'provincia', p.provincia,
                      'descripcion', p.descripcion,
                      'creado_en', p.creado_en
                    )
                  )
                  ORDER BY p.id ASC
                ),
                '[]'::json
              )
            ) AS geojson
            FROM public.puntos_interes p;
          `);
          sendJson(
            res,
            200,
            result.rows[0]?.geojson || {type: 'FeatureCollection', features: []}
          );
          return;
        }

        if (req.method === 'POST') {
          const body = await readJsonBody(req);
          const nombre = String(body.nombre || '').trim();
          const categoria = String(body.categoria || 'Otro').trim();
          const provincia = body.provincia ? String(body.provincia).trim() : null;
          const descripcion = body.descripcion ? String(body.descripcion).trim() : null;
          const creadoEn = body.creadoEn
            ? String(body.creadoEn).trim()
            : new Date().toISOString().slice(0, 10);
          const lon = Number(body.lon);
          const lat = Number(body.lat);

          if (!nombre || !Number.isFinite(lon) || !Number.isFinite(lat)) {
            sendJson(res, 400, {error: 'Datos inválidos para crear el elemento.'});
            return;
          }

          const insertRes = await pool.query(
            `INSERT INTO public.puntos_interes (nombre, categoria, provincia, descripcion, creado_en, geom)
             VALUES ($1, $2, $3, $4, $5, ST_SetSRID(ST_MakePoint($6, $7), 4326))
             RETURNING id`,
            [nombre, categoria, provincia, descripcion, creadoEn, lon, lat]
          );

          binaryPointsCache.delete('puntos_interes');
          await ensurePublishedInGeoServer(activeDbName);
          sendJson(res, 201, {
            ok: true,
            id: insertRes.rows[0]?.id,
            fid: `puntos_interes.${insertRes.rows[0]?.id}`,
            geoServerPublished,
          });
          return;
        }

        if (req.method === 'PUT') {
          const body = await readJsonBody(req);
          const rawId = String(body.fid || body.id || '').replace(/^.*\./, '');
          const id = Number(rawId);
          const nombre = String(body.nombre || '').trim();
          const categoria = String(body.categoria || 'Otro').trim();
          const provincia = body.provincia ? String(body.provincia).trim() : null;
          const descripcion = body.descripcion ? String(body.descripcion).trim() : null;
          const lon = Number(body.lon);
          const lat = Number(body.lat);

          if (!Number.isInteger(id) || !nombre || !Number.isFinite(lon) || !Number.isFinite(lat)) {
            sendJson(res, 400, {error: 'Datos inválidos para actualizar el elemento.'});
            return;
          }

          const updRes = await pool.query(
            `UPDATE public.puntos_interes
             SET nombre = $1,
                 categoria = $2,
                 provincia = $3,
                 descripcion = $4,
                 geom = ST_SetSRID(ST_MakePoint($5, $6), 4326)
             WHERE id = $7`,
            [nombre, categoria, provincia, descripcion, lon, lat, id]
          );

          if (updRes.rowCount < 1) {
            sendJson(res, 404, {error: 'No se encontró el elemento a actualizar.'});
            return;
          }

          binaryPointsCache.delete('puntos_interes');
          sendJson(res, 200, {ok: true, id, fid: `puntos_interes.${id}`});
          return;
        }

        if (req.method === 'DELETE') {
          const urlObj = new URL(req.url, 'http://localhost');
          const rawFid = urlObj.searchParams.get('fid') || '';
          const id = Number(String(rawFid).replace(/^.*\./, ''));

          if (!Number.isInteger(id) || id <= 0) {
            sendJson(res, 400, {error: 'ID inválido para eliminar.'});
            return;
          }

          const delRes = await pool.query(
            'DELETE FROM public.puntos_interes WHERE id = $1',
            [id]
          );

          if (delRes.rowCount < 1) {
            sendJson(res, 404, {error: 'El elemento ya no existe en PostGIS.'});
            return;
          }

          binaryPointsCache.delete('puntos_interes');
          sendJson(res, 200, {ok: true, id, fid: `puntos_interes.${id}`});
          return;
        }

        sendJson(res, 405, {error: 'Method not allowed'});
      } catch (err) {
        sendJson(res, 500, {
          error: err.message || 'Error de conexión con PostGIS.',
        });
      }
    });

    // --- Catálogo de capas puntuales en PostGIS (para clustering automático) ---
    middlewares.use('/api/point-layers', async (req, res) => {
      if (req.method !== 'GET') {
        sendJson(res, 405, {error: 'Method not allowed'});
        return;
      }
      try {
        const pool = await getReadyPool();
        const urlObj = new URL(req.url, 'http://localhost');
        if (urlObj.searchParams.get('refresh') === '1') {
          cachedPointTableSet = null;
          cachedProvincesMap = null;
          binaryPointsCache.clear();
          provinceCountsCache.clear();
        }
        const pointSet = cachedPointTableSet || (await getPointTablesSet(pool));
        sendJson(res, 200, {layers: Array.from(pointSet)});
      } catch (err) {
        sendJson(res, 500, {error: err.message || 'Error al listar capas puntuales.'});
      }
    });

    // --- Resumen de cantidad de elementos por provincia en PostGIS ---
    middlewares.use('/api/layer-province-counts', async (req, res) => {
      if (req.method !== 'GET') {
        sendJson(res, 405, {error: 'Method not allowed'});
        return;
      }
      try {
        const pool = await getReadyPool();
        const urlObj = new URL(req.url, 'http://localhost');
        const rawLayer = (urlObj.searchParams.get('layer') || '').replace(/^.*:/, '').trim();
        const bust = urlObj.searchParams.get('bust');

        if (!rawLayer || !/^[a-zA-Z0-9_]+$/.test(rawLayer)) {
          sendJson(res, 400, {error: 'Nombre de capa inválido.'});
          return;
        }

        const pointSet =
          !bust && cachedPointTableSet
            ? cachedPointTableSet
            : await getPointTablesSet(pool);

        if (!pointSet.has(rawLayer)) {
          sendJson(res, 404, {error: `La capa '${rawLayer}' no es una capa puntual.`});
          return;
        }

        if (bust || rawLayer === 'puntos_interes') {
          provinceCountsCache.delete(rawLayer);
        }

        let summary = provinceCountsCache.get(rawLayer);
        if (!summary) {
          summary = await computeLayerProvinceSummary(pool, rawLayer);
          if (rawLayer !== 'puntos_interes') {
            provinceCountsCache.set(rawLayer, summary);
          }
        }

        sendJson(res, 200, {provinces: summary});
      } catch (err) {
        sendJson(res, 500, {
          error: err.message || 'Error al agrupar puntos por provincia.',
        });
      }
    });

    // --- Localidades en formato compacto para el agrupamiento jerárquico de puntos (pointCluster.js) ---
    // Coordenadas EPSG:3857 redondeadas al metro + índice de provincia, ordenadas por población
    // (las más pobladas primero). Pesa ~10 veces menos que el GeoJSON equivalente por WFS.
    let localitiesCompactCache = null;
    middlewares.use('/api/localities-compact', async (req, res) => {
      if (req.method !== 'GET') {
        sendJson(res, 405, {error: 'Method not allowed'});
        return;
      }
      try {
        if (!localitiesCompactCache) {
          const pool = await getReadyPool();
          const {rows} = await pool.query(`
            SELECT
              round(ST_X(ST_Transform(geom, 3857)))::int AS x,
              round(ST_Y(ST_Transform(geom, 3857)))::int AS y,
              coalesce(nullif(trim(provincia), ''), 'Sin provincia') AS provincia,
              coalesce(trim(nombre), '') AS nombre
            FROM public.localidades
            WHERE geom IS NOT NULL
            ORDER BY coalesce(canthab, 0) DESC, id
          `);
          const provNames = [];
          const provIndex = new Map();
          const x = new Array(rows.length);
          const y = new Array(rows.length);
          const p = new Array(rows.length);
          const n = new Array(rows.length);
          rows.forEach((r, i) => {
            n[i] = r.nombre;
            if (!provIndex.has(r.provincia)) {
              provIndex.set(r.provincia, provNames.length);
              provNames.push(r.provincia);
            }
            x[i] = r.x;
            y[i] = r.y;
            p[i] = provIndex.get(r.provincia);
          });
          localitiesCompactCache = JSON.stringify({provincias: provNames, x, y, p, n});
        }
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.end(localitiesCompactCache);
      } catch (err) {
        sendJson(res, 500, {error: err.message || 'Error al leer las localidades.'});
      }
    });

    // --- Stream binario Float32 (EPSG:3857) ultrarrápido de coordenadas puntuales ---
    middlewares.use('/api/layer-points', async (req, res) => {
      if (req.method !== 'GET') {
        sendJson(res, 405, {error: 'Method not allowed'});
        return;
      }
      try {
        const pool = await getReadyPool();
        const urlObj = new URL(req.url, 'http://localhost');
        const rawLayer = (urlObj.searchParams.get('layer') || '').replace(/^.*:/, '').trim();
        const bust = urlObj.searchParams.get('bust');

        if (!rawLayer || !/^[a-zA-Z0-9_]+$/.test(rawLayer)) {
          sendJson(res, 400, {error: 'Nombre de capa inválido.'});
          return;
        }

        const pointSet =
          !bust && cachedPointTableSet
            ? cachedPointTableSet
            : await getPointTablesSet(pool);

        if (!pointSet.has(rawLayer)) {
          sendJson(res, 404, {error: `La capa '${rawLayer}' no es una capa puntual.`});
          return;
        }

        if (bust) {
          binaryPointsCache.delete(rawLayer);
        }

        let bin = binaryPointsCache.get(rawLayer);
        if (!bin) {
          const safeTable = quoteIdent(rawLayer);
          const queryRes = await pool.query(`
            SELECT
              ST_X((dp).geom) AS x,
              ST_Y((dp).geom) AS y
            FROM (
              SELECT ST_DumpPoints(
                CASE
                  WHEN ST_SRID(geom) = 0 THEN ST_SetSRID(geom, 4326)
                  WHEN ST_SRID(geom) <> 4326 THEN ST_Transform(geom, 4326)
                  ELSE geom
                END
              ) AS dp
              FROM public.${safeTable}
              WHERE geom IS NOT NULL AND NOT ST_IsEmpty(geom)
            ) AS _pts
          `);
          bin = encodeRowsToMercatorBuffer(queryRes.rows);
          if (rawLayer !== 'puntos_interes') {
            binaryPointsCache.set(rawLayer, bin);
          }
        }

        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.end(bin);
      } catch (err) {
        sendJson(res, 500, {
          error: err.message || 'Error al cargar puntos desde PostGIS.',
        });
      }
    });

    // --- Endpoint READ ONLY para consultas espaciales y matemáticas del Asistente IA ---
    middlewares.use('/api/spatial-sql', async (req, res) => {
      if (req.method !== 'POST') {
        sendJson(res, 405, {error: 'Method not allowed'});
        return;
      }

      let client;
      try {
        const pool = await getReadyPool();
        const payload = await readJsonBody(req);
        const {sql, contextSql, metricsSql, detailsSql} = payload;

        const hasSql = Boolean(sql && String(sql).trim());
        const hasMetricsSql = Boolean(metricsSql && String(metricsSql).trim());
        const hasDetailsSql = Boolean(detailsSql && String(detailsSql).trim());
        if (!hasSql && !hasMetricsSql && !hasDetailsSql) {
          sendJson(res, 400, {error: 'No se recibió ninguna consulta SQL para ejecutar.'});
          return;
        }

        client = await pool.connect();
        await client.query('BEGIN TRANSACTION READ ONLY');
        await client.query("SET LOCAL statement_timeout = '25000'");

        let metrics = null;
        if (hasMetricsSql) {
          metrics = await runTabularMetricsSql(client, metricsSql, 25);
        }

        let details = null;
        if (hasDetailsSql) {
          details = await runTabularMetricsSql(client, detailsSql, 60);
        }

        let mainGeojson = {
          type: 'FeatureCollection',
          totalFeatures: 0,
          features: [],
        };
        if (hasSql) {
          const mainOut = await runSqlAsGeoJSON(client, sql, 800);
          mainGeojson = mainOut.geojson;
          if (!metrics && mainOut.fallbackMetrics?.columns?.length) {
            metrics = mainOut.fallbackMetrics;
          }
        }

        let contextGeojson = null;
        if (contextSql && String(contextSql).trim()) {
          try {
            const ctxOut = await runSqlAsGeoJSON(client, contextSql, 200);
            contextGeojson = ctxOut.geojson;
          } catch {
            contextGeojson = null;
          }
        }

        await client.query('ROLLBACK');
        sendJson(res, 200, {geojson: mainGeojson, contextGeojson, metrics, details});
      } catch (err) {
        if (client) {
          await client.query('ROLLBACK').catch(() => {});
        }
        sendJson(res, 400, {
          error: err.message || 'Error al ejecutar consulta espacial en PostGIS.',
        });
      } finally {
        if (client) client.release();
      }
    });
  };

  return {
    name: 'postgis-backend-plugin',
    configureServer(server) {
      registerMiddlewares(server.middlewares);
    },
    configurePreviewServer(server) {
      registerMiddlewares(server.middlewares);
    },
  };
}

export default defineConfig(({mode}) => {
  const env = loadEnv(mode, process.cwd(), '');

  return {
    cacheDir: path.join(os.tmpdir(), 'gis-tpi-vite-cache'),
    plugins: [postgisBackendPlugin(env)],
    server: {
      warmup: {
        clientFiles: ['./main.js', './src/*.js', './aiQuery.js'],
      },
      proxy: {
        '/geoserver-wfst': {
          target: 'http://localhost:8080',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/geoserver-wfst/, '/geoserver/wfs'),
          headers: {
            Authorization: `Basic ${Buffer.from('admin:geoserver').toString('base64')}`,
          },
        },
      },
    },
    build: {
      sourcemap: true,
    },
  };
});
