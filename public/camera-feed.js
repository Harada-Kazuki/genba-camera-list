// カメラ画像の取得ループ（viewer.html / multi-viewer.html 共通）
//
// - 前のリクエストが終わってから次を投げる（setInterval のようにリクエストが積み上がらない）
// - 失敗時は指数バックオフ＋ジッターで再接続し、諦めずに自動復旧する
// - タブが非表示の間は取得を止める
// - ページ内の同時リクエスト数を制限し、現場回線の混雑を防ぐ
(function (global) {
    const REQUEST_TIMEOUT = 10000;  // Worker側のカメラ待ち(7秒)より少し長くする
    const BACKOFF_MAX = 15000;
    const MAX_CONCURRENT = 6;
    const ERROR_THRESHOLD = 3;      // 3回連続失敗で赤表示（取得は続ける）

    let active = 0;
    const waiters = [];

    function acquire() {
        if (active < MAX_CONCURRENT) {
            active++;
            return Promise.resolve();
        }
        return new Promise(resolve => waiters.push(resolve));
    }

    function release() {
        const next = waiters.shift();
        if (next) {
            next();
        } else {
            active--;
        }
    }

    class HttpError extends Error {
        constructor(status, retryAfterMs) {
            super(`HTTP ${status}`);
            this.status = status;
            this.retryAfterMs = retryAfterMs;
        }
    }

    class CameraFeed {
        constructor(options) {
            this.cameraId = options.cameraId;
            this.token = options.token;
            this.interval = options.interval || 1000;
            this.size = options.size || '';
            this.imageEl = options.imageEl;
            this.onStatus = options.onStatus || (() => {});
            this.onAuthError = options.onAuthError || (() => {});

            this.running = false;
            this.failures = 0;
            this.lastFrameAt = null;
            this.currentUrl = null;
            this.controller = null;
            this.wake = null;
        }

        start() {
            if (this.running) return;
            this.running = true;
            this._emit('connecting');
            this._loop();
        }

        stop() {
            this.running = false;
            if (this.controller) this.controller.abort();
            this._wakeUp();
            if (this.currentUrl) {
                URL.revokeObjectURL(this.currentUrl);
                this.currentUrl = null;
            }
        }

        setInterval(ms) {
            this.interval = ms;
            this._wakeUp();
        }

        setSize(size) {
            this.size = size || '';
        }

        // 待機中のバックオフを打ち切って即再接続
        retryNow() {
            this._wakeUp();
        }

        async _loop() {
            while (this.running) {
                if (document.hidden) {
                    await this._waitVisible();
                    continue;
                }

                const startedAt = performance.now();
                let delay;

                try {
                    await this._fetchFrame();
                    this.failures = 0;
                    this.lastFrameAt = Date.now();
                    this._emit('live');
                    delay = Math.max(0, this.interval - (performance.now() - startedAt));
                } catch (error) {
                    if (!this.running) break;
                    if (error.status === 401) {
                        this.running = false;
                        this.onAuthError();
                        break;
                    }
                    this.failures++;
                    delay = this._backoff(error);
                    console.warn(`Camera ${this.cameraId}: ${error.name} ${error.message} (失敗${this.failures}回目, ${Math.round(delay / 1000)}秒後に再試行)`);
                    this._emit(this.failures >= ERROR_THRESHOLD ? 'error' : 'warning');
                }

                await this._sleep(delay);
            }
        }

        async _fetchFrame() {
            await acquire();
            let timeoutId;
            try {
                if (!this.running) throw new Error('stopped');

                this.controller = new AbortController();
                timeoutId = setTimeout(() => this.controller.abort(), REQUEST_TIMEOUT);

                let url = `/api/camera/image?id=${encodeURIComponent(this.cameraId)}`;
                if (this.size) url += `&size=${encodeURIComponent(this.size)}`;

                const response = await fetch(url, {
                    headers: { 'Authorization': `Bearer ${this.token}` },
                    cache: 'no-store',
                    signal: this.controller.signal
                });

                if (!response.ok) {
                    const retryAfter = parseInt(response.headers.get('Retry-After'), 10);
                    throw new HttpError(response.status, retryAfter > 0 ? retryAfter * 1000 : 0);
                }

                const blob = await response.blob();
                if (!blob.type.startsWith('image/')) {
                    throw new Error(`Unexpected content type: ${blob.type}`);
                }

                await this._showBlob(blob);
            } finally {
                clearTimeout(timeoutId);
                this.controller = null;
                release();
            }
        }

        // 裏でデコードしてから差し替える（壊れた画像で表示が消えないように）
        async _showBlob(blob) {
            const url = URL.createObjectURL(blob);
            try {
                const probe = new Image();
                probe.src = url;
                await probe.decode();
            } catch (e) {
                URL.revokeObjectURL(url);
                throw new Error('Image decode failed');
            }

            if (!this.running) {
                URL.revokeObjectURL(url);
                return;
            }

            const previousUrl = this.currentUrl;
            this.currentUrl = url;
            this.imageEl.src = url;
            if (previousUrl) URL.revokeObjectURL(previousUrl);
        }

        _backoff(error) {
            if (error.status === 429 && error.retryAfterMs) {
                return Math.min(Math.max(error.retryAfterMs, 2000), BACKOFF_MAX);
            }
            // 1回目は通常間隔（最低1秒）、以降 2s, 4s, 8s, 15s...
            const base = this.failures <= 1
                ? Math.max(this.interval, 1000)
                : Math.min(1000 * Math.pow(2, this.failures - 1), BACKOFF_MAX);
            // 同じ回線のカメラが一斉に再接続しないようにずらす
            return Math.round(base * (1 + Math.random() * 0.3));
        }

        _sleep(ms) {
            return new Promise(resolve => {
                const timer = setTimeout(done, ms);
                const self = this;
                function done() {
                    clearTimeout(timer);
                    if (self.wake === done) self.wake = null;
                    resolve();
                }
                this.wake = done;
            });
        }

        _waitVisible() {
            return new Promise(resolve => {
                const self = this;
                function done() {
                    document.removeEventListener('visibilitychange', onChange);
                    if (self.wake === done) self.wake = null;
                    resolve();
                }
                function onChange() {
                    if (!document.hidden) done();
                }
                document.addEventListener('visibilitychange', onChange);
                this.wake = done;
            });
        }

        _wakeUp() {
            if (this.wake) this.wake();
        }

        _emit(state) {
            this.onStatus({
                state,
                failures: this.failures,
                lastFrameAt: this.lastFrameAt,
                hasFrame: this.currentUrl !== null
            });
        }
    }

    global.CameraFeed = CameraFeed;
})(window);
