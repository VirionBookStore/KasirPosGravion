/* Kasir POS Gravion — koneksi aman via doPost ke Google Apps Script (v1.2.4(8)). */
(function () {
  'use strict';

  var API_URL = 'https://script.google.com/macros/s/AKfycbyBrSwEFYQvfCbyHhJBl8ko4c1VW-JowhThdkMyHbubeu2-YPrAT9Bcg9lUAdKQJQZl/exec';
  var STICKY_STORAGE_KEY = 'KPG_STICKY_CID_MAP_V2';
  var STICKY_TTL_MS = 7 * 24 * 60 * 60 * 1000;
  var ALLOW_JSONP_FALLBACK = true; // Set false setelah POST teruji lolos di GitHub Pages & APK
  var MAX_JSONP_URL_LENGTH = 7500;
  var sequence = 0;

  // Selaras 100% dengan seluruh action di route_() Code.gs yang memakai requireClientId_()
  var MUTATION_ACTIONS = new Set([
    'simpanTransaksi',
    'batalkanTransaksi',
    'editTransaksi',
    'stokMasuk',
    'returBarang',
    'transferStok',
    'koreksiStok',
    'saveStokCabang',
    'importStokCabang',
    'importStokCabangBatch',
    'importBarangBaru',
    'importBarangBatch',
    'importPerubahanBarang',
    'importPerubahanBarangBatch'
  ]);

  var inFlightMutations = {};
  var sessionExpiredHandler = null;

  function buatClientId(prefix) {
    return (prefix || 'KPG') + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8).toUpperCase();
  }

  function hashRingan(str) {
    var h = 2166136261;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h += (h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24);
    }
    return (h >>> 0).toString(36);
  }

  function getStorage() {
    try { if (window.localStorage) return window.localStorage; } catch (e) {}
    try { if (window.sessionStorage) return window.sessionStorage; } catch (e) {}
    return null;
  }

  function loadStickyMap() {
    var store = getStorage();
    if (!store) return {};
    try {
      var raw = JSON.parse(store.getItem(STICKY_STORAGE_KEY) || '{}') || {};
      var now = Date.now();
      var cleaned = {};
      Object.keys(raw).forEach(function (k) {
        if (raw[k] && raw[k].cid && (!raw[k].ts || (now - raw[k].ts) < STICKY_TTL_MS)) {
          cleaned[k] = raw[k];
        }
      });
      return cleaned;
    } catch (e) {
      return {};
    }
  }

  function saveStickyMap(map) {
    var store = getStorage();
    if (!store) return;
    try {
      var keys = Object.keys(map);
      if (keys.length > 100) {
        keys.sort(function (a, b) { return (map[a].ts || 0) - (map[b].ts || 0); });
        keys.slice(0, keys.length - 100).forEach(function (k) { delete map[k]; });
      }
      store.setItem(STICKY_STORAGE_KEY, JSON.stringify(map));
    } catch (e) {}
  }

  function buatFingerprintMutasi(action, params) {
    var clone = Object.assign({}, params);
    delete clone.token;
    delete clone.client_id;
    delete clone.callback;
    return action + ':' + hashRingan(JSON.stringify(clone));
  }

  function resolveStickyClientId(action, params) {
    if (params.client_id && String(params.client_id).trim()) {
      return { clientId: String(params.client_id).trim(), fingerprint: null };
    }
    var fp = buatFingerprintMutasi(action, params);
    var map = loadStickyMap();
    if (map[fp] && map[fp].cid) {
      return { clientId: map[fp].cid, fingerprint: fp };
    }
    var cid = buatClientId('MUT');
    map[fp] = { cid: cid, ts: Date.now() };
    saveStickyMap(map);
    return { clientId: cid, fingerprint: fp };
  }

  function clearStickyClientId(fingerprint) {
    if (!fingerprint) return;
    var map = loadStickyMap();
    if (map[fingerprint]) {
      delete map[fingerprint];
      saveStickyMap(map);
    }
  }

  function isSessionError(msg) {
    var s = String(msg || '').toLowerCase();
    return s.indexOf('sesi berakhir') >= 0 ||
           s.indexOf('sesi tidak ditemukan') >= 0 ||
           s.indexOf('sesi telah mencapai batas') >= 0 ||
           s.indexOf('sesi perangkat telah dicabut') >= 0 ||
           s.indexOf('hak akses berubah') >= 0 ||
           s.indexOf('hak akses cabang admin berubah') >= 0;
  }

  // Hanya hapus client_id jika server secara eksplisit menolak validasi sebelum perubahan data terjadi.
  // Jika error bersifat internal/timeout/ambigu, client_id WAJIB dipertahankan agar retry idempoten.
  function isSafePreMutationRejection(msg) {
    var s = String(msg || '').toLowerCase();
    return isSessionError(s) ||
           s.indexOf('wajib diisi') >= 0 ||
           s.indexOf('wajib ditentukan') >= 0 ||
           s.indexOf('tidak valid') >= 0 ||
           s.indexOf('tidak ditemukan') >= 0 ||
           s.indexOf('tidak cukup') >= 0 ||
           s.indexOf('tidak mencukupi') >= 0 ||
           s.indexOf('tidak boleh') >= 0 ||
           s.indexOf('sudah dibatalkan') >= 0 ||
           s.indexOf('sudah memiliki') >= 0 ||
           s.indexOf('akses khusus') >= 0 ||
           s.indexOf('tidak memiliki akses') >= 0 ||
           s.indexOf('keranjang transaksi kosong') >= 0 ||
           s.indexOf('username atau password') >= 0 ||
           s.indexOf('akun terkunci') >= 0;
  }

  function jsonpFallback(action, params, stickyInfo, timeoutMs) {
    timeoutMs = Math.max(1000, Number(timeoutMs) || 45000);
    return new Promise(function (resolve, reject) {
      var cb = '__kpg_jsonp_' + Date.now() + '_' + (++sequence);
      var script = document.createElement('script');
      var settled = false;
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error('GAS tidak merespons dalam ' + Math.ceil(timeoutMs / 1000) + ' detik. Tekan Coba Lagi untuk melanjutkan dengan ID aman.'));
      }, timeoutMs);

      function cleanup() {
        clearTimeout(timer);
        try { delete window[cb]; } catch (e) { window[cb] = undefined; }
        if (script.parentNode) script.parentNode.removeChild(script);
      }

      window[cb] = function (result) {
        if (settled) return;
        settled = true;
        cleanup();
        if (result && (result.ok === true || result.duplicate === true)) {
          clearStickyClientId(stickyInfo.fingerprint);
          resolve(result);
        } else {
          var errMsg = (result && result.error) || 'Permintaan ke GAS gagal.';
          if (isSessionError(errMsg) && typeof sessionExpiredHandler === 'function') {
            try { sessionExpiredHandler(errMsg); } catch (e) {}
          }
          if (isSafePreMutationRejection(errMsg)) {
            clearStickyClientId(stickyInfo.fingerprint);
          }
          reject(new Error(errMsg));
        }
      };

      var query = new URLSearchParams();
      query.set('action', action);
      query.set('callback', cb);
      Object.keys(params).forEach(function (key) {
        var value = params[key];
        if (value === undefined || value === null) return;
        query.set(key, typeof value === 'string' ? value : JSON.stringify(value));
      });

      var fullUrl = API_URL + '?' + query.toString();
      if (fullUrl.length > MAX_JSONP_URL_LENGTH) {
        settled = true;
        cleanup();
        reject(new Error('Jalur POST gagal (CORS/jaringan) dan ukuran data terlalu besar untuk fallback URL.'));
        return;
      }

      script.async = true;
      script.onerror = function () {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error('Browser gagal memuat respons GAS. Periksa koneksi internet lalu coba lagi.'));
      };

      script.src = fullUrl;
      document.head.appendChild(script);
    });
  }

  function callApi(action, params, options) {
    options = options || {};
    var timeoutMs = Math.max(1000, Number(options.timeoutMs) || 45000);
    var allowJsonpFallback = options.allowJsonpFallback !== false;
    params = Object.assign({}, params || {});
    var isMutation = MUTATION_ACTIONS.has(action);
    var stickyInfo = { clientId: null, fingerprint: null };

    if (isMutation) {
      stickyInfo = resolveStickyClientId(action, params);
      params.client_id = stickyInfo.clientId;

      var flightKey = action + '|' + stickyInfo.clientId;
      if (inFlightMutations[flightKey]) {
        return inFlightMutations[flightKey];
      }
    }

    var payload = Object.assign({}, params, { action: action });
    var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timedOut = false;
    var timer = setTimeout(function () {
      timedOut = true;
      if (controller) {
        try { controller.abort(); } catch (e) {}
      }
    }, timeoutMs);

    var fetchOpts = {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload),
      redirect: 'follow',
      credentials: 'omit'
    };
    if (controller) fetchOpts.signal = controller.signal;

    var promise = fetch(API_URL, fetchOpts)
      .then(function (response) {
        clearTimeout(timer);
        if (!response.ok) {
          throw new Error('HTTP_STATUS_' + response.status);
        }
        return response.text();
      })
      .then(function (rawText) {
        var result = null;
        try {
          result = JSON.parse(rawText);
        } catch (parseErr) {
          throw new Error('INVALID_JSON_RESPONSE');
        }
        if (result && (result.ok === true || result.duplicate === true)) {
          clearStickyClientId(stickyInfo.fingerprint);
          return result;
        }
        var errMsg = (result && result.error) || 'Permintaan ke GAS gagal.';
        if (isSessionError(errMsg) && typeof sessionExpiredHandler === 'function') {
          try { sessionExpiredHandler(errMsg); } catch (e) {}
        }
        if (isSafePreMutationRejection(errMsg)) {
          clearStickyClientId(stickyInfo.fingerprint);
        }
        var bizErr = new Error(errMsg);
        bizErr.isServerBusinessResponse = true;
        throw bizErr;
      })
      .catch(function (err) {
        clearTimeout(timer);
        if (err && err.isServerBusinessResponse) {
          throw err;
        }
        if (timedOut || (err && err.name === 'AbortError')) {
          throw new Error('GAS tidak merespons dalam ' + Math.ceil(timeoutMs / 1000) + ' detik. Tekan Coba Lagi untuk melanjutkan dengan ID aman.');
        }
        // Jika fetch POST gagal karena CORS / blokir WebView APK / network, gunakan fallback JSONP selama transisi
        if (ALLOW_JSONP_FALLBACK && allowJsonpFallback) {
          console.warn('[KPGApi] POST gagal (' + (err && err.message) + '), beralih ke fallback JSONP untuk:', action);
          return jsonpFallback(action, params, stickyInfo, timeoutMs);
        }
        throw new Error('Gagal terhubung ke server GAS melalui POST. Periksa koneksi internet lalu coba lagi.');
      });

    if (isMutation && stickyInfo.clientId) {
      var fKey = action + '|' + stickyInfo.clientId;
      inFlightMutations[fKey] = promise;
      promise.then(
        function () { delete inFlightMutations[fKey]; },
        function () { delete inFlightMutations[fKey]; }
      );
    }

    return promise;
  }

  function hex(buffer) {
    return Array.prototype.map.call(new Uint8Array(buffer), function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
  }

  function digest(value) {
    if (!window.crypto || !crypto.subtle) return Promise.reject(new Error('Browser harus menggunakan HTTPS dan mendukung Web Crypto.'));
    return crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(value))).then(hex);
  }

  function randomSalt() {
    if (!window.crypto || !crypto.getRandomValues) throw new Error('Browser tidak mendukung pembuatan kredensial offline yang aman.');
    var bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return hex(bytes);
  }

  function deriveOfflinePassword(password, saltHex) {
    if (!window.crypto || !crypto.subtle) return Promise.reject(new Error('Browser tidak mendukung verifikasi password offline yang aman.'));
    var salt = new Uint8Array((String(saltHex).match(/.{2}/g) || []).map(function (x) { return parseInt(x, 16); }));
    return crypto.subtle.importKey('raw', new TextEncoder().encode(String(password)), 'PBKDF2', false, ['deriveBits'])
      .then(function (key) {
        return crypto.subtle.deriveBits({ name: 'PBKDF2', salt: salt, iterations: 310000, hash: 'SHA-256' }, key, 256);
      }).then(hex);
  }

  function login(username, password) {
    username = String(username || '').trim().toLowerCase();
    password = String(password || '');
    if (!username || !password) return Promise.reject(new Error('Username dan password wajib diisi.'));
    var authOptions = { timeoutMs: 8000 };
    return callApi('loginChallenge', { username: username }, authOptions).then(function (challenge) {
      return digest(challenge.salt + '|' + password).then(function (passwordHash) {
        return digest(challenge.nonce + '|' + passwordHash);
      }).then(function (proof) {
        return callApi('loginVerify', { username: username, nonce: challenge.nonce, proof: proof }, authOptions);
      });
    });
  }

  function buatKredensialOffline(password) {
    var salt = randomSalt();
    return deriveOfflinePassword(password, salt).then(function (passwordHash) {
      return { salt: salt, password_hash: passwordHash };
    });
  }

  function verifikasiPasswordOffline(password, salt) {
    return deriveOfflinePassword(password, salt);
  }

  function ping() {
    return callApi('ping', {}, { timeoutMs: 5000 });
  }

  function onSessionExpired(fn) {
    sessionExpiredHandler = typeof fn === 'function' ? fn : null;
  }

  window.KPGApi = {
    url: API_URL,
    call: callApi,
    makeClientId: buatClientId,
    onSessionExpired: onSessionExpired,
    login: login,
    createOfflineCredential: buatKredensialOffline,
    verifyOfflinePassword: verifikasiPasswordOffline,
    ping: ping
  };
})();
