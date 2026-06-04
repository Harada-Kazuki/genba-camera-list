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
            safieMultiviewUrls = data.safieMultiviewUrls || {};
            renderSites(allSites);
            initMap();
            updateCameraCount();
            return true;
        }
        return false;
    } catch (error) {
        console.error('Load sites error:', error);
        return false;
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
        
        const isSelected = selectedCameras.some(cam => cam.id === site.id);
        
        return `
        <div class="site-card ${isSelected ? 'selected' : ''} ${site.isActive ? 'active-card' : ''}">
            <div class="site-header">
                <div class="site-name-wrapper">
                    <div class="site-name">${site.name}</div>
                    ${site.isActive ? '<span class="active-badge">ACTIVE</span>' : ''}
                </div>
                ${canAddToMultiView ? `
                <button class="select-btn ${isSelected ? 'active' : ''}" onclick="toggleCameraSelection('${site.id}', '${site.name.replace(/'/g, "\\'")}', ${isSafie}, event)">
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

    let initialLat = 35.1624038;
    let initialLng = 136.9331657;
    let initialZoom = 2;
    
    if (allSites.length > 0 && allSites[0].lat && allSites[0].lng) {
        initialLat = allSites[0].lat;
        initialLng = allSites[0].lng;
        initialZoom = 15;
    }

    setTimeout(() => {
        map = L.map('mapContainer', {
            zoomSnap: 0.5,
            zoomDelta: 0.5,
            wheelPxPerZoomLevel: 120,
            zoomAnimation: true,
            zoomAnimationThreshold: 4
        }).setView([initialLat, initialLng], initialZoom);
        
        L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
            attribution: '© OpenStreetMap contributors',
            maxZoom: 19,
            updateWhenIdle: false,
            updateWhenZooming: true,
            keepBuffer: 2
        }).addTo(map);

        map.whenReady(() => {
            placeCameraMarkers();
            setTimeout(() => {
                map.invalidateSize();
            }, 500);
        });
    }, 100);
}

