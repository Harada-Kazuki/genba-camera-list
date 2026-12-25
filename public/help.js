// AIヘルプアシスタント（AI.Harada）
//
// - サーバーに ANTHROPIC_API_KEY が設定されていれば Claude が答え、頼まれた画面操作も行う
// - 未設定・接続できないときは、この中の知識と簡単な言い回しの解釈で答える（無料・即答）
const helpButton = document.getElementById('helpButton');
const helpPanel = document.getElementById('helpPanel');
const helpClose = document.getElementById('helpClose');
const helpChat = document.getElementById('helpChat');
const helpInput = document.getElementById('helpInput');
const helpSend = document.getElementById('helpSend');
const helpModeBadge = document.getElementById('helpModeBadge');

// ---- 使い方の知識 ----
// キーワードは部分一致。重みは文字数（['語', 重み] で指定も可）。話題の中心を表す語ほど重くする

const knowledgeBase = {
    login: {
        label: 'ログイン',
        keywords: ['ログイン', 'login', '認証', 'パスワード', 'user id', 'ユーザーid', 'authentication', 'サインイン', '入れない'],
        answer: `**ログイン方法**

1. 「User ID」と「Password」を入力
2. 「ログイン」をクリック

**うまくいかないとき:**
- 「User ID または Password が違います」→ 入力を確かめてください
- 何度も失敗すると一時的に受け付けなくなります（1分間に10回まで）。1分待って再度お試しください`,
        actions: ['map', 'trouble']
    },
    map: {
        label: 'マップ',
        keywords: ['マップ', '地図', 'map', 'streetmap', 'マーカー', 'ピン', 'ズーム', '拡大', '縮小'],
        answer: `**マップの使い方**

- ホイール／ピンチで拡大・縮小、ドラッグで移動
- カメラのアイコンをクリックすると「+ SELECT」「OPEN CAMERA」
- 拡大率が低いと同じ現場のカメラは数字入りの丸（グループ）にまとまります
- 右の CAMERA LIST のカメラ名をクリックすると、その場所へ移動します
- 選択中のカメラは緑の枠と ✓ で表示されます
- 表示位置と StreetMap／CAD の切り替えは次回も引き継がれます`,
        actions: ['selection', 'cad', 'group']
    },
    selection: {
        label: 'カメラの選び方',
        keywords: ['選択', '選び', '選ぶ', 'セレクト', 'select', 'チェック', '+ all', 'clear', 'クリア', '解除', '外す', '全選択', 'まとめて'],
        answer: `**カメラの選び方**

- 各カメラの「+」「+ SELECT」で選択（もう一度押すと解除）
- CAMERA LIST の「**+ ALL**」で現場（グループ）ごとにまとめて選択
- 地図のグループをクリック →「**SELECT ALL**」でも一括選択
- CAMERA LIST 上部の「**CLEAR**」で選択をすべて解除
- 最大30台まで。選択はブラウザに保存され、戻ってきても残ります

ここで「新洲崎を全部選んで」「選択を解除して」と話しかけても操作できます`,
        actions: ['multiview', 'group']
    },
    multiview: {
        label: 'マルチビュー',
        keywords: [['マルチビュー', 4], 'multi', '複数', '同時', 'view n', '一度に', '分割'],
        answer: `**マルチビュー（複数カメラの同時表示）**

1. カメラを選択（最大30台）
2. 右上の「**VIEW N CAMERAS**」をクリック

**画面の操作:**
- タイルを**ドラッグして別のタイルに重ねる**と入れ替え（並び順は保存）
- × で閉じる、ダブルクリックで1台を大きく表示
- 上部の LAYOUT／VIEW／FPS で並び方・表示方法・コマ数を変更
- 「⛶ 全画面」か **F キー**で映像だけを画面いっぱいに表示（Esc で戻る）

**NOTE:** Safie のカメラは Safie の画面が別ウィンドウで開きます`,
        actions: ['layout', 'status', 'fps']
    },
    layout: {
        label: '並び方・表示',
        keywords: [['レイアウト', 8], ['layout', 8], ['並び', 6], ['並べ', 6], ['配置', 4], '3×3', '3x3', ['アスペクト', 6], '黒帯', '余白', 'はみ出', '切れ', 'パネル', ['入れ替', 6], ['ドラッグ', 6], '順番', '広げ', 'いっぱい', ['表示方法', 6]],
        answer: `**マルチビューの並び方・表示方法**

**LAYOUT（並び方）:**
- 標準: 9台なら3×3、8台なら3・3・2 のようなマス目
- 画面に合わせて最大化: 映像が一番大きく映る並び

**VIEW（表示方法）:**
- パネル全体: パネルいっぱいに表示（端を最大2割カット）
- 映像全体: 切らずに全体を表示（余白が出ます）
- 引き伸ばし: 画面いっぱいに伸ばす（縦横比が変わります）

**並べ替え:** タイルをドラッグして別のタイルに重ねると入れ替わります。設定と並び順はブラウザに記憶されます`,
        actions: ['multiview', 'status']
    },
    status: {
        label: '表示の意味',
        keywords: ['stream', 'snapshot', 'ストリーム', 'スナップショット', 'reconnecting', '再接続', '赤', '黄色', '緑', '丸', 'ランプ', 'last', 'connection error', 'unstable', '意味'],
        answer: `**カメラ表示の意味**

**タイル右下:**
- STREAM: 動画で受信中
- SNAPSHOT ○s: 静止画を○秒ごとに更新中（動画でつながらないカメラなど。正常です）。ふつうは1秒ごとです

**右上の丸:**
- 緑: 正常／黄: 不安定／赤: 接続できていない

**「RECONNECTING #回数 · LAST 時刻」**
最後に映った画像を表示したまま、自動で再接続しています（最大30秒おき。しばらく操作がないときは最大2分おき）。「CONNECTION ERROR」の枠をクリックすると今すぐ再接続します

**「本日のアクセス上限に達しました」**
サーバーの1日の利用上限に達しています。表示された時刻（日本では朝9時）を過ぎると自動で復帰します`,
        actions: ['trouble', 'multiview']
    },
    search: {
        label: '検索',
        keywords: ['検索', '探す', '探し', 'サーチ', 'search', '絞り込', '見つから'],
        answer: `**検索機能**

画面上部の「SEARCH LOCATION...」にカメラ名の一部を入力すると、一覧・CAMERA LIST が絞り込まれます。

- 例:「新洲崎」「東ON」「Yokkaichi」
- 検索中は CAMERA LIST のグループが自動で開きます
- ✕ または文字を消すと元に戻ります`,
        actions: ['map', 'list']
    },
    cad: {
        label: 'CAD表示',
        keywords: ['cad', '平面図', '図面', 'キャド', 'フロア', '配置図'],
        answer: `**CAD View（現場の平面図）**

1. マップ左上の「CAD View」をクリック
2. 平面図の上にカメラの位置と名前（例: 東ON4）が表示されます

**操作:**
- ホイールで拡大・縮小、ドラッグで移動、右上のボタンでリセット・全画面
- カメラをクリック →「+ SELECT」「OPEN CAMERA」
- CAMERA LIST のカメラ名をクリックすると、図面上のそのカメラが動いて位置を示します
- 緑の枠と ✓ は選択中、青く光るのは ACTIVE カメラ`,
        actions: ['map', 'selection']
    },
    list: {
        label: 'リスト表示',
        keywords: ['リスト', '一覧', 'list', 'カード', 'コピー', 'copy', 'パス', 'pass'],
        answer: `**LIST VIEW（カード一覧）**

- 「+ SELECT」: マルチビュー用に選択
- 「OPEN CAMERA」: 1台を表示
- ID・PASS は「COPY」でコピー
- 右上の「VIEW N CAMERAS」でマルチビューを開けます`,
        actions: ['map', 'multiview']
    },
    viewer: {
        label: 'カメラ表示',
        keywords: ['単体', '1台', '一台', '大きく', 'ビューア', 'viewer', '全画面', 'フルスクリーン', 'ズーム', '🔍'],
        answer: `**カメラ単体の表示**

- FPS（1秒あたりのコマ数）を右上で変更
- 虫めがねのボタン: ズーム（ホイール・ドラッグで移動）
- ⛶: 全画面表示
- つながらないときは「RETRY CONNECTION」
- マルチビューでタイルをダブルクリックしても開けます

**TIP:** マルチビューも右上の「⛶ 全画面」か **F キー**で、映像だけを画面いっぱいに並べられます`,
        actions: ['fps', 'trouble']
    },
    group: {
        label: 'グループ',
        keywords: ['グループ', 'group', '現場ごと', 'まとまって', '数字の丸', 'クラスタ'],
        answer: `**グループ（現場ごとのまとまり）**

カメラ名の「_」より前（例: 新洲崎_東ON4 → 新洲崎）が同じカメラは1つのグループになります。

- 地図を縮小すると数字入りの丸にまとまり、クリックで一覧と「SELECT ALL」
- CAMERA LIST ではグループごとに開閉でき、「+ ALL」でまとめて選択`,
        actions: ['selection', 'map']
    },
    active: {
        label: 'ACTIVE表示',
        keywords: ['active', 'アクティブ', '稼働', '青く', '光って', '波紋'],
        answer: `**ACTIVE カメラ**

稼働中・重要なカメラの印です。

- 地図・図面で青い波紋と「ACTIVE」バッジ
- CAMERA LIST でも強調表示

「アクティブなカメラは？」と聞くと一覧で答えます`,
        actions: ['map', 'search']
    },
    fps: {
        label: 'FPS設定',
        keywords: ['fps', '更新', 'フレーム', 'コマ', 'カクカク', '滑らか', 'なめらか', '頻度'],
        answer: `**FPS（1秒あたりの更新回数）**

- マルチビュー: 1〜15 FPS（標準 10 FPS）
- 単体表示: 1〜30 FPS（標準 10 FPS）
- 選んだ値は次回も使われます

動画ストリームなので、FPS を上げてもサーバーへのリクエストは増えません。回線が追いつかないカメラは**そのカメラだけ自動で下げ**（右下の「STREAM ○FPS」が黄色）、安定したら元に戻します`,
        actions: ['trouble', 'multiview']
    },
    trouble: {
        label: 'トラブル対処',
        keywords: [['全カメラ', 8], ['全部赤', 8], ['赤く', 6], 'エラー', 'error', '映らない', '見えない', '表示されない', '動かない', 'つながらない', '繋がらない', '真っ黒', '止まる', '止まった', '遅い', '重い', 'おかしい', '困', 'トラブル', '直らない', '不具合', '反映'],
        answer: `**トラブル対処**

**全カメラが赤・再接続中**
→ 現場の回線（モバイルルーター等）や電源の問題が多いです。別の現場のカメラが映るか確認してください。自動で再接続を続けるので、回線が戻れば復帰します

**1台だけ映らない**
→ そのカメラの電源・配線を確認

**動きが遅い・カクカク**
→ FPS は回線に合わせて自動で下がります。それでも重いときは FPS を下げる、同時表示の台数を減らす

**画面が新しくならない**
→ Ctrl+F5（Mac は Cmd+Shift+R）で再読み込み

**ログインできない**
→ ID・パスワードを確認。何度も失敗したら1分待つ`,
        actions: ['status', 'fps', 'login']
    }
};

