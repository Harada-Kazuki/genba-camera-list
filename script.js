let allSites = [];
let authToken = null;
let map = null;
let markers = [];
let selectedCameras = [];
let userLocationMarker = null;

// カメラ方向の画像URL（環境変数から取得）
let cameraDirectionImages = {};

function saveToken(token) {
    sessionStorage.setItem('authToken', token);
    authToken = token;
}

function getToken() {
    if (!authToken) {
        authToken = sessionStorage.getItem('authToken');
    }
    return authToken;
}

function clearToken() {
    sessionStorage.removeItem('authToken');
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
            // ログイン後すぐにマップを初期化
            setTimeout(() => {
                if (map) {
                    map.invalidateSize();
                }
            }, 100);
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
            updateCameraCount(allSites.length);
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

function updateCameraCount(count) {
    const countElement = document.getElementById('cameraCount');
    if (countElement) {
        countElement.textContent = `${count} CAMERA${count !== 1 ? 'S' : ''}`;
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
        
        return `
        <div class="site-card ${isSelected ? 'selected' : ''}" data-camera-id="${site.id}">
            <div class="site-header">
                <div class="site-name">${site.name}</div>
                ${canAddToMultiView ? `
                <button class="select-btn ${isSelected ? 'active' : ''}" onclick="toggleCameraSelection('${site.id}', '${site.name.replace(/'/g, "\\'")}', event)">
                    ${isSelected ? 'SELECTED' : 'SELECT'}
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
                ${site.lat && site.lng ? `
                <button class="map-link" onclick="showOnMap('${site.id}', event)">
                    SHOW ON MAP
                </button>
                ` : ''}
            </div>
        </div>
        `;
    }).join('');
    
    updateMultiViewButton();
}

function getCameraIconUrl(direction) {
    const normalizedDirection = direction ? direction.toLowerCase() : 'default';
    return cameraDirectionImages[normalizedDirection] || cameraDirectionImages['default'] || null;
}

async function initMap() {
    if (map) {
        map.remove();
    }

    // デフォルト位置
    let initialLat = 35.1624038;
    let initialLng = 136.9331657;
    let initialZoom = 9;

    // 現在位置を取得を試みる
    try {
        const position = await new Promise((resolve, reject) => {
            navigator.geolocation.getCurrentPosition(resolve, reject, {
                timeout: 5000,
                enableHighAccuracy: false
            });
        });
        initialLat = position.coords.latitude;
        initialLng = position.coords.longitude;
        initialZoom = 13;
    } catch (error) {
        console.log('位置情報取得失敗、デフォルト位置を使用:', error);
    }

    map = L.map('mapContainer', {
        zoomControl: false
    }).setView([initialLat, initialLng], initialZoom);

    L.control.zoom({
        position: 'bottomright'
    }).addTo(map);

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '© OpenStreetMap contributors',
        maxZoom: 19
    }).addTo(map);

    // 現在位置マーカーを追加
    if (initialZoom === 13) {
        userLocationMarker = L.marker([initialLat, initialLng], {
            icon: L.divIcon({
                className: 'my-location-marker',
                html: '<div class="location-pulse">📍</div>',
                iconSize: [30, 30],
                iconAnchor: [15, 15]
            })
        }).addTo(map).bindPopup('YOUR LOCATION');
    }

    markers = [];
    allSites.forEach(site => {
        if (site.lat && site.lng) {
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

            const cameraIconUrl = getCameraIconUrl(site.direction);
            const isSelected = selectedCameras.some(cam => cam.id === site.id);
            
            let markerIcon;
            if (cameraIconUrl) {
                markerIcon = L.icon({
                    iconUrl: cameraIconUrl,
                    iconSize: [40, 40],
                    iconAnchor: [20, 20],
                    popupAnchor: [0, -20],
                    className: isSelected ? 'camera-icon selected' : 'camera-icon'
                });
            } else {
                markerIcon = L.divIcon({
                    className: `custom-marker ${isSelected ? 'selected' : ''}`,
                    html: '<div class="camera-marker">📹</div>',
                    iconSize: [40, 40],
                    iconAnchor: [20, 20]
                });
            }

            const marker = L.marker([site.lat, site.lng], {
                icon: markerIcon
            }).addTo(map);

            marker.siteId = site.id;
            marker.canAddToMultiView = canAddToMultiView;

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
                    ${canAddToMultiView ? `
                    <button class="popup-select-btn ${isSelected ? 'active' : ''}" onclick="toggleCameraSelectionFromMap('${site.id}', '${site.name.replace(/'/g, "\\'")}', event)">
                        ${isSelected ? '✓ SELECTED' : 'SELECT FOR MULTI VIEW'}
                    </button>
                    ` : ''}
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

    if (markers.length > 0) {
        fitMapBounds();
    }
}

function updateMarkerIcons() {
    markers.forEach(({ marker, site }) => {
        const isSelected = selectedCameras.some(cam => cam.id === site.id);
        const cameraIconUrl = getCameraIconUrl(site.direction);
        
        let markerIcon;
        if (cameraIconUrl) {
            markerIcon = L.icon({
                iconUrl: cameraIconUrl,
                iconSize: [40, 40],
                iconAnchor: [20, 20],
                popupAnchor: [0, -20],
                className: isSelected ? 'camera-icon selected' : 'camera-icon'
            });
        } else {
            markerIcon = L.divIcon({
                className: `custom-marker ${isSelected ? 'selected' : ''}`,
                html: '<div class="camera-marker">📹</div>',
                iconSize: [40, 40],
                iconAnchor: [20, 20]
            });
        }
        
        marker.setIcon(markerIcon);
        
        // ポップアップを更新
        if (marker.canAddToMultiView) {
            const isSafie = site.isSafie || 
                           (site.wsUrl && site.wsUrl.trim() !== '') || 
                           (site.url && site.url.includes('safie.link'));
            
            let viewerUrl;
            let isExternalLink = false;
            
            if (site.redirectUrl && site.redirectUrl.trim() !== '') {
                viewerUrl = site.redirectUrl;
                isExternalLink = true;
            } else if (isSafie && site.url) {
                viewerUrl = site.url;
                isExternalLink = true;
            } else {
                viewerUrl = `viewer.html?cameraId=${encodeURIComponent(site.id)}&name=${encodeURIComponent(site.name)}`;
                isExternalLink = false;
            }
            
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
                    <button class="popup-select-btn ${isSelected ? 'active' : ''}" onclick="toggleCameraSelectionFromMap('${site.id}', '${site.name.replace(/'/g, "\\'")}', event)">
                        ${isSelected ? '✓ SELECTED' : 'SELECT FOR MULTI VIEW'}
                    </button>
                    ${(site.redirectUrl || site.url || !isSafie) ? `
                    <a href="${viewerUrl}" class="popup-btn" ${isExternalLink ? 'target="_blank" rel="noopener noreferrer"' : ''}>
                        OPEN CAMERA
                    </a>
                    ` : ''}
                </div>
            `;
            
            marker.setPopupContent(popupContent);
        }
    });
}

