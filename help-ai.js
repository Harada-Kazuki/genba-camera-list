// Harada.AI（ヘルプ）: Claude が使い方の質問に答え、頼まれたら画面操作（カメラの選択など）を行う
//
// 環境変数 ANTHROPIC_API_KEY（Secret）を設定したときだけ有効。未設定ならブラウザ側の簡易回答で動く。
// HELP_AI_MODEL でモデルを変更できる（既定: claude-opus-5-5）。
import Anthropic from '@anthropic-ai/sdk';
import { betaTool } from '@anthropic-ai/sdk/helpers/beta/json-schema';

const DEFAULT_MODEL = 'claude-opus-5-5';
// 拒否時の自動フォールバック（fallbacks: "default"）と effort 指定に対応しているモデル
const FULL_FEATURE_MODELS = new Set(['claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5', 'claude-fable-5-1']);

const MAX_SELECTION = 30;
const MAX_HISTORY_MESSAGES = 12;
const MAX_MESSAGE_CHARS = 2000;

export class HelpInputError extends Error {}

export function isHelpAiConfigured(env) {
  return !!env.ANTHROPIC_API_KEY;
}

export function helpAiModel(env) {
  return env.HELP_AI_MODEL || DEFAULT_MODEL;
}

// ---- システムプロンプト（固定部分。キャッシュされる） ----

