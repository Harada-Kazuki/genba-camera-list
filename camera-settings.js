// カメラ設定の上書き・追加（git push で反映できるようにするための設定ファイル）
//
// - ここに書いた値は、Cloudflare に登録した同じ名前の環境変数（Secret）より優先される
// - パスワードは書かない。{ from: 'SITE_1_CAMERA_PASSWORD' } のように、登録済みの Secret を参照する
// - SITE_n の番号は 1 から途切れずに続いている必要がある（9〜28 は他の現場が使用中）
// - Cloudflare 側に登録し直した項目は、ここから消してよい

const SHARED_LOGIN = {
  CAMERA_USER: { from: 'SITE_1_CAMERA_USER' },
  CAMERA_PASSWORD: { from: 'SITE_1_CAMERA_PASSWORD' }
};

// 新洲崎（新洲崎出入口工事）2026-09 時点の12台。緯度経度は旧設定の位置と CAD 図面の対応から算出
const SITES = {
  1: { NAME: '新洲崎_東ON4', CAMERA_HOST: 'c3gu4g8m6.grview.net', LAT: '35.1625225', LNG: '136.8911679', CAD_X: '39.83', CAD_Y: '41.40' },
  2: { NAME: '新洲崎_西OFF0', CAMERA_HOST: 'c3gu4g8m7.grview.net', LAT: '35.1621585', LNG: '136.8976537', CAD_X: '77.91', CAD_Y: '43.36' },
  3: { NAME: '新洲崎_東ON7', CAMERA_HOST: 'c3gu4g8m3.grview.net', LAT: '35.1625285', LNG: '136.8938483', CAD_X: '55.54', CAD_Y: '40.90' },
  4: { NAME: '新洲崎_西OFF5', CAMERA_HOST: 'c3gu4g8m2.grview.net', LAT: '35.1621219', LNG: '136.8947148', CAD_X: '60.69', CAD_Y: '44.16' },
  5: { NAME: '新洲崎_東ON12', CAMERA_HOST: 'c3gu4g8m8.grview.net', LAT: '35.1623829', LNG: '136.8976570', CAD_X: '77.89', CAD_Y: '41.48' },
  6: { NAME: '新洲崎_北OFF7', CAMERA_HOST: 'c3gu4g8m4.grview.net', LAT: '35.1605742', LNG: '136.8909766', CAD_X: '39.05', CAD_Y: '57.75' },
  7: { NAME: '新洲崎_西OFF12', CAMERA_HOST: 'c3gu4g8m10.grview.net', LAT: '35.1627865', LNG: '136.8890756', CAD_X: '27.52', CAD_Y: '39.54' },
  8: { NAME: '新洲崎_西OFF8', CAMERA_HOST: 'c3gu4g8m5.grview.net', LAT: '35.1620852', LNG: '136.8921973', CAD_X: '45.94', CAD_Y: '44.89' },
  29: { NAME: '新洲崎_北OFF9', ID: 'oby-shinsuzaki9', CAMERA_HOST: 'c3gu4g8m9.grview.net', ...SHARED_LOGIN, LAT: '35.1619477', LNG: '136.8904205', CAD_X: '35.55', CAD_Y: '46.34' },
  30: { NAME: '新洲崎_北OFF3', ID: 'oby-shinsuzaki10', CAMERA_HOST: 'c3gu4g8m11.grview.net', ...SHARED_LOGIN, LAT: '35.1579685', LNG: '136.8915351', CAD_X: '42.78', CAD_Y: '79.48' },
  31: { NAME: '新洲崎_街2', ID: 'oby-shinsuzaki11', CAMERA_HOST: 'c3gu4g8m12.grview.net', ...SHARED_LOGIN, LAT: '35.1644035', LNG: '136.8868515', CAD_X: '14.20', CAD_Y: '26.37' },
  32: { NAME: '新洲崎_北ON2', ID: 'oby-shinsuzaki12', CAMERA_HOST: 'c3gu4g8m1.grview.net', ...SHARED_LOGIN, LAT: '35.1634658', LNG: '136.8904735', CAD_X: '35.59', CAD_Y: '33.62' }
};

const OVERRIDES = {};
for (const [n, fields] of Object.entries(SITES)) {
  for (const [key, value] of Object.entries(fields)) {
    OVERRIDES[`SITE_${n}_${key}`] = value;
  }
}

// env（Cloudflare の環境変数）にこのファイルの設定を重ねたものを返す
export function withCameraSettings(env) {
  const merged = { ...env };
  for (const [key, value] of Object.entries(OVERRIDES)) {
    const resolved = typeof value === 'object' ? env[value.from] : value;
    if (resolved !== undefined) merged[key] = resolved;
  }
  return merged;
}
