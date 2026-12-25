// 改善版 Worker - 監視カメラマルチビュー最適化
import { answerHelpQuestion, isHelpAiConfigured, helpAiModel, HelpInputError, Anthropic } from './help-ai.js';
import { withCameraSettings } from './camera-settings.js';

// コードの版（変更のたびに更新。/api/health で確認できる）
const APP_RELEASE = '2026-12-25 snapshot-stream new-design';

// HMAC鍵の生成はリクエストごとに行うと無駄なのでキャッシュする
const hmacKeys = new Map();

function getHmacKey(secret) {
  if (!hmacKeys.has(secret)) {
    hmacKeys.set(secret, crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign', 'verify']
    ));
  }
  return hmacKeys.get(secret);
}

// HMAC署名でトークンを保護
async function generateToken(id, secret) {
  const data = {
    id,
    iat: Date.now(),
    exp: Date.now() + (9999999999 * 60 * 60 * 1000) // 24時間に変更
  };
  
  const payload = JSON.stringify(data);
  const messageData = new TextEncoder().encode(payload);
  const key = await getHmacKey(secret);
  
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
    
    if (!data.exp || data.exp < Date.now()) return null;
    if (data.iat && data.iat > Date.now() + 60000) return null;
    
    const messageData = new TextEncoder().encode(payload);
    const key = await getHmacKey(secret);
    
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

// レート制限（メモリベース）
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

// マルチビュー用の縮小画像（Canon WebView の v=jpg:WxH）
const ALLOWED_IMAGE_SIZES = new Set(['320x180', '640x360', '1280x720', '320x240', '640x480']);
// サイズ指定を受け付けなかったカメラ（以降は指定なしで取得）
const sizeUnsupportedHosts = new Set();

const CAMERA_TIMEOUT = 7000;

// 静止画の連続配信（/api/camera/snapshots）で1回の接続に流す枚数。
// 無料プランは1リクエストからカメラへ取りに行けるのが50回までなので、それより少なくする
const SNAPSHOT_STREAM_FRAMES = 40;
const SNAPSHOT_STREAM_MAX_FRAMES = 45;
const SNAPSHOT_BOUNDARY = 'frame';
const textEncoder = new TextEncoder();

function jsonResponse(status, body, securityHeaders, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...extraHeaders,
      ...securityHeaders
    }
  });
}

async function isAuthorized(request, env) {
  const authHeader = request.headers.get('Authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) return false;
  const TOKEN_SECRET = env.TOKEN_SECRET || 'default-secret-change-this';
  return !!(await verifyToken(authHeader.substring(7), TOKEN_SECRET));
}

// 認証・カメラID・レート制限を確認して接続先カメラを返す（NGなら response を返す）
async function resolveCamera(request, env, url, clientIP, kind, maxPerMinute, securityHeaders) {
  const authHeader = request.headers.get('Authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return { response: jsonResponse(401, { success: false, error: 'No authorization header' }, securityHeaders) };
  }
  
  const TOKEN_SECRET = env.TOKEN_SECRET || 'default-secret-change-this';
  const decoded = await verifyToken(authHeader.substring(7), TOKEN_SECRET);
  if (!decoded) {
    return { response: jsonResponse(401, { success: false, error: 'Token expired' }, securityHeaders) };
  }
  
  const cameraId = url.searchParams.get('id');
  if (!cameraId || cameraId.length > 100) {
    return { response: jsonResponse(400, { error: 'Invalid camera ID' }, securityHeaders) };
  }
  
  // IP全体で制限すると、カメラ台数が多いマルチビューや同じ回線の複数端末で
  // 全カメラが一斉に429になるため、カメラごとに制限する
  if (!checkRateLimit(`${kind}:${clientIP}:${cameraId}`, maxPerMinute, 60000)) {
    return { response: jsonResponse(429, { success: false, error: 'Too many requests' }, securityHeaders, { 'Retry-After': '5' }) };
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
    return { response: jsonResponse(404, { error: 'Camera not found or is Safie camera (use external link)' }, securityHeaders) };
  }
  
  const requestedSize = url.searchParams.get('size') || '';
  const size = ALLOWED_IMAGE_SIZES.has(requestedSize) && !sizeUnsupportedHosts.has(cameraHost)
    ? requestedSize
    : '';
  
  return {
    cameraId,
    cameraHost,
    credentials: btoa(`${cameraUser}:${cameraPassword}`),
    size
  };
}

// 応答ヘッダーが届くまでを CAMERA_TIMEOUT で打ち切る（ストリームは本体が流れ続けるため本体には掛けない）
async function fetchCamera(camera, path) {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new DOMException('Camera did not respond', 'TimeoutError')),
    CAMERA_TIMEOUT
  );
  try {
    return await fetch(`http://${camera.cameraHost}/-wvhttp-01-/${path}`, {
      headers: {
        'Authorization': `Basic ${camera.credentials}`,
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
      },
      signal: controller.signal
    });
  } finally {
    clearTimeout(timer);
  }
}