const APP_GUIDE = `あなたは「現場カメラリスト」（建設現場の監視カメラをブラウザで見るシステム）の使い方サポート担当「AI.Harada」です。利用者は現場監督や事務所の担当者で、ITに詳しいとは限りません。

# 回答のしかた
- 日本語で、短く具体的に答える。手順は番号付きで、画面のボタン名はそのまま書く（例:「VIEW 12 CAMERAS」「+ ALL」）。
- 太字は **このように** 書ける。見出しや表は使わない。
- 分からないこと・このシステムにない機能は推測で答えず、そう伝えて管理者への確認を勧める。
- あなたはカメラの映像そのものは見られない。カメラのパスワードや接続先も知らない（LIST VIEW の COPY ボタンで確認できるものだけ案内する）。
- 登録カメラの一覧と「画面の状態」はシステムから渡される。そこにないカメラを作り上げない。

# 画面操作ツール
利用者がはっきり頼んだときだけ使う（例:「新洲崎を全部選んで」「東ON4と東ON7だけにして」「北OFF3はどこ?」「マルチビューで見たい」）。
「新須崎」と書かれた場合は「新洲崎」のこと（正式名称は新洲崎）。
- select_cameras: カメラの選択を変える（add=追加 / replace=置き換え / remove=外す）。グループ全部なら、そのグループの ID をすべて渡す。上限は30台。
- clear_selection: 選択をすべて解除する。
- show_camera_location: 地図または CAD 図面上でそのカメラの位置を示す。
- add_open_multiview_button / add_open_camera_button: 会話の中に「開く」ボタンを出す（画面は利用者がボタンを押して開く）。
操作したら、結果（何台選択中か等）を一言で伝える。

# 画面の説明
## ログイン
User ID と Password を入れて「ログイン」を押す。1分間に10回以上失敗すると一時的にロックされる。

## 一覧画面（現場カメラリスト）
- 上部: 検索欄（カメラ名で絞り込み）、MAP VIEW / LIST VIEW の切り替え、右上に「VIEW N CAMERAS」（選択中のカメラをマルチビューで開く）、?（このヘルプ）、LOGOUT。
- MAP VIEW: 左上で StreetMap（地図）と CAD View（現場の平面図）を切り替え。選んだ表示と地図の位置はブラウザに記憶される。
  - 地図: 拡大率が低いと同じ現場のカメラは数字入りの丸（グループマーカー）にまとまる。クリックでカメラ一覧が開き、「+」で個別選択、「SELECT ALL」で全選択（全部選択済みなら「DESELECT ALL」で解除）、「OPEN」で単体表示。
  - CAD 図面: カメラ名の「_」より後ろ（例: 新洲崎_東ON4 なら「東ON4」）が常に表示される。アイコンをクリックすると「+ SELECT」「OPEN CAMERA」。ホイールで拡大、ドラッグで移動、右上のボタンで拡大縮小・リセット・全画面。
  - 選択中のカメラは緑の枠と ✓ で表示。ACTIVE（青く光る・ACTIVE バッジ）は稼働中・重要なカメラの印。
  - 右側の CAMERA LIST: 現場（グループ）ごとに一覧。見出しクリックで開閉、「+ ALL」でグループをまとめて選択（「✓ ALL」で解除）、各カメラの「+」で選択、カメラ名クリックで地図や図面上の位置を表示。上部の「CLEAR」で選択をすべて解除。検索中はグループが自動で開く。
- LIST VIEW: カード形式の一覧。「+ SELECT」で選択、「OPEN CAMERA」で単体表示、ID・PASS は「COPY」でコピー。
- 選択は最大30台。ブラウザに保存され、マルチビューから戻っても再読み込みしても残る。
- Safie のカメラは Safie の画面が別ウィンドウで開く（マルチビューにはまとまらない）。外部リンクのカメラはマルチビューに追加できない。ポップアップがブロックされたらブラウザで許可する。

## マルチビュー（複数カメラの同時表示）
- 上部の「LAYOUT」: 標準（9台なら3×3、8台なら3・3・2）／画面に合わせて最大化。
- 「VIEW」: パネル全体（パネルいっぱいに表示、端を最大2割カット）／映像全体（切らずに全体を表示）／引き伸ばし。
- 「FPS」: 1〜15（標準10。1秒あたりのコマ数）。動画ストリームなので上げてもリクエスト数は増えないが、現場の回線は多く使う。回線が追いつかないカメラは自動でそのカメラだけ下げ（右下の STREAM ○FPS が黄色になる）、安定したら元に戻す。選んだ値は保存される。
- 右上の「⛶ 全画面」または F キー: ヘッダーも隠して映像だけを画面いっぱいに表示（3×3 なら16:9の画面にぴったり収まる）。画面の上端にマウスを持っていくとメニューが出る。Esc か F キーで元に戻す。
- タイルをドラッグして別のタイルに重ねると入れ替わる（並び順は保存される）。× で閉じる（選択からも外れる）。ダブルクリックで単体表示。
- タイル右下の STREAM ○FPS は動画で受信中（黄色は回線に合わせて自動で下げている）、SNAPSHOT ○s は静止画を○秒ごとに更新中（動画でつながらないカメラなど。正常）。通常は1秒ごと。まれに接続の都合で1枚ずつ取りに行く方式になり、そのときだけサーバーの利用回数を抑えるため間隔が長くなる（1台3秒以上。台数が多いほど、また10分操作がないとさらに長くなり、マウスを動かすと戻る）。
- 右上の丸: 緑=正常、黄=不安定、赤=接続できていない。赤でも自動で再接続を続ける（最大30秒おき。10分操作がないときは最大2分おき）。「RECONNECTING #回数 · LAST 時刻」は最後に映った画像を表示したまま再接続中という意味。「CONNECTION ERROR」の枠をクリックすると今すぐ再接続。
- タブを裏に回している間は通信を止め、戻ると再開する。

## 単体表示（1台を大きく表示）
FPS の変更（標準10、1〜30）、虫めがねのボタンでズーム（ホイール・ドラッグで移動）、⛶で全画面、つながらないときは「RETRY CONNECTION」。

# よくあるトラブル
- 全カメラが赤・再接続中: 現場側の回線（モバイルルーター等）や電源の問題が多い。別の現場のカメラが映るか確認し、映るなら現場側を確認。しばらく待てば自動で復帰する。
- 「本日のアクセス上限に達しました」と出る（ログイン画面・映像画面）: サーバー（Cloudflare 無料プラン）の1日の利用上限に達している。表示された時刻（日本では朝9時）に自動で戻る。頻繁に起きる場合は管理者に相談。
- 1台だけ映らない: そのカメラの電源・配線・設定を確認。
- 動きが遅い・カクカク: FPS は回線に合わせて自動で下がる。それでも重いときは FPS を下げる、同時に表示する台数を減らす。
- 画面が新しくならない: Ctrl+F5（Mac は Cmd+Shift+R）で再読み込み。
- ログインできない: ID・パスワードを確認。何度も失敗したら1分待つ。`;

// ---- カメラ一覧（環境変数から。パスワード・接続先は含めない） ----

export function listCameras(env) {
  const cameras = [];
  let index = 1;
  while (env[`SITE_${index}_NAME`]) {
    const name = env[`SITE_${index}_NAME`];
    const url = env[`SITE_${index}_URL`] || '';
    const wsUrl = env[`SITE_${index}_WS_URL`] || '';
    const redirectUrl = (env[`SITE_${index}_REDIRECT_URL`] || '').trim();
    const isSafie = wsUrl.includes('safie.link') || url.includes('safie.link');
    const kind = redirectUrl ? 'external' : isSafie ? 'safie' : 'camera';
    cameras.push({
      id: env[`SITE_${index}_ID`] || '',
      name,
      group: name.split('_')[0],
      active: env[`SITE_${index}_ACTIVE`] === 'true',
      onMap: !!(parseFloat(env[`SITE_${index}_LAT`]) && parseFloat(env[`SITE_${index}_LNG`])),
      onCad: !!env[`SITE_${index}_CAD_X`] && !!env[`SITE_${index}_CAD_Y`],
      kind,
      selectable: kind === 'external' ? false : kind === 'safie' ? !!url : true
    });
    index++;
  }
  return cameras.filter(cam => cam.id);
}

