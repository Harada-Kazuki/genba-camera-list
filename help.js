// AIヘルプアシスタント
document.addEventListener('DOMContentLoaded', function() {
    const helpButton = document.getElementById('helpButton');
    const helpPanel = document.getElementById('helpPanel');
    const helpClose = document.getElementById('helpClose');
    const helpChat = document.getElementById('helpChat');
    const helpInput = document.getElementById('helpInput');
    const helpSend = document.getElementById('helpSend');

    if (!helpButton) {
        console.error('helpButton not found');
        return;
    }

    helpButton.addEventListener('click', function(e) {
        e.preventDefault();
        e.stopPropagation();
        console.log('Help button clicked!'); // デバッグ用
        helpPanel.classList.toggle('show');
    });
const knowledgeBase = {
    login: {
        answer: `**ログイン方法**

1. 画面に表示される「User ID」と「Password」を入力してください
2. 「ACCESS」ボタンをクリック
3. 認証が成功すると、カメラ一覧画面に移動します

**トラブルシューティング:**
- 「Authentication Failed」と表示される場合は、IDまたはパスワードが間違っています
- 何度も失敗するとレート制限がかかることがあります（1分間に10回まで）`,
        actions: ['map', 'search']
    },
    map: {
        answer: `**マップビューの使い方**

📍 **基本操作:**
- マウスホイール/ピンチで拡大・縮小
- ドラッグで地図を移動
- カメラマーカーをクリックで詳細表示

📹 **マーカーの種類:**
- 通常マーカー（📹）: 個別カメラ
- グループマーカー（数字付き円）: 複数カメラのグループ
- 青い波紋: ACTIVEカメラ

**TIPS:**
- ズームレベル16以上でグループが個別表示されます
- サイドバーからカメラ名をクリックすると、その場所にジャンプします`,
        actions: ['multiview', 'cad']
    },
    multiview: {
        answer: `**マルチビュー機能**

複数のカメラを同時に表示できます。

📺 **使い方:**
1. カメラカードの「+ SELECT」ボタンで選択（最大9台）
2. 画面上部の「VIEW X CAMERAS」ボタンをクリック
3. 選択したカメラが同時に表示されます

⚙️ **便利な機能:**
- FPS（更新頻度）を1〜30FPSで調整可能
- カメラをダブルクリックで単独表示に切り替え
- 全画面表示対応

**NOTE:** Safieカメラは専用ダッシュボードが開きます`,
        actions: ['search', 'viewer']
    },
    search: {
        answer: `**検索機能**

🔍 **使い方:**
- 画面上部の検索ボックスにカメラ名を入力
- リアルタイムで絞り込み表示されます
- 部分一致で検索可能

**検索のコツ:**
- グループ名で検索すると、関連カメラがまとめて表示されます
- 「ACTIVE」で稼働中のカメラだけを絞り込めます`,
        actions: ['map', 'list']
    },
    cad: {
        answer: `**CADビュー（平面図表示）**

🏗️ **使い方:**
1. マップビューで「CAD View」ボタンをクリック
2. 現場の平面図上にカメラ位置が表示されます

**操作方法:**
- マウスホイールで拡大・縮小
- ドラッグで移動
- カメラアイコンをクリックで詳細表示
- 右上のコントロールボタンで操作

**凡例:**
- 青く光るマーカー: ACTIVEカメラ
- 通常マーカー: その他のカメラ`,
        actions: ['map', 'multiview']
    },
    list: {
        answer: `**リストビュー**

📋 **カメラ一覧の見方:**
- カード形式でカメラ情報を表示
- ACTIVEカメラは青いラインで強調表示
- ID・パスワードは「COPY」ボタンで簡単コピー

**アクション:**
- 「OPEN CAMERA」: 個別カメラ表示
- 「+ SELECT」: マルチビュー用に選択
- カード全体が選択可能状態になります`,
        actions: ['map', 'multiview']
    },
    viewer: {
        answer: `**個別カメラビューアー**

📹 **機能:**
- リアルタイム映像表示（デフォルト5FPS）
- FPS調整: 1〜30FPSで変更可能
- ズーム機能: ホイールまたはボタンで操作
- 全画面表示対応

**操作方法:**
- 🔍ボタン: ズームモード切替
- ⛶ボタン: 全画面表示
- ズーム時: ドラッグで移動可能
- ダブルクリック: ズームトグル

**TIPS:** 
- 接続エラーが続く場合は「RETRY」ボタンをクリック
- FPSを下げると通信量が減ります`,
        actions: ['multiview', 'map']
    },
    group: {
        answer: `**グループマーカー機能**

👥 **グループ表示:**
- 同じグループのカメラは自動的にまとめて表示されます
- グループマーカーをクリックすると、所属カメラの一覧が表示されます

**グループ操作:**
- 「SELECT ALL」: グループ全体を一括選択
- 個別カメラの選択・表示も可能
- ACTIVEカメラの数が表示されます

**自動クラスタリング:**
- ズームアウト時: グループ表示
- ズームイン時: 個別表示に切り替わります`,
        actions: ['map', 'multiview']
    },
    active: {
        answer: `**ACTIVEカメラについて**

✨ **ACTIVEカメラとは:**
現在稼働中・重要なカメラを示すマーカーです。

**表示の特徴:**
- 青い波紋エフェクト（ソナー）
- 「ACTIVE」バッジ表示
- サイドバーでも強調表示

**フィルタリング:**
- 検索で「ACTIVE」と入力すると、稼働中のカメラだけを表示できます`,
        actions: ['search', 'map']
    },
    fps: {
        answer: `**FPS（更新頻度）設定**

⚡ **FPSとは:**
1秒間に何回画像を更新するかの設定です。

**推奨設定:**
- **30 FPS**: 高速監視（通信量大）
- **5 FPS**: 通常監視（デフォルト・推奨）
- **1 FPS**: 低速確認（通信量小）

**使い分け:**
- リアルタイム監視: 15〜30 FPS
- 定期確認: 5 FPS
- 通信節約: 1〜2 FPS

**注意:** FPSが高いほど通信量が増加します`,
        actions: ['viewer', 'multiview']
    },
    error: {
        answer: `**エラー対処法**

❌ **よくあるエラー:**

**1. 「Authentication Failed」**
→ IDまたはパスワードを確認してください

**2. 「Connection Error」**
→ カメラが停止しているか、ネットワークエラーです
→ 「RETRY」ボタンで再試行

**3. 「Too many requests」**
→ レート制限に達しました。1分待ってから再試行してください

**4. 画像が表示されない**
→ ブラウザのキャッシュをクリア
→ 別のブラウザで試す

**5. 動作が重い**
→ FPSを下げる
→ 同時表示カメラ数を減らす`,
        actions: ['login', 'viewer']
    }
};

const actionLabels = {
    login: 'ログイン',
    map: 'マップ',
    multiview: 'マルチビュー',
    search: '検索',
    cad: 'CAD表示',
    list: 'リスト表示',
    viewer: 'カメラ表示',
    group: 'グループ',
    active: 'ACTIVE表示',
    fps: 'FPS設定',
    error: 'エラー対処'
};

helpButton.addEventListener('click', () => {
    helpPanel.classList.toggle('show');
});

helpClose.addEventListener('click', () => {
    helpPanel.classList.remove('show');
});

function addUserMessage(text) {
    const message = document.createElement('div');
    message.className = 'chat-message';
    message.innerHTML = `
        <div class="chat-avatar user-avatar">👤</div>
        <div class="chat-content">
            <div class="chat-bubble user-bubble">${text}</div>
        </div>
    `;
    helpChat.appendChild(message);
    helpChat.scrollTop = helpChat.scrollHeight;
}

function addTypingIndicator() {
    const typing = document.createElement('div');
    typing.className = 'chat-message';
    typing.id = 'typingIndicator';
    typing.innerHTML = `
        <div class="chat-avatar assistant-avatar">🤖</div>
        <div class="chat-content">
            <div class="typing-indicator">
                <div class="typing-dot"></div>
                <div class="typing-dot"></div>
                <div class="typing-dot"></div>
            </div>
        </div>
    `;
    helpChat.appendChild(typing);
    helpChat.scrollTop = helpChat.scrollHeight;
}

function removeTypingIndicator() {
    const typing = document.getElementById('typingIndicator');
    if (typing) typing.remove();
}

function addAssistantMessage(text, actions) {
    const message = document.createElement('div');
    message.className = 'chat-message';
    
    const formattedText = text
        .replace(/\*\*(.*?)\*\*/g, '<strong style="color: #22c55e;">$1</strong>')
        .replace(/\n/g, '<br>');
    
    let actionsHtml = '';
    if (actions && actions.length > 0) {
        const actionButtons = actions.map(action => {
            const label = actionLabels[action] || action;
            return '<button class="quick-btn" data-question="' + action + '">' + label + '</button>';
        }).join('');
        actionsHtml = '<div class="quick-actions">' + actionButtons + '</div>';
    }
    
    message.innerHTML = `
        <div class="chat-avatar assistant-avatar">🤖</div>
        <div class="chat-content">
            <div class="chat-bubble assistant-bubble">${formattedText}</div>
            ${actionsHtml}
        </div>
    `;
    helpChat.appendChild(message);
    helpChat.scrollTop = helpChat.scrollHeight;
}

function handleQuestion(question) {
    const lowerQuestion = question.toLowerCase();
    
    for (const key in knowledgeBase) {
        if (lowerQuestion.includes(key) || 
            (actionLabels[key] && lowerQuestion.includes(actionLabels[key].toLowerCase()))) {
            return knowledgeBase[key];
        }
    }
    
    if (lowerQuestion.includes('ログイン') || lowerQuestion.includes('認証')) {
        return knowledgeBase.login;
    }
    if (lowerQuestion.includes('マップ') || lowerQuestion.includes('地図')) {
        return knowledgeBase.map;
    }
    if (lowerQuestion.includes('マルチ') || lowerQuestion.includes('複数')) {
        return knowledgeBase.multiview;
    }
    if (lowerQuestion.includes('検索') || lowerQuestion.includes('探す')) {
        return knowledgeBase.search;
    }
    if (lowerQuestion.includes('cad') || lowerQuestion.includes('平面図')) {
        return knowledgeBase.cad;
    }
    if (lowerQuestion.includes('リスト') || lowerQuestion.includes('一覧')) {
        return knowledgeBase.list;
    }
    if (lowerQuestion.includes('カメラ') || lowerQuestion.includes('映像')) {
        return knowledgeBase.viewer;
    }
    if (lowerQuestion.includes('グループ')) {
        return knowledgeBase.group;
    }
    if (lowerQuestion.includes('active') || lowerQuestion.includes('稼働')) {
        return knowledgeBase.active;
    }
    if (lowerQuestion.includes('fps') || lowerQuestion.includes('更新')) {
        return knowledgeBase.fps;
    }
    if (lowerQuestion.includes('エラー') || lowerQuestion.includes('動かない') || lowerQuestion.includes('表示されない')) {
        return knowledgeBase.error;
    }
    
    return null;
}

function processQuestion(question) {
    addUserMessage(question);
    addTypingIndicator();
    
    setTimeout(() => {
        removeTypingIndicator();
        
        const answer = handleQuestion(question);
        
        if (answer) {
            addAssistantMessage(answer.answer, answer.actions);
        } else {
            addAssistantMessage(
                '申し訳ございません。その質問には対応していません。<br><br>以下のトピックについて質問できます：<br>・ログイン方法<br>・マップの使い方<br>・マルチビュー機能<br>・検索機能<br>・CAD表示<br>・カメラビューアー<br>・エラー対処法',
                ['login', 'map', 'multiview', 'search']
            );
        }
    }, 800);
}

helpSend.addEventListener('click', () => {
    const question = helpInput.value.trim();
    if (question) {
        processQuestion(question);
        helpInput.value = '';
    }
});

helpInput.addEventListener('keypress', (e) => {
    if (e.key === 'Enter') {
        helpSend.click();
    }
});

helpChat.addEventListener('click', (e) => {
    if (e.target.classList.contains('quick-btn')) {
        const question = e.target.dataset.question;
        const label = e.target.textContent;
        processQuestion(label);
    }
});
