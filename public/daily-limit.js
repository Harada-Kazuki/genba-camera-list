// Cloudflare Workers 無料プランの「1日のリクエスト数の上限」に達したときの判定と案内（全画面共通）
//
// 上限を超えると Worker は呼ばれず、Cloudflare が 429 と HTML のエラーページ（Error 1027）を返す。
// Worker 自身が返す 429（短時間のアクセス集中）は JSON なので、JSON でない 429 を上限超過とみなす。
// 上限は毎日 UTC 0:00（日本時間 9:00）に戻る。
const DailyLimit = {
    isLimitResponse(response) {
        return response.status === 429 && !(response.headers.get('Content-Type') || '').includes('json');
    },

    // 上限が戻る時刻（見ている人の現地時刻。日本なら「9:00」）
    resetTimeText() {
        const reset = new Date();
        reset.setUTCHours(24, 0, 0, 0);
        return reset.toLocaleTimeString('ja-JP', { hour: 'numeric', minute: '2-digit', hour12: false });
    },

    message() {
        return `本日のアクセス上限に達しました。${this.resetTimeText()} 以降にもう一度お試しください。`;
    },

    // ヘッダーなど狭い場所用
    shortMessage() {
        return `本日のアクセス上限（${this.resetTimeText()} に再開）`;
    }
};
