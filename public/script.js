let allSites = [];
let authToken = null;
let map = null;
let markers = [];
let selectedCameras = [];
let cameraDirectionImages = {};
let safieMultiviewUrls = {};
let currentZoomLevel = 0;
let mapEventListenersAttached = false;
let sidebarGroupStates = {};
let sitesViewReady = false;
let mapNeedsFit = false;
// CAD表示中にサイドバーから選んだカメラを図面上で示す（initCADView で設定）
let focusCadCamera = null;

const MAX_SELECTION = 30;
// カメラの画像アイコンが設定されていないときに使うアイコン
const CAMERA_ICON = '<svg viewBox="0 0 24 24" width="1em" height="1em" fill="currentColor" aria-hidden="true"><path d="M4 6.5A2.5 2.5 0 0 1 6.5 4h7A2.5 2.5 0 0 1 16 6.5v2.3l3.7-2.2a.85.85 0 0 1 1.3.73v9.34a.85.85 0 0 1-1.3.73L16 15.2v2.3a2.5 2.5 0 0 1-2.5 2.5h-7A2.5 2.5 0 0 1 4 17.5z"/></svg>';
const MAP_VIEW_KEY = 'mapView';
const MAP_MODE_KEY = 'mapMode';

function getGroupName(site) {
    return site.name.split('_')[0];
}

function canSelect(site) {
    if (site.redirectUrl && site.redirectUrl.trim() !== '') return false;
    return site.isSafie ? !!site.url : true;
}

function isSelected(cameraId) {
    return selectedCameras.some(cam => cam.id === cameraId);
}

// 検索語（「新須崎」のような表記ゆれも「新洲崎」として探す）
function searchTerm() {
    return document.getElementById('searchInput').value.toLowerCase().replace(/須崎/g, '洲崎');
}

function filteredSites() {
    const term = searchTerm();
    return allSites.filter(site => site.name.toLowerCase().includes(term));
}

// 選択が変わったら保存し、一覧・サイドバー・マップ・CADの表示をまとめて更新する
function onSelectionChanged() {
    SelectionStore.save(selectedCameras);
    renderSites(filteredSites());
    renderSidebar();
    updateMultiViewButton();
    updateMarkerSelection();
}

function updateMarkerSelection() {
    document.querySelectorAll('.custom-camera-marker[data-camera-id], .cad-marker[data-camera-id]').forEach(el => {
        el.classList.toggle('is-selected', isSelected(el.dataset.cameraId));
    });
    document.querySelectorAll('.custom-group-marker[data-group]').forEach(el => {
        const count = allSites.filter(site => getGroupName(site) === el.dataset.group && isSelected(site.id)).length;
        const badge = el.querySelector('.group-selected-badge');
        if (badge) {
            badge.textContent = `✓ ${count}`;
            badge.style.display = count > 0 ? '' : 'none';
        }
    });
    // 開いているポップアップのボタン表示も合わせる
    document.querySelectorAll('.group-camera-list[id^="groupCameraList-"]').forEach(list => {
        updateGroupPopupButtons(list.id.replace('groupCameraList-', ''));
    });
    markers.forEach(({ marker, site }) => {
        if (!site.isGroup && marker.isPopupOpen()) updateMarkerPopupContent(site.id, marker);
    });
}

// グループ内の選択できるカメラを全選択。すでに全部選択済みなら全解除
function toggleGroupSelection(groupName, sites) {
    const selectable = sites.filter(canSelect);
    if (selectable.length === 0) return;

    if (selectable.every(site => isSelected(site.id))) {
        selectedCameras = selectedCameras.filter(cam => !selectable.some(site => site.id === cam.id));
        showToast(`${groupName}: 選択を解除しました`);
    } else {
        let added = 0;
        let skipped = 0;
        selectable.forEach(site => {
            if (isSelected(site.id)) return;
            if (selectedCameras.length >= MAX_SELECTION) {
                skipped++;
                return;
            }
            selectedCameras.push({ id: site.id, name: site.name, isSafie: site.isSafie });
            added++;
        });
        showToast(skipped > 0
            ? `${groupName}: ${added}台を選択（上限${MAX_SELECTION}台のため${skipped}台は未選択）`
            : `${groupName}: ${added}台を選択しました`);
    }
    onSelectionChanged();
}

// ---- Harada.AI（help.js）から画面を操作するための窓口 ----

function cameraViewerUrl(site) {
    if (site.redirectUrl && site.redirectUrl.trim() !== '') return site.redirectUrl;
    if (site.isSafie) return site.url || null;
    return `viewer.html?cameraId=${encodeURIComponent(site.id)}&name=${encodeURIComponent(site.name)}`;
}

window.HaradaUI = {
    ready: () => allSites.length > 0,
    sites: () => allSites,
    groupName: getGroupName,
    canSelect,
    maxSelection: MAX_SELECTION,
    selectedIds: () => selectedCameras.map(cam => cam.id),

    currentView() {
        const listTab = document.querySelector('.tab[data-tab="list"]');
        if (listTab && listTab.classList.contains('active')) return 'list';
        return document.getElementById('cadContainer').style.display === 'block' ? 'cad' : 'map';
    },

    // 指定した ID だけを選択状態にする（選べないカメラ・上限超過分は除く）。選択数を返す
    setSelection(ids) {
        selectedCameras = [...new Set(ids)]
            .map(id => allSites.find(site => site.id === id))
            .filter(site => site && canSelect(site))
            .slice(0, MAX_SELECTION)
            .map(site => ({ id: site.id, name: site.name, isSafie: site.isSafie }));
        onSelectionChanged();
        return selectedCameras.length;
    },

    showCamera(cameraId) {
        const mapTab = document.querySelector('.tab[data-tab="map"]');
        if (mapTab && !mapTab.classList.contains('active')) mapTab.click();
        focusCamera(cameraId);
    },

    openMultiView() {
        openMultiView();
    },

    openCamera(cameraId) {
        const site = allSites.find(s => s.id === cameraId);
        const url = site && cameraViewerUrl(site);
        if (url) openInNewWindow(url);
    }
};

