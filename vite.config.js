import pg from 'pg';

const {Pool} = pg;

// Pool de solo lectura hacia el contenedor PostGIS de Docker (localhost:5433 -> base TPI)
const postgisPool = new Pool({
  host: process.env.PGHOST || 'localhost',
  port: Number(process.env.PGPORT || 5433),
  database: process.env.PGDATABASE || 'TPI',
  user: process.env.PGUSER || 'postgres',
  password: process.env.PGPASSWORD || 'postgres',
  max: 5,
  idleTimeoutMillis: 30000,
});

const FORBIDDEN_SQL_REGEX =
  /\b(insert|update|delete|drop|alter|truncate|create|grant|revoke|copy|pg_sleep|execute|call|do)\b/i;

function sanitizeSelectSql(rawSql) {
  if (!rawSql || typeof rawSql !== 'string') {
    throw new Error('Consulta SQL vacía.');
  }
  // Quitar punto y coma final y espacios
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

async function runSqlAsGeoJSON(client, selectSql, maxRows = 800) {
  const safeSql = sanitizeSelectSql(selectSql);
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
                WHEN ST_SRID(_ai_limited.geom) = 0 THEN ST_SetSRID(_ai_limited.geom, 4326)
                WHEN ST_SRID(_ai_limited.geom) <> 4326 THEN ST_Transform(_ai_limited.geom, 4326)
                ELSE _ai_limited.geom
              END
            )::json,
            'properties', to_jsonb(_ai_limited) - 'geom'
          )
        ) FILTER (WHERE _ai_limited.geom IS NOT NULL AND NOT ST_IsEmpty(_ai_limited.geom)),
        '[]'::json
      )
    ) AS geojson
    FROM _ai_limited;
  `;

  const result = await client.query(wrapped);
  return result.rows[0]?.geojson || {type: 'FeatureCollection', totalFeatures: 0, features: []};
}

/**
 * Plugin de Vite que expone POST /api/spatial-sql ejecutando consultas espaciales
 * PostGIS estrictamente en modo READ ONLY y devolviendo GeoJSON listo para OpenLayers.
 */
function postgisSpatialSqlPlugin() {
  const registerMiddleware = (middlewares) => {
    middlewares.use('/api/spatial-sql', (req, res) => {
      if (req.method !== 'POST') {
        res.statusCode = 405;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({error: 'Method not allowed'}));
        return;
      }

      let rawBody = '';
      req.on('data', (chunk) => {
        rawBody += chunk;
        if (rawBody.length > 100_000) {
          req.destroy();
        }
      });

      req.on('end', async () => {
        let client;
        try {
          const payload = JSON.parse(rawBody || '{}');
          const {sql, contextSql} = payload;

          client = await postgisPool.connect();
          await client.query('BEGIN TRANSACTION READ ONLY');
          await client.query("SET LOCAL statement_timeout = '10000'");

          const mainGeojson = await runSqlAsGeoJSON(client, sql, 800);
          let contextGeojson = null;
          if (contextSql && String(contextSql).trim()) {
            try {
              contextGeojson = await runSqlAsGeoJSON(client, contextSql, 200);
            } catch {
              // Si el SQL de contexto visual falla, igual devolvemos el resultado principal
              contextGeojson = null;
            }
          }

          await client.query('ROLLBACK');

          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(
            JSON.stringify({
              geojson: mainGeojson,
              contextGeojson,
            })
          );
        } catch (err) {
          if (client) {
            try {
              await client.query('ROLLBACK');
            } catch {
              // ignore
            }
          }
          res.statusCode = 400;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(
            JSON.stringify({
              error: err.message || 'Error al ejecutar consulta espacial en PostGIS.',
            })
          );
        } finally {
          if (client) client.release();
        }
      });
    });
  };

  return {
    name: 'postgis-spatial-sql',
    configureServer(server) {
      registerMiddleware(server.middlewares);
    },
    configurePreviewServer(server) {
      registerMiddleware(server.middlewares);
    },
  };
}

export default {
  plugins: [postgisSpatialSqlPlugin()],
  server: {
    proxy: {
      // Proxy local para transacciones WFS-T hacia GeoServer sin exponer credenciales en el navegador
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
