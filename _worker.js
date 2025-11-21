export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    
    // 認証API
    if (url.pathname === '/api/auth' && request.method === 'POST') {
      try {
        const body = await request.json();
        const { id, password } = body;
        
        const AUTH_ID = env.AUTH_ID;
        const AUTH_PASSWORD = env.AUTH_PASSWORD;
        
        if (id === AUTH_ID && password === AUTH_PASSWORD) {
          const token = btoa(JSON.stringify({
            id,
            exp: Date.now() + (24 * 60 * 60 * 1000)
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
        
        const sites = [];
        let index = 1;
        
        while (env[`SITE_${index}_NAME`]) {
          sites.push({
            name: env[`SITE_${index}_NAME`],
            id: env[`SITE_${index}_ID`] || '',
            password: env[`SITE_${index}_PASSWORD`] || '',
            url: env[`SITE_${index}_URL`] || '',
            lat: parseFloat(env[`SITE_${index}_LAT`]) || null,
            lng: parseFloat(env[`SITE_${index}_LNG`]) || null,
            // Safieカメラかどうかを判定
            isSafie: (env[`SITE_${index}_URL`] || '').includes('safie.link')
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

    // 通常カメラ画像取得API
    if (url.pathname === '/api/camera/image' && request.method === 'GET') {
      try {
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
        
        const cameraId = url.searchParams.get('id');
        if (!cameraId) {
          return new Response(JSON.stringify({
            error: 'Camera ID required'
          }), { 
            status: 400,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        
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
        
        const credentials = btoa(`${cameraUser}:${cameraPassword}`);
        const seq = Math.random();
        const imageUrl = `http://${cameraHost}/-wvhttp-01-/image.cgi?seq=${seq}`;
        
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

    // Safieカメラスクリーンショット取得API
    if (url.pathname === '/api/camera/safie-screenshot' && request.method === 'GET') {
      try {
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
        
        const cameraId = url.searchParams.get('id');
        if (!cameraId) {
          return new Response(JSON.stringify({
            error: 'Camera ID required'
          }), { 
            status: 400,
            headers: { 'Content-Type': 'application/json' }
          });
        }

        // スクリーンショットサービスのURLを環境変数から取得
        const screenshotServiceUrl = env.SCREENSHOT_SERVICE_URL;
        if (!screenshotServiceUrl) {
          return new Response(JSON.stringify({
            error: 'Screenshot service not configured',
            message: 'SCREENSHOT_SERVICE_URL environment variable not set'
          }), { 
            status: 503,
            headers: { 'Content-Type': 'application/json' }
          });
        }

        // スクリーンショットサービスにリクエスト
        let screenshotResponse;
        try {
          // カメラIDからサイトIDを特定（例: camera_2 -> SITE_2）
          const siteId = cameraId.replace('camera_', 'SITE_');
          const screenshotUrl = `${screenshotServiceUrl}/api/screenshot/${siteId}`;
          
          screenshotResponse = await fetch(screenshotUrl, {
            headers: {
              'User-Agent': 'Cloudflare-Worker'
            }
          });
        } catch (fetchError) {
          return new Response(JSON.stringify({
            error: 'Failed to connect to screenshot service',
            message: fetchError.message
          }), { 
            status: 502,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        
        if (!screenshotResponse.ok) {
          const errorText = await screenshotResponse.text();
          return new Response(JSON.stringify({
            error: 'Screenshot service returned error',
            status: screenshotResponse.status,
            statusText: screenshotResponse.statusText,
            body: errorText
          }), { 
            status: 502,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        
        // スクリーンショット画像をそのまま返す
        return new Response(screenshotResponse.body, {
          headers: {
            'Content-Type': 'image/jpeg',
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
    
    return env.ASSETS.fetch(request);
  }
};