function clearSelection() {
    selectedCameras = [];
    onSelectionChanged();
    showToast('選択をすべて解除しました');
}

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
        
        if (DailyLimit.isLimitResponse(response)) {
            showLoginError(DailyLimit.message());
            return;
        }
        if (response.status === 429) {
            showLoginError('ログインの試行が続いたため、一時的に受け付けを止めています。1分ほど待ってからお試しください。');
            return;
        }
        
        const data = await response.json();
        
        if (data.success) {
            saveToken(data.token);
            if (await loadSites() === 'ok') {
                showSitesView();
            } else {
                showLoginError(SERVER_ERROR_MESSAGE);
            }
        } else {
            showLoginError('User ID または Password が違います');
            document.getElementById('loginPassword').value = '';
        }
    } catch (error) {
        console.error('Login error:', error);
        showLoginError(SERVER_ERROR_MESSAGE);
    } finally {
        loadingElement.classList.remove('show');
        loginBtn.disabled = false;
    }
});

const SERVER_ERROR_MESSAGE = 'サーバーに接続できませんでした。しばらくしてからもう一度お試しください。';

function showLoginError(message) {
    const errorElement = document.getElementById('loginError');
    errorElement.textContent = message;
    errorElement.classList.add('show');
}

// カメラ一覧を読み込む。結果は 'ok' / 'unauthorized'（ログインし直し）/ 'daily-limit' / 'error'
async function loadSites() {
    const token = getToken();
    if (!token) return 'unauthorized';

    try {
        const response = await fetch('/api/sites', {
            headers: { 'Authorization': `Bearer ${token}` }
        });

        if (response.status === 401) {
            clearToken();
            return 'unauthorized';
        }
        if (DailyLimit.isLimitResponse(response)) return 'daily-limit';

        const data = await response.json();
        if (data.success) {
            allSites = data.sites;
            cameraDirectionImages = data.cameraDirectionImages || {};
            safieMultiviewUrls = data.safieMultiviewUrls || {};
            // 前回の選択を復元（なくなったカメラは除く）
            selectedCameras = SelectionStore.load()
                .map(cam => allSites.find(site => site.id === cam.id))
                .filter(site => site && canSelect(site))
                .map(site => ({ id: site.id, name: site.name, isSafie: site.isSafie }));
            renderSites(allSites);
            initMap();
            updateCameraCount();
            setupSitesView();
            renderSidebar();
            updateMultiViewButton();
            return 'ok';
        }
        return 'error';
    } catch (error) {
        console.error('Load sites error:', error);
        return 'error';
    }
}

