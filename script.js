let allSites = [];
let authToken = null;
let map = null;
let markers = [];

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
        
        // ビューアーURLを構築
        let viewerUrl;
        if (isSafie) {
            viewerUrl = `safie-viewer.html?cameraId=${encodeURIComponent(site.id)}&name=${encodeURIComponent(site.name)}`;
            if (site.url) {
                viewerUrl += `&url=${encodeURIComponent(site.url)}`;
            }
            if (site.wsUrl) {
                viewerUrl += `&wsUrl=${encodeURIComponent(site.wsUrl)}`;
            }
        } else {
            viewerUrl = `viewer.html?cameraId=${encodeURIComponent(site.id)}&name=${encodeURIComponent(site.name)}`;
        }
        
        return `
        <div class="site-card">
            <div class="site-header">
                <div class="site-name">${site.name}</div>
                ${isSafie ? '<span style="font-size: 10px; color: #22c55e; margin-left: 10px; background: rgba(34, 197, 94, 0.1); padding: 3px 8px; border: 1px solid #22c55e;">[SAFIE LIVE]</span>' : ''}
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
                ${(site.url || site.wsUrl || !isSafie) ? `
                <a href="${viewerUrl}" class="open-link">
                    ${isSafie ? 'OPEN LIVE STREAM' : 'OPEN CAMERA'}
                </a>
                ` : ''}
            </div>
        </div>
        `;
    }).join('');
}

function initMap() {
    if (map) {
        map.remove();
    }

    // 川口組を中心に地図を初期化
    map = L.map('mapContainer').setView([35.1624038, 136.9331657], 9);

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
            
            // ビューアーURLを構築
            let viewerUrl;
            if (isSafie) {
                viewerUrl = `safie-viewer.html?cameraId=${encodeURIComponent(site.id)}&name=${encodeURIComponent(site.name)}`;
                if (site.url) {
                    viewerUrl += `&url=${encodeURIComponent(site.url)}`;
                }
                if (site.wsUrl) {
                    viewerUrl += `&wsUrl=${encodeURIComponent(site.wsUrl)}`;
                }
            } else {
                viewerUrl = `viewer.html?cameraId=${encodeURIComponent(site.id)}&name=${encodeURIComponent(site.name)}`;
            }

            const marker = L.marker([site.lat, site.lng], {
                icon: L.divIcon({
                    className: 'custom-marker',
                    html: '<div class="camera-marker">📹</div>',
                    iconSize: [40, 40],
                    iconAnchor: [20, 20]
                })
            }).addTo(map);

            // ポップアップ内容
            const popupContent = `
                <div class="popup-content">
                    <div class="popup-title">${site.name}${isSafie ? ' <span style="font-size: 9px; color: #22c55e; background: rgba(34, 197, 94, 0.1); padding: 2px 6px; border: 1px solid #22c55e;">[SAFIE LIVE]</span>' : ''}</div>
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
                    ${(site.url || site.wsUrl || !isSafie) ? `
                    <a href="${viewerUrl}" class="popup-btn">
                        ${isSafie ? 'OPEN LIVE STREAM' : 'OPEN CAMERA'}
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

function copyToClipboard(text) {
    navigator.clipboard.writeText(text).then(() => {
        showToast();
    });
}

function showToast() {
    const toast = document.getElementById('toast');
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
        } else {
            clearToken();
            showLoginView();
        }
    }
})();
