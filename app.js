(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const STORAGE_KEY = 'exyu-radio-pwa-v1';
  const CATALOG_KEY = 'exyu-radio-catalog-v2';
  // Integer build IDs keep update detection compatible with v10.
  const APP_VERSION = 13;
  const VERSION_LABEL = '10.3';
  const START_WAIT = 60000;
  const BUFFER_WAIT = 16000;
  const THEMES = new Set(['neon', 'midnight', 'gold', 'ocean', 'sunset', 'forest', 'light']);
  const COUNTRIES = [
    {code:'MK',name:'Makedonija',icon:'🇲🇰'},
    {code:'RS',name:'Srbija',icon:'🇷🇸'},
    {code:'BA',name:'Bosna i Hercegovina',icon:'🇧🇦'},
    {code:'HR',name:'Hrvatska',icon:'🇭🇷'},
    {code:'ME',name:'Crna Gora',icon:'🇲🇪'},
    {code:'SI',name:'Slovenija',icon:'🇸🇮'},
    {code:'DE',name:'Nemačka',icon:'🇩🇪'}
  ];
  const COUNTRY_CODES = COUNTRIES.map(c => c.code);
  const COUNTRY_SET = new Set(COUNTRY_CODES);
  const VIEWS = new Set(['all', 'yu', ...COUNTRY_CODES, 'favorites', 'recent', 'custom']);
  const HEADINGS = {all:'Sve radio-stanice',yu:'Sve EX-YU stanice',MK:'Makedonske stanice',RS:'Srpske stanice',BA:'Bosanske i hercegovačke stanice',HR:'Hrvatske stanice',ME:'Crnogorske stanice',SI:'Slovenačke stanice',DE:'Nemačke stanice',favorites:'Omiljene stanice',recent:'Nedavno slušane',custom:'Moje stanice'};
  const SERVERS = ['https://de1.api.radio-browser.info', 'https://nl1.api.radio-browser.info', 'https://at1.api.radio-browser.info'];
  const PAGE_SIZE = 60;
  const DEFAULT_SETTINGS = {theme:'neon', volume:65, rememberLast:true, lastStationID:null, favorites:[], recent:[], custom:[]};
  // Only the Windows 10.2 host exposes the audio bridge on this page.
  function playbackDevice(element) {
    const bridge = window.exyuVlcVersion === 1 && window.chrome?.webview;
    if (!bridge) return element;
    let id = 0, url = '', volume = 1, paused = true, failed = false;
    const target = new EventTarget();
    const send = cmd => bridge.postMessage({channel:'radio-v1',cmd,id,url,volume:Math.round(volume*100)});
    bridge.addEventListener('message', ({data}) => {
      if (data?.channel !== 'radio-v1' || paused || (data.id !== id && data.ev !== 'failed')) return;
      const ev = data.ev === 'failed' ? 'error' : data.ev;
      if (!['playing','ended','error'].includes(ev)) return;
      if (ev !== 'playing') { paused = true; failed = true; }
      target.dispatchEvent(new Event(ev));
    });
    return {
      native:true,
      addEventListener:target.addEventListener.bind(target),
      set volume(value) { volume = value; send('volume'); },
      set src(value) { url=value; failed=false; },
      get src() { return url; },
      get paused() { return paused; },
      get error() { return failed; },
      hasAttribute(name) { return name==='src' && !!url; },
      removeAttribute(name) { if(name==='src') url=''; },
      load() {},
      pause() { ++id; paused=true; send('stop'); },
      async play() { ++id; paused=false; failed=false; send('play'); }
    };
  }
  const audio = playbackDevice($('audio'));
  const mobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || isIOS();
  if (mobile && !audio.native) {
    audio.preload = 'auto';
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}
  }

  const state = {view:'all', query:'', page:1, catalog:[], custom:[], favorites:new Set(), recent:[], current:null, playing:false, loading:false, loaded:false, countryErrors:[], fetchedCountries:0, failedStations:new Set(), currentError:'', logoError:new Set(), settings:{...DEFAULT_SETTINGS}, deferredInstall:null, toastTimer:null, sources:[], sourceIndex:0, started:false, updateAvailable:false, updateChecking:false, lastUpdateCheck:0, userPaused:true, reconnectTimer:null, stallTimer:null, reconnectAttempts:0, reconnectBlocked:false, reconnecting:false, streamSeq:0};

  function safeGet(key) { try { return localStorage.getItem(key); } catch { return null; } }
  function safeSet(key, value) { try { localStorage.setItem(key, value); return true; } catch { return false; } }
  function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c])); }
  function safeURL(s) { try { const u = new URL(String(s ?? '').trim()); return ['https:', 'http:'].includes(u.protocol) ? u.href : ''; } catch { return ''; } }
  function safeLogo(s) { const url = safeURL(s); return url && url.startsWith('https:') ? url : ''; }
  function countryName(code) { return COUNTRIES.find(c => c.code === code)?.name || 'EX-YU'; }
  function stationIcon(code) { return COUNTRIES.find(c => c.code === code)?.icon || '📻'; }
  function toast(message) { const el = $('toast'); el.textContent = message; el.classList.add('show'); clearTimeout(state.toastTimer); state.toastTimer = setTimeout(() => el.classList.remove('show'), 3400); }

  function readSettings() {
    try {
      const data = JSON.parse(safeGet(STORAGE_KEY) || '{}');
      if (!data || typeof data !== 'object' || Array.isArray(data)) return;
      state.settings = {
        theme: THEMES.has(data.theme) ? data.theme : 'neon',
        volume: Number.isFinite(Number(data.volume)) ? Math.max(0, Math.min(100, Math.round(Number(data.volume)))) : 65,
        rememberLast: data.rememberLast !== false,
        lastStationID: typeof data.lastStationID === 'string' ? data.lastStationID : null,
        favorites: Array.isArray(data.favorites) ? data.favorites.filter(x => typeof x === 'string').slice(0, 5000) : [],
        recent: Array.isArray(data.recent) ? data.recent.filter(x => typeof x === 'string').slice(0, 80) : [],
        custom: Array.isArray(data.custom) ? data.custom.map(normalizeCustom).filter(Boolean).slice(0, 500) : []
      };
    } catch { state.settings = {...DEFAULT_SETTINGS}; }
    state.favorites = new Set(state.settings.favorites);
    state.recent = state.settings.recent.slice();
    state.custom = state.settings.custom.slice();
  }
  function persist() {
    state.settings.favorites = [...state.favorites].slice(0, 5000);
    state.settings.recent = state.recent.slice(0, 80);
    state.settings.custom = state.custom;
    if (!safeSet(STORAGE_KEY, JSON.stringify(state.settings))) toast('Browser ne dozvoljava čuvanje podešavanja.');
  }
  function normalizeCustom(item) {
    if (!item || typeof item !== 'object') return null;
    const name = String(item.name ?? '').trim().slice(0, 90);
    const url = safeURL(item.url_resolved || item.url);
    if (!name || !url || !COUNTRY_SET.has(item.countrycode)) return null;
    const id = String(item.stationuuid || '').trim().slice(0, 160);
    if (!id || !id.startsWith('user-')) return null;
    return {stationuuid:id, name, countrycode:item.countrycode, url_resolved:url, url, favicon:safeLogo(item.favicon), state:'', tags:'Moja stanica', codec:'', custom:true};
  }
  function normalizeCatalog(item) {
    if (!item || typeof item !== 'object') return null;
    const name = String(item.name ?? '').trim().slice(0, 100);
    const countrycode = String(item.countrycode ?? '').toUpperCase();
    const id = String(item.stationuuid ?? '').trim().slice(0, 160);
    const url = safeURL(item.url_resolved || item.url);
    if (!id || !name || !url || !COUNTRY_SET.has(countrycode)) return null;
    const lastcheckok = item.lastcheckok === 1 || item.lastcheckok === true || item.lastcheckok === '1';
    return {stationuuid:id, name, countrycode, url_resolved:url, url:safeURL(item.url) || url, favicon:safeLogo(item.favicon), state:String(item.state ?? '').slice(0, 80), tags:String(item.tags ?? '').slice(0, 130), codec:String(item.codec ?? '').slice(0, 25), custom:false, votes:Number(item.votes)||0, lastcheckok};
  }
  function allStations() { return [...state.custom, ...state.catalog]; }
  function findStation(id) { return allStations().find(s => s.stationuuid === id) || null; }

  function applyTheme(theme, save=true) {
    if (!THEMES.has(theme)) theme = 'neon';
    state.settings.theme = theme;
    document.body.dataset.theme = theme;
    $('themeGrid').querySelectorAll('[data-theme-choice]').forEach(el => {
      const active = el.dataset.themeChoice === theme;
      el.classList.toggle('active', active);
      el.setAttribute('aria-pressed', String(active));
    });
    const color = theme === 'light' ? '#edf4fa' : ({neon:'#090e20',midnight:'#080b14',gold:'#100d0c',ocean:'#061424',sunset:'#170d1e',forest:'#081913'})[theme];
    document.querySelector('meta[name="theme-color"]').setAttribute('content', color);
    if (save) persist();
  }
  function setVolume(value, save=true) {
    const volume = Math.max(0, Math.min(100, Math.round(Number(value) || 0)));
    state.settings.volume = volume;
    audio.volume = volume / 100;
    ['volumeInput', 'settingsVolume', 'sheetVolume'].forEach(id => { $(id).value = String(volume); });
    $('volumeLabel').textContent = volume + '%';
    $('settingsVolumeLabel').textContent = volume + '%';
    if (save) persist();
  }

  function setView(view, scrollToList=true) {
    if (!VIEWS.has(view)) view = 'all';
    state.view = view;
    state.page = 1;
    $('countrySelect').value = view;
    document.querySelectorAll('[data-view]').forEach(el => {
      const active = el.dataset.view === view;
      el.classList.toggle('active', active);
      if (active) el.setAttribute('aria-current', 'page'); else el.removeAttribute('aria-current');
    });
    $('viewHeading').firstChild.textContent = HEADINGS[view] + ' ';
    renderStations();
    if (scrollToList && window.innerWidth <= 750) $('viewHeading').scrollIntoView({behavior:'smooth',block:'start'});
  }

  function visibleStations() {
    let items = allStations();
    if (COUNTRY_SET.has(state.view)) items = items.filter(s => s.countrycode === state.view);
    if (state.view === 'yu') items = items.filter(s => s.countrycode !== 'DE');
    if (state.view === 'favorites') items = items.filter(s => state.favorites.has(s.stationuuid));
    if (state.view === 'recent') items = items.filter(s => state.recent.includes(s.stationuuid));
    if (state.view === 'custom') items = items.filter(s => s.custom);
    if (state.view === 'recent') items.sort((a,b) => state.recent.indexOf(a.stationuuid) - state.recent.indexOf(b.stationuuid));
    else items.sort((a,b) => (a.custom === b.custom ? a.name.localeCompare(b.name, 'sr') : a.custom ? -1 : 1));
    const term = state.query.toLocaleLowerCase();
    if (term) items = items.filter(s => [s.name, s.tags, s.state, countryName(s.countrycode)].some(x => x.toLocaleLowerCase().includes(term)));
    return items;
  }
  function icon(name) { return `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`; }
  function artHTML(s) {
    const logo = s.favicon && !state.logoError.has(s.stationuuid) ? safeLogo(s.favicon) : '';
    return logo ? `<img data-station-image="${esc(s.stationuuid)}" src="${esc(logo)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : `<span aria-hidden="true">${stationIcon(s.countrycode)}</span>`;
  }
  function cardHTML(s) {
    const liked = state.favorites.has(s.stationuuid);
    const current = state.current?.stationuuid === s.stationuuid;
    const unavailable = state.failedStations.has(s.stationuuid);
    const meta = unavailable ? `${countryName(s.countrycode)} · ⚠ pokušaj ponovo` : [countryName(s.countrycode), s.state || (s.codec ? s.codec.toUpperCase() : 'Uživo')].filter(Boolean).join(' · ');
    return `<article class="station-card ${current ? 'selected' : ''} ${unavailable ? 'unavailable' : ''}" data-station="${esc(s.stationuuid)}"><div class="station-art">${artHTML(s)}</div><button class="station-body" data-action="play" title="Pusti ${esc(s.name)}"><span><strong class="station-name">${esc(s.name)}</strong><small class="station-sub">${esc(meta)}</small></span></button><button class="station-fav ${liked ? 'is-favorite' : ''}" data-action="favorite" aria-label="${liked ? 'Ukloni iz omiljenih' : 'Dodaj u omiljene'}" title="Omiljene">${icon('heart')}</button>${s.custom ? `<button class="station-delete" data-action="delete" aria-label="Obriši moju stanicu" title="Obriši">${icon('trash')}</button>` : ''}</article>`;
  }
  function renderStations() {
    const items = visibleStations();
    $('headCount').textContent = String(items.length);
    const list = $('stationList');
    const shown = items.slice(0, PAGE_SIZE * state.page);
    if (!items.length) {
      let heading, detail, button='';
      if (state.loading && !state.loaded) { heading='Učitavamo stanice...'; detail='Povezujemo se sa katalogom radio-stanica.'; }
      else if (state.query) { heading='Nema rezultata'; detail='Probaj neki drugi naziv ili obriši pretragu.'; }
      else if (state.view === 'favorites') { heading='Još nema omiljenih'; detail='Klikni na srce pored bilo koje stanice.'; }
      else if (state.view === 'recent') { heading='Nisi još slušao stanice'; detail='Pusti neku stanicu i pojaviće se ovde.'; }
      else if (state.view === 'custom') { heading='Dodaj svoju prvu stanicu'; detail='Unesi direktan link do internet radio-streama.'; button='<button class="btn primary" data-empty-add="1">+ Dodaj stanicu</button>'; }
      else if (state.loading) { heading='Učitavamo ovu zemlju...'; detail='Stanice pristižu iz radio-kataloga. Sačekaj trenutak.'; }
      else if (!state.loaded || state.countryErrors.length) { heading='Katalog nije dostupan'; detail='Proveri internet i pritisni Osveži. Svoje stanice su i dalje dostupne.'; }
      else { heading='Nema stanica u katalogu'; detail='Pokušaj da osvežiš katalog.'; }
      list.innerHTML = `<div class="empty-state">${state.loading ? '<span class="loader"></span>' : `<span style="font-size:30px">📻</span>`}<strong>${esc(heading)}</strong><p>${esc(detail)}</p>${button}</div>`;
    } else list.innerHTML = shown.map(cardHTML).join('');
    $('loadMoreBtn').hidden = shown.length >= items.length;
    $('loadMoreBtn').textContent = `Prikaži još (${items.length - shown.length} preostalih)`;
    if (state.loading) $('catalogStatus').textContent = `Osvežavamo ${state.fetchedCountries}/${COUNTRY_CODES.length} država · ${items.length} stanica`;
    else if (state.countryErrors.length) $('catalogStatus').textContent = `Prikazujemo ${items.length} stanica · neke stanice nisu učitane`;
    else $('catalogStatus').textContent = `${items.length} radio-stanica · EX-YU + Nemačka · izaberi za slušanje`;
    const note = $('catalogNote');
    note.hidden = !state.countryErrors.length;
    if (state.countryErrors.length) note.textContent = `Trenutno nije uspelo učitavanje: ${state.countryErrors.map(code => countryName(code)).join(', ')}. Prikazane su dostupne i ranije sačuvane stanice. Pritisni Osveži za novi pokušaj.`;
    list.querySelectorAll('img[data-station-image]').forEach(img => img.addEventListener('error', () => {
      const id = img.dataset.stationImage; state.logoError.add(id); const parent = img.parentElement;
      if (parent) parent.innerHTML = `<span aria-hidden="true">${stationIcon(findStation(id)?.countrycode)}</span>`;
    }, {once:true}));
  }

  function setPlayStatus(message, error=false) {
    state.currentError = error ? message : '';
    $('playStatus').textContent = message;
    $('sheetStatus').textContent = message;
    $('miniMeta').textContent = message;
  }

  function streamSources(station) {
    const urls = [station.url_resolved, station.url].map(safeURL).filter(Boolean);
    if (!station.custom && station.countrycode === 'MK') {
      const first = new URL(urls[0] || location.href);
      const path = first.pathname;
      if (first.hostname === 'iandonov.radioca.st' && /^\/(;|;stream\/1)?$/.test(path)) {
        urls.unshift('https://iandonov.radioca.st/;stream/1');
        urls.push('https://iandonov.radioca.st/;');
      } else if (first.hostname === 'radiocnd.mms.mk' && /^\/proxy\/(offnet|player)\/stream\/?$/.test(path)) {
        urls.push('https://radiocnd.mms.mk/proxy/player/stream', 'https://radiocnd.mms.mk/proxy/offnet/stream');
      } else if (first.hostname === 'fms.off.net.mk' && path === '/antenna5.stream') {
        urls.unshift('https://fms.off.net.mk:8000/antenna5.stream');
      }
    }
    const unique = [...new Set(urls)];
    return unique.filter(url => !url.startsWith('http:') || !unique.includes('https:' + url.slice(5)));
  }
  function clearRecoveryTimers() {
    clearTimeout(state.reconnectTimer);
    clearTimeout(state.stallTimer);
    state.reconnectTimer = null;
    state.stallTimer = null;
  }
  function needsTapToResume() {
    clearRecoveryTimers();
    state.reconnectBlocked = true;
    state.reconnecting = false;
    state.playing = false;
    setPlayStatus('iPhone traži da pritisneš ▶ za nastavak', true);
    updatePlayer();
  }
  function planRecovery(reason, delayOverride) {
    if (!state.current || state.userPaused || state.reconnectBlocked) return;
    clearTimeout(state.stallTimer);
    state.stallTimer = null;
    if (!navigator.onLine) {
      state.reconnecting = true;
      updatePlayer();
      setPlayStatus('Nema interneta · nastavljamo kada se veza vrati');
      return;
    }
    if (state.reconnectTimer) return;
    if (state.reconnectAttempts >= 8) {
      state.reconnecting = false;
      state.failedStations.add(state.current.stationuuid);
      setPlayStatus('Nije uspelo povezivanje · pritisni ▶ za novi pokušaj', true);
      updatePlayer();
      renderStations();
      return;
    }
    const backoff = mobile ? Math.min(8000, 500 * (2 ** state.reconnectAttempts))
                           : Math.min(30000, 1500 * (2 ** state.reconnectAttempts));
    const wait = Number.isFinite(delayOverride) ? Math.max(0, delayOverride) : backoff;
    const attempt = state.reconnectAttempts + 1;
    const stationId = state.current.stationuuid;
    state.reconnecting = true;
    updatePlayer();
    setPlayStatus(wait ? 'Veza prekinuta · pokušaj ' + attempt + '/8 za ' + Math.ceil(wait / 1000) + ' s' : 'Veza se vratila · povezujemo radio...');
    state.reconnectTimer = setTimeout(() => {
      state.reconnectTimer = null;
      if (state.current && state.current.stationuuid === stationId) void recoverStream();
    }, wait);
  }
  async function recoverStream() {
    if (!state.current || state.userPaused || state.reconnectBlocked) return;
    if (!navigator.onLine) {
      state.reconnecting = true;
      updatePlayer();
      setPlayStatus('Nema interneta · nastavljamo kada se veza vrati');
      return;
    }
    if (!state.sources.length) return startStation(state.current);
    state.sourceIndex = (state.sourceIndex + 1) % state.sources.length;
    const stream = state.sources[state.sourceIndex];
    if (!stream) {
      state.reconnectBlocked = true;
      setPlayStatus('Neispravna adresa radio-stanice', true);
      return;
    }
    const seq = ++state.streamSeq;
    state.started = false;
    state.reconnectAttempts++;
    state.reconnecting = true;
    state.playing = false;
    audio.pause();
    audio.src = stream;
    audio.load();
    setPlayStatus('Ponovno povezivanje (' + state.reconnectAttempts + '/8)...');
    updatePlayer();
    try {
      watchStall();
      await audio.play();
      // Tek događaj "playing" potvrđuje da je nastavljen zvuk.
    } catch (error) {
      if (seq !== state.streamSeq || state.userPaused) return;
      if (error && error.name === 'NotAllowedError') { needsTapToResume(); return; }
      planRecovery('Ponovni pokušaj nije uspeo');
    }
  }
  function watchStall() {
    if (!state.current || state.userPaused || state.reconnectBlocked || state.reconnectTimer || state.stallTimer) return;
    const seq = state.streamSeq;
    const position = audio.currentTime;
    const timeout = state.started ? (mobile ? 4500 : BUFFER_WAIT)
      : (mobile && state.reconnectAttempts ? 12000 : START_WAIT);
    state.stallTimer = setTimeout(() => {
      state.stallTimer = null;
      if (seq === state.streamSeq && !state.userPaused && !state.reconnectBlocked) {
        if (state.started && !audio.paused && audio.currentTime > position) {
          if (audio.readyState < 3) watchStall();
          return;
        }
        state.playing = false;
        updatePlayer();
        planRecovery('Zvuk se zaustavio');
      }
    }, timeout);
    if (!state.started) updatePlayer();
  }
  function playerArtwork(s, fallbackImg) {
    const url = s && !state.logoError.has(s.stationuuid) ? safeLogo(s.favicon) : '';
    return url || fallbackImg;
  }
  function updateMediaSession(s) {
    if (!('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title:s?.name || 'EX-YU Radio', artist:s ? `${countryName(s.countrycode)} · internet radio` : 'Aleksandar Aleksovski', album:'EX-YU Radio',
        artwork:[{src:playerArtwork(s, new URL('./assets/icon-512.png', location.href).href), sizes:'512x512', type:'image/png'}]
      });
      navigator.mediaSession.playbackState = state.playing ? 'playing' : 'paused';
    } catch { /* Unsupported audio metadata format. */ }
  }
  function canPause() {
    return !!state.current && !state.userPaused && !state.reconnectBlocked &&
      !!(state.playing || state.reconnecting || state.stallTimer);
  }
  function updatePlayer() {
    const s = state.current;
    const name = s?.name || 'EX-YU Radio';
    const meta = s ? `${stationIcon(s.countrycode)} ${countryName(s.countrycode)} · uživo` : 'Izaberi stanicu i uživaj';
    $('nowName').textContent = name;
    $('nowMeta').textContent = meta;
    $('miniName').textContent = name;
    $('sheetName').textContent = name;
    $('sheetMeta').textContent = meta;
    const fallback = new URL('./assets/icon-512.png', location.href).href;
    const art = playerArtwork(s, fallback);
    $('bigArtwork').querySelector('img').src = art;
    $('miniArt').src = art;
    $('sheetArt').src = art;
    ['bigArtwork', 'miniArt', 'sheetArt'].forEach(id => $(id).querySelectorAll('img').forEach(img => img.onerror = () => { img.onerror = null; img.src = fallback; }));
    document.querySelectorAll('[data-player="toggle"]').forEach(btn => {
      btn.innerHTML = icon(canPause() ? 'pause' : 'play');
      btn.dataset.isPlaying = String(canPause());
      btn.setAttribute('aria-label', canPause() ? 'Pauziraj' : 'Pusti');
    });
    $('equalizer').classList.toggle('playing', state.playing);
    updateMediaSession(s);
    document.querySelectorAll('.station-card').forEach(card => card.classList.toggle('selected',card.dataset.station === s?.stationuuid));
  }
  function recordPlay(id) {
    state.recent = [id, ...state.recent.filter(x => x !== id)].slice(0, 80);
    persist();
  }

  async function startStation(s) {
    if (!s) { toast('Prvo izaberi radio-stanicu.'); return; }
    const sources = streamSources(s);
    const stream = sources[0];
    if (!stream) { toast('Neispravan link do streama.'); return; }
    clearRecoveryTimers();
    state.current = s;
    state.userPaused = false;
    state.reconnectBlocked = false;
    state.reconnecting = false;
    state.reconnectAttempts = 0;
    state.sources = sources;
    state.sourceIndex = 0;
    state.started = false;
    const seq = ++state.streamSeq;
    state.failedStations.delete(s.stationuuid);
    state.settings.lastStationID = state.settings.rememberLast ? s.stationuuid : null;
    persist();
    audio.pause();
    state.playing = false;
    audio.src = stream;
    audio.load();
    setPlayStatus('Povezivanje · čekamo do 60 s…');
    updatePlayer();
    renderStations();
    try {
      watchStall();
      await audio.play();
    } catch (error) {
      if (seq !== state.streamSeq || state.userPaused) return;
      if (error && error.name === 'NotAllowedError') { needsTapToResume(); return; }
      planRecovery('Stanica trenutno ne odgovara');
    }
  }

  function pauseByUser() {
    state.userPaused = true;
    state.reconnecting = false;
    state.reconnectBlocked = false;
    clearRecoveryTimers();
    audio.pause();
    state.playing = false;
    if (state.current) setPlayStatus('Pauzirano · pritisni ▶');
    updatePlayer();
  }
  async function togglePlayer() {
    if (!state.current) {
      const s = visibleStations()[0] || allStations()[0];
      if (s) await startStation(s); else toast('Nema učitanih stanica.');
      return;
    }
    if (canPause()) { pauseByUser(); return; }
    if (!audio.hasAttribute('src') || audio.error) return startStation(state.current);

    clearRecoveryTimers();
    state.userPaused = false;
    state.reconnectBlocked = false;
    state.reconnecting = false;
    state.reconnectAttempts = 0;
    const seq = ++state.streamSeq;
    try {
      watchStall();
      await audio.play();
    } catch (error) {
      if (seq !== state.streamSeq || state.userPaused) return;
      if (error && error.name === 'NotAllowedError') { needsTapToResume(); return; }
      planRecovery('Ponovno pokretanje');
    }
  }

  function skip(direction) {
    let list = visibleStations();
    if (!list.length || (state.current && !list.some(s => s.stationuuid === state.current.stationuuid))) {
      list = allStations().filter(s => s.countrycode === state.current?.countrycode);
      if (!list.length) list = allStations();
    }
    if (!list.length) return;
    const index = Math.max(0,list.findIndex(s => s.stationuuid === state.current?.stationuuid));
    startStation(list[(index + direction + list.length) % list.length]);
  }
  function randomStation() {
    const list = visibleStations().length ? visibleStations() : allStations();
    if (!list.length) { toast('Učitavamo stanice. Pokušaj za trenutak.'); return; }
    startStation(list[Math.floor(Math.random() * list.length)]);
  }
  function toggleFavorite(id) {
    if (state.favorites.has(id)) { state.favorites.delete(id); toast('Uklonjeno iz omiljenih'); }
    else { state.favorites.add(id); toast('Dodato u omiljene ♡'); }
    persist(); renderStations();
  }
  function deleteCustom(id) {
    const s = state.custom.find(x => x.stationuuid === id);
    if (!s || !confirm(`Obrisati tvoju stanicu „${s.name}“?`)) return;
    state.custom = state.custom.filter(x => x.stationuuid !== id);
    state.favorites.delete(id);
    state.recent = state.recent.filter(x => x !== id);
    if (state.current?.stationuuid === id) { audio.pause(); audio.removeAttribute('src'); audio.load(); state.current = null; state.playing = false; updatePlayer(); }
    persist(); renderStations(); toast('Stanica obrisana.');
  }

  async function fetchCountry(country) {
    let lastError;
    for (const server of SERVERS) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 12000);
      try {
        const url = `${server}/json/stations/bycountrycodeexact/${country}?hidebroken=true&limit=10000&order=name`;
        const res = await fetch(url, {signal:controller.signal, cache:'no-store'});
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const data = await res.json();
        if (!Array.isArray(data)) throw new Error('Neispravan odgovor kataloga');
        return data.map(normalizeCatalog).filter(Boolean);
      } catch (error) { lastError = error; }
      finally { clearTimeout(timeout); }
    }
    throw lastError || new Error('Ne mogu da učitam katalog');
  }
  function cachedCatalog() {
    try {
      const saved = JSON.parse(safeGet(CATALOG_KEY) || 'null');
      if (!saved || !Array.isArray(saved.stations)) return [];
      return saved.stations.map(normalizeCatalog).filter(Boolean);
    } catch { return []; }
  }
  async function refreshCatalog() {
    if (state.loading) return;
    state.loading = true; state.countryErrors = []; state.fetchedCountries = 0;
    $('refreshBtn').disabled = true; renderStations();
    const current = new Map(state.catalog.map(s => [s.stationuuid,s]));
    const results = await Promise.allSettled(COUNTRY_CODES.map(async code => {
      try {
        const incoming = await fetchCountry(code);
        // Replace this country's outdated entries; preserve other countries and users' favorites.
        for (const [id, s] of current) if (s.countrycode === code) current.delete(id);
        for (const s of incoming) current.set(s.stationuuid,s);
        state.catalog = [...current.values()];
        state.loaded = true;
        return {country:code,count:incoming.length};
      } finally {
        state.fetchedCountries++;
        renderStations();
      }
    }));
    state.countryErrors = results.flatMap((result,i) => result.status === 'rejected' ? [COUNTRY_CODES[i]] : []);
    const successCount = results.filter(result => result.status === 'fulfilled').length;
    if (successCount) safeSet(CATALOG_KEY, JSON.stringify({time:Date.now(),stations:state.catalog}));
    state.loaded = true; state.loading = false; $('refreshBtn').disabled = false;
    if (!successCount) toast('Katalog trenutno nije dostupan. Proveri internet.');
    else if (state.countryErrors.length) toast('Deo zemalja je učitan. Pokušaj ponovo za ostale.');
    else toast(`Učitano ${state.catalog.length} radio-stanica iz 7 zemalja.`);
    restoreLastStation(); renderStations();
  }
  function restoreLastStation() {
    if (!state.settings.rememberLast || !state.settings.lastStationID || state.current) return;
    const s = findStation(state.settings.lastStationID);
    if (s) { state.current = s; setPlayStatus('Spremno · pritisni ▶ za slušanje'); updatePlayer(); }
  }

  function openDialog(id) {
    const modal = $(id);
    if (!modal || modal.open) return;
    if (id === 'installDialog') updateInstall();
    modal.showModal();
  }
  function closeDialog(id) { const modal = $(id); if (modal?.open) modal.close(); }
  function showSettings() {
    applyTheme(state.settings.theme,false);
    setVolume(state.settings.volume,false);
    $('rememberLast').checked = state.settings.rememberLast;
    openDialog('settingsDialog');
  }
  function addCustomStation(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const url = safeURL(data.get('url'));
    if (!url) { toast('Unesi ispravan direktan link do streama.'); return; }
    const id = 'user-' + (typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(36).slice(2));
    const s = normalizeCustom({stationuuid:id,name:data.get('name'),countrycode:data.get('countrycode'),url_resolved:url, favicon:data.get('favicon')});
    if (!s) { toast('Proveri naziv, zemlju i link do streama.'); return; }
    if (state.custom.some(x => x.url_resolved === url)) { toast('Ova stanica je već dodata.'); return; }
    if (url.startsWith('http:')) toast('HTTP stream možda neće raditi na HTTPS stranici.');
    state.custom.unshift(s);
    persist();
    closeDialog('addDialog');
    form.reset();
    setView('custom',false);
    toast(`Dodato: ${s.name}`);
  }
  function exportSettings() {
    persist();
    const data = {...state.settings, backupVersion:1, exportedAt:new Date().toISOString(), app:'EX-YU Radio'};
    const blob = new Blob([JSON.stringify(data,null,2)],{type:'application/json'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');a.href = url;a.download='EX-YU-Radio-Backup.json';document.body.appendChild(a);a.click();a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    toast('Sačuvana rezervna kopija podešavanja.');
  }
  async function importSettings(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) { toast('Datoteka je prevelika.'); return; }
    try {
      const data = JSON.parse(await file.text());
      if (!data || typeof data !== 'object' || data.app !== 'EX-YU Radio') throw new Error('Nevažeća datoteka');
      const old = {...state.settings};
      state.settings = {
        theme:THEMES.has(data.theme) ? data.theme : old.theme,
        volume:Number.isFinite(Number(data.volume)) ? Math.max(0,Math.min(100,Math.round(Number(data.volume)))) : old.volume,
        rememberLast:data.rememberLast !== false,
        lastStationID:typeof data.lastStationID === 'string' ? data.lastStationID : null,
        favorites:Array.isArray(data.favorites) ? data.favorites.filter(x => typeof x === 'string').slice(0,5000) : old.favorites,
        recent:Array.isArray(data.recent) ? data.recent.filter(x => typeof x === 'string').slice(0,80) : old.recent,
        custom:Array.isArray(data.custom) ? data.custom.map(normalizeCustom).filter(Boolean).slice(0,500) : old.custom
      };
      state.favorites = new Set(state.settings.favorites);
      state.recent = state.settings.recent.slice();
      state.custom = state.settings.custom.slice();
      applyTheme(state.settings.theme,false); setVolume(state.settings.volume,false); persist();
      restoreLastStation(); setView(state.view,false);
      toast('Podešavanja, teme i stanice su vraćeni.');
    } catch { toast('Ova datoteka nije ispravna EX-YU Radio kopija.'); }
  }

  function installURL() { return new URL('./', window.location.href).href; }
  function isIOS() { return /iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); }
  function isInstalled() { return window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true; }
  function updateInstall() {
    const url = installURL();
    $('appLink').value = url;
    const qr = $('qrImage');
    $('qrFallback').hidden = true; qr.hidden = false;
    qr.src = 'https://api.qrserver.com/v1/create-qr-code/?size=220x220&margin=8&data=' + encodeURIComponent(url);
    qr.onerror = () => { qr.hidden = true; $('qrFallback').hidden = false; };
    const btn = $('nativeInstallBtn');
    // Safari cannot open an installation prompt. The iPhone steps are always
    // visible in the dialog, so don't display a button which cannot install.
    btn.hidden = isIOS() || !!isInstalled();
    btn.disabled = false;
    btn.textContent = state.deferredInstall ? 'Instaliraj web-aplikaciju' : 'Kako da dodam ikonicu?';
  }
  async function copyAppLink() {
    try { await navigator.clipboard.writeText(installURL()); toast('Link kopiran!'); }
    catch { $('appLink').focus(); $('appLink').select(); toast('Označen link — kopiraj ga ručno.'); }
  }
  async function installNative() {
    const prompt = state.deferredInstall;
    if (!prompt) {
      const guide = document.querySelector(isIOS() ? '.install-instructions>div:first-child' : '.install-instructions>div:last-child');
      if (guide) {
        guide.classList.remove('guide-highlight');
        void guide.offsetWidth;
        guide.classList.add('guide-highlight');
        guide.scrollIntoView({behavior:'smooth',block:'center'});
      }
      toast(isIOS() ? 'iPhone: Safari → Deli (Share) → Dodaj na početni ekran. Apple ne podržava direktno Install dugme.' : 'Chrome: meni ⋮ → Instaliraj aplikaciju. Ako nema te opcije, izaberi Dodaj na početni ekran.');
      return;
    }
    prompt.prompt();
    try { await prompt.userChoice; } catch { /* Browser may close the prompt. */ }
    state.deferredInstall = null;
    $('nativeInstallBtn').hidden = true;
  }

  function showUpdateAvailability(available) {
    state.updateAvailable = available;
    $('updateBanner').hidden = !available;
    document.querySelectorAll('[data-update-check]').forEach(btn => {
      btn.classList.toggle('update-ready', available);
      btn.setAttribute('aria-label', available ? 'Instaliraj novu verziju' : 'Proveri ažuriranje');
      btn.title = available ? 'Nova verzija je spremna — ažuriraj' : 'Proveri ažuriranje';
    });
  }
  async function checkForUpdates(manual=false) {
    if (manual && window.exyuDesktopUpdates === 1) window.chrome.webview.postMessage('check-desktop');
    if (state.updateChecking) return;
    state.updateChecking = true;
    state.lastUpdateCheck = Date.now();
    try {
      const url = new URL('./version.json', window.location.href);
      url.searchParams.set('_check', String(Date.now()));
      const response = await fetch(url.href, {cache:'no-store'});
      if (!response.ok) throw new Error('Verzija nije dostupna');
      const latest = Number((await response.json()).version);
      if (!Number.isInteger(latest) || latest < 1) throw new Error('Nevažeća verzija');
      if (latest > APP_VERSION) {
        showUpdateAvailability(true);
        if (manual) toast('Nova verzija je spremna! Pritisni Ažuriraj sada.');
      } else {
        showUpdateAvailability(false);
        if (manual) toast(window.chrome?.webview
          ? (window.exyuDesktopUpdates === 1 ? 'Web deo je ažuran. Proveravam Windows izdanje…' : 'Za Windows ažuriranja preuzmi Setup iz gornje trake.')
          : `Već imaš najnoviju verziju (v${VERSION_LABEL}).`);
      }
    } catch {
      if (manual) toast('Nije uspela provera. Proveri internet i pokušaj ponovo.');
    } finally { state.updateChecking = false; }
  }
  async function applyUpdate() {
    try {
      if ('serviceWorker' in navigator) {
        const registration = await navigator.serviceWorker.getRegistration();
        if (registration) await registration.update();
      }
    } catch { /* Navigacija svakako proverava najnoviju verziju. */ }
    const fresh = new URL('./', location.href);
    fresh.searchParams.set('update', String(Date.now()));
    location.replace(fresh.href);
  }

  function bindEvents() {
    document.addEventListener('click', event => {
      const view = event.target.closest('[data-view]');
      if (view) { setView(view.dataset.view); return; }
      const open = event.target.closest('[data-open]');
      if (open) { open.dataset.open === 'settings' ? showSettings() : openDialog('installDialog'); return; }
      const close = event.target.closest('[data-close]');
      if (close) { closeDialog(close.dataset.close); return; }
      const player = event.target.closest('[data-player]');
      if (player) { const action=player.dataset.player; if (action==='toggle') togglePlayer(); if (action==='next') skip(1); if (action==='prev') skip(-1); return; }
      const cardAction = event.target.closest('[data-action]');
      if (cardAction) {
        const card = cardAction.closest('[data-station]');
        const id = card?.dataset.station;
        if (!id) return;
        if (cardAction.dataset.action === 'play') startStation(findStation(id));
        if (cardAction.dataset.action === 'favorite') toggleFavorite(id);
        if (cardAction.dataset.action === 'delete') deleteCustom(id);
      }
      if (event.target.closest('[data-empty-add]')) openDialog('addDialog');
    });
    document.querySelectorAll('dialog').forEach(dialog => {
      dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
    });
    $('surpriseBtn').addEventListener('click', randomStation);
    $('addStationBtn').addEventListener('click', () => openDialog('addDialog'));
    $('settingsAddBtn').addEventListener('click', () => { closeDialog('settingsDialog'); openDialog('addDialog'); });
    $('refreshBtn').addEventListener('click', refreshCatalog);
    $('countrySelect').addEventListener('change', event => setView(event.target.value));
    $('searchInput').addEventListener('input', event => { state.query = event.target.value.trim();state.page=1;renderStations(); });
    $('loadMoreBtn').addEventListener('click', () => { state.page++;renderStations(); });
    $('themeGrid').addEventListener('click', event => {
      const choice = event.target.closest('[data-theme-choice]');
      if (choice) { applyTheme(choice.dataset.themeChoice); toast('Tema promenjena.'); }
    });
    ['volumeInput','settingsVolume','sheetVolume'].forEach(id => $(id).addEventListener('input',event => setVolume(event.target.value)));
    $('rememberLast').addEventListener('change',event => { state.settings.rememberLast = event.target.checked; if (!event.target.checked) state.settings.lastStationID=null; persist(); });
    $('addStationForm').addEventListener('submit',addCustomStation);
    $('exportBtn').addEventListener('click',exportSettings);
    $('importBtn').addEventListener('click', () => $('importInput').click());
    $('importInput').addEventListener('change',importSettings);
    $('copyLinkBtn').addEventListener('click',copyAppLink);
    $('nativeInstallBtn').addEventListener('click',installNative);
    $('applyUpdateBtn').addEventListener('click',applyUpdate);
    document.querySelectorAll('[data-update-check]').forEach(btn => btn.addEventListener('click', () => {
      if (state.updateAvailable) applyUpdate(); else checkForUpdates(true);
    }));
    $('miniStationOpen').addEventListener('click',() => openDialog('playingDialog'));
    $('miniArt').addEventListener('click',() => openDialog('playingDialog'));
    $('qrImage').addEventListener('error',() => { $('qrImage').hidden=true; $('qrFallback').hidden=false; });
    window.addEventListener('beforeinstallprompt',event => { event.preventDefault(); state.deferredInstall=event; updateInstall(); });
    window.addEventListener('appinstalled', () => { state.deferredInstall=null; toast('EX-YU Radio je instaliran!'); });

    audio.addEventListener('playing', () => {
      clearRecoveryTimers();
      state.reconnecting = false;
      state.reconnectAttempts = 0;
      if (state.userPaused) { audio.pause(); return; }
      state.playing = true;
      if (state.currentError) state.currentError = '';
      if (!state.started && state.current) recordPlay(state.current.stationuuid);
      state.started = true;
      if (state.current) state.failedStations.delete(state.current.stationuuid);
      setPlayStatus(audio.native ? '🔊 Slušaš uživo · VLC' : '🔊 Slušaš uživo');
      updatePlayer();
      renderStations();
    });
    audio.addEventListener('pause', () => {
      state.playing = false;
      if (state.current && state.userPaused) setPlayStatus('Pauzirano · pritisni ▶');
      updatePlayer();
    });
    audio.addEventListener('waiting', watchStall);
    audio.addEventListener('stalled', () => {
      if (!state.started || audio.readyState < 3) watchStall();
    });
    audio.addEventListener('timeupdate', () => {
      if (state.started && !audio.paused && audio.readyState >= 3 && state.stallTimer && !audio.error) {
        clearTimeout(state.stallTimer);
        state.stallTimer = null;
      }
    });
    audio.addEventListener('error', () => {
      if (!state.current || state.userPaused || state.reconnectBlocked) return;
      state.playing = false;
      updatePlayer();
      planRecovery('Stream je prekinut');
    });
    audio.addEventListener('ended', () => {
      if (!state.current || state.userPaused) return;
      state.playing = false;
      updatePlayer();
      planRecovery('Emitovanje je prekinuto');
    });
    // Keep consuming buffered media across Wi-Fi/cellular handoffs.
    function connectionChanged() {
      if (!state.current || state.userPaused || state.reconnectBlocked) return;
      if (!navigator.onLine) {
        clearTimeout(state.reconnectTimer);
        state.reconnectTimer = null;
        if (!state.playing) setPlayStatus('Čekamo internet…');
        return;
      }
      if (state.playing && !audio.paused && !audio.error) {
        // A healthy native stream can continue without an HTML timeupdate.
        if (!audio.native) watchStall();
        return;
      }
      if (state.stallTimer && !audio.error && !audio.paused && state.started) return;
      clearRecoveryTimers();
      state.reconnectAttempts = 0;
      planRecovery('Internet se vratio', 250);
    }
    window.addEventListener('offline', connectionChanged);
    window.addEventListener('online', connectionChanged);
    if (mobile) navigator.connection?.addEventListener?.('change', connectionChanged);

    if ('mediaSession' in navigator) {
      for (const [name,fn] of Object.entries({play:() => togglePlayer(),pause:() => pauseByUser(),previoustrack:() => skip(-1),nexttrack:() => skip(1),stop:() => {pauseByUser();try{audio.currentTime=0;}catch{}}})) {
        try { navigator.mediaSession.setActionHandler(name,fn); } catch { /* Not supported. */ }
      }
    }
    if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
      window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));
    }
    window.addEventListener('load', () => setTimeout(() => checkForUpdates(), 1200));
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && Date.now() - state.lastUpdateCheck > 10 * 60 * 1000) checkForUpdates();
      if (!document.hidden && mobile && state.playing && !audio.paused) watchStall();
      if (!document.hidden && state.current && !state.userPaused && !state.reconnectBlocked && !state.playing && !state.stallTimer && !state.reconnectTimer) planRecovery('Povratak u aplikaciju', 700);
    });
    setInterval(() => { if (!document.hidden) checkForUpdates(); }, 20 * 60 * 1000);
  }

  function init() {
    $('desktopBootstrap').hidden = !(window.chrome?.webview && !mobile && window.exyuDesktopUpdates !== 1);
    readSettings();
    applyTheme(state.settings.theme,false);
    setVolume(state.settings.volume,false);
    bindEvents();
    const bars = $('equalizer');
    for (let i=0;i<32;i++) {
      const bar=document.createElement('i');
      bar.style.setProperty('--height', (8+Math.abs(Math.sin(i*1.19)*Math.cos(i*.47))*42).toFixed(1)+'px');
      bar.style.setProperty('--delay', (-.07*(i%11)).toFixed(2)+'s');
      bars.appendChild(bar);
    }
    const cached = cachedCatalog();
    if (cached.length) { state.catalog=cached;state.loaded=true; }
    restoreLastStation();
    updatePlayer();
    setView('all',false);
    refreshCatalog();
  }
  init();
})();