function updateCameraCount() {
const countElement = document.getElementById('cameraCount');
if (countElement && allSites) {
    countElement.textContent = `${allSites.length} CAMERAS`;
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
        const isSafie = site.isSafie;
        
        let viewerUrl;
        let isExternalLink = false;
        let canAddToMultiView = false;
        
        if (site.redirectUrl && site.redirectUrl.trim() !== '') {
            viewerUrl = site.redirectUrl;
            isExternalLink = true;
        } else if (isSafie && site.url) {
            viewerUrl = site.url;
            isExternalLink = true;
            canAddToMultiView = true;
        } else if (!isSafie) {
            viewerUrl = `viewer.html?cameraId=${encodeURIComponent(site.id)}&name=${encodeURIComponent(site.name)}`;
            isExternalLink = false;
            canAddToMultiView = true;
        }
        
        const selected = isSelected(site.id);
        
        return `
        <div class="site-card ${selected ? 'selected' : ''} ${site.isActive ? 'active-card' : ''}">
            <div class="site-header">
                <div class="site-name-wrapper">
                    <div class="site-name">${site.name}</div>
                    ${site.isActive ? '<span class="active-badge">ACTIVE</span>' : ''}
                </div>
                ${canAddToMultiView ? `
                <button class="select-btn ${selected ? 'active' : ''}" onclick="toggleCameraSelection('${site.id}', '${site.name.replace(/'/g, "\\'")}', ${isSafie}, event)">
                    ${selected ? '✓ SELECTED' : '+ SELECT'}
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
                ${viewerUrl ? `
                <a href="#" class="open-link" onclick="openInNewWindow('${viewerUrl}'); return false;">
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

    const savedView = loadMapView();

    setTimeout(() => {
        map = L.map('mapContainer', {
            zoomSnap: 0.5,
            zoomDelta: 0.5,
            wheelPxPerZoomLevel: 120,
            zoomAnimation: true,
            zoomAnimationThreshold: 4
        });

        if (savedView) {
            map.setView([savedView.lat, savedView.lng], savedView.zoom);
        } else {
            map.setView([35.1624038, 136.9331657], 10);
            mapNeedsFit = true;
        }
        map.on('moveend', saveMapView);
        
        L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
            attribution: '© OpenStreetMap contributors',
            maxZoom: 19,
            updateWhenIdle: false,
            updateWhenZooming: true,
            keepBuffer: 2
        }).addTo(map);

        map.whenReady(() => {
            fitAllSitesIfNeeded();
            placeCameraMarkers();
            setTimeout(() => {
                map.invalidateSize();
            }, 500);
        });
    }, 100);
}

function loadMapView() {
    try {
        const view = JSON.parse(localStorage.getItem(MAP_VIEW_KEY));
        if (view && isFinite(view.lat) && isFinite(view.lng) && isFinite(view.zoom)) return view;
    } catch (e) {}
    return null;
}

function saveMapView() {
    if (!map || mapNeedsFit) return;
    const center = map.getCenter();
    try {
        localStorage.setItem(MAP_VIEW_KEY, JSON.stringify({ lat: center.lat, lng: center.lng, zoom: map.getZoom() }));
    } catch (e) {}
}

// 初回は全カメラが収まる範囲を表示（地図が非表示のときは表示されるまで待つ）
function fitAllSitesIfNeeded() {
    if (!map || !mapNeedsFit || document.getElementById('mapContainer').offsetWidth === 0) return;
    const points = allSites.filter(site => site.lat && site.lng).map(site => [site.lat, site.lng]);
    mapNeedsFit = false;
    if (points.length > 0) {
        map.fitBounds(points, { padding: [60, 60], maxZoom: 16 });
    }
}

function placeCameraMarkers() {
    if (!map) return;
    
    const newZoomLevel = map.getZoom();
    
    const zoomThreshold = 16;
    
    const oldShouldCluster = currentZoomLevel < zoomThreshold;
    const newShouldCluster = newZoomLevel < zoomThreshold;
    
    if (currentZoomLevel !== 0 && oldShouldCluster === newShouldCluster) {
        return;
    }
    
    currentZoomLevel = newZoomLevel;
    
    markers.forEach(m => map.removeLayer(m.marker));
    markers = [];
    
    const cameraGroups = {};
    allSites.forEach(site => {
        if (site.lat && site.lng) {
            const groupName = getGroupName(site);
            if (!cameraGroups[groupName]) {
                cameraGroups[groupName] = [];
            }
            cameraGroups[groupName].push(site);
        }
    });
    
    Object.entries(cameraGroups).forEach(([groupName, sites]) => {
        if (sites.length === 1) {
            createSingleMarker(sites[0]);
        } else {
            const centerLat = sites.reduce((sum, s) => sum + s.lat, 0) / sites.length;
            const centerLng = sites.reduce((sum, s) => sum + s.lng, 0) / sites.length;
            
            if (newShouldCluster) {
                createGroupMarker(groupName, sites, centerLat, centerLng);
            } else {
                sites.forEach(site => createSingleMarker(site));
            }
        }
    });


    if (markers.length < 50) {
        requestAnimationFrame(() => {
            adjustLabelPositions();
        });
    }
    
    if (!mapEventListenersAttached) {
        mapEventListenersAttached = true;
        
        let adjustTimeout;
        map.on('zoomend', function() {
            clearTimeout(adjustTimeout);
            adjustTimeout = setTimeout(() => {
                placeCameraMarkers();
            }, 150);
        });
    }
}

function createGroupMarker(groupName, sites, lat, lng) {
    const activeCount = sites.filter(s => s.isActive).length;
    const hasActive = activeCount > 0;
    const selectedCount = sites.filter(s => isSelected(s.id)).length;
    
    const markerHtml = `
        <div class="custom-group-marker ${hasActive ? 'has-active' : ''}" data-group="${groupName}">
            <div class="group-marker-circle">
                <span class="group-marker-count">${sites.length}</span>
            </div>
            <div class="group-marker-label">${groupName}</div>
            ${hasActive ? `<div class="group-active-badge">${activeCount} ACTIVE</div>` : ''}
            <div class="group-selected-badge" style="${selectedCount > 0 ? '' : 'display: none;'}">✓ ${selectedCount}</div>
        </div>
    `;
    
    const marker = L.marker([lat, lng], {
        icon: L.divIcon({
            className: 'custom-marker',
            html: markerHtml,
            iconSize: [60, 60],
            iconAnchor: [30, 50]
        })
    }).addTo(map);
    
    const popupContent = createGroupPopupContent(groupName, sites);
    marker.bindPopup(popupContent, {
        maxWidth: 450,
        className: 'camera-popup group-popup',
        maxHeight: 500
    });
    
    marker.on('popupopen', function() {
        updateGroupPopupContent(groupName, sites, marker);
    });
    
    markers.push({ marker, site: { name: groupName, isGroup: true, sites } });
}

function createGroupPopupContent(groupName, sites) {
    return `
        <div class="popup-content group-popup-content">
            <div class="popup-title">
                ${groupName}
                <span class="popup-group-count">${sites.length} cameras</span>
            </div>
            <div class="group-camera-list" id="groupCameraList-${groupName}">
                ${sites.map(site => {
                    const isSafie = site.isSafie;
                    let viewerUrl;
                    let isExternalLink = false;
                    let canAddToMultiView = false;
                    
                    if (site.redirectUrl && site.redirectUrl.trim() !== '') {
                        viewerUrl = site.redirectUrl;
                        isExternalLink = true;
                    } else if (isSafie && site.url) {
                        viewerUrl = site.url;
                        isExternalLink = true;
                        canAddToMultiView = true;
                    } else if (!isSafie) {
                        viewerUrl = `viewer.html?cameraId=${encodeURIComponent(site.id)}&name=${encodeURIComponent(site.name)}`;
                        isExternalLink = false;
                        canAddToMultiView = true;
                    }
                    
                    const selected = isSelected(site.id);
                    
                    return `
                        <div class="group-camera-item ${site.isActive ? 'active-item' : ''}">
                            <div class="group-camera-info">
                                <div class="group-camera-name">${site.name}</div>
                                ${site.isActive ? '<span class="popup-active-badge">ACTIVE</span>' : ''}
                            </div>
                            <div class="group-camera-actions">
                                ${canAddToMultiView ? `
                                <button class="group-select-btn ${selected ? 'active' : ''}" onclick="toggleCameraSelection('${site.id}', '${site.name.replace(/'/g, "\\'")}', ${isSafie}, event); updateGroupPopupButtons('${groupName}');">
                                    ${selected ? '✓' : '+'}
                                </button>
                                ` : ''}
                                ${viewerUrl ? `
                                <a href="#" class="group-open-btn" onclick="openInNewWindow('${viewerUrl}'); return false;">
                                    OPEN
                                </a>
                                ` : ''}
                            </div>
                        </div>
                    `;
                }).join('')}
            </div>
            <div class="group-popup-footer">
                <button class="popup-select-all-btn" id="groupSelectAll-${groupName}" onclick="selectAllGroupCameras('${groupName}', event)">
                    ${groupSelectAllLabel(sites)}
                </button>
            </div>
        </div>
    `;
}

function groupSelectAllLabel(sites) {
    const selectable = sites.filter(canSelect);
    return selectable.length > 0 && selectable.every(site => isSelected(site.id)) ? 'DESELECT ALL' : 'SELECT ALL';
}

function updateGroupPopupContent(groupName, sites, marker) {
    updateGroupPopupButtons(groupName);
}

function updateGroupPopupButtons(groupName) {
    const listElement = document.getElementById(`groupCameraList-${groupName}`);
    if (!listElement) return;
    
    listElement.querySelectorAll('.group-camera-item').forEach((item, index) => {
        const selectBtn = item.querySelector('.group-select-btn');
        if (!selectBtn) return;
        
        const cameraId = selectBtn.getAttribute('onclick').match(/'([^']+)'/)[1];
        const selected = isSelected(cameraId);
        
        if (selected) {
            selectBtn.classList.add('active');
            selectBtn.textContent = '✓';
        } else {
            selectBtn.classList.remove('active');
            selectBtn.textContent = '+';
        }
    });

    const selectAllBtn = document.getElementById(`groupSelectAll-${groupName}`);
    if (selectAllBtn) {
        const sites = allSites.filter(site => getGroupName(site) === groupName && site.lat && site.lng);
        selectAllBtn.textContent = groupSelectAllLabel(sites);
    }
}

function selectAllGroupCameras(groupName, event) {
    event.preventDefault();
    event.stopPropagation();
    
    const group = allSites.filter(site => getGroupName(site) === groupName && site.lat && site.lng);
    toggleGroupSelection(groupName, group);
    updateGroupPopupButtons(groupName);
}

function createSingleMarker(site) {
    const isSafie = site.isSafie;
    
    let viewerUrl;
    let isExternalLink = false;
    let canAddToMultiView = false;
    
    if (site.redirectUrl && site.redirectUrl.trim() !== '') {
        viewerUrl = site.redirectUrl;
        isExternalLink = true;
    } else if (isSafie && site.url) {
        viewerUrl = site.url;
        isExternalLink = true;
        canAddToMultiView = true;
    } else if (!isSafie) {
        viewerUrl = `viewer.html?cameraId=${encodeURIComponent(site.id)}&name=${encodeURIComponent(site.name)}`;
        isExternalLink = false;
        canAddToMultiView = true;
    }

    const isActive = site.isActive || false;
    
    const markerHtml = `
        <div class="custom-camera-marker ${isActive ? 'active-marker' : ''} ${isSelected(site.id) ? 'is-selected' : ''}" data-camera-id="${site.id}">
            <div class="camera-marker-default">${CAMERA_ICON}</div>
            <div class="marker-selected-badge">✓</div>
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

    const selected = isSelected(site.id);

    const popupContent = `
        <div class="popup-content">
            <div class="popup-title">
                ${site.name}
                ${site.isActive ? '<span class="popup-active-badge">ACTIVE</span>' : ''}
            </div>
            ${canAddToMultiView ? `
            <button class="popup-select-btn ${selected ? 'active' : ''}" onclick="toggleCameraSelection('${site.id}', '${site.name.replace(/'/g, "\\'")}', ${isSafie}, event); event.target.classList.toggle('active'); event.target.textContent = event.target.classList.contains('active') ? '✓ SELECTED' : '+ SELECT'; updateMarkerPopup('${site.id}');">
                ${selected ? '✓ SELECTED' : '+ SELECT'}
            </button>
            ` : ''}
            ${viewerUrl ? `
            <a href="#" class="popup-btn" onclick="openInNewWindow('${viewerUrl}'); return false;">
                OPEN CAMERA
            </a>
            ` : ''}
        </div>
    `;

   marker.bindPopup(popupContent, {
        maxWidth: 350,
        className: 'camera-popup'
    });

    marker.on('popupopen', function() {
        updateMarkerPopupContent(site.id, marker);
    });

    markers.push({ marker, site });
}

