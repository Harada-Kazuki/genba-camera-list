// カメラ映像の取得（viewer.html / multi-viewer.html 共通）
//
// - 基本はカメラの動画ストリーム(MJPEG)を1本の接続で受け取る（Workerへのリクエストが接続時の1回で済む）
// - ストリームが使えないカメラは静止画を順番に取りに行く方式へ自動で切り替える
// - 失敗時は指数バックオフ＋ジッターで再接続し、諦めずに自動復旧する
// - タブが非表示の間は取得を止める
// - ページ内の同時接続処理数を制限し、現場回線の混雑を防ぐ
(function (global) {
    const REQUEST_TIMEOUT = 10000;      // Worker側のカメラ待ち(7秒)より少し長くする
    const FIRST_FRAME_TIMEOUT = 12000;  // ストリーム接続から最初の1枚までの待ち時間
    const STALL_TIMEOUT = 10000;        // ストリームの途中で映像が途切れたとみなす時間
    const BACKOFF_MAX = 15000;
    const MAX_CONCURRENT = 6;
    const ERROR_THRESHOLD = 3;          // 3回連続失敗で赤表示（取得は続ける）
    const UNSUPPORTED_TTL = 12 * 60 * 60 * 1000;
    const UNSUPPORTED_KEY_PREFIX = 'cameraStreamUnsupported:';
    const MIN_POLL_INTERVAL = 1000;     // 静止画は1秒1枚まで（Workerへのリクエスト数を抑える）

    // 回線が追いつかないカメラはフレームレートを1段ずつ下げ、しばらく安定したら元に戻してみる
    const FPS_STEPS = [30, 15, 10, 5, 2, 1];
    const RATE_WINDOW = 15;             // 実際に届いた枚数を測る間隔（秒）
    const LOW_RATE_RATIO = 0.5;         // 指定の半分未満しか届かなければ下げる
    const FPS_RETRY_MIN = 2 * 60 * 1000;
    const FPS_RETRY_MAX = 30 * 60 * 1000;

    // HTTP/1.1 だとブラウザは同じサーバーへ6本までしか接続しないため、
    // ストリームで使い切らないように本数を抑える（Cloudflare経由なら通常HTTP/2以上）
    const MAX_STREAMS = isHttp1() ? 4 : 30;

    let active = 0;
    let activeStreams = 0;
    const waiters = [];

    function isHttp1() {
        try {
            const nav = performance.getEntriesByType('navigation')[0];
            return !!nav && nav.nextHopProtocol === 'http/1.1';
        } catch (e) {
            return false;
        }
    }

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

    function isStreamMarkedUnsupported(cameraId) {
        try {
            const markedAt = parseInt(localStorage.getItem(UNSUPPORTED_KEY_PREFIX + cameraId), 10);
            return markedAt > 0 && Date.now() - markedAt < UNSUPPORTED_TTL;
        } catch (e) {
            return false;
        }
    }

    function markStreamUnsupported(cameraId) {
        try {
            localStorage.setItem(UNSUPPORTED_KEY_PREFIX + cameraId, String(Date.now()));
        } catch (e) {
            // 保存できなくても、このページの間は静止画モードで動く
        }
    }

    class HttpError extends Error {
        constructor(status, retryAfterMs) {
            super(`HTTP ${status}`);
            this.status = status;
            this.retryAfterMs = retryAfterMs;
        }
    }

    // カメラが指定したフレームレートを無視して送ってくる場合（回線を圧迫するので静止画に切り替える）
    class FrameRateIgnoredError extends Error {}

    // 映像が途中で止まった・指定より大幅に少ない枚数しか届かない（回線が追いついていない）
    class SlowStreamError extends Error {}

    // MJPEG のバイト列から JPEG を1枚ずつ切り出す。
    // multipart の区切りやヘッダーには頼らず、JPEG のマーカー構造をたどって終端(EOI)を探す。
    // （EXIFサムネイルなど、画像の中に別のJPEGが埋め込まれていても誤検出しない）
    class MjpegParser {
        constructor() {
            this.buf = new Uint8Array(256 * 1024);
            this.len = 0;
            this.reset();
        }

        reset() {
            this.inFrame = false;
            this.pos = 0;          // 次に解析する位置
            this.inScan = false;   // SOS後の圧縮データ中か
        }

        push(chunk) {
            this._append(chunk);
            const frames = [];
            let frame;
            while ((frame = this._next()) !== null) {
                frames.push(frame);
            }
            return frames;
        }

        _append(chunk) {
            if (this.len + chunk.length > this.buf.length) {
                let size = this.buf.length;
                while (size < this.len + chunk.length) size *= 2;
                const grown = new Uint8Array(size);
                grown.set(this.buf.subarray(0, this.len));
                this.buf = grown;
            }
            this.buf.set(chunk, this.len);
            this.len += chunk.length;
        }

        _consume(n) {
            this.buf.copyWithin(0, n, this.len);
            this.len -= n;
            this.reset();
        }

        _next() {
            const buf = this.buf;

            if (!this.inFrame) {
                // SOI (FF D8) を探す。手前は multipart の区切りとヘッダーなので捨てる
                let i = 0;
                while (i + 1 < this.len && !(buf[i] === 0xFF && buf[i + 1] === 0xD8)) i++;
                if (i + 1 >= this.len) {
                    if (this.len > 1) this._consume(this.len - 1);
                    return null;
                }
                if (i > 0) this._consume(i);
                this.inFrame = true;
                this.pos = 2;
            }

            while (true) {
                if (this.inScan) {
                    // 圧縮データ中では FF 00 と RSTn(FF D0-D7) 以外の FF xx がマーカー
                    let i = this.pos;
                    while (i + 1 < this.len) {
                        if (buf[i] === 0xFF) {
                            const b = buf[i + 1];
                            if (b !== 0x00 && b !== 0xFF && (b < 0xD0 || b > 0xD7)) break;
                        }
                        i++;
                    }
                    this.pos = i;
                    if (i + 1 >= this.len) return null;
                    this.inScan = false;
                    continue;
                }

                if (this.pos + 1 >= this.len) return null;
                if (buf[this.pos] !== 0xFF) {
                    // 想定外のデータ。このフレームは捨てて次のSOIを探す
                    this._consume(this.pos);
                    return this._next();
                }

                const marker = buf[this.pos + 1];
                if (marker === 0xFF) {
                    this.pos++;  // フィルバイト
                    continue;
                }
                if (marker === 0xD9) {
                    const end = this.pos + 2;
                    const frame = buf.slice(0, end);
                    this._consume(end);
                    return frame;
                }
                if (marker === 0xD8 || marker === 0x01 || (marker >= 0xD0 && marker <= 0xD7)) {
                    this.pos += 2;
                    continue;
                }

                if (this.pos + 3 >= this.len) return null;
                const segmentLength = (buf[this.pos + 2] << 8) | buf[this.pos + 3];
                if (this.pos + 2 + segmentLength > this.len) return null;
                this.pos += 2 + segmentLength;
                if (marker === 0xDA) this.inScan = true;
            }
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

            // 'auto' = ストリーム優先、'poll' = 静止画のみ
            this.streamEnabled = options.mode !== 'poll' && !isStreamMarkedUnsupported(this.cameraId);
            this.streamWorks = false;
            this.streaming = false;
            this.streamFps = null;
            this.restartRequested = false;
            this._resetFpsCap();

            this.running = false;
            this.failures = 0;
            this.lastFrameAt = null;
            this.currentUrl = null;
            this.controller = null;
            this.wake = null;
            this.pendingFrame = null;
            this.rendering = false;

            this._onVisibilityChange = () => {
                if (document.hidden && this.streaming) this._restartStream();
            };
        }

        get mode() {
            return this.streaming ? 'stream' : 'poll';
        }

        start() {
            if (this.running) return;
            this.running = true;
            document.addEventListener('visibilitychange', this._onVisibilityChange);
            this._emit('connecting');
            this._loop();
        }

        stop() {
            this.running = false;
            document.removeEventListener('visibilitychange', this._onVisibilityChange);
            if (this.controller) this.controller.abort();
            this._wakeUp();
            if (this.currentUrl) {
                URL.revokeObjectURL(this.currentUrl);
                this.currentUrl = null;
            }
        }

        setInterval(ms) {
            if (ms === this.interval) return;
            this.interval = ms;
            this._resetFpsCap();
            if (this.streaming) this._restartStream();
            this._wakeUp();
        }

        setSize(size) {
            size = size || '';
            if (size === this.size) return;
            this.size = size;
            if (this.streaming) this._restartStream();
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

                const useStream = this.streamEnabled && activeStreams < MAX_STREAMS;
                const delay = useStream ? await this._streamOnce() : await this._pollOnce();
                if (this.running && delay > 0) await this._sleep(delay);
            }
        }

        // ---- 静止画モード ----

        async _pollOnce() {
            const startedAt = performance.now();
            try {
                await this._fetchImage();
                this._frameShown();
                const interval = Math.max(this.interval, MIN_POLL_INTERVAL);
                return Math.max(0, interval - (performance.now() - startedAt));
            } catch (error) {
                return this._handleFailure(error);
            }
        }

        async _fetchImage() {
            await acquire();
            let timeoutId;
            try {
                if (!this.running) throw new Error('stopped');

                this.controller = new AbortController();
                timeoutId = setTimeout(() => this.controller.abort(), REQUEST_TIMEOUT);

                const response = await fetch(this._apiUrl('image'), {
                    headers: { 'Authorization': `Bearer ${this.token}` },
                    cache: 'no-store',
                    signal: this.controller.signal
                });

                if (!response.ok) throw this._httpError(response);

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

        // ---- ストリームモード ----

        async _streamOnce() {
            activeStreams++;
            this.streaming = true;
            const startedAt = performance.now();
            let shown = 0;

            try {
                await this._stream(() => shown++);
                return 0;
            } catch (error) {
                if (!this.running) return 0;
                if (this.restartRequested) {
                    this.restartRequested = false;
                    return 0;
                }

                if (error instanceof FrameRateIgnoredError) {
                    this._disableStream('カメラがフレームレート指定を無視している');
                    return 0;
                }

                // 回線が追いつかない: フレームレートを下げてすぐつなぎ直す
                if (error instanceof SlowStreamError && this._lowerFps(error.message)) {
                    return 0;
                }

                if (shown > 0) {
                    this.streamWorks = true;
                    // しばらく流れていたなら通常の切断とみなしてすぐ再接続
                    if (performance.now() - startedAt > 30000) {
                        console.info(`Camera ${this.cameraId}: ストリーム切断 (${error.message})、再接続します`);
                        return 500;
                    }
                    return this._handleFailure(error);
                }

                if (!this.streamWorks && error.status !== 401 && error.status !== 429) {
                    // 1枚も届かなかった: 静止画が取れるならこのカメラはストリーム非対応
                    console.warn(`Camera ${this.cameraId}: ストリーム接続失敗 (${error.message})、静止画で確認します`);
                    const delay = await this._pollOnce();
                    if (this.failures === 0) this._disableStream(error.message);
                    return delay;
                }

                return this._handleFailure(error);
            } finally {
                activeStreams--;
                this.streaming = false;
            }
        }

        async _stream(onShown) {
            const controller = new AbortController();
            this.controller = controller;
            let finished = false;
            let holdingSlot = false;
            let watchdog;
            let watchdogError = null;

            const arm = (ms, makeError) => {
                clearTimeout(watchdog);
                watchdog = setTimeout(() => {
                    watchdogError = makeError();
                    controller.abort(watchdogError);
                }, ms);
            };
            const noFrame = () => new Error('No frame received');
            const stalled = () => new SlowStreamError('Stream stalled');
            const releaseSlot = () => {
                if (holdingSlot) {
                    holdingSlot = false;
                    release();
                }
            };

            await acquire();
            holdingSlot = true;

            try {
                if (!this.running || this.restartRequested) throw new Error('stopped');

                const fps = this._streamFps();
                this.streamFps = fps;
                arm(FIRST_FRAME_TIMEOUT, noFrame);

                const response = await fetch(this._apiUrl('stream', fps), {
                    headers: { 'Authorization': `Bearer ${this.token}` },
                    cache: 'no-store',
                    signal: controller.signal
                });

                if (!response.ok) throw this._httpError(response);

                const type = response.headers.get('Content-Type') || '';
                if (!type.startsWith('multipart/')) {
                    throw new Error(`Not a stream: ${type}`);
                }

                const reader = response.body.getReader();
                const parser = new MjpegParser();
                const receivedAt = performance.now();
                const stallTimeout = Math.max(STALL_TIMEOUT, 4000 / fps);
                let received = 0;
                let windowStart = null;   // 最初の1枚が届いてから測る
                let windowCount = 0;

                const frameShown = () => {
                    if (finished) return;
                    // 接続できたら同時接続処理の枠は返す（ストリームはずっと続くため）
                    releaseSlot();
                    arm(stallTimeout, stalled);
                    onShown();
                };

                while (true) {
                    const { value, done } = await reader.read();
                    if (done) throw new Error('Stream ended');

                    const frames = parser.push(value);
                    if (frames.length === 0) continue;

                    received += frames.length;
                    // 表示が追いつかない分は古いフレームを捨てて最新だけ表示する
                    this._queueFrame(frames[frames.length - 1], frameShown);

                    const now = performance.now();
                    const elapsed = (now - receivedAt) / 1000;
                    if (elapsed > 10 && received / elapsed > fps * 2 + 1) {
                        throw new FrameRateIgnoredError(`${(received / elapsed).toFixed(1)}fps received, ${fps}fps requested`);
                    }

                    // 一定時間ごとに実際に届いた枚数を確かめる
                    if (windowStart === null) {
                        windowStart = now;
                        continue;
                    }
                    windowCount += frames.length;
                    const windowSeconds = (now - windowStart) / 1000;
                    if (windowSeconds >= RATE_WINDOW) {
                        const rate = windowCount / windowSeconds;
                        if (fps > 1 && rate < fps * LOW_RATE_RATIO) {
                            throw new SlowStreamError(`${rate.toFixed(1)}fps received, ${fps}fps requested`);
                        }
                        windowStart = now;
                        windowCount = 0;
                        if (this._shouldRaiseFps()) {
                            this._raiseFps();
                            this._restartStream();
                        }
                    }
                }
            } catch (error) {
                // 見張りタイマーで切った場合は、その理由を失敗の原因にする
                throw watchdogError || error;
            } finally {
                finished = true;
                clearTimeout(watchdog);
                releaseSlot();
                controller.abort();
                if (this.controller === controller) this.controller = null;
            }
        }

        _queueFrame(bytes, onShown) {
            this.pendingFrame = { bytes, onShown };
            if (this.rendering) return;

            this.rendering = true;
            (async () => {
                while (this.pendingFrame && this.running) {
                    const frame = this.pendingFrame;
                    this.pendingFrame = null;
                    try {
                        await this._showBlob(new Blob([frame.bytes], { type: 'image/jpeg' }));
                        this._frameShown();
                        frame.onShown();
                    } catch (e) {
                        // 壊れたフレームは読み飛ばす（続けば watchdog が再接続する）
                    }
                }
                this.rendering = false;
            })();
        }

        // 画面で選ばれたフレームレート（上限）
        _maxFps() {
            return Math.min(30, Math.max(1, Math.round(1000 / this.interval)));
        }

        // 実際にカメラへ要求するフレームレート（回線に合わせて下げている場合はその値）
        _streamFps() {
            return Math.min(this._maxFps(), this.fpsCap);
        }

        _resetFpsCap() {
            this.fpsCap = Infinity;
            this.fpsChangedAt = 0;
            this.fpsRaisedAt = 0;
            this.fpsRetryDelay = FPS_RETRY_MIN;
        }

        _lowerFps(reason) {
            const current = this._streamFps();
            const lower = FPS_STEPS.find(step => step < current);
            if (!lower) return false;

            const now = Date.now();
            // 上げてすぐにまた追いつかなくなったら、次に上げてみるまでの時間を延ばす
            if (this.fpsRaisedAt && now - this.fpsRaisedAt < this.fpsRetryDelay) {
                this.fpsRetryDelay = Math.min(this.fpsRetryDelay * 2, FPS_RETRY_MAX);
            }
            this.fpsCap = lower;
            this.fpsChangedAt = now;
            this.fpsRaisedAt = 0;
            console.warn(`Camera ${this.cameraId}: 回線が追いつかないため ${current}→${lower}fps に下げます (${reason})`);
            return true;
        }

        _shouldRaiseFps() {
            return this.fpsCap < this._maxFps() && Date.now() - this.fpsChangedAt >= this.fpsRetryDelay;
        }

        _raiseFps() {
            const higher = FPS_STEPS.filter(step => step > this.fpsCap).pop();
            this.fpsCap = !higher || higher >= this._maxFps() ? Infinity : higher;
            this.fpsChangedAt = this.fpsRaisedAt = Date.now();
            console.info(`Camera ${this.cameraId}: 安定しているので ${this._streamFps()}fps に戻してみます`);
        }

        _restartStream() {
            this.restartRequested = true;
            if (this.controller) this.controller.abort();
        }

        _disableStream(reason) {
            if (!this.streamEnabled) return;
            console.warn(`Camera ${this.cameraId}: ストリームを使わず静止画で取得します (${reason})`);
            this.streamEnabled = false;
            markStreamUnsupported(this.cameraId);
        }

        // ---- 共通 ----

        _apiUrl(kind, fps) {
            let url = `/api/camera/${kind}?id=${encodeURIComponent(this.cameraId)}`;
            if (this.size) url += `&size=${encodeURIComponent(this.size)}`;
            if (fps) url += `&fps=${fps}`;
            return url;
        }

        _httpError(response) {
            const retryAfter = parseInt(response.headers.get('Retry-After'), 10);
            return new HttpError(response.status, retryAfter > 0 ? retryAfter * 1000 : 0);
        }

        _frameShown() {
            this.failures = 0;
            this.lastFrameAt = Date.now();
            this._emit('live');
        }

        _handleFailure(error) {
            if (!this.running) return 0;
            if (error.status === 401) {
                this.stop();
                this.onAuthError();
                return 0;
            }
            this.failures++;
            const delay = this._backoff(error);
            console.warn(`Camera ${this.cameraId}: ${error.name} ${error.message} (失敗${this.failures}回目, ${Math.round(delay / 1000)}秒後に再試行)`);
            this._emit(this.failures >= ERROR_THRESHOLD ? 'error' : 'warning');
            return delay;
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
                throw new Error('stopped');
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
                mode: this.mode,
                fps: this.streaming ? this.streamFps : null,
                fpsReduced: this.streaming && this.streamFps < this._maxFps(),
                failures: this.failures,
                lastFrameAt: this.lastFrameAt,
                hasFrame: this.currentUrl !== null
            });
        }
    }

    global.CameraFeed = CameraFeed;
})(window);