const HOW_TO_PATTERN = /(方法|やり方|どうやって|どうすれ|どうしたら|仕方|とは|って何|ってなに|使い方|教えて|できる[?？]?$|できますか)/;

// 「新須崎」は「新洲崎」の表記ゆれとして扱う
function normalize(text) {
    return text.normalize('NFKC').toLowerCase().replace(/須崎/g, '洲崎');
}

function findTopic(question) {
    const q = normalize(question);
    let best = null;
    let bestScore = 0;
    for (const [key, topic] of Object.entries(knowledgeBase)) {
        let score = 0;
        topic.keywords.forEach(entry => {
            const [word, weight] = Array.isArray(entry) ? entry : [entry, entry.length];
            if (q.includes(normalize(word))) score += weight;
        });
        if (score > bestScore) {
            bestScore = score;
            best = key;
        }
    }
    return best;
}

// ---- 画面のカメラ情報を使った答えと操作（AIなしでも動く） ----

function ui() {
    return window.HaradaUI && window.HaradaUI.ready() ? window.HaradaUI : null;
}

function groupsOf(sites) {
    const groups = new Map();
    sites.forEach(site => {
        const name = window.HaradaUI.groupName(site);
        if (!groups.has(name)) groups.set(name, []);
        groups.get(name).push(site);
    });
    return groups;
}

