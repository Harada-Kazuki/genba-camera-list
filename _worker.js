export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/api/diag') {
      return new Response(JSON.stringify({
        ok: true,
        source: 'minimal _worker.js',
        method: request.method,
        pathname: url.pathname,
        timestamp: new Date().toISOString()
      }), {
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store'
        }
      });
    }

    return env.ASSETS.fetch(request);
  }
};
