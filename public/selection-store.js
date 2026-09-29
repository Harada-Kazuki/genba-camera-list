// 選択中のカメラ（一覧画面とマルチビューで共有し、ブラウザに保存する）
const SelectionStore = {
    KEY: 'selectedCameras',

    load() {
        try {
            const list = JSON.parse(localStorage.getItem(this.KEY));
            return Array.isArray(list) ? list.filter(cam => cam && typeof cam.id === 'string') : [];
        } catch (e) {
            return [];
        }
    },

    save(list) {
        try {
            localStorage.setItem(this.KEY, JSON.stringify(list));
        } catch (e) {
            // 保存できなくても画面上の選択はそのまま使える
        }
    }
};
