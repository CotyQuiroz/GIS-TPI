export default {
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