function adjustLabelPositions() {
    const markerElements = document.querySelectorAll('.custom-camera-marker');
    
    if (markerElements.length > 100) {
        return;
    }
    
    const labelRects = [];
    const OVERLAP_THRESHOLD = 5;
    
    markerElements.forEach((markerEl) => {
        const label = markerEl.querySelector('.camera-label-marker');
        if (!label) return;
        
        label.style.top = '100%';
        label.style.bottom = 'auto';
        label.style.marginTop = '5px';
        label.style.marginBottom = '0';
        
        const labelRect = label.getBoundingClientRect();
        
        let hasOverlap = labelRects.some(otherRect => 
            !(labelRect.right + OVERLAP_THRESHOLD < otherRect.left ||
              labelRect.left - OVERLAP_THRESHOLD > otherRect.right ||
              labelRect.bottom + OVERLAP_THRESHOLD < otherRect.top ||
              labelRect.top - OVERLAP_THRESHOLD > otherRect.bottom)
        );
        
        if (hasOverlap) {
            label.style.top = 'auto';
            label.style.bottom = '100%';
            label.style.marginTop = '0';
            label.style.marginBottom = '5px';
            
            labelRects.push(label.getBoundingClientRect());
        } else {
            labelRects.push(labelRect);
        }
    });
}

function renderSidebar() {
    const sidebarList = document.getElementById('sidebarList');
    if (!sidebarList) return;
    
    const searching = searchTerm() !== '';
    const filtered = filteredSites();
    
    // グループ化
    const cameraGroups = {};
    filtered.forEach(site => {
        const groupName = getGroupName(site);
        if (!cameraGroups[groupName]) {
            cameraGroups[groupName] = [];
        }
        cameraGroups[groupName].push(site);
    });
    
    // グループごとに表示
    sidebarList.innerHTML = Object.entries(cameraGroups).map(([groupName, groupSites]) => {
        const activeCount = groupSites.filter(s => s.isActive).length;
        const hasActive = activeCount > 0;
        const selectable = groupSites.filter(canSelect);
        const selectedCount = groupSites.filter(s => isSelected(s.id)).length;
        const allSelected = selectable.length > 0 && selectedCount >= selectable.length;
        
        // 検索中は結果が隠れないようにグループを開く
        const isOpen = searching || sidebarGroupStates[groupName] || false;
        const displayStyle = isOpen ? 'block' : 'none';
        const iconText = isOpen ? '▲' : '▼';
        
        return `
        <div class="sidebar-group ${hasActive ? 'sidebar-group-active' : ''} ${selectedCount > 0 ? 'has-selected' : ''}">
            <div class="sidebar-group-header" onclick="toggleSidebarGroup(event, 'sidebar-group-${groupName}')">
                <div class="sidebar-group-info">
                    <div class="sidebar-group-name">${groupName}</div>
                    <div class="sidebar-group-count">${groupSites.length} cameras${selectedCount > 0 ? ` · <span class="sidebar-group-selected">${selectedCount} selected</span>` : ''}</div>
                </div>
                ${hasActive ? `<span class="sidebar-group-badge">${activeCount} ACTIVE</span>` : ''}
                ${selectable.length > 1 ? `
                <button class="sidebar-group-select-btn ${allSelected ? 'active' : ''}" title="${allSelected ? 'このグループの選択を解除' : 'このグループをすべて選択'}" onclick="event.stopPropagation(); selectSidebarGroup('${groupName.replace(/'/g, "\\'")}')">
                    ${allSelected ? '✓ ALL' : '+ ALL'}
                </button>
                ` : ''}
                <span class="sidebar-expand-icon">${iconText}</span>
            </div>
            <div class="sidebar-group-body" id="sidebar-group-${groupName}" style="display: ${displayStyle};">
                ${groupSites.map(site => createSidebarItem(site)).join('')}
            </div>
        </div>
        `;
    }).join('');
    
    updateSidebarMultiviewButton();
}
function createSidebarItem(site) {
    const isSafie = site.isSafie;
    
    let viewerUrl;
    let canAddToMultiView = false;
    
    if (site.redirectUrl && site.redirectUrl.trim() !== '') {
        viewerUrl = site.redirectUrl;
    } else if (isSafie && site.url) {
        viewerUrl = site.url;
        canAddToMultiView = true;
    } else if (!isSafie) {
        viewerUrl = `viewer.html?cameraId=${encodeURIComponent(site.id)}&name=${encodeURIComponent(site.name)}`;
        canAddToMultiView = true;
    }
    
    const selected = isSelected(site.id);
    const isActive = site.isActive || false;
    
    return `
    <div class="sidebar-item ${selected ? 'selected' : ''} ${isActive ? 'active-camera' : ''}" data-site-id="${site.id}">
        <div class="sidebar-item-header" onclick="focusCamera('${site.id}')" title="マップ上で表示">
            <div class="sidebar-item-name">${site.name}</div>
            ${isActive ? '<span class="active-badge">ACTIVE</span>' : ''}
        </div>
        ${canAddToMultiView ? `
        <button class="sidebar-select-btn ${selected ? 'active' : ''}" onclick="toggleCameraSelection('${site.id}', '${site.name.replace(/'/g, "\\'")}', ${isSafie}, event)">
            ${selected ? '✓' : '+'}
        </button>
        ` : ''}
    </div>
    `;
}

