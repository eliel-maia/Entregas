/* ==========================================================================
   01. REGISTRO E CONTROLE DO SERVICE WORKER (PWA)
   ========================================================================== */
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js')
      .then(() => console.log('Service Worker OK'))
      .catch(err => console.log('Erro SW:', err));
  });
}

/* ==========================================================================
   02. INSTALAÇÃO DO APLICATIVO (Prompt PWA)
   ========================================================================== */
let deferredPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredPrompt = e;
  document.getElementById('btn-install').style.display = 'flex';
});

function triggerInstall() {
  if (deferredPrompt) {
    deferredPrompt.prompt();
    deferredPrompt.userChoice.then((choiceResult) => {
      if (choiceResult.outcome === 'accepted') {
        document.getElementById('btn-install').style.display = 'none';
      }
      deferredPrompt = null;
    });
  } else {
    alert("Para instalar:\n\n• No Android (Chrome): Toque nos 3 pontos e escolha 'Adicionar à tela inicial'.\n• No iPhone (Safari): Toque em Compartilhar e 'Adicionar à Tela de Início'.");
  }
}

/* ==========================================================================
   03. VARIÁVEIS GLOBAIS DE ESTADO DO APLICATIVO
   ========================================================================== */
let stopsData = [];
let currentIndex = 0;
let map = null;
let markers = [];
let userMarker = null;
let userLocation = null;
let routeStartTime = null;
let routeEndTime = null;
let userSelectedPinAfterFinish = false;
let saveLocationOnDelivery = true; // Controla se o local exato será salvo ao entregar

/* ==========================================================================
   04. PERSISTÊNCIA DE DADOS (LocalStorage)
   ========================================================================== */
function saveDataToStorage() {
  try {
    localStorage.setItem('delivery_stops_data', JSON.stringify(stopsData));
    localStorage.setItem('delivery_current_index', currentIndex.toString());
    if (routeStartTime) localStorage.setItem('delivery_route_start_time', routeStartTime.toString());
    if (routeEndTime) localStorage.setItem('delivery_route_end_time', routeEndTime.toString());
  } catch (e) {
    console.error("Erro ao salvar no storage:", e);
  }
}

function getSheetStopLabel(stop) {
  if (!stop) return '-';
  if (Array.isArray(stop.packagesList) && stop.packagesList.length > 0) {
    const nums = [...new Set(stop.packagesList.map(p => String(p.stopNumber || '').trim()).filter(Boolean))];
    if (nums.length > 0) {
      nums.sort((a, b) => {
        const isPlusA = a.startsWith('+');
        const isPlusB = b.startsWith('+');
        if (!isPlusA && isPlusB) return -1;
        if (isPlusA && !isPlusB) return 1;
        return (parseInt(a.replace(/[^0-9]/g, ''), 10) || 0) - (parseInt(b.replace(/[^0-9]/g, ''), 10) || 0);
      });
      return nums.join(', ');
    }
  }
  if (stop.sheetStop) return String(stop.sheetStop);
  return String(stop.originalStop || '-');
}

function loadDataFromStorage() {
  try {
    const savedStops = localStorage.getItem('delivery_stops_data');
    const savedIndex = localStorage.getItem('delivery_current_index');
    const savedStartTime = localStorage.getItem('delivery_route_start_time');
    const savedEndTime = localStorage.getItem('delivery_route_end_time');
    if (savedStops) {
      stopsData = JSON.parse(savedStops).map(s => ({
        ...s,
        streetKey: s.streetKey || extractStreetName(s.address),
        sheetStop: s.sheetStop || getSheetStopLabel(s)
      }));
      currentIndex = savedIndex ? parseInt(savedIndex, 10) : 0;
      if (currentIndex >= stopsData.length) currentIndex = 0;
      if (savedStartTime) routeStartTime = parseInt(savedStartTime, 10);
      if (savedEndTime) routeEndTime = parseInt(savedEndTime, 10);
      return true;
    }
  } catch (e) {
    console.error("Erro ao carregar do storage:", e);
  }
  return false;
}

function toggleSaveLocationMode() {
  saveLocationOnDelivery = !saveLocationOnDelivery;
  const btn = document.getElementById('btn-toggle-save-loc');
  
  if (saveLocationOnDelivery) {
    btn.className = "btn-icon-menu loc-save-active";
    btn.title = "Salvar local exato ao entregar: ATIVADO";
  } else {
    btn.className = "btn-icon-menu loc-save-inactive";
    btn.title = "Salvar local exato ao entregar: DESATIVADO";
  }
}

/* ==========================================================================
   05. UTILITÁRIOS DE ENDEREÇOS E CÁLCULOS GEOGRÁFICOS
   ========================================================================== */
function extractStreetName(fullAddress) {
  if (!fullAddress) return '';
  let base = fullAddress.split(',')[0].split('-')[0];
  let clean = base.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  const prefixes = [
    /^rua\b\s*/, /^r\.\s*/, /^r\b\s*/,
    /^avenida\b\s*/, /^av\.\s*/, /^av\b\s*/,
    /^alameda\b\s*/, /^alm\.\s*/,
    /^travessa\b\s*/, /^tv\.\s*/,
    /^praca\b\s*/, /^pca\.\s*/,
    /^rodovia\b\s*/, /^rod\.\s*/
  ];

  for (let p of prefixes) {
    clean = clean.replace(p, '');
  }

  clean = clean.replace(/[0-9]/g, '').replace(/[^a-z0-9\s]/g, '').trim();
  return clean;
}

function normalizeAddressForGrouping(fullAddress) {
  if (!fullAddress) return '';
  let norm = fullAddress.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  let parts = norm.split(',');
  let street = extractStreetName(parts[0] || '');
  let number = '';
  if (parts.length > 1) {
    let match = parts[1].match(/\d+/);
    if (match) number = match[0];
  }
  return `${street}_${number}`;
}

function calculateDistanceInMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const meanLat = ((lat1 + lat2) / 2) * rad;
  const x = dLon * Math.cos(meanLat);
  const y = dLat;
  return Math.sqrt(x * x + y * y) * R;
}

// Distância euclidiana local em metros (rápida e precisa para distâncias curtas/médias)
function localMeters(a, b, cosMeanLat) {
  const dy = (b.lat - a.lat) * 111320;
  const dx = (b.lng - a.lng) * 111320 * cosMeanLat;
  return Math.hypot(dx, dy);
}

function calculateRemainingTime() {
  const pendingStopsCount = stopsData.filter(s => s.status === 'pending').length;
  const totalMinutes = pendingStopsCount * 4;
  if (totalMinutes === 0) return '0m';
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
}

function calculateTotalElapsedTime() {
  if (!routeStartTime) return '0m';
  const endTime = routeEndTime || Date.now();
  const diffMs = endTime - routeStartTime;
  const totalSeconds = Math.floor(diffMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  let parts = [];
  if (hours > 0) parts.push(`${hours}h`);
  if (minutes > 0 || hours > 0) parts.push(`${minutes}m`);
  parts.push(`${seconds}s`);
  return parts.join(' ');
}

function calcRouteLength(route, cosMeanLat) {
  let total = 0;
  for (let i = 0; i < route.length - 1; i++) {
    total += localMeters(route[i], route[i + 1], cosMeanLat);
  }
  return total;
}

function orderPointsFromAnchor(points, anchorPoint = null) {
  if (points.length <= 1) return [...points];

  const meanLatRad = (points.reduce((s, p) => s + p.lat, 0) / points.length) * (Math.PI / 180);
  const cosMeanLat = Math.cos(meanLatRad);

  let unvisited = [...points];
  let current;

  // 1. Ponto inicial: localização atual (se reotimizando) ou ponto mais próximo do centroide (evita começar numa ponta isolada)
  if (anchorPoint && typeof anchorPoint.lat === 'number' && typeof anchorPoint.lng === 'number') {
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < unvisited.length; i++) {
      const d = localMeters(anchorPoint, unvisited[i], cosMeanLat);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    current = unvisited.splice(bestIdx, 1)[0];
  } else {
    const center = {
      lat: points.reduce((s, p) => s + p.lat, 0) / points.length,
      lng: points.reduce((s, p) => s + p.lng, 0) / points.length
    };
    let startIdx = 0;
    let minDist = Infinity;
    for (let i = 0; i < unvisited.length; i++) {
      const d = localMeters(center, unvisited[i], cosMeanLat);
      if (d < minDist) {
        minDist = d;
        startIdx = i;
      }
    }
    current = unvisited.splice(startIdx, 1)[0];
  }

  // 2. Construção por Vizinho Mais Próximo em rota aberta
  let ordered = [current];
  while (unvisited.length > 0) {
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < unvisited.length; i++) {
      const d = localMeters(current, unvisited[i], cosMeanLat);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    current = unvisited.splice(bestIdx, 1)[0];
    ordered.push(current);
  }

  // 3. Refinamento iterativo: 2-opt + realocação de nós isolados e pares vizinhos
  const n = ordered.length;
  if (n >= 4) {
    const maxPasses = n > 250 ? 10 : 25;
    for (let pass = 0; pass < maxPasses; pass++) {
      let improved = false;

      // 3a. Desfaz cruzamentos (2-opt em caminho aberto)
      for (let i = 0; i < n - 2; i++) {
        const a = ordered[i];
        const b = ordered[i + 1];
        const abDist = localMeters(a, b, cosMeanLat);

        for (let j = i + 2; j < n - 1; j++) {
          const c = ordered[j];
          const d = ordered[j + 1];
          const cdDist = localMeters(c, d, cosMeanLat);

          const before = abDist + cdDist;
          const after = localMeters(a, c, cosMeanLat) + localMeters(b, d, cosMeanLat);

          if (after < before - 0.1) {
            let left = i + 1;
            let right = j;
            while (left < right) {
              const temp = ordered[left];
              ordered[left] = ordered[right];
              ordered[right] = temp;
              left++;
              right--;
            }
            improved = true;
          }
        }
      }

      // 3b. Realoca pontos isolados ("fora de ordem") para o melhor encaixe da rota
      for (let idx = 0; idx < ordered.length; idx++) {
        const node = ordered[idx];
        const prevBefore = idx > 0 ? localMeters(ordered[idx - 1], node, cosMeanLat) : 0;
        const nextBefore = idx < ordered.length - 1 ? localMeters(node, ordered[idx + 1], cosMeanLat) : 0;
        const bridgeBefore = (idx > 0 && idx < ordered.length - 1)
          ? localMeters(ordered[idx - 1], ordered[idx + 1], cosMeanLat)
          : 0;
        const removalSaving = (prevBefore + nextBefore) - bridgeBefore;

        if (removalSaving <= 0.1) continue;

        const withoutNode = [...ordered.slice(0, idx), ...ordered.slice(idx + 1)];
        let bestPos = -1;
        let bestInsertionCost = Infinity;

        for (let pos = 0; pos <= withoutNode.length; pos++) {
          let cost = 0;
          if (pos === 0) {
            cost = localMeters(node, withoutNode[0], cosMeanLat);
          } else if (pos === withoutNode.length) {
            cost = localMeters(withoutNode[withoutNode.length - 1], node, cosMeanLat);
          } else {
            const leftN = withoutNode[pos - 1];
            const rightN = withoutNode[pos];
            cost = localMeters(leftN, node, cosMeanLat)
                 + localMeters(node, rightN, cosMeanLat)
                 - localMeters(leftN, rightN, cosMeanLat);
          }

          if (cost < bestInsertionCost) {
            bestInsertionCost = cost;
            bestPos = pos;
          }
        }

        if (bestPos !== -1 && removalSaving - bestInsertionCost > 0.1) {
          withoutNode.splice(bestPos, 0, node);
          ordered = withoutNode;
          improved = true;
          break;
        }
      }

      // 3c. Realoca pares consecutivos deslocados (evita "saltos" de 2 pontos vizinhos)
      if (!improved && ordered.length >= 5) {
        for (let idx = 0; idx < ordered.length - 1; idx++) {
          const n1 = ordered[idx];
          const n2 = ordered[idx + 1];
          const prevBefore = idx > 0 ? localMeters(ordered[idx - 1], n1, cosMeanLat) : 0;
          const nextBefore = idx < ordered.length - 2 ? localMeters(n2, ordered[idx + 2], cosMeanLat) : 0;
          const bridgeBefore = (idx > 0 && idx < ordered.length - 2)
            ? localMeters(ordered[idx - 1], ordered[idx + 2], cosMeanLat)
            : 0;
          const removalSaving = (prevBefore + nextBefore) - bridgeBefore;

          if (removalSaving <= 0.5) continue;

          const withoutPair = [...ordered.slice(0, idx), ...ordered.slice(idx + 2)];
          let bestPos = -1;
          let bestInsertionCost = Infinity;

          for (let pos = 0; pos <= withoutPair.length; pos++) {
            let cost = 0;
            if (pos === 0) {
              cost = localMeters(n2, withoutPair[0], cosMeanLat);
            } else if (pos === withoutPair.length) {
              cost = localMeters(withoutPair[withoutPair.length - 1], n1, cosMeanLat);
            } else {
              const leftN = withoutPair[pos - 1];
              const rightN = withoutPair[pos];
              cost = localMeters(leftN, n1, cosMeanLat)
                   + localMeters(n2, rightN, cosMeanLat)
                   - localMeters(leftN, rightN, cosMeanLat);
            }

            if (cost < bestInsertionCost) {
              bestInsertionCost = cost;
              bestPos = pos;
            }
          }

          if (bestPos !== -1 && removalSaving - bestInsertionCost > 0.5) {
            withoutPair.splice(bestPos, 0, n1, n2);
            ordered = withoutPair;
            improved = true;
            break;
          }
        }
      }

      if (!improved) break;
    }
  }

  return ordered;
}

function optimizeRouteSequential() {
  if (stopsData.length === 0) return;

  const ordered = orderPointsFromAnchor(stopsData, null);

  stopsData = ordered.map((stop, idx) => ({
    ...stop,
    sheetStop: stop.sheetStop || getSheetStopLabel(stop),
    originalStop: String(idx + 1)
  }));
  currentIndex = 0;
  userSelectedPinAfterFinish = false;
  saveDataToStorage();
}

function reoptimizeFromUserLocation() {
  if (stopsData.length === 0) {
    alert("Carregue uma planilha antes de reotimizar a rota.");
    return;
  }

  const runReoptimization = (uLng, uLat) => {
    userLocation = [uLng, uLat];
    const anchor = { lat: uLat, lng: uLng };

    const finishedStops = stopsData.filter(s => s.status !== 'pending');
    const pendingStops = stopsData.filter(s => s.status === 'pending');

    if (pendingStops.length === 0) {
      alert("Não há paradas pendentes para reotimizar.");
      return;
    }

    const optimizedPending = orderPointsFromAnchor(pendingStops, anchor);
    const merged = [...finishedStops, ...optimizedPending];

    stopsData = merged.map((stop, idx) => ({
      ...stop,
      sheetStop: stop.sheetStop || getSheetStopLabel(stop),
      originalStop: String(idx + 1)
    }));

    currentIndex = finishedStops.length;
    userSelectedPinAfterFinish = false;
    saveDataToStorage();
    renderStops(false);

    const nextStop = stopsData[currentIndex];
    if (nextStop && !isNaN(nextStop.lat) && map && isMapCanvasHealthy()) {
      map.flyTo({ center: [nextStop.lng, nextStop.lat], zoom: 16.6 });
    }
  };

  if (userLocation && Array.isArray(userLocation) && userLocation.length === 2) {
    runReoptimization(userLocation[0], userLocation[1]);
  } else if ('geolocation' in navigator) {
    navigator.geolocation.getCurrentPosition(
      (position) => {
        runReoptimization(position.coords.longitude, position.coords.latitude);
      },
      () => {
        alert("Não foi possível obter sua localização atual para reotimizar a rota. Verifique se o GPS está ativado.");
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  } else {
    alert("Geolocalização não suportada neste dispositivo.");
  }
}

/* ==========================================================================
   06. GERENCIAMENTO E RECUPERAÇÃO DO MAPA
   ========================================================================== */
function isMapCanvasHealthy() {
  if (!map) return false;
  try {
    const canvas = map.getCanvas();
    if (!canvas) return false;
    if (canvas.width === 0 || canvas.height === 0) return false;
    
    const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
    if (gl && gl.isContextLost()) return false;

    return true;
  } catch (e) {
    return false;
  }
}

function initMap() {
  if (map) {
    try { 
      markers.forEach(m => m.remove());
      markers = [];
      if (userMarker) userMarker.remove();
      userMarker = null;
      map.remove(); 
    } catch (e) {
      console.warn("Aviso ao limpar instância antiga do mapa:", e);
    }
    map = null;
  }

  const defaultCenter = (stopsData.length > 0 && stopsData[currentIndex]) 
    ? [stopsData[currentIndex].lng, stopsData[currentIndex].lat] 
    : [-49.653, -22.222];

  map = new maplibregl.Map({
    container: 'map',
    style: 'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json',
    center: defaultCenter,
    zoom: 14,
    trackResize: true
  });

  setupMapRecovery();

  map.on('load', () => {
    const hasData = loadDataFromStorage();
    renderStops(hasData);
    startLiveTracking();
  });
}

function setupMapRecovery() {
  if (!map) return;
  const mapCanvas = map.getCanvas();

  mapCanvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    console.warn('Perda de contexto WebGL detectada ao alternar de aplicativo.');
  }, false);

  mapCanvas.addEventListener('webglcontextrestored', () => {
    console.log('Contexto WebGL restaurado pelo SO. Reinicializando mapa...');
    setTimeout(() => initMap(), 200);
  }, false);
}

function handleVisibilityChange() {
  if (document.visibilityState === 'visible') {
    setTimeout(() => {
      if (!isMapCanvasHealthy()) {
        console.log("Mapa corrompido ou contexto WebGL perdido. Reinicializando mapa...");
        initMap();
      } else {
        console.log("Mapa saudável. Redimensionando e redesenhando...");
        map.resize();
        map.triggerRepaint();
        if (stopsData[currentIndex]) {
          map.setCenter([stopsData[currentIndex].lng, stopsData[currentIndex].lat]);
        }
      }
    }, 300);
  }
}

document.addEventListener('visibilitychange', handleVisibilityChange);
window.addEventListener('pageshow', handleVisibilityChange);
window.addEventListener('focus', handleVisibilityChange);

/* ==========================================================================
   07. GEOLOCALIZAÇÃO E RASTREAMENTO DO USUÁRIO
   ========================================================================== */
function startLiveTracking() {
  if ('geolocation' in navigator) {
    navigator.geolocation.watchPosition((position) => {
      const lat = position.coords.latitude;
      const lng = position.coords.longitude;
      userLocation = [lng, lat];

      if (!map || !isMapCanvasHealthy()) return;

      if (userMarker) {
        userMarker.setLngLat(userLocation);
      } else {
        const el = document.createElement('div');
        el.className = 'gps-pin-container';
        el.innerHTML = '<div class="gps-marker-ring"><div class="gps-marker-inner"></div></div>';

        userMarker = new maplibregl.Marker({ element: el })
          .setLngLat(userLocation)
          .addTo(map);
      }
    }, (error) => {
      console.log("Erro no GPS: ", error.message);
    }, {
      enableHighAccuracy: true,
      maximumAge: 5000,
      timeout: 10000
    });
  }
}

function centerOnUserGPS() {
  if (!map || !isMapCanvasHealthy()) return;
  if (userLocation) {
    map.flyTo({ center: userLocation, zoom: 15 });
  } else {
    navigator.geolocation.getCurrentPosition((position) => {
      userLocation = [position.coords.longitude, position.coords.latitude];
      map.flyTo({ center: userLocation, zoom: 15 });
    }, () => {
      alert("Não foi possível obter sua localização atual. Verifique se o GPS está ativado.");
    }, { enableHighAccuracy: true });
  }
}

function selectNearestStopToUser() {
  if (stopsData.length === 0) return;

  const processSelection = (uLng, uLat) => {
    const refStop = stopsData[currentIndex];
    const refStreet = refStop ? (refStop.streetKey || extractStreetName(refStop.address)) : '';

    let bestSameStreet200Idx = -1;
    let minSameStreet200Dist = Infinity;
    let bestAnyIdx = -1;
    let minAnyDist = Infinity;

    stopsData.forEach((stop, index) => {
      if (stop.status === 'pending' && typeof stop.lat === 'number' && typeof stop.lng === 'number' && !isNaN(stop.lat)) {
        const dist = calculateDistanceInMeters(uLat, uLng, stop.lat, stop.lng);
        const candStreet = stop.streetKey || extractStreetName(stop.address);

        if (refStreet && candStreet === refStreet && dist <= 200 && dist < minSameStreet200Dist) {
          minSameStreet200Dist = dist;
          bestSameStreet200Idx = index;
        }

        if (dist < minAnyDist) {
          minAnyDist = dist;
          bestAnyIdx = index;
        }
      }
    });

    if (bestSameStreet200Idx !== -1) {
      selectStop(bestSameStreet200Idx);
    } else if (bestAnyIdx !== -1) {
      selectStop(bestAnyIdx);
    } else {
      alert("Nenhuma parada pendente foi encontrada.");
    }
  };

  if (userLocation) {
    processSelection(userLocation[0], userLocation[1]);
  } else if ('geolocation' in navigator) {
    navigator.geolocation.getCurrentPosition(
      (position) => {
        userLocation = [position.coords.longitude, position.coords.latitude];
        processSelection(userLocation[0], userLocation[1]);
      },
      () => {
        alert("Não foi possível obter sua localização atual para identificar a parada mais próxima.");
      },
      { enableHighAccuracy: true }
    );
  } else {
    alert("Geolocalização não suportada neste dispositivo.");
  }
}

/* ==========================================================================
   08. RENDERIZAÇÃO DE PONTOS NO MAPA E SELEÇÃO DE PARADAS
   ========================================================================== */
function renderStops(fitMapBounds = false) {
  if (!map || !isMapCanvasHealthy()) return;
  
  markers.forEach(m => m.remove());
  markers = [];

  const bounds = new maplibregl.LngLatBounds();

  stopsData.forEach((item, index) => {
    if (typeof item.lat === 'number' && typeof item.lng === 'number' && !isNaN(item.lat)) {
      const lngLat = [item.lng, item.lat];
      bounds.extend(lngLat);

      const isActive = index === currentIndex;
      let statusClass = '';
      
      if (item.hasRealCoords === false) {
        statusClass = 'no-coords';
      }
      
      if (item.status === 'delivered') statusClass = 'done';
      if (item.status === 'failed') statusClass = 'failed';
      
      const validateBadge = (item.hasRealCoords === false) 
        ? `<div class="validate-address-badge"><i class="fa-solid fa-triangle-exclamation"></i> Validar Endereço</div>` 
        : '';

      const badgeHtml = item.packagesCount > 1 ? `<div class="pkg-badge">${item.packagesCount}</div>` : '';
      
      const el = document.createElement('div');
      el.className = 'custom-pin-container';
      el.innerHTML = `
        <div class="custom-pin-wrapper">
          ${validateBadge}
          <div class="custom-pin ${isActive ? 'active' : ''} ${statusClass}">
            ${item.originalStop || (index+1)}
            ${badgeHtml}
          </div>
        </div>
      `;

      el.addEventListener('click', () => {
        selectStop(index);
      });

      const marker = new maplibregl.Marker({ element: el, anchor: 'bottom' })
        .setLngLat(lngLat)
        .addTo(map);

      markers.push(marker);
    }
  });

  if (fitMapBounds && stopsData.length > 0) {
    map.fitBounds(bounds, { padding: 50, maxZoom: 15 });
  }

  updateUI();
}

function selectStop(index) {
  if (stopsData.length === 0) return;
  currentIndex = index;

  const pendingCount = stopsData.filter(s => s.status === 'pending').length;
  if (pendingCount === 0) {
    userSelectedPinAfterFinish = true;
  }

  saveDataToStorage();
  const stop = stopsData[currentIndex];
  if (stop && !isNaN(stop.lat) && map && isMapCanvasHealthy()) {
    map.flyTo({ center: [stop.lng, stop.lat], zoom:16.6 });
  }
  renderStops(false);
}

/* ==========================================================================
   09. FLUXO DE STATUS DE ENTREGA (Entregue / Falha)
   ========================================================================== */
function setDeliveryStatus(status) {
  if (stopsData.length === 0) return;

  if (!routeStartTime) {
    routeStartTime = Date.now();
  }

  const currentStop = stopsData[currentIndex];
  currentStop.status = status;

  if (status === 'delivered' && currentStop.address && saveLocationOnDelivery) {
    try {
      let savedLocations = JSON.parse(localStorage.getItem('delivery_learned_locations') || '{}');
      const normAddrKey = currentStop.address.trim().toLowerCase();
      const normGroupKey = normalizeAddressForGrouping(currentStop.address);

      let latToSave = currentStop.lat;
      let lngToSave = currentStop.lng;

      if (userLocation && Array.isArray(userLocation) && userLocation.length === 2) {
        lngToSave = userLocation[0];
        latToSave = userLocation[1];
      }

      const locationData = {
        lat: latToSave,
        lng: lngToSave,
        address: currentStop.address
      };

      if (normAddrKey) savedLocations[normAddrKey] = locationData;
      if (normGroupKey && normGroupKey !== '_') savedLocations[normGroupKey] = locationData;

      localStorage.setItem('delivery_learned_locations', JSON.stringify(savedLocations));
    } catch (e) {
      console.error("Erro ao salvar local aprendido:", e);
    }
  }

  let nextIndex = -1;
  let pendingCount = 0;

  for (let offset = 1; offset <= stopsData.length; offset++) {
    const idx = (currentIndex + offset) % stopsData.length;
    if (stopsData[idx].status === 'pending') {
      pendingCount++;
      if (nextIndex === -1) {
        nextIndex = idx;
      }
    }
  }

  if (pendingCount === 0 && !routeEndTime) {
    routeEndTime = Date.now();
  }

  if (nextIndex !== -1) currentIndex = nextIndex;
  userSelectedPinAfterFinish = false;
  saveDataToStorage();
  renderStops(false);
  
  const activeStop = stopsData[currentIndex];
  if (activeStop && !isNaN(activeStop.lat) && map && isMapCanvasHealthy()) {
    map.flyTo({ center: [activeStop.lng, activeStop.lat], zoom: 16.6 });
  }
}

/* ==========================================================================
   10. ATUALIZAÇÃO DA INTERFACE DO USUÁRIO (UI)
   ========================================================================== */
function updateUI() {
  const tagsRow = document.getElementById('tags-row');
  const actionsContainer = document.getElementById('actions-container');
  const btnExport = document.getElementById('btn-exportar');

  if (btnExport) {
    const totalStops = stopsData.length;
    const finishedStops = stopsData.filter(s => s.status === 'delivered' || s.status === 'failed').length;
    const allFinished = totalStops > 0 && finishedStops === totalStops;

    if (allFinished) {
      btnExport.removeAttribute('disabled');
      btnExport.classList.remove('disabled');
    } else {
      btnExport.setAttribute('disabled', 'true');
      btnExport.classList.add('disabled');
    }
  }

  if (stopsData.length === 0) {
    document.getElementById('time-val').innerText = '0m';
    document.getElementById('delivered-pkgs').innerText = '0';
    document.getElementById('total-pkgs').innerText = '0';
    tagsRow.style.setProperty('display', 'none', 'important');
    document.getElementById('address-title').innerText = 'AGUARDANDO PLANILHA';
    document.getElementById('address-subtitle').innerText = 'Abra o menu e carregue o arquivo';
    
    actionsContainer.innerHTML = `
      <label for="excel-upload" class="btn-start-route" style="flex:1; margin:0; cursor:pointer;">
        <i class="fa-solid fa-file-excel"></i> CARREGAR PLANILHA
      </label>
    `;
    renderList();
    return;
  }

  let totalPkgs = 0, deliveredPkgs = 0;
  stopsData.forEach(s => {
    totalPkgs += s.packagesCount;
    if (s.status === 'delivered') deliveredPkgs += s.packagesCount;
  });

  document.getElementById('time-val').innerText = calculateRemainingTime();
  document.getElementById('delivered-pkgs').innerText = deliveredPkgs;
  document.getElementById('total-pkgs').innerText = totalPkgs;

  const pendingCount = stopsData.filter(s => s.status === 'pending').length;

  if (pendingCount === 0 && !userSelectedPinAfterFinish) {
    if (!routeEndTime) routeEndTime = Date.now();
    tagsRow.style.setProperty('display', 'none', 'important');
    
    document.getElementById('address-title').innerText = '🎉 ROTA FINALIZADA!';
    document.getElementById('address-subtitle').innerText = `Tempo total percorrido: ${calculateTotalElapsedTime()}`;

    actionsContainer.innerHTML = `
      <label for="excel-upload" class="btn-start-route" style="flex:1; margin:0; cursor:pointer;">
        <i class="fa-solid fa-file-excel"></i> CARREGAR PLANILHA
      </label>
    `;
    renderList();
    return;
  }

  tagsRow.style.setProperty('display', 'flex', 'important');
  const stop = stopsData[currentIndex] || stopsData[0];

  const totalCount = stopsData.length;
  const completedCount = stopsData.filter(s => s.status === 'delivered' || s.status === 'failed').length;

  let currentStepDisplay;
  if (stop.status === 'delivered' || stop.status === 'failed') {
    currentStepDisplay = completedCount;
  } else {
    currentStepDisplay = completedCount + 1;
  }

  document.getElementById('current-step-num').innerText = currentStepDisplay;
  document.getElementById('total-step-num').innerText = totalCount;

  const sheetStopText = getSheetStopLabel(stop);
  document.getElementById('tag-stop').innerHTML = `PARADA&nbsp;${sheetStopText}`;

  const pkgCount = stop.packagesCount;
  const tagPackagesEl = document.getElementById('tag-packages');
  tagPackagesEl.className = pkgCount > 1 ? 'pkg-count-alert' : 'pkg-count-normal';
  tagPackagesEl.innerText = `${pkgCount} PACOTE(S)`;

  document.getElementById('address-title').innerText = stop.address;
  document.getElementById('address-subtitle').innerText = `${stop.neighborhood}, ${stop.city}`;

  const wazeUrl = `https://waze.com/ul?ll=${stop.lat},${stop.lng}&navigate=yes`;

  actionsContainer.innerHTML = `
    <a href="${wazeUrl}" target="_blank" class="btn-waze-blue"><i class="fa-solid fa-location-arrow" style="font-size:14px;"></i><span>WAZE</span></a>
    <button class="btn-fail" onclick="setDeliveryStatus('failed')"><i class="fa-solid fa-box-archive" style="font-size:14px;"></i><span>FALHA</span></button>
    <button class="btn-success" onclick="setDeliveryStatus('delivered')"><i class="fa-solid fa-box-check" style="font-size:14px;"></i><span>ENTREGUE</span></button>
  `;
  
  renderList();
}

/* ==========================================================================
   11. GERENCIAMENTO DE MODAIS (Paradas e Pacotes)
   ========================================================================== */
function toggleModal(modalId, show) {
  document.getElementById(modalId).className = show ? 'modal active' : 'modal';
}

function openPackagesModal() {
  if (stopsData.length === 0) return;
  const stop = stopsData[currentIndex];

  const listContainer = document.getElementById('packages-list');
  listContainer.innerHTML = '';

  let itemClass = '';
  if (stop.status === 'delivered') itemClass = 'completed';
  else if (stop.status === 'failed') itemClass = 'failed';

  let packagesHtml = '';
  stop.packagesList.forEach(pkg => {
    packagesHtml += `
      <div style="margin-top: 8px; padding-top: 8px; border-top: 1px solid #f1f5f9; display: flex; align-items: center; justify-content: space-between;">
        <div>
          <span class="stop-badge" style="background:#5046e5;">PARADA ${pkg.stopNumber}</span>
          <div style="font-size: 13px; font-weight: 800; color: #0f172a; margin-top: 4px;">${pkg.code}</div>
        </div>
        <i class="fa-solid fa-barcode" style="font-size: 20px; color: #5046e5;"></i>
      </div>
    `;
  });

  const card = document.createElement('div');
  card.className = `stop-item ${itemClass}`;
  card.innerHTML = `
    <div style="display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 4px;">
      <div>
        <div style="font-size: 13px; font-weight: 700; color: #111827; text-transform: uppercase;">${stop.address}</div>
        <div style="font-size: 11px; color: #6b7280;">${stop.neighborhood}${stop.city ? ' - ' + stop.city : ''}</div>
      </div>
      <div>
        ${stop.status === 'delivered' ? '<i class="fa-solid fa-circle-check" style="color:#10b981; font-size:16px;"></i>' : (stop.status === 'failed' ? '<i class="fa-solid fa-circle-xmark" style="color:#ef4444; font-size:16px;"></i>' : '<i class="fa-regular fa-circle" style="color:#cbd5e1; font-size:16px;"></i>')}
      </div>
    </div>
    ${packagesHtml}
  `;

  listContainer.appendChild(card);
  toggleModal('pacotes-modal', true);
}

function renderList() {
  const listContainer = document.getElementById('stops-list');
  listContainer.innerHTML = '';
  
  if (stopsData.length === 0) {
    listContainer.innerHTML = '<div style="text-align:center; padding: 20px; color:#6b7280; font-size:12px;">Nenhuma rota carregada no momento. Carregue uma planilha acima.</div>';
    return;
  }

  const sortedStops = [...stopsData].sort((a, b) => {
    const isPlusA = String(a.originalStop).trim().startsWith('+');
    const isPlusB = String(b.originalStop).trim().startsWith('+');
    const numA = parseInt(String(a.originalStop).replace(/[^0-9]/g, '')) || 0;
    const numB = parseInt(String(b.originalStop).replace(/[^0-9]/g, '')) || 0;

    if (isPlusA && !isPlusB) return 1;
    if (!isPlusA && isPlusB) return -1;

    return numA - numB;
  });

  sortedStops.forEach((item) => {
    const originalIndex = stopsData.findIndex(s => s.id === item.id);
    let itemClass = '';
    if (item.status === 'delivered') itemClass = 'completed';
    else if (item.status === 'failed') itemClass = 'failed';

    let packagesHtml = '';
    item.packagesList.forEach(pkg => {
      packagesHtml += `
        <div style="margin-top: 8px; padding-top: 8px; border-top: 1px solid #f1f5f9; display: flex; align-items: center; justify-content: space-between;">
          <div>
            <span class="stop-badge" style="background:#5046e5;">PARADA ${pkg.stopNumber}</span>
            <div style="font-size: 13px; font-weight: 800; color: #0f172a; margin-top: 4px;">${pkg.code}</div>
          </div>
          <i class="fa-solid fa-barcode" style="font-size: 20px; color: #5046e5;"></i>
        </div>
      `;
    });

    const div = document.createElement('div');
    div.className = `stop-item ${itemClass}`;
    div.onclick = () => { selectStop(originalIndex); toggleModal('paradas-modal', false); };
    
    div.innerHTML = `
      <div style="display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 4px;">
        <div>
          <div style="font-size: 13px; font-weight: 700; color: #111827; text-transform: uppercase;">${item.address}</div>
          <div style="font-size: 11px; color: #6b7280;">${item.neighborhood}${item.city ? ' - ' + item.city : ''}</div>
        </div>
        <div>
          ${item.status === 'delivered' ? '<i class="fa-solid fa-circle-check" style="color:#10b981; font-size:16px;"></i>' : (item.status === 'failed' ? '<i class="fa-solid fa-circle-xmark" style="color:#ef4444; font-size:16px;"></i>' : '<i class="fa-regular fa-circle" style="color:#cbd5e1; font-size:16px;"></i>')}
        </div>
      </div>
      ${packagesHtml}
    `;
    listContainer.appendChild(div);
  });
}

/* ==========================================================================
   12. IMPORTAÇÃO E PROCESSAMENTO DE PLANILHAS (Excel / CSV)
   ========================================================================== */
function handleFileUpload(event) {
  const file = event.target.files[0];
  if (!file) return;

  const reader = new FileReader();

  reader.onerror = function() {
    alert("Erro ao ler o arquivo no dispositivo.");
  };

  reader.onload = function(e) {
    try {
      const data = new Uint8Array(e.target.result);
      const workbook = XLSX.read(data, { type: 'array' });
      
      if (!workbook.SheetNames || workbook.SheetNames.length === 0) {
        alert("A planilha selecionada está vazia.");
        return;
      }

      const sheet = workbook.Sheets[workbook.SheetNames[0]];
      const json = XLSX.utils.sheet_to_json(sheet);

      if (!json || json.length === 0) {
        alert("Nenhum registro encontrado na planilha.");
        return;
      }

      const stopsMap = new Map();
      let extraStopCounter = 0;
      const unnumberedAddressMap = new Map();

      const validCoordsByAddress = new Map();
      const validCoordsByNormalized = new Map();
      const coordinateOccurrences = new Map();

      let learnedLocations = {};
      try {
        learnedLocations = JSON.parse(localStorage.getItem('delivery_learned_locations') || '{}');
      } catch (err) {
        console.error("Erro ao ler locais aprendidos:", err);
      }

      json.forEach(row => {
        let rawLat = String(row['Latitude'] || '').replace(',', '.').trim();
        let rawLng = String(row['Longitude'] || '').replace(',', '.').trim();
        let lat = parseFloat(rawLat);
        let lng = parseFloat(rawLng);

        const isBrasilCoords = !isNaN(lat) && !isNaN(lng) && lat < 5 && lat > -35 && lng < -30 && lng > -75;

        if (isBrasilCoords) {
          const fullAddr = String(row['Destination Address'] || '').trim().toLowerCase();
          const streetName = extractStreetName(fullAddr);
          const normAddr = normalizeAddressForGrouping(row['Destination Address']);
          
          if (fullAddr && !validCoordsByAddress.has(fullAddr)) {
            validCoordsByAddress.set(fullAddr, { lat, lng });
          }
          if (streetName && !validCoordsByAddress.has(streetName)) {
            validCoordsByAddress.set(streetName, { lat, lng });
          }
          if (normAddr && normAddr !== '_' && !validCoordsByNormalized.has(normAddr)) {
            validCoordsByNormalized.set(normAddr, { lat, lng });
          }
        }
      });

      json.forEach((row, index) => {
        let rawLatInput = String(row['Latitude'] || '').trim();
        let rawLngInput = String(row['Longitude'] || '').trim();
        
        let lat = parseFloat(rawLatInput.replace(',', '.'));
        let lng = parseFloat(rawLngInput.replace(',', '.'));

        let isValidCoords = !isNaN(lat) && !isNaN(lng) && lat < 5 && lat > -35 && lng < -30 && lng > -75;
        
        const fullAddress = String(row['Destination Address'] || '').trim();
        const streetName = extractStreetName(fullAddress);
        const normalizedAddress = normalizeAddressForGrouping(fullAddress);

        let hasRealCoords = true;

        const learnedMatch = learnedLocations[fullAddress.toLowerCase()] || learnedLocations[normalizedAddress];
        if (learnedMatch && typeof learnedMatch.lat === 'number' && typeof learnedMatch.lng === 'number') {
          lat = learnedMatch.lat;
          lng = learnedMatch.lng;
          isValidCoords = true;
          hasRealCoords = true;
        } else if (!isValidCoords) {
          const foundCoords = validCoordsByAddress.get(fullAddress.toLowerCase()) || 
                              validCoordsByNormalized.get(normalizedAddress) || 
                              validCoordsByAddress.get(streetName);
          if (foundCoords) {
            lat = foundCoords.lat;
            lng = foundCoords.lng;
            isValidCoords = true;
            hasRealCoords = false; 
          } else {
            let validLatList = Array.from(validCoordsByAddress.values()).map(c => c.lat);
            let validLngList = Array.from(validCoordsByAddress.values()).map(c => c.lng);
            
            if (validLatList.length > 0) {
              lat = validLatList.reduce((a, b) => a + b, 0) / validLatList.length;
              lng = validLngList.reduce((a, b) => a + b, 0) / validLngList.length;
            } else {
              lat = -22.2250;
              lng = -49.6550;
            }
            hasRealCoords = false;
          }
        }

        const coordKey = `${lat.toFixed(5)}_${lng.toFixed(5)}`;
        let count = coordinateOccurrences.get(coordKey) || 0;
        coordinateOccurrences.set(coordKey, count + 1);

        if (count > 0 && !learnedMatch) {
          const angle = count * 1.5;
          const distance = 0.00015 * count;
          lat += distance * Math.cos(angle);
          lng += distance * Math.sin(angle);
        }

        const rawStopVal = row['Stop'] !== undefined && row['Stop'] !== null ? String(row['Stop']).trim() : '';
        const isNumbered = rawStopVal !== '' && rawStopVal !== '-' && !isNaN(parseInt(rawStopVal, 10));

        const locationKey = normalizedAddress !== '_' 
          ? `ADDR_${normalizedAddress}`
          : (isValidCoords ? `POS_${lat.toFixed(5)}_${lng.toFixed(5)}` : `INDEX_${index}`);

        let rawStop = '';

        if (isNumbered) {
          rawStop = rawStopVal;
        } else {
          if (unnumberedAddressMap.has(locationKey)) {
            rawStop = unnumberedAddressMap.get(locationKey);
          } else {
            extraStopCounter++;
            rawStop = `+${extraStopCounter}`;
            unnumberedAddressMap.set(locationKey, rawStop);
          }
        }

        const key = locationKey;
        const spxCode = row['SPX TN'] || `VOL-${index + 1}`;

        if (stopsMap.has(key)) {
          let existing = stopsMap.get(key);
          existing.packagesCount += 1;
          existing.packagesList.push({ 
            stopNumber: rawStop, 
            code: spxCode 
          });
          if (!existing.stopsList.includes(rawStop)) {
            existing.stopsList.push(rawStop);
            existing.stopsList.sort((a, b) => {
              const isPlusA = String(a).trim().startsWith('+');
              const isPlusB = String(b).trim().startsWith('+');
              if (!isPlusA && isPlusB) return -1;
              if (isPlusA && !isPlusB) return 1;
              const numA = parseInt(String(a).replace(/[^0-9]/g, '')) || 0;
              const numB = parseInt(String(b).replace(/[^0-9]/g, '')) || 0;
              return numA - numB;
            });
            existing.sheetStop = existing.stopsList.join(', ');
            existing.originalStop = existing.stopsList[0];
          }
          if (fullAddress && fullAddress.length < existing.address.length) {
            existing.address = fullAddress;
            existing.streetKey = extractStreetName(fullAddress);
          }
          if (hasRealCoords) {
            existing.hasRealCoords = true;
          }
        } else {
          stopsMap.set(key, {
            id: key, 
            originalStop: rawStop,
            sheetStop: rawStop,
            stopsList: [rawStop],
            address: fullAddress || 'Endereço sem nome',
            streetKey: streetName,
            neighborhood: row['Bairro'] || '', 
            city: row['City'] || '',
            packagesCount: 1, 
            packagesList: [{ 
              stopNumber: rawStop, 
              code: spxCode 
            }], 
            lat: lat, 
            lng: lng, 
            status: 'pending',
            hasRealCoords: hasRealCoords
          });
        }
      });

      const newStopsArray = Array.from(stopsMap.values());
      if (newStopsArray.length > 0) {
        stopsData = newStopsArray;
        routeStartTime = null;
        routeEndTime = null;
        localStorage.removeItem('delivery_route_start_time');
        localStorage.removeItem('delivery_route_end_time');
        optimizeRouteSequential();
        renderStops(true);
        toggleModal('paradas-modal', false);
      } else {
        alert("Nenhum registro válido encontrado.");
      }
    } catch (err) {
      alert("Erro ao processar a planilha: " + err.message);
    }
  };

  reader.readAsArrayBuffer(file);
}

/* ==========================================================================
   13. FUNÇÕES DE BACKUP E RESTAURAÇÃO (Exportar / Importar)
   ========================================================================== */
function exportarBackup() {
  try {
    const dadosParaSalvar = {
      learnedLocations: JSON.parse(localStorage.getItem('delivery_learned_locations') || '{}'),
      stopsData: JSON.parse(localStorage.getItem('delivery_stops_data') || '[]')
    };

    const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(dadosParaSalvar, null, 2));
    const downloadAnchor = document.createElement('a');
    downloadAnchor.setAttribute("href", dataStr);
    
    const dataAtual = new Date().toISOString().slice(0, 10);
    downloadAnchor.setAttribute("download", `backup_entregas_${dataAtual}.json`);
    
    document.body.appendChild(downloadAnchor);
    downloadAnchor.click();
    downloadAnchor.remove();
  } catch (e) {
    alert("Erro ao exportar backup: " + e.message);
  }
}

function importarBackup(event) {
  const file = event.target.files[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = function(e) {
    try {
      const conteudo = JSON.parse(e.target.result);
      
      if (conteudo.learnedLocations) {
        localStorage.setItem('delivery_learned_locations', JSON.stringify(conteudo.learnedLocations));
      }
      if (conteudo.stopsData) {
        localStorage.setItem('delivery_stops_data', JSON.stringify(conteudo.stopsData));
        stopsData = conteudo.stopsData;
      }

      alert("Backup restaurado com sucesso! Atualizando mapa...");
      loadDataFromStorage();
      renderStops(true);
    } catch (err) {
      alert("Erro ao ler o arquivo de backup. Certifique-se de que é um arquivo JSON válido.");
    }
  };
  reader.readAsText(file);
}

/* ==========================================================================
   14. INICIALIZAÇÃO DA APLICAÇÃO
   ========================================================================== */
window.onload = initMap;
