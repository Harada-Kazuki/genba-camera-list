let allSites = [];
let authToken = null;
let map = null;
let markers = [];
let selectedCameras = [];
let cameraDirectionImages = {};

function saveToken(token) {
    localStorage.setItem('authToken', token);
    authToken = token;
}

function getToken() {
    if (!authToken) {
        authToken = localStorage.getItem('authToken');
    }
    return authToken;
}

function clearToken() {
    localStorage.removeItem('authToken');
    authToken = null;
}

document.getElementById('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    
    const id = document.getElementById('loginId').value;
    const password = document.getElementById('loginPassword').value;
    const errorElement = document.getElementById('loginError');
    const loadingElement = document.getElementById('loginLoading');
    const loginBtn = document.getElementById('loginBtn');
    
    loginBtn.disabled = true;
    loadingElement.classList.add('show');
    errorElement.classList.remove('show');
    
    try {
        const response = await fetch('/api/auth', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id, password })
        });
        
        const data = await response.json();
        
        if (data.success) {
            saveToken(data.token);
            await loadSites();
            showSitesView();
        } else {
            errorElement.classList.add('show');
            document.getElementById('loginPassword').value = '';
        }
    } catch (error) {
        errorElement.textContent = 'SYSTEM ERROR';
        errorElement.classList.add('show');
    } finally {
        loadingElement.classList.remove('show');
        loginBtn.disabled = false;
    }
});

async function loadSites() {
    const token = getToken();
    if (!token) return false;

    try {
        const response = await fetch('/api/sites', {
            headers: { 'Authorization': `Bearer ${token}` }
        });

        if (response.status === 401) {
            clearToken();
            return false;
        }

        const data = await response.json();
        if (data.success) {
            allSites = data.sites;
            cameraDirectionImages = data.cameraDirectionImages || {};
            renderSites(allSites);
            initMap();
            return true;
        }
        return false;
    } catch (error) {
        console.error('Load sites error:', error);
        return false;
    }
}

function renderSites(sites) {
    const container = document.getElementById('sitesContainer');
    const noResults = document.getElementById('noResults');

    if (sites.length === 0) {
        container.innerHTML = '';
        noResults.style.display = 'block';
        return;
    }

    noResults.style.display = 'none';
    container.innerHTML = sites.map(site => {
        // Safieカメラかどうかを判定
        const isSafie = site.isSafie || 
                       (site.wsUrl && site.wsUrl.trim() !== '') || 
                       (site.url && site.url.includes('safie.link'));
        
        // ビューアーURLを構築（優先順位: REDIRECT_URL > URL > デフォルトviewer.html）
        let viewerUrl;
        let isExternalLink = false;
        let canAddToMultiView = false;
        
        if (site.redirectUrl && site.redirectUrl.trim() !== '') {
            // REDIRECT_URLが設定されている場合は最優先
            viewerUrl = site.redirectUrl;
            isExternalLink = true;
        } else if (isSafie && site.url) {
            // Safieカメラの場合は直接URLに飛ばす
            viewerUrl = site.url;
            isExternalLink = true;
        } else {
            // 通常カメラは従来通りviewer.htmlへ
            viewerUrl = `viewer.html?cameraId=${encodeURIComponent(site.id)}&name=${encodeURIComponent(site.name)}`;
            isExternalLink = false;
            canAddToMultiView = true;
        }
        
        const isSelected = selectedCameras.some(cam => cam.id === site.id);
        
        return `
        <div class="site-card ${isSelected ? 'selected' : ''}">
            <div class="site-header">
                <div class="site-name">${site.name}</div>
                ${canAddToMultiView ? `
                <button class="select-btn ${isSelected ? 'active' : ''}" onclick="toggleCameraSelection('${site.id}', '${site.name.replace(/'/g, "\\'")}', event)">
                    ${isSelected ? '✓ SELECTED' : '+ SELECT'}
                </button>
                ` : ''}
            </div>
            <div class="site-body">
                <div class="site-info">
                    ${site.id ? `
                    <div class="info-item">
                        <span class="info-label">ID</span>
                        <span class="info-value">${site.id}</span>
                        <button class="copy-btn" onclick="copyToClipboard('${site.id.replace(/'/g, "\\'")}')">COPY</button>
                    </div>
                    ` : ''}
                    ${site.password ? `
                    <div class="info-item">
                        <span class="info-label">PASS</span>
                        <span class="info-value">${site.password}</span>
                        <button class="copy-btn" onclick="copyToClipboard('${site.password.replace(/'/g, "\\'")}')">COPY</button>
                    </div>
                    ` : ''}
                </div>
                ${(site.redirectUrl || site.url || !isSafie) ? `
                <a href="${viewerUrl}" class="open-link" ${isExternalLink ? 'target="_blank" rel="noopener noreferrer"' : ''}>
                    OPEN CAMERA
                </a>
                ` : ''}
            </div>
        </div>
        `;
    }).join('');
    
    updateMultiViewButton();
}