function selectSidebarGroup(groupName) {
    toggleGroupSelection(groupName, filteredSites().filter(site => getGroupName(site) === groupName));
}

// サイドバーでカメラ名をクリック: 今の表示（地図 / CAD）上でその位置を示す
function focusCamera(cameraId) {
    const site = allSites.find(s => s.id === cameraId);
    if (!site) return;

    const cadActive = document.getElementById('cadContainer').style.display !== 'none';
    if (cadActive && focusCadCamera && site.cadX !== null && site.cadY !== null) {
        focusCadCamera(site);
        return;
    }
    if (site.lat && site.lng) {
        if (cadActive) applyMapMode('openstreet');
        centerMapOnCamera(cameraId);
        return;
    }
    showToast('このカメラには位置情報がありません');
}

function toggleSidebarGroup(event, groupId) {
    event.stopPropagation();
    const groupBody = document.getElementById(groupId);
    const expandIcon = event.currentTarget.querySelector('.sidebar-expand-icon');
    const groupName = groupId.replace('sidebar-group-', '');
    
    if (groupBody.style.display === 'none') {
        groupBody.style.display = 'block';
        expandIcon.textContent = '▲';
        sidebarGroupStates[groupName] = true;
    } else {
        groupBody.style.display = 'none';
        expandIcon.textContent = '▼';
        sidebarGroupStates[groupName] = false;
    }
}

function updateMarkerPopup(cameraId) {
    const markerData = markers.find(m => m.site.id === cameraId);
    if (markerData && markerData.marker.isPopupOpen()) {
        updateMarkerPopupContent(cameraId, markerData.marker);
    }
}

function updateMarkerPopupContent(cameraId, marker) {
    const site = allSites.find(s => s.id === cameraId);
    if (!site) return;
    
    const selected = isSelected(cameraId);
    const selectBtn = marker.getPopup().getElement()?.querySelector('.popup-select-btn');
    
    if (selectBtn) {
        if (selected) {
            selectBtn.classList.add('active');
            selectBtn.textContent = '✓ SELECTED';
        } else {
            selectBtn.classList.remove('active');
            selectBtn.textContent = '+ SELECT';
        }
    }
}

function centerMapOnCamera(cameraId) {
    const site = allSites.find(s => s.id === cameraId);
    if (site && site.lat && site.lng && map) {
        map.setView([site.lat, site.lng], 18, {
            animate: true,
            duration: 0.5
        });
        
        // ズーム後にマーカーが個別表示に切り替わってから開く
        setTimeout(() => {
            const markerData = markers.find(m => m.site.id === cameraId);
            if (markerData) {
                markerData.marker.openPopup();
            }
        }, 800);
    }
}

function updateSidebarMultiviewButton() {
    const btn = document.getElementById('sidebarMultiviewBtn');
    const countEl = document.getElementById('sidebarSelectedCount');
    const clearBtn = document.getElementById('sidebarClearBtn');
    
    if (selectedCameras.length > 0) {
        btn.style.display = 'block';
        btn.innerHTML = `VIEW ${selectedCameras.length} CAMERA${selectedCameras.length > 1 ? 'S' : ''}`;
        countEl.textContent = `${selectedCameras.length} / ${MAX_SELECTION} SELECTED`;
        countEl.classList.add('has-selection');
        if (clearBtn) clearBtn.style.display = '';
    } else {
        btn.style.display = 'none';
        countEl.textContent = '0 SELECTED';
        countEl.classList.remove('has-selection');
        if (clearBtn) clearBtn.style.display = 'none';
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

document.getElementById('searchInput').addEventListener('input', () => {
    renderSites(filteredSites());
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
            // LIST VIEWに切り替わったらマルチビューボタンを非表示
            updateMultiViewButton();
        } else if (tabName === 'map') {
            document.getElementById('mapTab').classList.add('active');
            if (map) {
                setTimeout(() => {
                    map.invalidateSize();
                }, 100);
            }
            renderSidebar();
            // MAP VIEWに切り替わったらマルチビューボタンを表示
            updateMultiViewButton();
        }
    });
});

function toggleCameraSelection(cameraId, cameraName, isSafie, event) {
    event.preventDefault();
    event.stopPropagation();
    
    const index = selectedCameras.findIndex(cam => cam.id === cameraId);
    
    if (index > -1) {
        selectedCameras.splice(index, 1);
    } else {
        if (selectedCameras.length >= MAX_SELECTION) {
            showToast(`最大${MAX_SELECTION}台まで選択できます`);
            return;
        }
        selectedCameras.push({ id: cameraId, name: cameraName, isSafie: isSafie });
    }
    
    onSelectionChanged();
}