// 「新洲崎」→「新洲崎橋」のように、グループ名の先頭部分が質問に含まれていれば一致とみなす
function findGroup(q, groups) {
    let best = null;
    let bestLength = 0;
    groups.forEach((sites, name) => {
        const n = normalize(name);
        const minLength = /^[\x00-\x7f]+$/.test(n) ? 3 : 2;
        for (let len = n.length; len >= minLength && len > bestLength; len--) {
            if (q.includes(n.slice(0, len))) {
                best = name;
                bestLength = len;
                break;
            }
        }
    });
    return best;
}

function escapeRegExp(text) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function findCameras(q, sites, groupName, groups) {
    const exact = sites.filter(site => q.includes(normalize(site.name)));
    if (exact.length) return exact;
    // 「東ON7はどこ？」のように「_」より後ろの名前だけで呼ばれた場合（東ON1 が 東ON12 に当たらないよう数字の続きは除く）
    const pool = groupName ? groups.get(groupName) : sites;
    const byShortName = pool.filter(site => {
        const short = site.name.includes('_') ? normalize(site.name.split('_').slice(1).join('_')) : '';
        return short.length >= 2 && /\D/.test(short) && new RegExp(`${escapeRegExp(short)}(?!\\d)`).test(q);
    });
    if (byShortName.length) return byShortName;
    if (!groupName) return [];
    // 「新洲崎の5番」「05と06」のような番号指定
    const numbers = [...q.matchAll(/(\d{1,3})\s*(番|号|台目)?/g)].map(m => parseInt(m[1], 10));
    if (!numbers.length) return [];
    return groups.get(groupName).filter(site => {
        const m = site.name.match(/(\d+)\s*$/);
        return m && numbers.includes(parseInt(m[1], 10));
    });
}