function initMap() {
    if (map) {
        map.remove();
    }

    // SITE_1の座標を取得（存在しない場合は川口組の座標をデフォルト）
    let initialLat = 35.1624038;
    let initialLng = 136.9331657;
    let initialZoom = 12;
    
    if (allSites.length > 0 && allSites[0].lat && allSites[0].lng) {
        initialLat = allSites[0].lat;
        initialLng = allSites[0].lng;
        initialZoom = 15;
    }

    map = L.map('mapContainer').setView([initialLat, initialLng], initialZoom);

    // OpenStreetMap タイル
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '© OpenStreetMap contributors',
        maxZoom: 19
    }).addTo(map);

    // カメラマーカーを追加
    markers = [];
    allSites.forEach(site => {
        // lat, lng が設定されている場合のみマーカーを追加
        if (site.lat && site.lng) {
            const isSafie = site.isSafie || 
                           (site.wsUrl && site.wsUrl.trim() !== '') || 
                           (site.url && site.url.includes('safie.link'));
            
            // ビューアーURLを構築（優先順位: REDIRECT_URL > URL > デフォルトviewer.html）
            let viewerUrl;
            let isExternalLink = false;
            
            if (site.redirectUrl && site.redirectUrl.trim() !== '') {
                // REDIRECT_URLが設定されている場合は最優先
                viewerUrl = site.redirectUrl;
                isExternalLink = true;
            } else if (isSafie && site.url) {
                // Safieカメラの場合は直接URLに飛ばす
                viewerUrl = site.url;
                isExternalLink = true;
            } else {
                // 通常カメラは従来通りviewer.htmlへ
                viewerUrl = `viewer.html?cameraId=${encodeURIComponent(site.id)}&name=${encodeURIComponent(site.name)}`;
                isExternalLink = false;
            }

            // カメラの向きに応じたアイコン画像を取得
            const direction = (site.direction || 'default').toLowerCase();
            const iconFileName = `camera-${direction}.png`;
            const isActive = site.isActive || false;
            
            // マーカーのHTMLを生成
            const markerHtml = `
                <div class="custom-camera-marker ${isActive ? 'active-marker' : ''}">
                    <img src="${iconFileName}" alt="camera" class="camera-icon-img" onerror="this.style.display='none'; this.nextElementSibling.style.display='flex';">
                    <div class="camera-marker-default" style="display:none;">📹</div>
                    <div class="camera-label-marker">${site.name}</div>
                    ${isActive ? '<div class="active-indicator">ACTIVE</div>' : ''}
                </div>
            `;

            const marker = L.marker([site.lat, site.lng], {
                icon: L.divIcon({
                    className: 'custom-marker',
                    html: markerHtml,
                    iconSize: [80, 80],
                    iconAnchor: [40, 60]
                })
            }).addTo(map);

            // ポップアップ内容
            const popupContent = `
                <div class="popup-content">
                    <div class="popup-title">${site.name}</div>
                    <div class="popup-info">
                        ${site.id ? `
                        <div class="popup-info-item">
                            <span class="popup-label">ID:</span>
                            <span class="popup-value">${site.id}</span>
                        </div>
                        ` : ''}
                        ${site.password ? `
                        <div class="popup-info-item">
                            <span class="popup-label">PASS:</span>
                            <span class="popup-value">${site.password}</span>
                        </div>
                        ` : ''}
                    </div>
                    ${(site.redirectUrl || site.url || !isSafie) ? `
                    <a href="${viewerUrl}" class="popup-btn" ${isExternalLink ? 'target="_blank" rel="noopener noreferrer"' : ''}>
                        OPEN CAMERA
                    </a>
                    ` : ''}
                </div>
            `;

            marker.bindPopup(popupContent, {
                maxWidth: 300,
                className: 'camera-popup'
            });

            markers.push({ marker, site });
        }
    });
}