function updateMultiViewButton() {
    const existingBtn = document.getElementById('multiViewBtn');
    if (existingBtn) {
        existingBtn.remove();
    }
    
    // MAP VIEW / LIST VIEW のどちらからでもマルチビューを開けるようにする
    if (selectedCameras.length > 0) {
        const btn = document.createElement('button');
        btn.id = 'multiViewBtn';
        btn.className = 'multi-view-btn';
        btn.textContent = `VIEW ${selectedCameras.length} CAMERA${selectedCameras.length > 1 ? 'S' : ''}`;
        btn.onclick = openMultiView;
        
        const actions = document.querySelector('.header-actions');
        if (actions) {
            actions.prepend(btn);
        }
    }
}

function openMultiView() {
    const normalCameras = selectedCameras.filter(cam => !cam.isSafie);
    const safieCameras = selectedCameras.filter(cam => cam.isSafie);
    
    if (safieCameras.length > 0) {
        if (safieCameras.length === 1) {
            // 単一カメラは新しいウィンドウで開く
            const safieCamera = safieCameras[0];
            const site = allSites.find(s => s.id === safieCamera.id);
            if (site && site.url) {
                openInNewWindow(site.url);
            }
        } else {
            // 複数カメラの場合は組み合わせを試行
            openSafieCamerasIntelligently(safieCameras);
        }
    }
    
    if (normalCameras.length > 0) {
        const cameraIds = normalCameras.map(cam => cam.id).join(',');
        const cameraNames = normalCameras.map(cam => cam.name).join(',');
        window.location.href = `multi-viewer.html?ids=${encodeURIComponent(cameraIds)}&names=${encodeURIComponent(cameraNames)}`;
    }
    
    if (normalCameras.length === 0 && safieCameras.length === 0) {
        showToast('カメラが選択されていません');
    }
}

function openInNewWindow(url) {
    const windowFeatures = 'width=1200,height=800,resizable=yes';
    const newWindow = window.open(url, '_blank', windowFeatures);

    if (!newWindow) {
        showToast('ポップアップがブロックされました。ブラウザの設定を確認してください');
        return false;
    }

    newWindow.focus();
    return true;
}

function openSafieCamerasIntelligently(safieCameras) {
    // 登録されているマルチビュー組み合わせを探す（部分一致も含む）
    function findBestMatch(cameras) {
        const cameraIds = cameras.map(cam => cam.id).sort();
        
        // まず全体の完全一致を試す
        const fullKey = cameraIds.join('_');
        if (safieMultiviewUrls[fullKey]) {
            return { url: safieMultiviewUrls[fullKey], matched: cameras, unmatched: [] };
        }
        
        // 部分的な組み合わせを探す（最大のものから）
        for (let i = cameraIds.length - 1; i >= 2; i--) {
            // すべての組み合わせを試す
            const combinations = getCombinations(cameraIds, i);
            for (const combo of combinations) {
                const key = combo.sort().join('_');
                if (safieMultiviewUrls[key]) {
                    const matched = cameras.filter(cam => combo.includes(cam.id));
                    const unmatched = cameras.filter(cam => !combo.includes(cam.id));
                    return { url: safieMultiviewUrls[key], matched, unmatched };
                }
            }
        }
        
        return null;
    }
    
    // 配列から指定数の組み合わせを生成
    function getCombinations(array, size) {
        if (size === 1) return array.map(item => [item]);
        const result = [];
        array.forEach((item, index) => {
            const remaining = array.slice(index + 1);
            const combos = getCombinations(remaining, size - 1);
            combos.forEach(combo => result.push([item, ...combo]));
        });
        return result;
    }
    
    // グループごとに分割
    const groups = {};
    safieCameras.forEach(cam => {
        // グループ名を抽出（アンダーバーがあればそれで分割、なければ数字の前まで）
        let groupName;
        if (cam.name.includes('_')) {
            groupName = cam.name.split('_')[0];
        } else {
            // 数字の前までをグループ名とする（例: Yokkaichi01 → Yokkaichi）
            groupName = cam.name.replace(/\d+$/, '');
        }
        
        if (!groups[groupName]) {
            groups[groupName] = [];
        }
        groups[groupName].push(cam);
    });
    
    let windowsOpened = 0;
    const processedCameras = new Set();
    
    Object.entries(groups).forEach(([groupName, cameras]) => {
        // すでに処理済みのカメラを除外
        const remainingCameras = cameras.filter(cam => !processedCameras.has(cam.id));
        
        if (remainingCameras.length === 0) return;
        
        if (remainingCameras.length === 1) {
            // 単一カメラは個別に開く
            const site = allSites.find(s => s.id === remainingCameras[0].id);
            if (site && site.url) {
                if (openInNewWindow(site.url)) {
                    windowsOpened++;
                    processedCameras.add(remainingCameras[0].id);
                }
            }
        } else {
            // 最適な組み合わせを探す
            const match = findBestMatch(remainingCameras);
            
            if (match) {
                // マッチした組み合わせを開く
                if (openInNewWindow(match.url)) {
                    windowsOpened++;
                    match.matched.forEach(cam => processedCameras.add(cam.id));
                }
                
                // マッチしなかったカメラは個別に開く
                if (match.unmatched.length > 0) {
                    showToast(`${groupName}: ${match.unmatched.length}台は個別ウィンドウで表示します`);
                    match.unmatched.forEach(cam => {
                        const site = allSites.find(s => s.id === cam.id);
                        if (site && site.url) {
                            if (openInNewWindow(site.url)) {
                                windowsOpened++;
                                processedCameras.add(cam.id);
                            }
                        }
                    });
                }
            } else {
                // どの組み合わせも見つからない場合は全て個別に開く
                showToast(`${groupName}グループは個別ウィンドウで表示します`);
                remainingCameras.forEach(cam => {
                    const site = allSites.find(s => s.id === cam.id);
                    if (site && site.url) {
                        if (openInNewWindow(site.url)) {
                            windowsOpened++;
                            processedCameras.add(cam.id);
                        }
                    }
                });
            }
        }
    });
    
    if (windowsOpened === 0) {
        showToast('ポップアップがブロックされました。ブラウザの設定を確認してください');
    }
}

function showLoginView() {
    document.getElementById('loginView').style.display = 'flex';
    document.getElementById('sitesView').style.display = 'none';
    // 一覧画面ではヘッダーの ? ボタンを使う（右下の丸ボタンがリストに重なるため）
    document.getElementById('helpButton').style.display = '';
}