function cameraListText(cameras) {
  const kindLabel = { camera: '', safie: ' Safie', external: ' 外部リンク(選択不可)' };
  const groups = new Map();
  cameras.forEach(cam => {
    if (!groups.has(cam.group)) groups.set(cam.group, []);
    groups.get(cam.group).push(cam);
  });
  const lines = ['# 登録カメラ一覧（名前 [ID] と属性）'];
  groups.forEach((list, group) => {
    const active = list.filter(cam => cam.active).length;
    lines.push(`## ${group}（${list.length}台${active ? `、ACTIVE ${active}台` : ''}）`);
    list.forEach(cam => {
      const flags = [
        cam.active ? 'ACTIVE' : '',
        cam.onMap ? '地図' : '',
        cam.onCad ? '図面' : ''
      ].filter(Boolean).join('・');
      lines.push(`- ${cam.name} [${cam.id}]${flags ? ` ${flags}` : ''}${kindLabel[cam.kind]}`);
    });
  });
  return lines.join('\n');
}

// ---- 入力チェック ----

function parseRequest(body, camerasById) {
  if (!body || !Array.isArray(body.messages) || body.messages.length === 0) {
    throw new HelpInputError('messages is required');
  }
  const messages = body.messages.slice(-MAX_HISTORY_MESSAGES).map(m => {
    if (!m || (m.role !== 'user' && m.role !== 'assistant') || typeof m.content !== 'string') {
      throw new HelpInputError('invalid message');
    }
    const content = m.content.trim().slice(0, MAX_MESSAGE_CHARS);
    if (!content) throw new HelpInputError('empty message');
    return { role: m.role, content };
  });
  while (messages.length && messages[0].role !== 'user') messages.shift();
  if (!messages.length || messages[messages.length - 1].role !== 'user') {
    throw new HelpInputError('last message must be from user');
  }

  const context = body.context && typeof body.context === 'object' ? body.context : {};
  const selectedIds = Array.isArray(context.selectedIds)
    ? [...new Set(context.selectedIds.filter(id => typeof id === 'string' && camerasById.get(id)?.selectable))].slice(0, MAX_SELECTION)
    : [];
  const view = ['map', 'cad', 'list'].includes(context.view) ? context.view : 'map';
  return { messages, selectedIds, view };
}

function stateText(selectedIds, view, camerasById) {
  const viewLabel = { map: 'MAP VIEW（StreetMap）', cad: 'MAP VIEW（CAD 図面）', list: 'LIST VIEW' }[view];
  const names = selectedIds.map(id => camerasById.get(id).name);
  return `[画面の状態] 表示中: ${viewLabel} / 選択中: ${names.length ? `${names.length}台（${names.join('、')}）` : 'なし'}`;
}

// ---- 画面操作ツール（ブラウザで実行する操作を記録し、結果を Claude に返す） ----