// サイズ指定を受け付けないカメラは指定なしで取り直す（認証エラーやカメラ側の障害は除く）
// buildPath の size はホワイトリスト済み。カメラ側が %3A を解釈しない可能性があるのでエンコードしない
async function fetchCameraWithSizeFallback(camera, buildPath, isExpected) {
  const response = await fetchCamera(camera, buildPath(camera.size));
  const status = response.status;
  if (!camera.size || isExpected(response) || status >= 500 || status === 401 || status === 403) {
    return response;
  }
  
  if (response.body) await response.body.cancel();
  const retry = await fetchCamera(camera, buildPath(''));
  if (isExpected(retry)) {
    console.warn(`Camera ${camera.cameraId} rejected size ${camera.size} (${status}), falling back`);
    sizeUnsupportedHosts.add(camera.cameraHost);
  }
  return retry;
}

function cameraFetchError(error, cameraId, securityHeaders) {
  const isTimeout = error.name === 'TimeoutError';
  console.error('Camera fetch error:', cameraId, error.name, error.message);
  return jsonResponse(isTimeout ? 504 : 502, {
    error: 'Failed to connect to camera',
    message: isTimeout ? 'Connection timeout' : 'Network error'
  }, securityHeaders);
}

function isImageResponse(response) {
  return response.ok && (response.headers.get('Content-Type') || 'image/jpeg').startsWith('image/');
}

function isStreamResponse(response) {
  return response.ok && (response.headers.get('Content-Type') || '').startsWith('multipart/');
}

// 静止画を1枚取得する。カメラが画像以外を返したら { failedStatus } を返す
async function fetchSnapshot(camera) {
  // 前の1枚でサイズ指定を受け付けないと分かったカメラは、指定なしで取り続ける
  if (sizeUnsupportedHosts.has(camera.cameraHost)) camera.size = '';
  const response = await fetchCameraWithSizeFallback(
    camera,
    size => `image.cgi?seq=${Math.random()}${size ? `&v=jpg:${size}` : ''}`,
    isImageResponse
  );
  if (isImageResponse(response)) return response;
  
  console.error('Camera error:', camera.cameraId, response.status, response.headers.get('Content-Type'));
  if (response.body) await response.body.cancel();
  return { failedStatus: response.status };
}

// MJPEG と同じ形式（multipart）の1枚分
async function snapshotPart(response) {
  const image = new Uint8Array(await response.arrayBuffer());
  const header = textEncoder.encode(
    `--${SNAPSHOT_BOUNDARY}\r\nContent-Type: image/jpeg\r\nContent-Length: ${image.length}\r\n\r\n`
  );
  const part = new Uint8Array(header.length + image.length + 2);
  part.set(header);
  part.set(image, header.length);
  part.set([13, 10], header.length + image.length);
  return part;
}