function showSitesView() {
    document.getElementById('loginView').style.display = 'none';
    document.getElementById('sitesView').style.display = 'block';
    document.getElementById('helpButton').style.display = 'none';
    fitAllSitesIfNeeded();
}

function applyMapMode(mode) {
    document.querySelectorAll('.mode-btn').forEach(b => b.classList.toggle('active', b.dataset.mode === mode));
    try {
        localStorage.setItem(MAP_MODE_KEY, mode);
    } catch (e) {}

    if (mode === 'openstreet') {
        document.getElementById('mapContainer').style.display = 'block';
        document.getElementById('cadContainer').style.display = 'none';
        if (map) {
            setTimeout(() => {
                map.invalidateSize();
                fitAllSitesIfNeeded();
            }, 100);
        }
    } else {
        document.getElementById('mapContainer').style.display = 'none';
        document.getElementById('cadContainer').style.display = 'block';
        if (!document.querySelector('.cad-viewer')) {
            initCADView();
        }
    }
}

// ログイン直後・再読み込み後のどちらでも一度だけ実行する
function setupSitesView() {
    if (sitesViewReady) return;
    sitesViewReady = true;

    document.getElementById('sidebarMultiviewBtn').addEventListener('click', openMultiView);
    document.getElementById('sidebarClearBtn').addEventListener('click', clearSelection);
    document.getElementById('headerHelpBtn').addEventListener('click', () => {
        document.getElementById('helpPanel').classList.toggle('show');
    });
    document.querySelectorAll('.mode-btn').forEach(btn => {
        btn.addEventListener('click', () => applyMapMode(btn.dataset.mode));
    });

    let savedMode = null;
    try {
        savedMode = localStorage.getItem(MAP_MODE_KEY);
    } catch (e) {}
    if (savedMode === 'cad') applyMapMode('cad');
}

