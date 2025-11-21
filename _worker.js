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

    // カメラ画像取得API（プロキシ）
    if (url.pathname === '/api/camera/image' && request.method === 'GET') {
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
        
        if (decoded.exp < Date.now()) {
          return new Response(JSON.stringify({ 
            success: false 
          }), {
            status: 401,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        
        // カメラIDからURLを取得
        const cameraId = url.searchParams.get('id');
        if (!cameraId) {
          return new Response('Camera ID required', { status: 400 });
        }
        
        // 環境変数からカメラの画像URLを取得
        let imageUrl = null;
        let index = 1;
        
        while (env[`SITE_${index}_NAME`]) {
          if (env[`SITE_${index}_ID`] === cameraId) {
            imageUrl = env[`SITE_${index}_IMAGE_URL`];
            break;
          }
          index++;
        }
        
        if (!imageUrl) {
          return new Response('Camera not found', { status: 404 });
        }
        
        // カメラから画像を取得（キャッシュ防止用にseqパラメータを追加）
        const seq = Math.random();
        const separator = imageUrl.includes('?') ? '&' : '?';
        const finalUrl = `${imageUrl}${separator}seq=${seq}`;
        
        const imageResponse = await fetch(finalUrl);
        
        if (!imageResponse.ok) {
          return new Response('Failed to fetch image', { status: 502 });
        }
        
        // 画像をそのまま返す
        return new Response(imageResponse.body, {
          headers: {
            'Content-Type': imageResponse.headers.get('Content-Type') || 'image/jpeg',
            'Cache-Control': 'no-store, no-cache, must-revalidate',
            'Pragma': 'no-cache',
            'Expires': '0'
          }
        });
        
      } catch (e) {
        console.error('Camera image error:', e);
        return new Response('Internal server error', { status: 500 });
      }
    }
    
    // その他のリクエストは通常通り処理
    return env.ASSETS.fetch(request);
  }
};