function namesText(sites, limit = 12) {
    const names = sites.map(site => site.name);
    return names.length > limit ? `${names.slice(0, limit).join('、')} ほか${names.length - limit}台` : names.join('、');
}

function localIntent(question) {
    const h = ui();
    if (!h) return null;
    const q = normalize(question);
    const sites = h.sites();
    const groups = groupsOf(sites);
    const groupName = findGroup(q, groups);
    const targets = findCameras(q, sites, groupName, groups);
    const groupSites = groupName ? groups.get(groupName) : [];
    const isHowTo = HOW_TO_PATTERN.test(q);
    const selected = () => h.selectedIds().map(id => sites.find(s => s.id === id)).filter(Boolean);
    const after = () => `（選択中 ${h.selectedIds().length}台）`;

    // 選択の解除
    if (!isHowTo && /(解除|外して|はずして|外す|クリア|リセット|やめ)/.test(q)) {
        const remove = targets.length ? targets : groupSites;
        if (remove.length) {
            const ids = remove.map(s => s.id);
            h.setSelection(h.selectedIds().filter(id => !ids.includes(id)));
            return { text: `${targets.length ? namesText(remove) : groupName} の選択を外しました${after()}` };
        }
        if (/(選択|全部|すべて|全て|ぜんぶ)/.test(q)) {
            h.setSelection([]);
            return { text: '選択をすべて解除しました。' };
        }
    }

    const wantsSelect = /(選択|選んで|えらんで|選ぶ|追加|入れて|チェック)/.test(q);
    const wantsOpen = /(マルチビュー|開いて|ひらいて|開く|見せて|映して|表示して|見たい)/.test(q);

    // 1台だけ開く（「東ON4を見せて」）
    if (!isHowTo && wantsOpen && !wantsSelect && !/マルチ/.test(q) && targets.length === 1) {
        return { text: `${targets[0].name} を開くボタンです。`, buttons: [{ type: 'open_camera', id: targets[0].id }] };
    }

    // 選択・マルチビューで開く
    if (!isHowTo && (wantsSelect || wantsOpen) && (targets.length || groupSites.length)) {
        const add = (targets.length ? targets : groupSites).filter(h.canSelect);
        if (!add.length) {
            return { text: `${targets.length ? namesText(targets) : groupName} はマルチビューに追加できないカメラ（外部リンク等）です。` };
        }
        const before = h.selectedIds();
        const next = /(だけ|のみ)/.test(q) ? add.map(s => s.id) : [...before, ...add.map(s => s.id).filter(id => !before.includes(id))];
        const count = h.setSelection(next);
        const skipped = next.length > count ? `\n上限${h.maxSelection}台のため、一部は選択できませんでした。` : '';
        return {
            text: `${targets.length ? namesText(add) : `${groupName} の${add.length}台`}を選択しました${after()}${skipped}`,
            buttons: [{ type: 'open_multiview' }]
        };
    }

    // 場所を示す
    if (!isHowTo && /(どこ|場所|位置|ある\?|あります)/.test(q) && targets.length) {
        const target = targets[0];
        if (!target.lat && target.cadX === null) {
            return { text: `${target.name} には地図・図面上の位置が登録されていません。` };
        }
        h.showCamera(target.id);
        return { text: `${target.name} の位置を表示しました。` };
    }

    // 台数・ACTIVE・選択中のカメラ
    if (/(選択中|選んでる|選んでいる|選択して(い|る))/.test(q) && !wantsOpen) {
        const list = selected();
        return {
            text: list.length ? `選択中は ${list.length}台です:\n${namesText(list, 30)}` : '今は何も選択されていません。',
            buttons: list.length ? [{ type: 'open_multiview' }] : []
        };
    }
    if (/(active|アクティブ|稼働)/.test(q) && /(どれ|どの|一覧|教えて|は\?|は$|何台|なんだい|ある)/.test(q) && !isHowTo) {
        const pool = groupSites.length ? groupSites : sites;
        const actives = pool.filter(s => s.isActive);
        return { text: actives.length ? `${groupName ? `${groupName} の` : ''}ACTIVE カメラは ${actives.length}台です:\n${namesText(actives, 30)}` : `${groupName ? `${groupName} には` : ''}ACTIVE のカメラはありません。` };
    }
    if (/(何台|なんだい|台数|いくつ|何個)/.test(q)) {
        if (groupName) {
            const actives = groupSites.filter(s => s.isActive).length;
            return { text: `${groupName} のカメラは ${groupSites.length}台です${actives ? `（うち ACTIVE ${actives}台）` : ''}。` };
        }
        return { text: `登録されているカメラは全部で ${sites.length}台（${groups.size}現場）です。` };
    }
    return null;
}