function placeCameraMarkers() {
    console.log('=== placeCameraMarkers called ===');
    console.log('map:', map);
    console.log('allSites:', allSites);
    console.log('allSites.length:', allSites.length);
    
    if (!map) {
        console.error('Map is not initialized!');
        return;
    }
    
    const newZoomLevel = map.getZoom();
    console.log('currentZoomLevel:', currentZoomLevel, 'newZoomLevel:', newZoomLevel);
    
    const zoomThreshold = 16;
    
    const oldShouldCluster = currentZoomLevel < zoomThreshold;
    const newShouldCluster = newZoomLevel < zoomThreshold;
    
    if (currentZoomLevel !== 0 && oldShouldCluster === newShouldCluster) {
        console.log('Skipping marker placement - zoom clustering state unchanged');
        return;
    }
    
    currentZoomLevel = newZoomLevel;
    
    markers.forEach(m => map.removeLayer(m.marker));
    markers = [];
    
    const cameraGroups = {};
    allSites.forEach(site => {
        if (site.lat && site.lng) {
            const groupName = site.name.split('_')[0];
            if (!cameraGroups[groupName]) {
                cameraGroups[groupName] = [];
            }
            cameraGroups[groupName].push(site);
        }
    });
    console.log('cameraGroups:', cameraGroups);
    console.log('Number of groups:', Object.keys(cameraGroups).length);
    
    Object.entries(cameraGroups).forEach(([groupName, sites]) => {
        console.log(`Processing group: ${groupName} with ${sites.length} cameras`);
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

    console.log('Total markers created:', markers.length);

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
    
    const markerHtml = `
        <div class="custom-group-marker ${hasActive ? 'has-active' : ''}" data-group="${groupName}">
            <div class="group-marker-circle">
                <span class="group-marker-count">${sites.length}</span>
            </div>
            <div class="group-marker-label">${groupName}</div>
            ${hasActive ? `<div class="group-active-badge">${activeCount} ACTIVE</div>` : ''}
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
                    
                    const isSelected = selectedCameras.some(cam => cam.id === site.id);
                    
                    return `
                        <div class="group-camera-item ${site.isActive ? 'active-item' : ''}">
                            <div class="group-camera-info">
                                <div class="group-camera-name">${site.name}</div>
                                ${site.isActive ? '<span class="popup-active-badge">ACTIVE</span>' : ''}
                            </div>
                            <div class="group-camera-actions">
                                ${canAddToMultiView ? `
                                <button class="group-select-btn ${isSelected ? 'active' : ''}" onclick="toggleCameraSelection('${site.id}', '${site.name.replace(/'/g, "\\'")}', ${isSafie}, event); updateGroupPopupButtons('${groupName}');">
                                    ${isSelected ? '✓' : '+'}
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
                <button class="popup-select-all-btn" onclick="selectAllGroupCameras('${groupName}', event)">
                    SELECT ALL
                </button>
            </div>
        </div>
    `;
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
        const isSelected = selectedCameras.some(cam => cam.id === cameraId);
        
        if (isSelected) {
            selectBtn.classList.add('active');
            selectBtn.textContent = '✓';
        } else {
            selectBtn.classList.remove('active');
            selectBtn.textContent = '+';
        }
    });
}

function selectAllGroupCameras(groupName, event) {
    event.preventDefault();
    event.stopPropagation();
    
    const group = allSites.filter(site => {
        const siteName = site.name.split('_')[0];
        return siteName === groupName && site.lat && site.lng;
    });
    
    group.forEach(site => {
        const isSafie = site.isSafie;
        const canAddToMultiView = !site.redirectUrl || (isSafie && site.url);
        
        if (canAddToMultiView && !selectedCameras.some(cam => cam.id === site.id)) {
            if (selectedCameras.length < 9) {
                selectedCameras.push({ 
                    id: site.id, 
                    name: site.name, 
                    isSafie: isSafie 
                });
            }
        }
    });
    
    updateGroupPopupButtons(groupName);
    renderSites(allSites.filter(site => 
        site.name.toLowerCase().includes(document.getElementById('searchInput').value.toLowerCase())
    ));
    renderSidebar();
    updateMultiViewButton();
    updateSidebarMultiviewButton();
    
    showToast(`${groupName}グループのカメラを選択しました`);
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
        <div class="custom-camera-marker ${isActive ? 'active-marker' : ''}" data-camera-id="${site.id}">
            <div class="camera-marker-default">📹</div>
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

    const isSelected = selectedCameras.some(cam => cam.id === site.id);

    const popupContent = `
        <div class="popup-content">
            <div class="popup-title">
                ${site.name}
                ${site.isActive ? '<span class="popup-active-badge">ACTIVE</span>' : ''}
            </div>
            ${canAddToMultiView ? `
            <button class="popup-select-btn ${isSelected ? 'active' : ''}" onclick="toggleCameraSelection('${site.id}', '${site.name.replace(/'/g, "\\'")}', ${isSafie}, event); event.target.classList.toggle('active'); event.target.textContent = event.target.classList.contains('active') ? '✓ SELECTED' : '+ SELECT'; updateMarkerPopup('${site.id}');">
                ${isSelected ? '✓ SELECTED' : '+ SELECT'}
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
    
    const searchTerm = document.getElementById('searchInput').value.toLowerCase();
    const filtered = allSites.filter(site => 
        site.name.toLowerCase().includes(searchTerm)
    );
    
    // グループ化
    const cameraGroups = {};
    filtered.forEach(site => {
        const groupName = site.name.split('_')[0];
        if (!cameraGroups[groupName]) {
            cameraGroups[groupName] = [];
        }
        cameraGroups[groupName].push(site);
    });
    
    // グループごとに表示
    sidebarList.innerHTML = Object.entries(cameraGroups).map(([groupName, groupSites]) => {
        const activeCount = groupSites.filter(s => s.isActive).length;
        const hasActive = activeCount > 0;
        
        // ▼ この3行を追加
        const isOpen = sidebarGroupStates[groupName] || false;
        const displayStyle = isOpen ? 'block' : 'none';
        const iconText = isOpen ? '▲' : '▼';
        
        return `
        <div class="sidebar-group ${hasActive ? 'sidebar-group-active' : ''}">
            <div class="sidebar-group-header" onclick="toggleSidebarGroup(event, 'sidebar-group-${groupName}')">
                <div class="sidebar-group-info">
                    <div class="sidebar-group-name">${groupName}</div>
                    <div class="sidebar-group-count">${groupSites.length} cameras</div>
                </div>
                ${hasActive ? `<span class="sidebar-group-badge">${activeCount} ACTIVE</span>` : ''}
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
    
    const isSelected = selectedCameras.some(cam => cam.id === site.id);
    const isActive = site.isActive || false;
    
    return `
    <div class="sidebar-item ${isSelected ? 'selected' : ''} ${isActive ? 'active-camera' : ''}" data-site-id="${site.id}">
        <div class="sidebar-item-header" onclick="centerMapOnCamera('${site.id}')">
            <div class="sidebar-item-name">${site.name}</div>
            ${isActive ? '<span class="active-badge">ACTIVE</span>' : ''}
        </div>
        ${canAddToMultiView ? `
        <button class="sidebar-select-btn ${isSelected ? 'active' : ''}" onclick="toggleCameraSelection('${site.id}', '${site.name.replace(/'/g, "\\'")}', ${isSafie}, event)">
            ${isSelected ? '✓' : '+'}
        </button>
        ` : ''}
    </div>
    `;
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
    
    const isSelected = selectedCameras.some(cam => cam.id === cameraId);
    const selectBtn = marker.getPopup().getElement()?.querySelector('.popup-select-btn');
    
    if (selectBtn) {
        if (isSelected) {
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
        
        const markerData = markers.find(m => m.site.id === cameraId);
        if (markerData) {
            markerData.marker.openPopup();
        }
    }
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
        if (selectedCameras.length >= 30) {
            showToast('最大30つまで選択できます');
            return;
        }
        selectedCameras.push({ id: cameraId, name: cameraName, isSafie: isSafie });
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
    
    // MAP VIEWが表示されているときのみボタンを表示
    const mapTab = document.querySelector('.tab[data-tab="map"]');
    const isMapActive = mapTab && mapTab.classList.contains('active');
    
    if (selectedCameras.length > 0 && isMapActive) {
        const btn = document.createElement('button');
        btn.id = 'multiViewBtn';
        btn.className = 'multi-view-btn';
        btn.textContent = `VIEW ${selectedCameras.length} CAMERA${selectedCameras.length > 1 ? 'S' : ''}`;
        btn.onclick = openMultiView;
        
        const header = document.querySelector('.header');
        if (header) {
            header.appendChild(btn);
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
}

function showSitesView() {
    document.getElementById('loginView').style.display = 'none';
    document.getElementById('sitesView').style.display = 'block';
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
                <div class="cad-info-text">新須崎橋現場平面図</div>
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
    
    function placeCadMarkers() {
        cadMarkersContainer.innerHTML = '';
        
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
        marker.className = `cad-marker ${site.isActive ? 'active' : ''}`;
        marker.style.left = `${x}%`;
        marker.style.top = `${y}%`;
        
        marker.innerHTML = `
            <div class="cad-marker-icon">
                <div class="cad-camera-icon-default">📹</div>
            </div>
            <div class="cad-marker-label">${site.name}</div>
            ${site.isActive ? '<div class="cad-active-badge">ACTIVE</div>' : ''}
        `;
        
        marker.addEventListener('click', (e) => {
            e.stopPropagation();
            showMarkerPopup(site, viewerUrl, isExternalLink, canAddToMultiView);
        });
        
        cadMarkersContainer.appendChild(marker);
        
        const scale = 1 / cadZoom;
        marker.style.transform = `translate(-50%, -50%) scale(${scale})`;
    }
    
    function showMarkerPopup(site, viewerUrl, isExternalLink, canAddToMultiView) {
        const isSelected = selectedCameras.some(cam => cam.id === site.id);
        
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
                    <button class="cad-popup-select ${isSelected ? 'active' : ''}" onclick="toggleCameraSelection('${site.id}', '${site.name.replace(/'/g, "\\'")}', ${site.isSafie}, event); this.classList.toggle('active'); this.textContent = this.classList.contains('active') ? '✓ SELECTED' : '+ SELECT';">
                        ${isSelected ? '✓ SELECTED' : '+ SELECT'}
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
        const success = await loadSites();
        if (success) {
            showSitesView();
            document.querySelector('.tab[data-tab="map"]').click();
            renderSidebar();
            
            const sidebarMultiviewBtn = document.getElementById('sidebarMultiviewBtn');
            if (sidebarMultiviewBtn) {
                sidebarMultiviewBtn.addEventListener('click', openMultiView);
            }
            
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
                        if (!document.querySelector('.cad-viewer')) {
                            initCADView();
                        }
                    }
                });
            });
        } else {
            clearToken();
            showLoginView();
        }
    }
})();