function toggleCameraSelectionFromMap(cameraId, cameraName, event) {
    event.preventDefault();
    event.stopPropagation();
    
    toggleCameraSelection(cameraId, cameraName, event);
    updateMarkerIcons();
}

function showOnMap(siteId, event) {
    event.preventDefault();
    event.stopPropagation();
    
    document.querySelector('.tab[data-tab="map"]').click();
    
    setTimeout(() => {
        const markerData = markers.find(m => m.site.id === siteId);
        if (markerData) {
            map.setView([markerData.site.lat, markerData.site.lng], 15);
            setTimeout(() => {
                markerData.marker.openPopup();
            }, 300);
        }
    }, 300);
}

function fitMapBounds() {
    if (markers.length > 0) {
        const bounds = L.latLngBounds(markers.map(m => m.marker.getLatLng()));
        map.fitBounds(bounds, { padding: [50, 50] });
    }
}

document.getElementById('fitBoundsBtn')?.addEventListener('click', fitMapBounds);

document.getElementById('myLocationBtn')?.addEventListener('click', () => {
    if (navigator.geolocation) {
        navigator.geolocation.getCurrentPosition((position) => {
            const lat = position.coords.latitude;
            const lng = position.coords.longitude;
            map.setView([lat, lng], 13);
            
            if (userLocationMarker) {
                userLocationMarker.remove();
            }
            
            userLocationMarker = L.marker([lat, lng], {
                icon: L.divIcon({
                    className: 'my-location-marker',
                    html: '<div class="location-pulse">📍</div>',
                    iconSize: [30, 30],
                    iconAnchor: [15, 15]
                })
            }).addTo(map).bindPopup('YOUR LOCATION').openPopup();
        }, (error) => {
            showToast('位置情報の取得に失敗しました');
        });
    } else {
        showToast('位置情報がサポートされていません');
    }
});

function copyToClipboard(text) {
    navigator.clipboard.writeText(text).then(() => {
        showToast('COPIED TO CLIPBOARD');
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

const searchInput = document.getElementById('searchInput');
const clearSearch = document.getElementById('clearSearch');

searchInput.addEventListener('input', (e) => {
    const searchTerm = e.target.value.toLowerCase();
    clearSearch.style.display = searchTerm ? 'flex' : 'none';
    
    const filtered = allSites.filter(site => 
        site.name.toLowerCase().includes(searchTerm) ||
        (site.id && site.id.toLowerCase().includes(searchTerm))
    );
    renderSites(filtered);
});

clearSearch.addEventListener('click', () => {
    searchInput.value = '';
    clearSearch.style.display = 'none';
    renderSites(allSites);
    searchInput.focus();
});

document.getElementById('logoutBtn').addEventListener('click', () => {
    clearToken();
    allSites = [];
    selectedCameras = [];
    if (map) {
        map.remove();
        map = null;
    }
    markers = [];
    showLoginView();
    document.getElementById('loginId').value = '';
    document.getElementById('loginPassword').value = '';
});

document.querySelectorAll('.tab').forEach(tab => {
    tab.addEventListener('click', () => {
        const tabName = tab.dataset.tab;
        
        document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
        tab.classList.add('active');
        
        document.querySelectorAll('.tab-content').forEach(content => {
            content.classList.remove('active');
        });
        
        if (tabName === 'list') {
            document.getElementById('listTab').classList.add('active');
        } else if (tabName === 'map') {
            document.getElementById('mapTab').classList.add('active');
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
        selectedCameras.splice(index, 1);
    } else {
        if (selectedCameras.length >= 4) {
            showToast('最大4つまで選択できます');
            return;
        }
        selectedCameras.push({ id: cameraId, name: cameraName });
    }
    
    renderSites(allSites.filter(site => 
        site.name.toLowerCase().includes(searchInput.value.toLowerCase())
    ));
    
    if (map) {
        updateMarkerIcons();
    }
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
        btn.innerHTML = `<span class="multi-view-icon">▶</span> VIEW ${selectedCameras.length} CAMERA${selectedCameras.length > 1 ? 'S' : ''}`;
        btn.onclick = openMultiView;
        document.querySelector('.header .header-left').appendChild(btn);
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
        } else {
            clearToken();
            showLoginView();
        }
    }
})();