// ---- Claude（サーバー側）への問い合わせ ----

let aiEnabled = false;
const conversation = [];

async function checkAi() {
    if (!localStorage.getItem('authToken')) return;
    try {
        const response = await fetch('/api/help/status', { cache: 'no-store' });
        const data = await response.json();
        aiEnabled = !!data.ai;
    } catch (e) {
        aiEnabled = false;
    }
    if (helpModeBadge) {
        helpModeBadge.textContent = aiEnabled ? 'Claude' : '';
        helpModeBadge.style.display = aiEnabled ? '' : 'none';
    }
}

async function askAi(question) {
    const token = localStorage.getItem('authToken');
    const h = ui();
    const response = await fetch('/api/help', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
        body: JSON.stringify({
            messages: [...conversation, { role: 'user', content: question }].slice(-12),
            context: h ? { selectedIds: h.selectedIds(), view: h.currentView() } : {}
        })
    });
    if (response.status === 501) aiEnabled = false;
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
}

function applyAiActions(actions) {
    const h = ui();
    const buttons = [];
    (actions || []).forEach(action => {
        if (!h) return;
        if (action.type === 'set_selection') h.setSelection(action.ids || []);
        if (action.type === 'show_camera') h.showCamera(action.id);
        if (action.type === 'open_multiview_button') buttons.push({ type: 'open_multiview' });
        if (action.type === 'open_camera_button') buttons.push({ type: 'open_camera', id: action.id });
    });
    return buttons;
}

