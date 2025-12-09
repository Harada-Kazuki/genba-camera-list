// 無料範囲内でのセキュリティ改善版 Worker

// シンプルなHMAC署名でトークンを保護
async function generateToken(id, secret) {
  const data = {
    id,
    iat: Date.now(),
    exp: Date.now() + (24 * 60 * 60 * 1000)
  };
  
  const payload = JSON.stringify(data);
  const encoder = new TextEncoder();
  const keyData = encoder.encode(secret);
  const messageData = encoder.encode(payload);
  
  const key = await crypto.subtle.importKey(
    'raw',
    keyData,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  
  const signature = await crypto.subtle.sign('HMAC', key, messageData);
  const signatureHex = Array.from(new Uint8Array(signature))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
  
  return btoa(payload) + '.' + signatureHex;
}

async function verifyToken(token, secret) {
  try {
    const [payloadB64, signatureHex] = token.split('.');
    if (!payloadB64 || !signatureHex) return null;
    
    const payload = atob(payloadB64);
    const data = JSON.parse(payload);
    
    // 有効期限チェック
    if (!data.exp || data.exp < Date.now()) return null;
    
    // 発行時刻チェック（未来のトークンを拒否）
    if (data.iat && data.iat > Date.now() + 60000) return null;
    
    // 署名検証
    const encoder = new TextEncoder();
    const keyData = encoder.encode(secret);
    const messageData = encoder.encode(payload);
    
    const key = await crypto.subtle.importKey(
      'raw',
      keyData,
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['verify']
    );
    
    const signatureBytes = new Uint8Array(
      signatureHex.match(/.{2}/g).map(byte => parseInt(byte, 16))
    );
    
    const valid = await crypto.subtle.verify(
      'HMAC',
      key,
      signatureBytes,
      messageData
    );
    
    return valid ? data : null;
  } catch (e) {
    console.error('Token verification error:', e);
    return null;
  }
}

// レート制限（メモリベース - 無料）
const rateLimits = new Map();

function checkRateLimit(ip, maxRequests = 100, windowMs = 60000) {
  const now = Date.now();
  const key = ip;
  
  if (!rateLimits.has(key)) {
    rateLimits.set(key, { count: 1, resetTime: now + windowMs });
    return true;
  }
  
  const limit = rateLimits.get(key);
  
  if (now > limit.resetTime) {
    rateLimits.set(key, { count: 1, resetTime: now + windowMs });
    return true;
  }
  
  if (limit.count >= maxRequests) {
    return false;
  }
  
  limit.count++;
  return true;
}

// レート制限データのクリーンアップ関数（必要に応じて呼ばれる）
function cleanupRateLimits() {
  const now = Date.now();
  for (const [key, value] of rateLimits.entries()) {
    if (now > value.resetTime) {
      rateLimits.delete(key);
    }
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const clientIP = request.headers.get('CF-Connecting-IP') || 'unknown';
    
    // レート制限データのクリーンアップ（リクエスト時に実行）
    if (Math.random() < 0.01) { // 1%の確率で実行（軽量化）
      cleanupRateLimits();
    }
    
    // セキュリティヘッダーを追加
    const securityHeaders = {
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'X-XSS-Protection': '1; mode=block',
      'Referrer-Policy': 'strict-origin-when-cross-origin'
    };
    
    // 認証API
    if (url.pathname === '/api/auth' && request.method === 'POST') {
      // レート制限: 認証は厳しめ（1分間に10回まで）
      if (!checkRateLimit(`auth:${clientIP}`, 10, 60000)) {
        return new Response(JSON.stringify({ 
          success: false,
          error: 'Too many requests. Please try again later.'
        }), {
          status: 429,
          headers: {
            'Content-Type': 'application/json',
            'Retry-After': '60',
            ...securityHeaders
          }
        });
      }
      
      try {
        const body = await request.json();
        const { id, password } = body;
        
        // 入力検証
        if (!id || !password || 
            typeof id !== 'string' || typeof password !== 'string' ||
            id.length > 100 || password.length > 100) {
          return new Response(JSON.stringify({ 
            success: false,
            error: 'Invalid input'
          }), {
            status: 400,
            headers: { 
              'Content-Type': 'application/json',
              ...securityHeaders
            }
          });
        }
        
        const AUTH_ID = env.AUTH_ID;
        const AUTH_PASSWORD = env.AUTH_PASSWORD;
        const TOKEN_SECRET = env.TOKEN_SECRET || 'default-secret-change-this';
        
        if (id === AUTH_ID && password === AUTH_PASSWORD) {
          const token = await generateToken(id, TOKEN_SECRET);
          
          return new Response(JSON.stringify({ 
            success: true, 
            token,
            expiresIn: 86400
          }), {
            headers: {
              'Content-Type': 'application/json',
              'Cache-Control': 'no-store, private',
              ...securityHeaders
            }
          });
        }
        
        // 認証失敗時は意図的に遅延（ブルートフォース対策）
        await new Promise(resolve => setTimeout(resolve, 1000));
        
        return new Response(JSON.stringify({ 
          success: false,
          error: 'Invalid credentials'
        }), {
          status: 401,
          headers: {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store',
            ...securityHeaders
          }
        });
        
      } catch (e) {
        console.error('Auth error:', e);
        return new Response(JSON.stringify({
          success: false,
          error: 'Authentication failed'
        }), {
          status: 500,
          headers: { 
            'Content-Type': 'application/json',
            ...securityHeaders
          }
        });
      }
    }

    // サイト一覧API
    if (url.pathname === '/api/sites' && request.method === 'GET') {
      // レート制限
      if (!checkRateLimit(`sites:${clientIP}`, 60, 60000)) {
        return new Response(JSON.stringify({ 
          success: false,
          error: 'Too many requests'
        }), {
          status: 429,
          headers: { 
            'Content-Type': 'application/json',
            'Retry-After': '60',
            ...securityHeaders
          }
        });
      }
      
      try {
        const authHeader = request.headers.get('Authorization');
        if (!authHeader || !authHeader.startsWith('Bearer ')) {
          return new Response(JSON.stringify({ 
            success: false,
            error: 'Unauthorized'
          }), {
            status: 401,
            headers: { 
              'Content-Type': 'application/json',
              ...securityHeaders
            }
          });
        }
        
        const token = authHeader.substring(7);
        const TOKEN_SECRET = env.TOKEN_SECRET || 'default-secret-change-this';
        const decoded = await verifyToken(token, TOKEN_SECRET);
        
        if (!decoded) {
          return new Response(JSON.stringify({ 
            success: false,
            error: 'Invalid or expired token'
          }), {
            status: 401,
            headers: { 
              'Content-Type': 'application/json',
              ...securityHeaders
            }
          });
        }
        
        const cameraDirectionImages = {
          'default': env.CAMERA_ICON_DEFAULT || '',
          'n': env.CAMERA_ICON_N || '',
          'ne': env.CAMERA_ICON_NE || '',
          'e': env.CAMERA_ICON_E || '',
          'se': env.CAMERA_ICON_SE || '',
          's': env.CAMERA_ICON_S || '',
          'sw': env.CAMERA_ICON_SW || '',
          'w': env.CAMERA_ICON_W || '',
          'nw': env.CAMERA_ICON_NW || ''
        };
        
        const sites = [];
        let index = 1;

        while (env[`SITE_${index}_NAME`]) {
          const wsUrl = env[`SITE_${index}_WS_URL`] || '';
          const url = env[`SITE_${index}_URL`] || '';
          const redirectUrl = env[`SITE_${index}_REDIRECT_URL`] || '';
          const direction = env[`SITE_${index}_DIRECTION`] || '';
          const isSafie = wsUrl.includes('safie.link') || url.includes('safie.link');
          const isActive = env[`SITE_${index}_ACTIVE`] === 'true';
          const cadX = env[`SITE_${index}_CAD_X`] ? parseFloat(env[`SITE_${index}_CAD_X`]) : null;
          const cadY = env[`SITE_${index}_CAD_Y`] ? parseFloat(env[`SITE_${index}_CAD_Y`]) : null;
    
          sites.push({
            name: env[`SITE_${index}_NAME`],
            id: env[`SITE_${index}_ID`] || '',
            password: env[`SITE_${index}_PASSWORD`] || '',
            url: url,
            wsUrl: wsUrl,
            redirectUrl: redirectUrl,
            lat: parseFloat(env[`SITE_${index}_LAT`]) || null,
            lng: parseFloat(env[`SITE_${index}_LNG`]) || null,
            direction: direction,
            isSafie: isSafie,
            isActive: isActive,
            cadX: cadX,
            cadY: cadY
          });
          index++;
        }
        
        return new Response(JSON.stringify({ 
          success: true, 
          sites,
          cameraDirectionImages
        }), {
          headers: {
            'Content-Type': 'application/json',
            'Cache-Control': 'private, max-age=30',
            ...securityHeaders
          }
        });
        
      } catch (e) {
        console.error('Sites API error:', e);
        return new Response(JSON.stringify({
          success: false,
          error: 'Internal server error'
        }), {
          status: 500,
          headers: { 
            'Content-Type': 'application/json',
            ...securityHeaders
          }
        });
      }
    }

    // カメラ画像取得API
    if (url.pathname === '/api/camera/image' && request.method === 'GET') {
      // レート制限: 画像取得（1分間に3000回まで = 9画面×5FPS×60秒の余裕を持たせた値）
      if (!checkRateLimit(`image:${clientIP}`, 3000, 60000)) {
        return new Response(JSON.stringify({ 
          success: false,
          error: 'Too many requests'
        }), {
          status: 429,
          headers: { 
            'Content-Type': 'application/json',
            'Retry-After': '60',
            ...securityHeaders
          }
        });
      }
      
      try {
        const authHeader = request.headers.get('Authorization');
        if (!authHeader || !authHeader.startsWith('Bearer ')) {
          return new Response(JSON.stringify({ 
            success: false,
            error: 'No authorization header'
          }), {
            status: 401,
            headers: { 
              'Content-Type': 'application/json',
              ...securityHeaders
            }
          });
        }
        
        const token = authHeader.substring(7);
        const TOKEN_SECRET = env.TOKEN_SECRET || 'default-secret-change-this';
        const decoded = await verifyToken(token, TOKEN_SECRET);
        
        if (!decoded) {
          return new Response(JSON.stringify({ 
            success: false,
            error: 'Token expired'
          }), {
            status: 401,
            headers: { 
              'Content-Type': 'application/json',
              ...securityHeaders
            }
          });
        }
        
        const cameraId = url.searchParams.get('id');
        if (!cameraId || typeof cameraId !== 'string' || cameraId.length > 100) {
          return new Response(JSON.stringify({
            error: 'Invalid camera ID'
          }), { 
            status: 400,
            headers: { 
              'Content-Type': 'application/json',
              ...securityHeaders
            }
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

        // Safie カメラ判定：cameraId が Safie デバイスID の場合
        if (cameraId.startsWith("S") || cameraId.startsWith("s")) {
          const SAFIE_API_KEY = env.SAFIE_API_KEY;
        
          if (!SAFIE_API_KEY) {
            return new Response(JSON.stringify({
              error: "Safie API key not configured"
            }), {
              status: 500,
              headers: {
                "Content-Type": "application/json",
                ...securityHeaders
              }
            });
          }
        
          try {
            // Safie snapshot API
            const res = await fetch(
              `https://openapi.safie.link/v2/devices/${cameraId}/snapshot`,
              {
                headers: {
                  "X-Api-Key": SAFIE_API_KEY
                },
                signal: AbortSignal.timeout(4000)
              }
            );
        
            if (!res.ok) {
              return new Response(JSON.stringify({
                error: "Safie API error",
                status: res.status
              }), {
                status: 502,
                headers: {
                  "Content-Type": "application/json",
                  ...securityHeaders
                }
              });
            }
        
            const blob = await res.blob();
        
            return new Response(blob, {
              headers: {
                "Content-Type": "image/jpeg",
                "Cache-Control": "no-store",
                ...securityHeaders
              }
            });
          } catch (e) {
            console.error("Safie fetch error:", e);
            return new Response(JSON.stringify({
              error: "Safie fetch failed"
            }), {
              status: 500,
              headers: {
                "Content-Type": "application/json",
                ...securityHeaders
              }
            });
          }
        }

        
        if (!cameraUser || !cameraPassword || !cameraHost) {
          return new Response(JSON.stringify({
            error: 'Camera not found'
          }), { 
            status: 404,
            headers: { 
              'Content-Type': 'application/json',
              ...securityHeaders
            }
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
            },
            signal: AbortSignal.timeout(10000)
          });
        } catch (fetchError) {
          console.error('Camera fetch error:', fetchError);
          return new Response(JSON.stringify({
            error: 'Failed to connect to camera',
            message: 'Connection timeout or network error'
          }), { 
            status: 502,
            headers: { 
              'Content-Type': 'application/json',
              ...securityHeaders
            }
          });
        }
        
        if (!imageResponse.ok) {
          console.error('Camera error:', imageResponse.status);
          return new Response(JSON.stringify({
            error: 'Camera returned error',
            status: imageResponse.status
          }), { 
            status: 502,
            headers: { 
              'Content-Type': 'application/json',
              ...securityHeaders
            }
          });
        }
        
        return new Response(imageResponse.body, {
          headers: {
            'Content-Type': imageResponse.headers.get('Content-Type') || 'image/jpeg',
            'Cache-Control': 'no-store, no-cache, must-revalidate',
            'Pragma': 'no-cache',
            'Expires': '0',
            ...securityHeaders
          }
        });
        
      } catch (e) {
        console.error('Image API error:', e);
        return new Response(JSON.stringify({
          error: 'Internal server error',
          message: 'Failed to process request'
        }), { 
          status: 500,
          headers: { 
            'Content-Type': 'application/json',
            ...securityHeaders
          }
        });
      }
    }
    
    return env.ASSETS.fetch(request);
  }
};