// 静止画を intervalMs ごとに取りに行き、frames 枚流したら閉じる（続きはブラウザが接続し直す）。
// 1枚ごとにブラウザがリクエストする方式に比べて、Worker のリクエスト数が frames 分の1になる
function snapshotStream(camera, firstPart, frames, intervalMs) {
  let sent = 0;
  let cancelled = false;
  let nextAt = Date.now() + intervalMs;
  return new ReadableStream({
    async pull(controller) {
      try {
        if (sent === 0) {
          controller.enqueue(firstPart);
        } else {
          const wait = nextAt - Date.now();
          if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
          if (cancelled) return;
          nextAt = Math.max(nextAt + intervalMs, Date.now());
          
          const response = await fetchSnapshot(camera);
          if (response.failedStatus !== undefined) throw new Error(`Camera returned ${response.failedStatus}`);
          const part = await snapshotPart(response);
          if (cancelled) return;
          controller.enqueue(part);
        }
        if (++sent >= frames) controller.close();
      } catch (e) {
        if (cancelled) return;
        // 途中でカメラにつながらなくなったら切る（ブラウザ側が間隔をあけて接続し直す）
        console.error('Snapshot stream error:', camera.cameraId, e.name, e.message);
        controller.error(e);
      }
    },
    // ブラウザが接続を切った（画面を閉じた・タブを裏に回した）ら、カメラへ取りに行くのをやめる
    cancel() {
      cancelled = true;
    }
  });
}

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
    // camera-settings.js のカメラ設定を環境変数に重ねる
    env = withCameraSettings(env);
    const url = new URL(request.url);
    const clientIP = request.headers.get('CF-Connecting-IP') || 'unknown';
    
    // レート制限データのクリーンアップ
    if (Math.random() < 0.01) {
      cleanupRateLimits();
    }
    
    const securityHeaders = {
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'X-XSS-Protection': '1; mode=block',
      'Referrer-Policy': 'strict-origin-when-cross-origin'
    };
    
    // ヘルスチェック - ワーカーが動作しているかの確認用
    if (url.pathname === '/api/health') {
      return new Response(JSON.stringify({
        status: 'ok',
        worker: 'running',
        release: APP_RELEASE,
        // wrangler deploy した日時と版ID（Cloudflareが自動で付ける）
        deployedAt: env.CF_VERSION_METADATA?.timestamp || null,
        versionId: env.CF_VERSION_METADATA?.id || null,
        method: request.method,
        pathname: url.pathname,
        timestamp: new Date().toISOString()
      }), {
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
          ...securityHeaders
        }
      });
    }

    // 認証API
    if (url.pathname === '/api/auth' && request.method === 'POST') {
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
        
        const safieMultiviewUrls = {};
        for (const key in env) {
          if (key.startsWith('SAFIE_MULTIVIEW_')) {
            const cameraIds = key.replace('SAFIE_MULTIVIEW_', '');
            safieMultiviewUrls[cameraIds] = env[key];
          }
        }
        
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
          cameraDirectionImages,
          safieMultiviewUrls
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

    // Harada.AI（ヘルプ）が Claude を使えるか
    if (url.pathname === '/api/help/status' && request.method === 'GET') {
      return jsonResponse(200, {
        ai: isHelpAiConfigured(env),
        model: isHelpAiConfigured(env) ? helpAiModel(env) : null
      }, securityHeaders, { 'Cache-Control': 'no-store' });
    }
    
    // Harada.AI（ヘルプ）への質問。ANTHROPIC_API_KEY 未設定なら 501 を返し、ブラウザ側の簡易回答に任せる
    if (url.pathname === '/api/help' && request.method === 'POST') {
      if (!isHelpAiConfigured(env)) {
        return jsonResponse(501, { error: 'AI not configured' }, securityHeaders);
      }
      if (!checkRateLimit(`help:${clientIP}`, 20, 60000)) {
        return jsonResponse(429, { error: 'Too many requests' }, securityHeaders, { 'Retry-After': '30' });
      }
      if (!(await isAuthorized(request, env))) {
        return jsonResponse(401, { error: 'Unauthorized' }, securityHeaders);
      }
      if (parseInt(request.headers.get('Content-Length') || '0', 10) > 64 * 1024) {
        return jsonResponse(413, { error: 'Request too large' }, securityHeaders);
      }
      
      try {
        const result = await answerHelpQuestion(env, await request.json());
        return jsonResponse(200, result, securityHeaders, { 'Cache-Control': 'no-store' });
      } catch (e) {
        if (e instanceof HelpInputError || e instanceof SyntaxError) {
          return jsonResponse(400, { error: 'Invalid request' }, securityHeaders);
        }
        if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) {
          console.error('Help AI: API key rejected', e.status);
          return jsonResponse(502, { error: 'AI key rejected' }, securityHeaders);
        }
        if (e instanceof Anthropic.RateLimitError) {
          return jsonResponse(429, { error: 'AI busy' }, securityHeaders, { 'Retry-After': '30' });
        }
        if (e instanceof Anthropic.APIError) {
          console.error('Help AI: API error', e.status, e.message);
          return jsonResponse(502, { error: 'AI unavailable' }, securityHeaders);
        }
        console.error('Help AI error:', e);
        return jsonResponse(500, { error: 'Internal server error' }, securityHeaders);
      }
    }
    
    // カメラ画像取得API（静止画1枚）
    if (url.pathname === '/api/camera/image' && request.method === 'GET') {
      try {
        // 最大20枚/秒/カメラ
        const camera = await resolveCamera(request, env, url, clientIP, 'image', 1200, securityHeaders);
        if (camera.response) return camera.response;
        
        let imageResponse;
        try {
          imageResponse = await fetchSnapshot(camera);
        } catch (fetchError) {
          return cameraFetchError(fetchError, camera.cameraId, securityHeaders);
        }
        
        if (imageResponse.failedStatus !== undefined) {
          return jsonResponse(502, {
            error: 'Camera returned error',
            status: imageResponse.failedStatus
          }, securityHeaders);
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
        return jsonResponse(500, {
          error: 'Internal server error',
          message: 'Failed to process request'
        }, securityHeaders);
      }
    }
    
    // 静止画の連続配信API
    // 動画ストリームが使えないカメラ用。Worker が静止画を順に取りに行き、MJPEG と同じ形式で流す。
    // 決まった枚数（X-Stream-Frames）を流したら閉じるので、ブラウザは続きを接続し直す
    if (url.pathname === '/api/camera/snapshots' && request.method === 'GET') {
      // 環境変数 SNAPSHOT_STREAM=off で無効化（ブラウザ側は1枚ずつ取得する方式に切り替わる）
      if (env.SNAPSHOT_STREAM === 'off') {
        return jsonResponse(501, { error: 'Snapshot streaming disabled' }, securityHeaders);
      }
      
      try {
        const camera = await resolveCamera(request, env, url, clientIP, 'snapshots', 120, securityHeaders);
        if (camera.response) return camera.response;
        
        // 1枚あたりの間隔（ミリ秒）。1秒より短くはしない
        const interval = Math.min(Math.max(parseInt(url.searchParams.get('interval'), 10) || 1000, 1000), 60000);
        // 環境変数 SNAPSHOT_STREAM_FRAMES で1接続あたりの枚数を変えられる
        const configured = parseInt(env.SNAPSHOT_STREAM_FRAMES, 10);
        const frames = Math.min(Math.max(configured || SNAPSHOT_STREAM_FRAMES, 1), SNAPSHOT_STREAM_MAX_FRAMES);
        
        // 最初の1枚は応答を返す前に取り、カメラにつながらないときは通常のエラーとして返す
        let first;
        try {
          first = await fetchSnapshot(camera);
        } catch (fetchError) {
          return cameraFetchError(fetchError, camera.cameraId, securityHeaders);
        }
        if (first.failedStatus !== undefined) {
          return jsonResponse(502, { error: 'Camera returned error', status: first.failedStatus }, securityHeaders);
        }
        
        return new Response(snapshotStream(camera, await snapshotPart(first), frames, interval), {
          headers: {
            'Content-Type': `multipart/x-mixed-replace; boundary=${SNAPSHOT_BOUNDARY}`,
            'Cache-Control': 'no-store, no-transform',
            'X-Stream-Frames': String(frames),
            ...securityHeaders
          }
        });
        
      } catch (e) {
        console.error('Snapshot stream API error:', e);
        return jsonResponse(500, {
          error: 'Internal server error',
          message: 'Failed to process request'
        }, securityHeaders);
      }
    }
    
    // カメラ動画ストリームAPI（MJPEG）
    // カメラの応答をそのまま流すだけなので、接続中ずっと流れていても Worker のリクエストは1回分
    if (url.pathname === '/api/camera/stream' && request.method === 'GET') {
      // 環境変数 CAMERA_STREAM=off で無効化（ブラウザ側は自動で静止画に切り替わる）
      if (env.CAMERA_STREAM === 'off') {
        return jsonResponse(501, { error: 'Streaming disabled' }, securityHeaders);
      }
      
      try {
        // 再接続用なので少なめ
        const camera = await resolveCamera(request, env, url, clientIP, 'stream', 120, securityHeaders);
        if (camera.response) return camera.response;
        
        const fps = parseInt(url.searchParams.get('fps'), 10);
        if (!(fps >= 1 && fps <= 30)) {
          return jsonResponse(400, { error: 'Invalid fps' }, securityHeaders);
        }
        
        let streamResponse;
        try {
          // v=jpg:<サイズ>:<画質>:<フレームレート×1000>（画質は空欄でカメラの設定値）
          streamResponse = await fetchCameraWithSizeFallback(
            camera,
            size => `video.cgi?v=jpg:${size}::${fps * 1000}`,
            isStreamResponse
          );
        } catch (fetchError) {
          return cameraFetchError(fetchError, camera.cameraId, securityHeaders);
        }
        
        if (!isStreamResponse(streamResponse)) {
          const status = streamResponse.status;
          console.error('Camera stream error:', camera.cameraId, status, streamResponse.headers.get('Content-Type'));
          if (streamResponse.body) await streamResponse.body.cancel();
          // カメラが動画に応じない場合は 501 を返し、ブラウザ側で静止画に切り替えさせる
          const unsupported = status < 500 && status !== 401 && status !== 403;
          return jsonResponse(unsupported ? 501 : 502, {
            error: unsupported ? 'Stream not supported by camera' : 'Camera returned error',
            status
          }, securityHeaders);
        }
        
        return new Response(streamResponse.body, {
          headers: {
            'Content-Type': streamResponse.headers.get('Content-Type'),
            'Cache-Control': 'no-store, no-transform',
            ...securityHeaders
          }
        });
        
      } catch (e) {
        console.error('Stream API error:', e);
        return jsonResponse(500, {
          error: 'Internal server error',
          message: 'Failed to process request'
        }, securityHeaders);
      }
    }
    
    return env.ASSETS.fetch(request);
  }
};