function initCADView() {
    const cadContainer = document.getElementById('cadContainer');
    
    const cadImagePath = 'cad-floorplan.png';
    
    cadContainer.innerHTML = `
        <div class="cad-viewer">
            <div class="cad-canvas" id="cadCanvas">
                <img src="${cadImagePath}" alt="CAD Floor Plan" class="cad-image" id="cadImage" draggable="false">
                <div class="cad-markers-container" id="cadMarkersContainer"></div>
            </div>
            <div class="cad-controls">
                <button class="cad-zoom-btn" id="cadZoomIn" title="拡大">+</button>
                <button class="cad-zoom-btn" id="cadZoomOut" title="縮小">−</button>
                <button class="cad-zoom-btn" id="cadZoomReset" title="リセット">⟲</button>
                <button class="cad-zoom-btn" id="cadFullscreen" title="全画面">⛶</button>
            </div>
            <div class="cad-legend">
                <div class="legend-item">
                    <span class="legend-dot active"></span>
                    <span class="legend-text">ACTIVE CAMERA</span>
                </div>
                <div class="legend-item">
                    <span class="legend-dot"></span>
                    <span class="legend-text">CAMERA</span>
                </div>
            </div>
            <div class="cad-info">
                <div class="cad-info-text">新洲崎橋現場平面図</div>
            </div>
        </div>
    `;
    
    const cadCanvas = document.getElementById('cadCanvas');
    const cadImage = document.getElementById('cadImage');
    const cadMarkersContainer = document.getElementById('cadMarkersContainer');
    
    let cadZoom = 1;
    let cadPanX = 0;
    let cadPanY = 0;
    let isDragging = false;
    let startX = 0;
    let startY = 0;
    
    cadImage.onload = () => {
        placeCadMarkers();
    };
    
    if (cadImage.complete) {
        placeCadMarkers();
    }
    
    // サイドバーから図面上のカメラを示すため、マーカーごとのポップアップ表示を覚えておく
    const cadMarkerActions = new Map();

    focusCadCamera = (site) => {
        const markerEl = cadMarkersContainer.querySelector(`.cad-marker[data-camera-id="${CSS.escape(site.id)}"]`);
        if (markerEl) {
            markerEl.classList.remove('focus');
            void markerEl.offsetWidth;
            markerEl.classList.add('focus');
            setTimeout(() => markerEl.classList.remove('focus'), 2000);
        }
        const open = cadMarkerActions.get(site.id);
        if (open) open();
    };

    function placeCadMarkers() {
        cadMarkersContainer.innerHTML = '';
        cadMarkerActions.clear();
        
        allSites.forEach(site => {
            if (site.cadX !== null && site.cadY !== null) {
                createMarker(site.cadX, site.cadY, site);
            }
        });
    }
    
    function createMarker(x, y, site) {
        const isSafie = site.isSafie;
        let viewerUrl;
        let isExternalLink = false;
        let canAddToMultiView = false;
        
        if (site.redirectUrl && site.redirectUrl.trim() !== '') {
            viewerUrl = site.redirectUrl;
            isExternalLink = true;
        } else if (isSafie && site.url) {
            viewerUrl = site.url;
            isExternalLink = true;
            canAddToMultiView = true;
        } else if (!isSafie) {
            viewerUrl = `viewer.html?cameraId=${encodeURIComponent(site.id)}&name=${encodeURIComponent(site.name)}`;
            isExternalLink = false;
            canAddToMultiView = true;
        }
        
        const marker = document.createElement('div');
        marker.className = `cad-marker ${site.isActive ? 'active' : ''} ${isSelected(site.id) ? 'is-selected' : ''}`;
        marker.dataset.cameraId = site.id;
        marker.title = site.name;
        marker.style.left = `${x}%`;
        marker.style.top = `${y}%`;
        
        // 図面上では名前の末尾（例: 新洲崎_東ON4 → 東ON4）を常に表示して見分けやすくする
        const shortName = site.name.includes('_') ? site.name.split('_').slice(1).join('_') : site.name;
        marker.innerHTML = `
            <div class="cad-marker-icon">
                <div class="cad-camera-icon-default">${CAMERA_ICON}</div>
                <div class="marker-selected-badge">✓</div>
            </div>
            <div class="cad-marker-label"></div>
            ${site.isActive ? '<div class="cad-active-badge">ACTIVE</div>' : ''}
        `;
        marker.querySelector('.cad-marker-label').textContent = shortName;
        
        marker.addEventListener('click', (e) => {
            e.stopPropagation();
            showMarkerPopup(site, viewerUrl, isExternalLink, canAddToMultiView);
        });
        cadMarkerActions.set(site.id, () => showMarkerPopup(site, viewerUrl, isExternalLink, canAddToMultiView));
        
        cadMarkersContainer.appendChild(marker);
        
        const scale = 1 / cadZoom;
        marker.style.transform = `translate(-50%, -50%) scale(${scale})`;
    }
    
    function showMarkerPopup(site, viewerUrl, isExternalLink, canAddToMultiView) {
        const selected = isSelected(site.id);
        
        const popup = document.createElement('div');
        popup.className = 'cad-popup';
        popup.innerHTML = `
            <div class="cad-popup-overlay"></div>
            <div class="cad-popup-content">
                <button class="cad-popup-close">✕</button>
                <div class="cad-popup-header">
                    <h3>${site.name}</h3>
                    ${site.isActive ? '<span class="popup-active-badge">ACTIVE</span>' : ''}
                </div>
                <div class="cad-popup-actions">
                    ${canAddToMultiView ? `
                    <button class="cad-popup-select ${selected ? 'active' : ''}" onclick="toggleCameraSelection('${site.id}', '${site.name.replace(/'/g, "\\'")}', ${site.isSafie}, event); this.classList.toggle('active'); this.textContent = this.classList.contains('active') ? '✓ SELECTED' : '+ SELECT';">
                        ${selected ? '✓ SELECTED' : '+ SELECT'}
                    </button>
                    ` : ''}
                    ${viewerUrl ? `
                    <a href="#" class="cad-popup-btn" onclick="openInNewWindow('${viewerUrl}'); return false;">
                        OPEN CAMERA
                    </a>
                    ` : ''}
                </div>
            </div>
        `;
        
        document.body.appendChild(popup);
        
        const closeBtn = popup.querySelector('.cad-popup-close');
        const overlay = popup.querySelector('.cad-popup-overlay');
        
        closeBtn.addEventListener('click', () => popup.remove());
        overlay.addEventListener('click', () => popup.remove());
        
        setTimeout(() => popup.classList.add('show'), 10);
    }
    
    document.getElementById('cadZoomIn').addEventListener('click', () => {
        cadZoom = Math.min(cadZoom + 0.3, 5);
        updateCADTransform();
    });
    
    document.getElementById('cadZoomOut').addEventListener('click', () => {
        cadZoom = Math.max(cadZoom - 0.3, 0.5);
        updateCADTransform();
    });
    
    document.getElementById('cadZoomReset').addEventListener('click', () => {
        cadZoom = 1;
        cadPanX = 0;
        cadPanY = 0;
        updateCADTransform();
    });
    
    document.getElementById('cadFullscreen').addEventListener('click', () => {
        if (!document.fullscreenElement) {
            cadContainer.requestFullscreen().catch(err => {
                console.error('Fullscreen error:', err);
            });
        } else {
            document.exitFullscreen();
        }
    });
    
    function updateCADTransform() {
        cadCanvas.style.transform = `scale(${cadZoom}) translate(${cadPanX}px, ${cadPanY}px)`;
        
        const markers = document.querySelectorAll('.cad-marker');
        markers.forEach(marker => {
            const scale = 1 / cadZoom;
            marker.style.transform = `translate(-50%, -50%) scale(${scale})`;
        });
    }
    
    cadContainer.addEventListener('wheel', (e) => {
        e.preventDefault();
        const delta = e.deltaY > 0 ? -0.1 : 0.1;
        cadZoom = Math.max(0.5, Math.min(5, cadZoom + delta));
        updateCADTransform();
    }, { passive: false });
    
    cadCanvas.addEventListener('mousedown', (e) => {
        if (e.target === cadImage || e.target === cadCanvas) {
            isDragging = true;
            startX = e.clientX - cadPanX;
            startY = e.clientY - cadPanY;
            cadCanvas.style.cursor = 'grabbing';
        }
    });
    
    document.addEventListener('mousemove', (e) => {
        if (isDragging) {
            cadPanX = e.clientX - startX;
            cadPanY = e.clientY - startY;
            updateCADTransform();
        }
    });
    
    document.addEventListener('mouseup', () => {
        if (isDragging) {
            isDragging = false;
            cadCanvas.style.cursor = 'grab';
        }
    });
    
    let touchStartDistance = 0;
    let lastTouchX = 0;
    let lastTouchY = 0;
    
    cadCanvas.addEventListener('touchstart', (e) => {
        if (e.touches.length === 2) {
            const dx = e.touches[0].clientX - e.touches[1].clientX;
            const dy = e.touches[0].clientY - e.touches[1].clientY;
            touchStartDistance = Math.sqrt(dx * dx + dy * dy);
        } else if (e.touches.length === 1) {
            lastTouchX = e.touches[0].clientX;
            lastTouchY = e.touches[0].clientY;
        }
    });
    
    cadCanvas.addEventListener('touchmove', (e) => {
        e.preventDefault();
        
        if (e.touches.length === 2) {
            const dx = e.touches[0].clientX - e.touches[1].clientX;
            const dy = e.touches[0].clientY - e.touches[1].clientY;
            const distance = Math.sqrt(dx * dx + dy * dy);
            const scale = distance / touchStartDistance;
            cadZoom = Math.max(0.5, Math.min(5, cadZoom * scale));
            touchStartDistance = distance;
            updateCADTransform();
        } else if (e.touches.length === 1) {
            const deltaX = e.touches[0].clientX - lastTouchX;
            const deltaY = e.touches[0].clientY - lastTouchY;
            cadPanX += deltaX;
            cadPanY += deltaY;
            lastTouchX = e.touches[0].clientX;
            lastTouchY = e.touches[0].clientY;
            updateCADTransform();
        }
    }, { passive: false });
}

(async function init() {
    const token = getToken();
    if (token) {
        const result = await loadSites();
        if (result === 'ok') {
            showSitesView();
            document.querySelector('.tab[data-tab="map"]').click();
        } else {
            // サーバー側の一時的な不調ではログイン状態を消さない（復旧後に開き直せばそのまま使える）
            showLoginView();
            if (result === 'daily-limit') showLoginError(DailyLimit.message());
            else if (result === 'error') showLoginError(SERVER_ERROR_MESSAGE);
        }
    }
})();




