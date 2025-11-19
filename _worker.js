export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    
    // 認証API
    if (url.pathname === '/api/auth' && request.method === 'POST') {
      try {
        const body = await request.json();
        const { id, password } = body;
        
        // 環境変数から認証情報を取得
        const AUTH_ID = env.AUTH_ID;
        const AUTH_PASSWORD = env.AUTH_PASSWORD;
        
        if (id === AUTH_ID && password === AUTH_PASSWORD) {
          // トークン生成
          const token = btoa(JSON.stringify({
            id,
            exp: Date.now() + (24 * 60 * 60 * 1000) // 24時間
          }));
          
          return new Response(JSON.stringify({ 
            success: true, 
            token 
          }), {
            headers: {
              'Content-Type': 'application/json',
              'Cache-Control': 'no-store'
            }
          });
        }
        
        return new Response(JSON.stringify({ 
          success: false
        }), {
          status: 401,
          headers: {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store'
          }
        });
        
      } catch (e) {
        return new Response(JSON.stringify({
          success: false,
          error: 'Invalid request'
        }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' }
        });
      }
    }

    // サイト一覧API
    if (url.pathname === '/api/sites' && request.method === 'GET') {
      try {
        // トークン検証
        const authHeader = request.headers.get('Authorization');
        if (!authHeader || !authHeader.startsWith('Bearer ')) {
          return new Response(JSON.stringify({ 
            success: false 
          }), {
            status: 401,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        
        const token = authHeader.substring(7);
        const decoded = JSON.parse(atob(token));
        
        // トークン有効期限チェック
        if (decoded.exp < Date.now()) {
          return new Response(JSON.stringify({ 
            success: false 
          }), {
            status: 401,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        
        // 環境変数からサイトデータを取得
        const sites = [];
        let index = 1;
        
        while (env[`SITE_${index}_NAME`]) {
          sites.push({
            name: env[`SITE_${index}_NAME`],
            id: env[`SITE_${index}_ID`] || '',
            password: env[`SITE_${index}_PASSWORD`] || '',
            url: env[`SITE_${index}_URL`] || '',
            lat: parseFloat(env[`SITE_${index}_LAT`]) || null,
            lng: parseFloat(env[`SITE_${index}_LNG`]) || null
          });
          index++;
        }
        
        return new Response(JSON.stringify({ 
          success: true, 
          sites 
        }), {
          headers: {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store'
          }
        });
        
      } catch (e) {
        return new Response(JSON.stringify({
          success: false,
          error: 'Invalid token'
        }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' }
        });
      }
    }
    
    // その他のリクエストは通常通り処理
    return env.ASSETS.fetch(request);
  }
};
