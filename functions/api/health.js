export async function onRequest(context) {
  return new Response(JSON.stringify({
    status: 'ok',
    source: 'functions/api/health.js',
    method: context.request.method,
    timestamp: new Date().toISOString()
  }), {
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store'
    }
  });
}
