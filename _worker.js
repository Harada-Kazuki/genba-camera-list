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

    // カメラ画像取得API（自動ログイン対応）
    if (url.pathname === '/api/camera/image' && request.method === 'GET') {
      try {
        // トークン検証
        const authHeader = request.headers.get('Authorization');
        if (!authHeader || !authHeader.startsWith('Bearer ')) {
          return new Response(JSON.stringify({ 
            success: false,
            error: 'No authorization header'
          }), {
            status: 401,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        
        const token = authHeader.substring(7);
        const decoded = JSON.parse(atob(token));
        
        if (decoded.exp < Date.now()) {
          return new Response(JSON.stringify({ 
            success: false,
            error: 'Token expired'
          }), {
            status: 401,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        
        // カメラIDから情報を取得
        const cameraId = url.searchParams.get('id');
        if (!cameraId) {
          return new Response(JSON.stringify({
            error: 'Camera ID required'
          }), { 
            status: 400,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        
        // 環境変数からカメラ情報を取得
        let cameraUser = null;
        let cameraPassword = null;
        let cameraHost = null;
        let index = 1;
        
        while (env[`SITE_${index}_NAME`]) {
          if (env[`SITE_${index}_ID`] === cameraId) {
            cameraUser = env[`SITE_${index}_CAMERA_USER`];
            cameraPassword = env[`SITE_${index}_CAMERA_PASSWORD`];
            cameraHost = env[`SITE_${index}_CAMERA_HOST`];
            break;
          }
          index++;
        }
        
        if (!cameraUser || !cameraPassword || !cameraHost) {
          return new Response(JSON.stringify({
            error: 'Camera credentials not found',
            message: 'CAMERA_USER, CAMERA_PASSWORD, CAMERA_HOST must be set'
          }), { 
            status: 404,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        
        // Basic認証ヘッダーを作成
        const credentials = btoa(`${cameraUser}:${cameraPassword}`);
        
        // 画像URLを構築
        const seq = Math.random();
        const imageUrl = `http://${cameraHost}/-wvhttp-01-/image.cgi?seq=${seq}`;
        
        // Basic認証を使って画像を取得
        let imageResponse;
        try {
          imageResponse = await fetch(imageUrl, {
            headers: {
              'Authorization': `Basic ${credentials}`,
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
            }
          });
        } catch (fetchError) {
          return new Response(JSON.stringify({
            error: 'Failed to connect to camera',
            message: fetchError.message,
            imageUrl: imageUrl
          }), { 
            status: 502,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        
        if (!imageResponse.ok) {
          const errorText = await imageResponse.text();
          return new Response(JSON.stringify({
            error: 'Camera returned error',
            status: imageResponse.status,
            statusText: imageResponse.statusText,
            body: errorText,
            imageUrl: imageUrl
          }), { 
            status: 502,
            headers: { 'Content-Type': 'application/json' }
          });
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
        return new Response(JSON.stringify({
          error: 'Internal server error',
          message: e.message,
          stack: e.stack
        }), { 
          status: 500,
          headers: { 'Content-Type': 'application/json' }
        });
      }
    }
    
    // その他のリクエストは通常通り処理
    return env.ASSETS.fetch(request);
  }
};
