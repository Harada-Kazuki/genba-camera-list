export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    
    // CORS設定
    const corsHeaders = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    };

    // OPTIONSリクエスト（preflight）
    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders });
    }

    // 認証API
    if (url.pathname === '/api/auth' && request.method === 'POST') {
      try {
        const body = await request.json();
        const { id, password } = body;
        
        // 環境変数から認証情報を取得
        const AUTH_ID = env.AUTH_ID;
        const AUTH_PASSWORD = env.AUTH_PASSWORD;
        
        // デバッグ用（本番では削除推奨）
        console.log('Auth attempt:', { 
          receivedId: id, 
          envIdExists: !!AUTH_ID,
          envPassExists: !!AUTH_PASSWORD 
        });
        
        if (id === AUTH_ID && password === AUTH_PASSWORD) {
          // トークン生成（簡易版）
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
              ...corsHeaders
            }
          });
        }
        
        return new Response(JSON.stringify({ 
          success: false, 
          message: 'Invalid credentials' 
        }), {
          status: 401,
          headers: { 
            'Content-Type': 'application/json',
            ...corsHeaders
          }
        });
        
      } catch (error) {
        console.error('Auth error:', error);
        return new Response(JSON.stringify({ 
          success: false, 
          message: 'Server error: ' + error.message 
        }), {
          status: 500,
          headers: { 
            'Content-Type': 'application/json',
            ...corsHeaders
          }
        });
      }
    }

    // サイト一覧API
    if (url.pathname === '/api/sites' && request.method === 'GET') {
      // トークン検証
      const authHeader = request.headers.get('Authorization');
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return new Response(JSON.stringify({ 
          success: false, 
          message: 'Unauthorized' 
        }), {
          status: 401,
          headers: { 
            'Content-Type': 'application/json',
            ...corsHeaders
          }
        });
      }
      
      try {
        const token = authHeader.substring(7);
        const decoded = JSON.parse(atob(token));
        
        // トークン有効期限チェック
        if (decoded.exp < Date.now()) {
          return new Response(JSON.stringify({ 
            success: false, 
            message: 'Token expired' 
          }), {
            status: 401,
            headers: { 
              'Content-Type': 'application/json',
              ...corsHeaders
            }
          });
        }
        
        // 環境変数からサイトデータを取得
        const sites = [];
        let index = 1;
        
        // デバッグ用
        console.log('Loading sites, SITE_1_NAME:', env.SITE_1_NAME);
        
        while (env[`SITE_${index}_NAME`]) {
          sites.push({
            name: env[`SITE_${index}_NAME`],
            id: env[`SITE_${index}_ID`] || '',
            password: env[`SITE_${index}_PASSWORD`] || '',
            url: env[`SITE_${index}_URL`] || ''
          });
          index++;
        }
        
        console.log('Total sites loaded:', sites.length);
        
        return new Response(JSON.stringify({ 
          success: true, 
          sites 
        }), {
          headers: { 
            'Content-Type': 'application/json',
            ...corsHeaders
          }
        });
        
      } catch (error) {
        console.error('Sites error:', error);
        return new Response(JSON.stringify({ 
          success: false, 
          message: 'Invalid token: ' + error.message 
        }), {
          status: 401,
          headers: { 
            'Content-Type': 'application/json',
            ...corsHeaders
          }
        });
      }
    }

    // その他のリクエストは通常通り処理（静的ファイル）
    try {
      return env.ASSETS.fetch(request);
    } catch (error) {
      console.error('Asset fetch error:', error);
      return new Response('Not found', { status: 404 });
    }
  }
};
