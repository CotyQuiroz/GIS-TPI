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
    plugins: [postgisBackendPlugin(env)],
    server: {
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
