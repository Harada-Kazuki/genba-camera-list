// カメラ映像の取得（viewer.html / multi-viewer.html 共通）
//
// - 基本はカメラの動画ストリーム(MJPEG)を1本の接続で受け取る（Workerへのリクエストが接続時の1回で済む）
// - ストリームが使えないカメラは静止画に自動で切り替える。静止画も Worker が1本の接続でまとめて流すので
//   （連続配信）、1秒に1枚の更新のまま、Workerへのリクエストは数十枚につき1回で済む
// - 連続配信も使えないときだけ、ブラウザから1枚ずつ取りに行く（リクエスト数を抑えるため間隔をあける）
// - 失敗時は指数バックオフ＋ジッターで再接続し、諦めずに自動復旧する
// - タブが非表示の間は取得を止める
// - ページ内の同時接続処理数を制限し、現場回線の混雑を防ぐ
//
// Worker へのリクエスト数には1日の上限がある（Cloudflare 無料プランは全利用者の合計で10万回。
// 超えるとログインも含めて全員が使えなくなる）。画面をつけっぱなしにしても使い切らないよう、
// どの方式でも「1枚ごとにリクエスト1回」にならないようにしている。
// daily-limit.js を先に読み込んでおくこと。
(function (global) {
    const REQUEST_TIMEOUT = 10000;      // Worker側のカメラ待ち(7秒)より少し長くする
    const FIRST_FRAME_TIMEOUT = 12000;  // ストリーム接続から最初の1枚までの待ち時間
    const STALL_TIMEOUT = 10000;        // ストリームの途中で映像が途切れたとみなす時間
    const BACKOFF_MAX = 30000;          // つながらないカメラを確かめに行く間隔の上限
    const BACKOFF_MAX_IDLE = 120000;    // 同上（誰も操作していないとき）
    const MAX_CONCURRENT = 6;
    const ERROR_THRESHOLD = 3;          // 3回連続失敗で赤表示（取得は続ける）
    const UNSUPPORTED_TTL = 12 * 60 * 60 * 1000;
    const UNSUPPORTED_KEY_PREFIX = 'cameraStreamOff:';
    const OLD_UNSUPPORTED_KEY_PREFIX = 'cameraStreamUnsupported:';

    // 静止画の連続配信（Worker が1本の接続で静止画をまとめて流す。数十枚でリクエスト1回分）
    const SNAPSHOT_STREAM_INTERVAL = 1000;  // 1秒に1枚
    const SNAPSHOT_STALL_TIMEOUT = 12000;   // 次の1枚がこれだけ遅れたら途切れたとみなす

    // 連続配信が使えないときだけ、ブラウザから1枚ずつ取りに行く。
    // この方式は1枚ごとにリクエスト1回かかるので、間隔をあけて回数を抑える
    const MIN_POLL_INTERVAL = 3000;     // 1台あたり3秒に1枚まで
    const PAGE_POLL_INTERVAL = 1000;    // 1画面の合計で1秒に1枚まで（12台なら各12秒に1枚）
    const IDLE_AFTER = 10 * 60 * 1000;  // この時間操作がなければ「誰も操作していない」とみなす
    const IDLE_SLOWDOWN = 4;            // 誰も操作していない間は間隔を4倍に延ばす（操作すればすぐ戻る）

    // ストリームに一時的につながらなかったカメラは静止画で表示し、時間をおいてストリームを試し直す
    const STREAM_RETRY_MIN = 5 * 60 * 1000;
    const STREAM_RETRY_MAX = 60 * 60 * 1000;

    // 1日のアクセス上限に達している間は、全カメラまとめてこの間隔で復旧を確かめる
    const DAILY_LIMIT_RETRY = 5 * 60 * 1000;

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

    // 動いている CameraFeed（静止画の台数を数える・操作が戻ったときに起こす）
    const feeds = new Set();
    let lastInputAt = Date.now();
    let dailyLimitUntil = 0;
    // サーバーが静止画の連続配信に対応しているか（非対応と分かったら、このページでは使わない）
    let snapshotStreamAvailable = true;

    function isIdle() {
        return Date.now() - lastInputAt > IDLE_AFTER;
    }

    function onUserInput() {
        const wasIdle = isIdle();
        lastInputAt = Date.now();
        // 画面の前に戻ってきたら、延ばしていた待ち時間を打ち切ってすぐ最新の映像にする
        if (wasIdle) feeds.forEach(feed => feed._wakeUp());
    }

    ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'].forEach(type => {
        global.addEventListener(type, onUserInput, { capture: true, passive: true });
    });
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) onUserInput();
    });

    // いま1枚ずつ取りに行っているカメラの台数（つながらないカメラは再試行が少ないので数えない）
    function pollingCount() {
        let count = 0;
        feeds.forEach(feed => {
            if (!feed.streaming && !feed.snapshotStreaming && feed.failures < ERROR_THRESHOLD) count++;
        });
        return count;
    }

    function isDailyLimited() {
        return Date.now() < dailyLimitUntil;
    }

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

    // 以前の版は一時的な接続失敗でも12時間「ストリーム非対応」と記録していたので、その記録は捨てる
    try {
        Object.keys(localStorage)
            .filter(key => key.startsWith(OLD_UNSUPPORTED_KEY_PREFIX))
            .forEach(key => localStorage.removeItem(key));
    } catch (e) {
        // 消せなくても支障はない
    }

    class HttpError extends Error {
        constructor(status, retryAfterMs, dailyLimit) {
            super(dailyLimit ? 'Daily request limit reached' : `HTTP ${status}`);
            this.status = status;
            this.retryAfterMs = retryAfterMs;
            this.dailyLimit = dailyLimit;
        }
    }

    // カメラが指定したフレームレートを無視して送ってくる場合（回線を圧迫するので静止画に切り替える）
    class FrameRateIgnoredError extends Error {}

    // 映像が途中で止まった・指定より大幅に少ない枚数しか届かない（回線が追いついていない）
    class SlowStreamError extends Error {}

    // ストリームを頼んだのに、ストリームではない応答が返ってきた
    class NotStreamError extends Error {}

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
            this.streamPausedUntil = 0;
            this.streamRetryDelay = STREAM_RETRY_MIN;
            this.streamWorks = false;
            this.streaming = false;            // カメラの動画ストリームを受信中
            this.snapshotStreaming = false;    // 静止画の連続配信を受信中
            this.snapshotStreamEnabled = true;
            this.frameSource = null;           // 表示中の映像の取得方式: 'stream' / 'snapshots' / 'poll'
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
                if (document.hidden && this._connected()) this._restartStream();
            };
        }

        // 'stream' = 動画ストリーム、'snapshot' = 静止画
        get mode() {
            return this.frameSource === 'stream' ? 'stream' : 'snapshot';
        }

        start() {
            if (this.running) return;
            this.running = true;
            feeds.add(this);
            document.addEventListener('visibilitychange', this._onVisibilityChange);
            this._emit('connecting');
            this._loop();
        }

        stop() {
            this.running = false;
            feeds.delete(this);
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
            const snapshotInterval = this._snapshotInterval();
            this.interval = ms;
            this._resetFpsCap();
            if (this.streaming || (this.snapshotStreaming && snapshotInterval !== this._snapshotInterval())) {
                this._restartStream();
            }
            this._wakeUp();
        }

        setSize(size) {
            size = size || '';
            if (size === this.size) return;
            this.size = size;
            if (this._connected()) this._restartStream();
        }

        // 接続を保ったまま受信中か（動画ストリームまたは静止画の連続配信）
        _connected() {
            return this.streaming || this.snapshotStreaming;
        }

        // 待機中のバックオフを打ち切って即再接続
        retryNow() {
            if (isDailyLimited()) {
                // 上限待ちは全カメラ共通なので、まとめて確かめ直す
                dailyLimitUntil = 0;
                feeds.forEach(feed => feed._wakeUp());
                return;
            }
            this._wakeUp();
        }

        async _loop() {
            while (this.running) {
                if (document.hidden) {
                    await this._waitVisible();
                    continue;
                }

                // 1日のアクセス上限に達している間は、どのカメラも取りに行かない
                // （最初に待ち終えた1台が確かめ、まだ上限中なら残りはそのまま待ち続ける）
                if (isDailyLimited()) {
                    this._emit('error');
                    await this._sleep(dailyLimitUntil - Date.now() + Math.random() * 3000);
                    continue;
                }

                // 動画ストリーム → 静止画の連続配信 → 1枚ずつ取得、の順に使える方式を選ぶ
                const canConnect = activeStreams < MAX_STREAMS;
                let delay;
                if (canConnect && this.streamEnabled && Date.now() >= this.streamPausedUntil) {
                    delay = await this._streamOnce();
                } else if (canConnect && snapshotStreamAvailable && this.snapshotStreamEnabled) {
                    delay = await this._snapshotStreamOnce();
                } else {
                    delay = await this._pollOnce();
                }
                if (this.running && delay > 0) await this._sleep(delay);
            }
        }

        // ---- 静止画を1枚ずつ取得するモード（連続配信が使えないとき） ----

        async _pollOnce() {
            const startedAt = performance.now();
            try {
                await this._fetchImage();
                this.frameSource = 'poll';
                this._frameShown();
                return Math.max(0, this._pollInterval() - (performance.now() - startedAt));
            } catch (error) {
                return this._handleFailure(error);
            }
        }

        // 1枚ずつ取りに行く間隔。この方式のカメラが多いほど、また操作がない間は長くする
        _pollInterval() {
            const interval = Math.max(this.interval, MIN_POLL_INTERVAL, pollingCount() * PAGE_POLL_INTERVAL);
            return isIdle() ? interval * IDLE_SLOWDOWN : interval;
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
                    this.streamRetryDelay = STREAM_RETRY_MIN;
                    // しばらく流れていたなら通常の切断とみなしてすぐ再接続
                    if (performance.now() - startedAt > 30000) {
                        console.info(`Camera ${this.cameraId}: ストリーム切断 (${error.message})、再接続します`);
                        return 500;
                    }
                    return this._handleFailure(error);
                }

                if (!this.streamWorks && error.status !== 401 && error.status !== 429) {
                    // 1枚も届かなかった: 静止画が取れるなら、ひとまず静止画で表示する
                    console.warn(`Camera ${this.cameraId}: ストリーム接続失敗 (${error.message})、静止画で確認します`);
                    const delay = await this._pollOnce();
                    if (this.failures === 0) {
                        // 501 = カメラがストリーム非対応（または設定で無効）。それ以外は回線の一時的な不調かもしれない
                        if (error.status === 501) this._disableStream(error.message);
                        else this._pauseStream(error.message);
                        // 続けて静止画の連続配信につなぐので、待たずに次へ進む
                        if (snapshotStreamAvailable && this.snapshotStreamEnabled) return 0;
                    }
                    return delay;
                }

                return this._handleFailure(error);
            } finally {
                activeStreams--;
                this.streaming = false;
            }
        }

        async _stream(onShown) {
            const fps = this._streamFps();
            this.streamFps = fps;
            let receivedAt = 0;
            let received = 0;
            let windowStart = null;   // 最初の1枚が届いてから測る
            let windowCount = 0;

            await this._readFrames(this._apiUrl('stream', fps), {
                source: 'stream',
                stallTimeout: Math.max(STALL_TIMEOUT, 4000 / fps),
                onShown,
                onResponse: () => {
                    receivedAt = performance.now();
                },
                onFrames: (count) => {
                    received += count;
                    const now = performance.now();
                    const elapsed = (now - receivedAt) / 1000;
                    if (elapsed > 10 && received / elapsed > fps * 2 + 1) {
                        throw new FrameRateIgnoredError(`${(received / elapsed).toFixed(1)}fps received, ${fps}fps requested`);
                    }

                    // 一定時間ごとに実際に届いた枚数を確かめる
                    if (windowStart === null) {
                        windowStart = now;
                        return;
                    }
                    windowCount += count;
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
            });
        }

        // multipart で流れてくる JPEG を順に表示する（カメラの動画ストリームと、静止画の連続配信で共通）。
        // 接続が切れるまで戻らず、必ず例外で抜ける
        async _readFrames(url, { source, stallTimeout, onShown, onResponse, onFrames }) {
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

                arm(FIRST_FRAME_TIMEOUT, noFrame);

                const response = await fetch(url, {
                    headers: { 'Authorization': `Bearer ${this.token}` },
                    cache: 'no-store',
                    signal: controller.signal
                });

                if (!response.ok) throw this._httpError(response);

                const type = response.headers.get('Content-Type') || '';
                if (!type.startsWith('multipart/')) {
                    throw new NotStreamError(`Not a stream: ${type}`);
                }
                onResponse(response);

                const reader = response.body.getReader();
                const parser = new MjpegParser();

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

                    // 表示が追いつかない分は古いフレームを捨てて最新だけ表示する
                    this.frameSource = source;
                    this._queueFrame(frames[frames.length - 1], frameShown);
                    onFrames(frames.length);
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

        // ---- 静止画の連続配信モード ----
        // Worker が静止画を順に取りに行き、1本の接続でまとめて流してくれる。
        // 決まった枚数（X-Stream-Frames）で接続が閉じるので、そのたびにつなぎ直す

        async _snapshotStreamOnce() {
            activeStreams++;
            this.snapshotStreaming = true;
            const interval = this._snapshotInterval();
            let expected = Infinity;
            let received = 0;
            let lastFrameAt = 0;

            try {
                await this._readFrames(`${this._apiUrl('snapshots')}&interval=${interval}`, {
                    source: 'snapshots',
                    stallTimeout: interval + SNAPSHOT_STALL_TIMEOUT,
                    onShown: () => {},
                    onResponse: (response) => {
                        expected = parseInt(response.headers.get('X-Stream-Frames'), 10) || Infinity;
                    },
                    onFrames: (count) => {
                        received += count;
                        lastFrameAt = performance.now();
                    }
                });
                return 0;
            } catch (error) {
                if (!this.running) return 0;
                if (this.restartRequested) {
                    this.restartRequested = false;
                    return 0;
                }

                // 予定の枚数を受け取り終えた: 次の1枚の時刻に合わせてつなぎ直す
                if (received >= expected) {
                    return Math.max(0, interval - (performance.now() - lastFrameAt));
                }

                // サーバーが連続配信に対応していない（無効にしてある）: このページでは1枚ずつ取得する
                if (error.status === 501 || error instanceof NotStreamError) {
                    console.warn(`静止画の連続配信が使えないため、1枚ずつ取得します (${error.message})`);
                    snapshotStreamAvailable = false;
                    return 0;
                }

                // カメラ側の障害(502/504)や一時的な制限ではなく、サーバーが連続配信を返せていない:
                // このカメラは1枚ずつ取得する
                if (error.status && ![401, 429, 502, 504].includes(error.status)) {
                    console.warn(`Camera ${this.cameraId}: 静止画の連続配信に失敗したため、1枚ずつ取得します (${error.message})`);
                    this.snapshotStreamEnabled = false;
                    return 0;
                }

                return this._handleFailure(error);
            } finally {
                activeStreams--;
                this.snapshotStreaming = false;
            }
        }

        _snapshotInterval() {
            return Math.max(this.interval, SNAPSHOT_STREAM_INTERVAL);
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

        // しばらく静止画で取得し、時間をおいてストリームを試し直す（失敗が続くほど間をあける）
        // 静止画はリクエスト数がかさむので、ストリームに戻れるならそのほうがよい
        _pauseStream(reason) {
            const minutes = Math.round(this.streamRetryDelay / 60000);
            console.warn(`Camera ${this.cameraId}: ${minutes}分間は静止画で取得し、その後ストリームを試し直します (${reason})`);
            this.streamPausedUntil = Date.now() + this.streamRetryDelay;
            this.streamRetryDelay = Math.min(this.streamRetryDelay * 2, STREAM_RETRY_MAX);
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
            return new HttpError(
                response.status,
                retryAfter > 0 ? retryAfter * 1000 : 0,
                DailyLimit.isLimitResponse(response)
            );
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
            if (error.dailyLimit) {
                // 何度試しても同じなので、全カメラまとめて待つ（待つのは _loop 側）
                console.warn(`Camera ${this.cameraId}: 1日のアクセス上限に達しています`);
                dailyLimitUntil = Date.now() + DAILY_LIMIT_RETRY;
                return 0;
            }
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
            // 1回目は通常間隔（最低1秒）、以降 2s, 4s, 8s, 16s... と延ばす。
            // 止まっているカメラに何度も取りに行くとリクエスト数がかさむので、
            // 上限は30秒、誰も操作していない間は2分（操作が戻れば _wakeUp ですぐ試す）
            const base = this.failures <= 1
                ? Math.max(this.interval, 1000)
                : Math.min(1000 * Math.pow(2, this.failures - 1), isIdle() ? BACKOFF_MAX_IDLE : BACKOFF_MAX);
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
                fps: this.frameSource === 'stream' ? this.streamFps : null,
                fpsReduced: this.frameSource === 'stream' && this.streamFps < this._maxFps(),
                // 静止画の更新間隔（ミリ秒）と、操作がないため間隔を延ばしているか（1枚ずつ取得しているときだけ）
                snapshotInterval: this.frameSource === 'stream' ? null
                    : this.frameSource === 'snapshots' ? this._snapshotInterval()
                    : this._pollInterval(),
                slowed: this.frameSource === 'poll' && isIdle(),
                // 1日のアクセス上限に達していて取得を止めているか
                dailyLimit: isDailyLimited(),
                failures: this.failures,
                lastFrameAt: this.lastFrameAt,
                hasFrame: this.currentUrl !== null
            });
        }
    }

    global.CameraFeed = CameraFeed;
})(window);