// ---- 表示 ----

function escapeHtml(text) {
    return text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function formatText(text) {
    return escapeHtml(text)
        .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
        .replace(/\n/g, '<br>');
}

function scrollToBottom() {
    helpChat.scrollTop = helpChat.scrollHeight;
}

function addUserMessage(text) {
    const message = document.createElement('div');
    message.className = 'chat-message';
    message.innerHTML = `
        <div class="chat-avatar user-avatar"></div>
        <div class="chat-content">
            <div class="chat-bubble user-bubble"></div>
        </div>
    `;
    message.querySelector('.user-bubble').textContent = text;
    helpChat.appendChild(message);
    scrollToBottom();
}

function addTypingIndicator() {
    const typing = document.createElement('div');
    typing.className = 'chat-message';
    typing.id = 'typingIndicator';
    typing.innerHTML = `
        <div class="chat-avatar assistant-avatar">H</div>
        <div class="chat-content">
            <div class="typing-indicator">
                <div class="typing-dot"></div>
                <div class="typing-dot"></div>
                <div class="typing-dot"></div>
            </div>
        </div>
    `;
    helpChat.appendChild(typing);
    scrollToBottom();
}

function removeTypingIndicator() {
    const typing = document.getElementById('typingIndicator');
    if (typing) typing.remove();
}

function buttonLabel(button) {
    if (button.type === 'open_multiview') {
        const h = ui();
        return `▶ マルチビューを開く${h ? `（${h.selectedIds().length}台）` : ''}`;
    }
    const site = ui()?.sites().find(s => s.id === button.id);
    return `▶ ${site ? site.name : 'カメラ'} を開く`;
}

// topics: 関連する使い方の話題ボタン / buttons: 画面を開くボタン
function addAssistantMessage(text, topics, buttons, note) {
    const message = document.createElement('div');
    message.className = 'chat-message';

    const actionButtons = (buttons || []).map(button =>
        `<button class="quick-btn ai-action-btn" data-action="${button.type}" data-id="${escapeHtml(button.id || '')}">${escapeHtml(buttonLabel(button))}</button>`
    );
    const topicButtons = (topics || []).filter(key => knowledgeBase[key]).map(key =>
        `<button class="quick-btn" data-question="${key}">${knowledgeBase[key].label}</button>`
    );
    const all = [...actionButtons, ...topicButtons];

    message.innerHTML = `
        <div class="chat-avatar assistant-avatar">H</div>
        <div class="chat-content">
            <div class="chat-bubble assistant-bubble">${formatText(text)}${note ? `<div class="chat-note">${escapeHtml(note)}</div>` : ''}</div>
            ${all.length ? `<div class="quick-actions">${all.join('')}</div>` : ''}
        </div>
    `;
    helpChat.appendChild(message);
    scrollToBottom();
}

const FALLBACK_TEXT = `すみません、うまく答えられませんでした。

次のような質問ができます:
・「新洲崎を全部選んで」「選択を解除して」
・「東ON4はどこ？」「アクティブなカメラは？」
・「マルチビューの並び方を変えたい」「全カメラが赤くなる」`;

function localAnswer(question) {
    const intent = localIntent(question);
    if (intent) return { text: intent.text, buttons: intent.buttons };
    const key = findTopic(question);
    if (key) return { text: knowledgeBase[key].answer, topics: knowledgeBase[key].actions };
    return { text: FALLBACK_TEXT, topics: ['selection', 'multiview', 'trouble', 'status'] };
}

let busy = false;

async function processQuestion(question, { topicKey } = {}) {
    if (busy) return;
    busy = true;
    helpSend.disabled = true;
    addUserMessage(question);
    addTypingIndicator();

    try {
        // 話題ボタンは手元の説明をすぐ出す
        if (topicKey && knowledgeBase[topicKey]) {
            await new Promise(resolve => setTimeout(resolve, 300));
            removeTypingIndicator();
            addAssistantMessage(knowledgeBase[topicKey].answer, knowledgeBase[topicKey].actions);
            return;
        }

        if (aiEnabled) {
            try {
                const result = await askAi(question);
                removeTypingIndicator();
                const buttons = applyAiActions(result.actions);
                addAssistantMessage(result.reply, [], buttons);
                conversation.push({ role: 'user', content: question }, { role: 'assistant', content: result.reply });
                return;
            } catch (e) {
                console.warn('Help AI failed, using local answer:', e.message);
                removeTypingIndicator();
                const answer = localAnswer(question);
                addAssistantMessage(answer.text, answer.topics, answer.buttons, aiEnabled ? 'AIに接続できなかったため、簡易回答です' : '');
                return;
            }
        }

        await new Promise(resolve => setTimeout(resolve, 400));
        removeTypingIndicator();
        const answer = localAnswer(question);
        addAssistantMessage(answer.text, answer.topics, answer.buttons);
    } finally {
        busy = false;
        helpSend.disabled = false;
    }
}

// ---- イベント ----

helpButton.addEventListener('click', () => {
    helpPanel.classList.toggle('show');
});

helpClose.addEventListener('click', () => {
    helpPanel.classList.remove('show');
});

helpSend.addEventListener('click', () => {
    const question = helpInput.value.trim();
    if (question) {
        processQuestion(question);
        helpInput.value = '';
    }
});

helpInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
        helpSend.click();
    }
});

helpChat.addEventListener('click', (e) => {
    const button = e.target.closest('.quick-btn');
    if (!button) return;
    const h = ui();

    if (button.dataset.action === 'open_multiview') {
        if (h && h.selectedIds().length) h.openMultiView();
        return;
    }
    if (button.dataset.action === 'open_camera') {
        if (h) h.openCamera(button.dataset.id);
        return;
    }
    const key = button.dataset.question;
    if (key) processQuestion(knowledgeBase[key] ? knowledgeBase[key].label : button.textContent, { topicKey: key });
});

// ヘルプを開いたときに AI が使えるか確認（ログイン後に開いた場合にも対応）
let aiChecked = false;
function checkAiOnce() {
    if (aiChecked || !localStorage.getItem('authToken')) return;
    aiChecked = true;
    checkAi();
}
helpButton.addEventListener('click', checkAiOnce);
document.getElementById('headerHelpBtn')?.addEventListener('click', checkAiOnce);
checkAiOnce();