function renderSidebar() {
    const sidebarList = document.getElementById('sidebarList');
    if (!sidebarList) return;
    
    const searchTerm = document.getElementById('searchInput').value.toLowerCase();
    const filtered = allSites.filter(site => 
        site.name.toLowerCase().includes(searchTerm)
    );
    
    sidebarList.innerHTML = filtered.map(site => {
        const isSafie = site.isSafie || 
                       (site.wsUrl && site.wsUrl.trim() !== '') || 
                       (site.url && site.url.includes('safie.link'));
        
        let viewerUrl;
        let isExternalLink = false;
        let canAddToMultiView = false;
        
        if (site.redirectUrl && site.redirectUrl.trim() !== '') {
            viewerUrl = site.redirectUrl;
            isExternalLink = true;
        } else if (isSafie && site.url) {
            viewerUrl = site.url;
            isExternalLink = true;
        } else {
            viewerUrl = `viewer.html?cameraId=${encodeURIComponent(site.id)}&name=${encodeURIComponent(site.name)}`;
            isExternalLink = false;
            canAddToMultiView = true;
        }
        
        const isSelected = selectedCameras.some(cam => cam.id === site.id);
        const isActive = site.isActive || false;
        
        return `
        <div class="sidebar-item ${isSelected ? 'selected' : ''} ${isActive ? 'active-camera' : ''}" data-site-id="${site.id}">
            <div class="sidebar-item-header">
                <div class="sidebar-item-name">${site.name}</div>
                ${isActive ? '<span class="active-badge">ACTIVE</span>' : ''}
            </div>
            ${canAddToMultiView ? `
            <button class="sidebar-select-btn ${isSelected ? 'active' : ''}" onclick="toggleCameraSelection('${site.id}', '${site.name.replace(/'/g, "\\'")}', event)">
                ${isSelected ? '✓' : '+'}
            </button>
            ` : ''}
        </div>
        `;
    }).join('');
    
    updateSidebarMultiviewButton();
}

function updateSidebarMultiviewButton() {
    const btn = document.getElementById('sidebarMultiviewBtn');
    const countEl = document.getElementById('sidebarSelectedCount');
    
    if (selectedCameras.length > 0) {
        btn.style.display = 'block';
        btn.innerHTML = `VIEW ${selectedCameras.length} CAMERA${selectedCameras.length > 1 ? 'S' : ''}`;
        countEl.textContent = `${selectedCameras.length} SELECTED`;
    } else {
        btn.style.display = 'none';
        countEl.textContent = '0 SELECTED';
    }
}

function copyToClipboard(text) {
    navigator.clipboard.writeText(text).then(() => {
        showToast();
    });
}

function showToast(message = 'COPIED TO CLIPBOARD') {
    const toast = document.getElementById('toast');
    toast.textContent = message;
    toast.classList.add('show');
    setTimeout(() => {
        toast.classList.remove('show');
    }, 2000);
}

document.getElementById('searchInput').addEventListener('input', (e) => {
    const searchTerm = e.target.value.toLowerCase();
    const filtered = allSites.filter(site => 
        site.name.toLowerCase().includes(searchTerm)
    );
    renderSites(filtered);
    renderSidebar();
});

document.getElementById('logoutBtn').addEventListener('click', () => {
    clearToken();
    allSites = [];
    if (map) {
        map.remove();
        map = null;
    }
    markers = [];
    showLoginView();
    document.getElementById('loginId').value = '';
    document.getElementById('loginPassword').value = '';
});