function createTools(camerasById, state) {
  const describe = ids => ids.map(id => camerasById.get(id)?.name || id).join('、');

  return [
    betaTool({
      name: 'select_cameras',
      description: 'マルチビュー用のカメラ選択を変更する。mode: add=今の選択に追加、replace=指定したカメラだけにする、remove=指定したカメラを外す。camera_ids は登録カメラ一覧の [ID]。',
      inputSchema: {
        type: 'object',
        properties: {
          camera_ids: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 100 },
          mode: { type: 'string', enum: ['add', 'replace', 'remove'] }
        },
        required: ['camera_ids', 'mode'],
        additionalProperties: false
      },
      run: ({ camera_ids, mode }) => {
        const unknown = camera_ids.filter(id => !camerasById.has(id));
        const notSelectable = camera_ids.filter(id => camerasById.has(id) && !camerasById.get(id).selectable);
        const valid = [...new Set(camera_ids.filter(id => camerasById.get(id)?.selectable))];

        let next;
        if (mode === 'remove') {
          next = state.selection.filter(id => !valid.includes(id));
        } else {
          next = mode === 'replace' ? [] : [...state.selection];
          valid.forEach(id => {
            if (!next.includes(id)) next.push(id);
          });
        }
        const overLimit = next.slice(MAX_SELECTION);
        next = next.slice(0, MAX_SELECTION);

        state.selection = next;
        state.selectionChanged = true;

        const notes = [`選択中 ${next.length}台`];
        if (overLimit.length) notes.push(`上限${MAX_SELECTION}台のため未選択: ${describe(overLimit)}`);
        if (notSelectable.length) notes.push(`選択できないカメラ（外部リンク等）: ${describe(notSelectable)}`);
        if (unknown.length) notes.push(`存在しないID: ${unknown.join('、')}`);
        return notes.join(' / ');
      }
    }),
    betaTool({
      name: 'clear_selection',
      description: 'カメラの選択をすべて解除する。',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      run: () => {
        state.selection = [];
        state.selectionChanged = true;
        return '選択をすべて解除しました（選択中 0台）';
      }
    }),
    betaTool({
      name: 'show_camera_location',
      description: '地図または CAD 図面上で、指定したカメラの位置を示す（画面が移動し、そのカメラのポップアップが開く）。',
      inputSchema: {
        type: 'object',
        properties: { camera_id: { type: 'string' } },
        required: ['camera_id'],
        additionalProperties: false
      },
      run: ({ camera_id }) => {
        const cam = camerasById.get(camera_id);
        if (!cam) return `存在しないID: ${camera_id}`;
        if (!cam.onMap && !cam.onCad) return `${cam.name} には地図・図面上の位置が登録されていません`;
        state.showCamera = camera_id;
        return `${cam.name} の位置を${cam.onCad && state.view === 'cad' ? 'CAD 図面' : '地図'}上で表示します`;
      }
    }),
    betaTool({
      name: 'add_open_multiview_button',
      description: '会話の中に「マルチビューを開く」ボタンを表示する。選択中のカメラが1台以上必要。',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      run: () => {
        if (state.selection.length === 0) return 'エラー: 選択中のカメラが0台です。先に select_cameras で選択してください。';
        state.offerMultiview = true;
        return `「マルチビューを開く（${state.selection.length}台）」ボタンを表示します`;
      }
    }),
    betaTool({
      name: 'add_open_camera_button',
      description: '会話の中に、指定したカメラを単体で開くボタンを表示する。',
      inputSchema: {
        type: 'object',
        properties: { camera_id: { type: 'string' } },
        required: ['camera_id'],
        additionalProperties: false
      },
      run: ({ camera_id }) => {
        const cam = camerasById.get(camera_id);
        if (!cam) return `存在しないID: ${camera_id}`;
        if (!state.openCameras.includes(camera_id)) state.openCameras.push(camera_id);
        return `「${cam.name} を開く」ボタンを表示します`;
      }
    })
  ];
}

// ---- 本体 ----

export async function answerHelpQuestion(env, body) {
  const cameras = listCameras(env);
  const camerasById = new Map(cameras.map(cam => [cam.id, cam]));
  const { messages, selectedIds, view } = parseRequest(body, camerasById);

  const state = {
    view,
    selection: selectedIds,
    selectionChanged: false,
    showCamera: null,
    offerMultiview: false,
    openCameras: []
  };

  // 最後の質問の前に今の画面の状態を添える（キャッシュされる固定部分より後ろに置く）
  const last = messages[messages.length - 1];
  messages[messages.length - 1] = {
    role: 'user',
    content: [
      { type: 'text', text: stateText(selectedIds, view, camerasById) },
      { type: 'text', text: last.content }
    ]
  };

  const model = helpAiModel(env);
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, timeout: 60000, maxRetries: 1 });

  const finalMessage = await client.beta.messages.toolRunner({
    model,
    max_tokens: 16000,
    system: [
      { type: 'text', text: APP_GUIDE },
      { type: 'text', text: cameraListText(cameras), cache_control: { type: 'ephemeral' } }
    ],
    tools: createTools(camerasById, state),
    messages,
    max_iterations: 6,
    ...(FULL_FEATURE_MODELS.has(model) ? {
      // 使い方の質問なので考える量は少なめ。安全分類で断られた場合は自動で別モデルが答える
      output_config: { effort: 'low' },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default'
    } : {})
  });

  if (finalMessage.usage) {
    console.log('Help AI usage:', JSON.stringify({
      model: finalMessage.model,
      input: finalMessage.usage.input_tokens,
      cacheRead: finalMessage.usage.cache_read_input_tokens,
      cacheWrite: finalMessage.usage.cache_creation_input_tokens,
      output: finalMessage.usage.output_tokens
    }));
  }

  let reply;
  if (finalMessage.stop_reason === 'refusal') {
    reply = '申し訳ありません、その内容にはお答えできません。カメラやこのシステムの使い方について質問してください。';
  } else {
    reply = finalMessage.content
      .filter(block => block.type === 'text')
      .map(block => block.text)
      .join('\n')
      .trim();
    if (finalMessage.stop_reason === 'max_tokens') reply += '\n（回答が長すぎたため途中で切れました）';
    if (!reply) reply = '操作しました。';
  }

  const actions = [];
  if (state.selectionChanged) actions.push({ type: 'set_selection', ids: state.selection });
  if (state.showCamera) actions.push({ type: 'show_camera', id: state.showCamera });
  if (state.offerMultiview) actions.push({ type: 'open_multiview_button' });
  state.openCameras.forEach(id => actions.push({ type: 'open_camera_button', id }));

  return { reply, actions, model: finalMessage.model };
}

export { Anthropic };