// タブ切り替え
document.querySelectorAll('.tab').forEach(tab => {
    tab.addEventListener('click', () => {
        const tabName = tab.dataset.tab;
        
        // タブのアクティブ状態を切り替え
        document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
        tab.classList.add('active');
        
        // コンテンツの表示を切り替え
        document.querySelectorAll('.tab-content').forEach(content => {
            content.classList.remove('active');
        });
        
        if (tabName === 'list') {
            document.getElementById('listTab').classList.add('active');
        } else if (tabName === 'map') {
            document.getElementById('mapTab').classList.add('active');
            // 地図タブに切り替えたときに地図のサイズを再調整
            if (map) {
                setTimeout(() => {
                    map.invalidateSize();
                }, 100);
            }
        }
    });
});

function toggleCameraSelection(cameraId, cameraName, event) {
    event.preventDefault();
    event.stopPropagation();
    
    const index = selectedCameras.findIndex(cam => cam.id === cameraId);
    
    if (index > -1) {
        // 既に選択されている場合は削除
        selectedCameras.splice(index, 1);
    } else {
        // 最大9つまで選択可能
        if (selectedCameras.length >= 9) {
            showToast('最大9つまで選択できます');
            return;
        }
        selectedCameras.push({ id: cameraId, name: cameraName });
    }
    
    renderSites(allSites.filter(site => 
        site.name.toLowerCase().includes(document.getElementById('searchInput').value.toLowerCase())
    ));
    renderSidebar();
}

function updateMultiViewButton() {
    const existingBtn = document.getElementById('multiViewBtn');
    if (existingBtn) {
        existingBtn.remove();
    }
    
    if (selectedCameras.length > 0) {
        const btn = document.createElement('button');
        btn.id = 'multiViewBtn';
        btn.className = 'multi-view-btn';
        btn.innerHTML = `VIEW ${selectedCameras.length} CAMERAS`;
        btn.onclick = openMultiView;
        document.querySelector('.header').appendChild(btn);
    }
}

function openMultiView() {
    const cameraIds = selectedCameras.map(cam => cam.id).join(',');
    const cameraNames = selectedCameras.map(cam => cam.name).join(',');
    window.location.href = `multi-viewer.html?ids=${encodeURIComponent(cameraIds)}&names=${encodeURIComponent(cameraNames)}`;
}

function showLoginView() {
    document.getElementById('loginView').style.display = 'flex';
    document.getElementById('sitesView').style.display = 'none';
}

function showSitesView() {
    document.getElementById('loginView').style.display = 'none';
    document.getElementById('sitesView').style.display = 'block';
}

(async function init() {
    const token = getToken();
    if (token) {
        const success = await loadSites();
        if (success) {
            showSitesView();
            // マップビューをデフォルトで表示
            document.querySelector('.tab[data-tab="map"]').click();
            renderSidebar();
            
            // サイドバーのマルチビューボタン
            const sidebarMultiviewBtn = document.getElementById('sidebarMultiviewBtn');
            if (sidebarMultiviewBtn) {
                sidebarMultiviewBtn.addEventListener('click', openMultiView);
            }
            
            // マップモード切り替え
            document.querySelectorAll('.mode-btn').forEach(btn => {
                btn.addEventListener('click', () => {
                    const mode = btn.dataset.mode;
                    document.querySelectorAll('.mode-btn').forEach(b => b.classList.remove('active'));
                    btn.classList.add('active');
                    
                    if (mode === 'openstreet') {
                        document.getElementById('mapContainer').style.display = 'block';
                        document.getElementById('cadContainer').style.display = 'none';
                        if (map) {
                            setTimeout(() => map.invalidateSize(), 100);
                        }
                    } else {
                        document.getElementById('mapContainer').style.display = 'none';
                        document.getElementById('cadContainer').style.display = 'block';
                    }
                });
            });
        } else {
            clearToken();
            showLoginView();
        }
    }
})();

