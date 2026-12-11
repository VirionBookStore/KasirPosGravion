/**
 * KASIR POS GRAVION — BACKEND GOOGLE APPS SCRIPT (v1.2.4(8))
 * Dilengkapi Write-Ahead Journal (Txn_Journal), Per-Detail ID Recovery,
 * Stok_Baseline Audit Reconstruction, Strict Idempotency (client_id), dan Rate-Limited Auth.
 */

const CFG = {
  VERSION: '1.2.6',
  SPREADSHEET_ID: '', // Kosongkan jika script dibuat dari Spreadsheet (bound script)
  TIMEZONE: 'Asia/Jakarta',
  SESSION_TTL: 21600,
  SESSION_PERSIST_DAYS: 30, // Masa aktif sesi 30 hari untuk seluruh role (OWNER, ADMIN, KASIR)
  ALLOW_LEGACY_JSONP: true, // Ubah ke false setelah POST teruji 100% di GitHub Pages & APK
  MAX_IMPORT_BATCH: 500,
  LOGIN_MAX_CHALLENGE: 10,
  LOGIN_MAX_FAIL: 5,
  LOGIN_LOCK_SECONDS: 900,
  VALID_JOURNAL_STATUS: ['PENDING', 'COMMITTED', 'RECOVERED', 'CORRUPT'],
  SHEETS: {
    Cabang: ['id_cabang','nama_cabang','alamat','telepon','status','dibuat_pada'],
    User: ['id_user','nama','username','password_hash','salt','peran','id_cabang','status','dibuat_pada','id_cabang_multi'],
    Barang: ['id_barang','kode_barang','barcode','nama_barang','kategori','satuan','harga_beli','harga_jual','foto','status','diubah_pada','id_supplier','nama_supplier'],
    Promo: ['id_promo','id_barang','tipe_promo','min_qty','besaran_promo','harga_bundling','status','supplier','nama_barang','harga_beli','harga_jual','stok','diubah_pada','id_cabang'],
    Supplier: ['id_supplier','nama_supplier','telepon','alamat','catatan','status','dibuat_pada'],
    Stok_Cabang: ['id_stok','id_cabang','id_barang','stok','diubah_pada','lokasi_rak'],
    Stok_Baseline: ['id_baseline','id_cabang','id_barang','stok_awal','waktu_baseline','id_user','catatan'],
    Transaksi: ['id_transaksi','no_nota','waktu','id_cabang','id_user','nama_kasir','subtotal','diskon','total','metode_bayar','bayar','kembali','status','client_id','catatan'],
    Detail_Transaksi: ['id_detail','id_transaksi','id_barang','nama_barang','varian','qty','harga','diskon_item','subtotal'],
    Stok_Masuk: ['id_masuk','no_masuk','waktu','id_cabang','id_supplier','nama_supplier','id_user','total','catatan','client_id'],
    Detail_Stok_Masuk: ['id_detail','id_masuk','id_barang','nama_barang','qty','harga_beli','subtotal'],
    Retur_Barang: ['id_retur','no_retur','waktu','id_cabang','id_transaksi','id_user','total_retur','alasan','status','client_id'],
    Detail_Retur: ['id_detail','id_retur','id_barang','nama_barang','qty','nilai_satuan','diskon_proporsional','subtotal'],
    Transfer_Stok: ['id_transfer','no_transfer','waktu','cabang_asal','cabang_tujuan','id_user','status','catatan','client_id'],
    Detail_Transfer: ['id_detail','id_transfer','id_barang','nama_barang','qty'],
    Txn_Journal: ['id_journal','tipe','ref_id','client_id','id_cabang','id_user','status','payload_json','dibuat_pada','selesai_pada','error_msg'],
    Log_Aktivitas: ['id_log','waktu','id_user','nama_user','id_cabang','aksi','modul','referensi','keterangan'],
    Import_Log: ['id_import','nomor_baris','tipe','id_cabang','id_barang','perubahan_stok','id_user','waktu'],
    Pengaturan: ['kunci','nilai','diubah_pada']
  }
};

function doGet(e) {
  const p = (e && e.parameter) || {};

  if (p.callback) {
    if (!CFG.ALLOW_LEGACY_JSONP) {
      return json_({ok:false, error:'Jalur JSONP telah dinonaktifkan demi keamanan. Perbarui aplikasi ke versi terbaru.'});
    }
    const result = route_(p);
    const callback = String(p.callback).replace(/[^\w.$]/g, '');
    return ContentService.createTextOutput(callback + '(' + JSON.stringify(result) + ');')
      .setMimeType(ContentService.MimeType.JAVASCRIPT);
  }

  // Ping langsung tanpa token tetap mendukung pemeriksaan status server.
  if (p.action === 'ping') {
    return json_({ok:true, app:'KasirPosGravion', version:CFG.VERSION, time:now_()});
  }

  return HtmlService.createTemplateFromFile('Index').evaluate()
    .setTitle('Kasir POS Gravion — Koneksi GAS')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function doPost(e) {
  let body = {};
  try { body = JSON.parse((e.postData && e.postData.contents) || '{}'); }
  catch (err) { return json_({ok:false,error:'JSON tidak valid'}); }
  return json_(route_(body));
}

function include(filename) {
  return HtmlService.createHtmlOutputFromFile(filename).getContent();
}

function route_(p) {
  try {
    if (typeof p.items === 'string' && p.items.trim()) p.items = JSON.parse(p.items);
    if (typeof p.transaksi === 'string' && p.transaksi.trim()) p.transaksi = JSON.parse(p.transaksi);
    if (typeof p.ids === 'string' && p.ids.trim()) p.ids = JSON.parse(p.ids);
    if (typeof p.rows === 'string' && p.rows.trim()) p.rows = JSON.parse(p.rows);

    const action = String(p.action || '');
    if (action === 'loginChallenge') return loginChallenge_(p);
    if (action === 'loginVerify') return loginVerify_(p);
    if (action === 'login') throw new Error('Login langsung dinonaktifkan. Gunakan login challenge-response.');
    if (action === 'logout') { logout_(p.token); return {ok:true}; }
    if (action === 'ping') return {ok:true, app:'KasirPosGravion', version:CFG.VERSION, time:now_()};

    const user = auth_(p.token);
    switch (action) {
      case 'bootstrap': return bootstrap_(user);
      case 'syncPull': return syncPull_(user,p);
      case 'syncPush': return syncPush_(user,p);
      case 'listBarangIds': return listBarangIds_(user,p);
      case 'getBarangBelumLokal': return getBarangBelumLokal_(user,p);
      case 'importBarangBatch': return importBarangBatch_(user,p);
      case 'importPerubahanBarangBatch': return importPerubahanBarangBatch_(user,p);
      case 'importStokCabangBatch': return importStokCabangBatch_(user,p);
      case 'listPromo': return listPromo_(user,p);
      case 'savePromo': return savePromo_(user,p);
      case 'listBarang': return listBarang_(user,p);
      case 'saveLokasiRak': return saveLokasiRak_(user,p);
      case 'saveStokCabang': return saveStokCabang_(user,p);
      case 'saveBarang': return saveBarang_(user,p);
      case 'uploadFotoBarang': return uploadFotoBarang_(user,p);
      case 'listCabang': return listCabang_(user);
      case 'listCabangStok': return listCabangStok_(user);
      case 'saveCabang': return saveCabang_(user,p);
      case 'listSupplier': return listSupplier_(user);
      case 'saveSupplier': return saveSupplier_(user,p);
      case 'simpanTransaksi': return simpanTransaksi_(user,p);
      case 'listTransaksi':
      case 'riwayatTransaksi': return riwayatTransaksi_(user,p);
      case 'editTransaksi': return editTransaksi_(user,p);
      case 'batalkanTransaksi': return batalkanTransaksi_(user,p);
      case 'stokMasuk': return stokMasuk_(user,p);
      case 'returBarang': return returBarang_(user,p);
      case 'transferStok': return transferStok_(user,p);
      case 'koreksiStok': return koreksiStok_(user,p);
      case 'laporan': return laporan_(user,p);
      case 'logAktivitas': return logAktivitas_(user,p);
      case 'setBaselineStok':
    case 'setStokBaseline': return setStokBaseline_(user, p);
      case 'auditIntegritas': return auditIntegritas_(user,p);
      case 'recoverPending': return recoverPending_(user,p);
      case 'panelAuditOwner': return panelAuditOwner_(user,p);
      case 'listUser': return listUser_(user,p);
      case 'saveUser': return saveUser_(user,p);
      case 'resetPasswordUser': return resetPasswordUser_(user,p);
      case 'nonaktifkanUser': return nonaktifkanUser_(user,p);
      case 'cabutSesiPerangkat': return cabutSesiPerangkat_(user,p);
      case 'exportBarangExcel': return handleExportBarangExcel_(user, p);
      case 'importBarangBaru': return importBarangBatch_(user, p);
      case 'importPerubahanBarang': return importPerubahanBarangBatch_(user, p);
      case 'importStokCabang': return importStokCabangBatch_(user, p);
	    case 'backupDataSnapshot': return backupDataSnapshot_(user, p);
      case 'restoreDataSnapshot': return restoreDataSnapshot_(user, p);
      default: throw new Error('Aksi API tidak dikenal: ' + action);
    }
  } catch (err) {
    return {ok:false,error:err.message || String(err)};
  }
}

/* ---------- SETUP ---------- */
function setupDatabase() {
  const ss = db_();
  Object.keys(CFG.SHEETS).forEach(name => {
    let sh = ss.getSheetByName(name);
    if (!sh) sh = ss.insertSheet(name);
    const headers = CFG.SHEETS[name];
    if (sh.getLastRow() === 0) sh.getRange(1,1,1,headers.length).setValues([headers]);
    else {
      const lastHeaderCol = Math.max(1, sh.getRange(1,1,1,Math.max(sh.getLastColumn(),1)).getValues()[0]
        .reduce((last,v,i) => String(v||'').trim() ? i+1 : last, 0));
      const current = sh.getRange(1,1,1,lastHeaderCol).getValues()[0].map(v=>String(v||'').trim());
      const expectedPrefix = headers.slice(0,current.length);
      const prefixOK = current.every((h,i) => h === expectedPrefix[i]);
      if (!prefixOK) throw new Error('Header sheet '+name+' tidak sesuai. Header lama dipertahankan; periksa urutan kolom sebelum setup.');
      if (current.length < headers.length) {
        sh.getRange(1,current.length+1,1,headers.length-current.length).setValues([headers.slice(current.length)]);
      }
    }
    sh.setFrozenRows(1);
  });
  const props = PropertiesService.getScriptProperties();
  props.setProperty('KPG_DB_ID', ss.getId());
  if (getRows_('Cabang').length === 0) append_('Cabang',{
    id_cabang:'CBG-PUSAT',nama_cabang:'Pusat',alamat:'',telepon:'',status:'AKTIF',dibuat_pada:now_()
  });
  if (getRows_('Pengaturan').length === 0) append_('Pengaturan',{kunci:'nama_aplikasi',nilai:'Kasir POS Gravion',diubah_pada:now_()});
  return 'Database siap (v'+CFG.VERSION+'): '+ss.getUrl();
}

function buatOwnerAwal() {
  const username = 'owner';
  const password = 'GANTI_PASSWORD_OWNER_MINIMAL_12_KARAKTER';
  if (password.indexOf('GANTI_PASSWORD') === 0 || password.length < 12) {
    throw new Error('Ubah password default pada fungsi buatOwnerAwal() terlebih dahulu.');
  }
  if (getRows_('User').some(x => String(x.username).toLowerCase() === username)) throw new Error('Username owner sudah ada.');
  const salt = Utilities.getUuid();
  append_('User',{id_user:id_('USR'),nama:'Owner',username:username,password_hash:hash_(password,salt),salt:salt,
    peran:'OWNER',id_cabang:'CBG-PUSAT',status:'AKTIF',dibuat_pada:now_()});
  return 'Owner berhasil dibuat. Segera hapus/ganti password bootstrap dari source.';
}

/* ---------- AUTH & RATE LIMITING ---------- */
function loginChallenge_(p) {
  const username = String(p.username || '').trim().toLowerCase();
  if (!username) throw new Error('Username wajib diisi.');

  const cache = CacheService.getScriptCache();
  if (cache.get('KPG_LOCK_' + username)) {
    throw new Error('Akun terkunci sementara karena terlalu banyak percobaan gagal. Coba lagi dalam 15 menit.');
  }

  const chalCountKey = 'KPG_CHAL_CNT_' + username;
  const chalCount = Number(cache.get(chalCountKey) || 0) + 1;
  if (chalCount > CFG.LOGIN_MAX_CHALLENGE) {
    throw new Error('Terlalu banyak permintaan login. Silakan tunggu beberapa menit.');
  }
  cache.put(chalCountKey, String(chalCount), 300);

  const u = getRows_('User').find(x => String(x.username).toLowerCase() === username && x.status === 'AKTIF');
  const salt = u ? String(u.salt) : Utilities.getUuid().replace(/-/g,'');
  const nonce = Utilities.getUuid().replace(/-/g,'') + Utilities.getUuid().replace(/-/g,'');
  cache.put('KPG_LOGIN_CHAL_'+nonce,
    JSON.stringify({username:username,id_user:u ? u.id_user : '',salt:salt}),120);
  return {ok:true,salt:salt,nonce:nonce,expires_in:120};
}

function loginVerify_(p) {
  const username = String(p.username || '').trim().toLowerCase();
  const nonce = String(p.nonce || '');
  const proof = String(p.proof || '');
  if (!username || !nonce || !proof) throw new Error('Tantangan login tidak lengkap.');

  const cache = CacheService.getScriptCache();
  if (cache.get('KPG_LOCK_' + username)) {
    throw new Error('Akun terkunci sementara karena terlalu banyak percobaan gagal. Coba lagi dalam 15 menit.');
  }

  const raw = cache.get('KPG_LOGIN_CHAL_'+nonce);
  if (!raw) throw new Error('Tantangan login kedaluwarsa. Silakan coba lagi.');
  cache.remove('KPG_LOGIN_CHAL_'+nonce);

  const challenge = JSON.parse(raw);
  const u = challenge.id_user ? getRows_('User').find(x => x.id_user === challenge.id_user && x.status === 'AKTIF') : null;
  const valid = u && challenge.username === username && String(u.salt) === challenge.salt && hash_(u.password_hash, nonce) === proof;

  if (!valid) {
    const failKey = 'KPG_FAIL_' + username;
    const fails = Number(cache.get(failKey) || 0) + 1;
    cache.put(failKey, String(fails), CFG.LOGIN_LOCK_SECONDS);
    if (fails >= CFG.LOGIN_MAX_FAIL) {
      cache.put('KPG_LOCK_' + username, '1', CFG.LOGIN_LOCK_SECONDS);
      log_({id_user:u?u.id_user:'',nama:username,id_cabang:u?u.id_cabang:''}, 'LOGIN_LOCKED', 'Auth', username, 'Terkunci setelah ' + fails + 'x gagal');
      throw new Error('Terlalu banyak percobaan gagal. Akun dikunci selama 15 menit.');
    }
    log_({id_user:u?u.id_user:'',nama:username,id_cabang:u?u.id_cabang:''}, 'LOGIN_GAGAL', 'Auth', username, 'Percobaan gagal ke-' + fails);
    throw new Error('Username atau password salah.');
  }

  cache.remove('KPG_FAIL_' + username);
  cache.remove('KPG_CHAL_CNT_' + username);

  const token = Utilities.getUuid().replace(/-/g,'') + Utilities.getUuid().replace(/-/g,'');
  const maxAgeSec = CFG.SESSION_PERSIST_DAYS * 86400; // 30 hari tetap untuk seluruh role
  const expiresAt = Date.now() + (maxAgeSec * 1000);
  const sessVer = getUserSessionVersion_(u.id_user);

  const session = {
    id_user: u.id_user,
    nama: u.nama,
    username: u.username,
    peran: u.peran,
    id_cabang: u.id_cabang,
    id_cabang_multi: adminCabang_(u),
    sess_ver: sessVer,
    expires_at: expiresAt
  };
  const sessionJson = JSON.stringify(session);
  cache.put('KPG_SESS_'+token, sessionJson, CFG.SESSION_TTL);
  PropertiesService.getScriptProperties().setProperty('KPG_SESS_'+token, sessionJson);
  log_(session,'LOGIN','Auth','', 'Login berhasil (masa sesi ' + CFG.SESSION_PERSIST_DAYS + ' hari)');
  return {ok:true,token:token,user:session,expires_in:maxAgeSec};
}

function login_(p) {
  throw new Error('Login langsung dinonaktifkan. Gunakan login challenge-response.');
}

function adminCabang_(u) {
  if (!u || String(u.peran||'').toUpperCase() !== 'ADMIN') return [];

  let arr = [];
  const raw = u.id_cabang_multi;

  if (Array.isArray(raw)) {
    arr = raw;
  } else if (raw !== undefined && raw !== null && String(raw).trim() !== '') {
    try {
      const parsed = JSON.parse(String(raw));
      arr = Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      arr = [];
    }
  }

  arr = arr.map(x => String(x || '').trim()).filter(Boolean);
  const legacy = String(u.id_cabang || '').trim();

  if (legacy && arr.indexOf(legacy) < 0) {
    arr.unshift(legacy);
  }

  return Array.from(new Set(arr));
}

function cabangAllowedList_(u) {
  const role=String(u.peran||'').toUpperCase();
  if (role==='OWNER') return getRows_('Cabang').filter(x=>String(x.status||'').toUpperCase()!=='NONAKTIF' && String(x.status||'').toUpperCase()!=='HAPUS');
  if (role==='ADMIN') {
    const ids=adminCabang_(u);
    return getRows_('Cabang').filter(x=>ids.indexOf(String(x.id_cabang))>=0 && String(x.status||'').toUpperCase()!=='NONAKTIF' && String(x.status||'').toUpperCase()!=='HAPUS');
  }
  return getRows_('Cabang').filter(x=>String(x.id_cabang)===String(u.id_cabang||'') && String(x.status||'').toUpperCase()!=='NONAKTIF' && String(x.status||'').toUpperCase()!=='HAPUS');
}

function getUserSessionVersion_(idUser) {
  const props = PropertiesService.getScriptProperties();
  return Number(props.getProperty('KPG_SESS_VER_' + String(idUser)) || 1);
}

function bumpUserSessionVersion_(idUser) {
  const props = PropertiesService.getScriptProperties();
  const nextVer = getUserSessionVersion_(idUser) + 1;
  props.setProperty('KPG_SESS_VER_' + String(idUser), String(nextVer));
  return nextVer;
}

function cabutSesiPerangkat_(u, p) {
  p = p || {};
  const targetId = String(p.id_user || u.id_user || '').trim();
  if (targetId !== String(u.id_user)) {
    requireOwner_(u);
  }
  const targetUser = getRows_('User').find(x => String(x.id_user) === targetId);
  if (!targetUser) throw new Error('Pengguna tidak ditemukan.');

  const newVer = bumpUserSessionVersion_(targetId);
  log_(u, 'CABUT_SESI', 'Auth', targetId, 'Seluruh sesi perangkat dicabut untuk ' + targetUser.username + ' (v' + newVer + ')');
  return {
    ok: true,
    id_user: targetId,
    session_version: newVer,
    message: 'Seluruh sesi perangkat untuk ' + targetUser.nama + ' berhasil dicabut. Silakan login ulang.'
  };
}

function auth_(token) {
  if (!token) throw new Error('Sesi tidak ditemukan. Silakan login kembali.');
  const cache = CacheService.getScriptCache();
  const props = PropertiesService.getScriptProperties();
  let raw = cache.get('KPG_SESS_'+token);
  if (!raw) {
    raw = props.getProperty('KPG_SESS_'+token);
    if (!raw) throw new Error('Sesi berakhir. Silakan login kembali.');
  }
  const s = JSON.parse(raw);

  // Cek batas waktu 30 hari (tidak diperpanjang otomatis)
  if (!s.expires_at || Date.now() > Number(s.expires_at)) {
    cache.remove('KPG_SESS_'+token);
    props.deleteProperty('KPG_SESS_'+token);
    throw new Error('Sesi telah mencapai batas 30 hari. Silakan login kembali.');
  }

  // Cek apakah sesi perangkat telah dicabut
  const currentVer = getUserSessionVersion_(s.id_user);
  if (Number(s.sess_ver || 1) !== currentVer) {
    cache.remove('KPG_SESS_'+token);
    props.deleteProperty('KPG_SESS_'+token);
    throw new Error('Sesi perangkat telah dicabut. Silakan login kembali.');
  }

  // Segarkan cache sementara tanpa memperpanjang expires_at
  cache.put('KPG_SESS_'+token, raw, CFG.SESSION_TTL);

  const u = getRows_('User').find(x => x.id_user === s.id_user && x.status === 'AKTIF');
  if (!u || String(u.peran||'').toUpperCase() !== String(s.peran||'').toUpperCase() || String(u.id_cabang||'') !== String(s.id_cabang||'')) throw new Error('Hak akses berubah. Silakan login kembali.');
  if (String(u.peran||'').toUpperCase()==='ADMIN') {
    const assigned=adminCabang_(u);
    const sessionAssigned=Array.isArray(s.id_cabang_multi)?s.id_cabang_multi:[];
    if (JSON.stringify(assigned.slice().sort())!==JSON.stringify(sessionAssigned.map(String).slice().sort())) throw new Error('Hak akses cabang Admin berubah. Silakan login kembali.');
    s.id_cabang_multi=assigned;
  }
  return s;
}

function logout_(token) {
  if (!token) return;
  CacheService.getScriptCache().remove('KPG_SESS_'+token);
  PropertiesService.getScriptProperties().deleteProperty('KPG_SESS_'+token);
}

function requireOwner_(u) { if (u.peran !== 'OWNER') throw new Error('Akses khusus OWNER.'); }
function requireAdmin_(u) { if (['OWNER','ADMIN'].indexOf(u.peran) < 0) throw new Error('Akses khusus ADMIN/OWNER.'); }

function requireClientId_(p, label) {
  const cid = String((p && p.client_id) || '').trim();
  if (!cid) throw new Error('client_id wajib diisi untuk operasi ' + label + ' guna mencegah duplikasi mutasi stok.');
  return cid;
}

function cabangAkses_(u, requested, wajibCabang) {
  const req = String(requested || '').trim();
  const role=String(u.peran||'').toUpperCase();
  if (role==='OWNER') {
    if (wajibCabang && !req) throw new Error('OWNER wajib menentukan id_cabang.');
    if (req && !getRows_('Cabang').some(x => String(x.id_cabang) === req && String(x.status||'').toUpperCase() !== 'HAPUS' && String(x.status||'').toUpperCase() !== 'NONAKTIF')) throw new Error('Cabang tidak ditemukan atau tidak aktif: ' + req);
    return req;
  }
  const allowed=role==='ADMIN' ? adminCabang_(u) : [String(u.id_cabang||'').trim()].filter(Boolean);
  if (!allowed.length) throw new Error('Akun pengguna tidak terikat pada cabang manapun.');
  if (wajibCabang && !req) throw new Error('Cabang wajib ditentukan.');
  const chosen=req || (allowed.length===1 ? allowed[0] : String(u.id_cabang||allowed[0]));
  if (allowed.indexOf(chosen)<0) throw new Error('Tidak memiliki akses ke cabang tersebut.');
  if (!getRows_('Cabang').some(x=>String(x.id_cabang)===chosen && String(x.status||'').toUpperCase()!=='NONAKTIF' && String(x.status||'').toUpperCase()!=='HAPUS')) throw new Error('Cabang tidak ditemukan atau tidak aktif.');
  return chosen;
}


/* ---------- OWNER USER MANAGEMENT ---------- */
function listUser_(u, p) {
  requireOwner_(u);
  return {ok:true, users:getRows_('User').map(x => ({
    id_user:x.id_user, nama:x.nama, username:x.username, peran:x.peran,
    id_cabang:x.id_cabang, id_cabang_multi:(String(x.peran||'').toUpperCase()==='ADMIN'?adminCabang_(x):[String(x.id_cabang||'')]), status:x.status, dibuat_pada:x.dibuat_pada
  }))};
}

function saveUser_(u, p) {
  requireOwner_(u);
  const lock = LockService.getScriptLock(); lock.waitLock(15000);
  try {
    const idUser = String(p.id_user || '').trim();
    const nama = String(p.nama || '').trim();
    const username = String(p.username || '').trim().toLowerCase();
    const role = String(p.peran || '').trim().toUpperCase();
    const cabang = String(p.id_cabang || '').trim();
    let cabangMulti=Array.isArray(p.id_cabang_multi)?p.id_cabang_multi.map(x=>String(x||'').trim()).filter(Boolean):[];
    if(role==='ADMIN' && cabang && cabangMulti.indexOf(cabang)<0)cabangMulti.unshift(cabang);
    if(role==='KASIR')cabangMulti=[cabang];
    cabangMulti=Array.from(new Set(cabangMulti));
    const status = String(p.status || 'AKTIF').trim().toUpperCase();
    const password = String(p.password || '');
    if (!nama) throw new Error('Nama wajib diisi.');
    if (!/^[a-z0-9._-]{3,32}$/.test(username)) throw new Error('Username harus 3-32 karakter (huruf kecil, angka, titik, _ atau -).');
    if (['ADMIN','KASIR'].indexOf(role) < 0) throw new Error('Role hanya ADMIN atau KASIR. Owner tidak dapat dibuat melalui API ini.');
    if (['AKTIF','NONAKTIF'].indexOf(status) < 0) throw new Error('Status pengguna tidak valid.');
    if (!cabang || !cabangMulti.length) throw new Error('Minimal satu cabang wajib dipilih.');
    if (cabangMulti.some(id=>!getRows_('Cabang').some(x=>String(x.id_cabang)===id && String(x.status||'').toUpperCase()==='AKTIF'))) throw new Error('Cabang yang dipilih tidak ditemukan atau tidak aktif.');
    const rows = getRows_('User');
    if (rows.some(x => String(x.username).toLowerCase() === username && String(x.id_user) !== idUser)) throw new Error('Username sudah digunakan.');
    if (idUser) {
      const target = rows.find(x => String(x.id_user) === idUser);
      if (!target) throw new Error('Pengguna tidak ditemukan.');
      if (String(target.peran).toUpperCase() === 'OWNER') throw new Error('Akun Owner tidak dapat diubah melalui modul ini.');
      if (target.id_user === u.id_user) throw new Error('Owner tidak dapat mengubah akun sendiri melalui modul ini.');
      const sh = db_().getSheetByName('User');
      const headers = CFG.SHEETS.User, ix = {}; headers.forEach((h,i)=>ix[h]=i);
      const rowNum = rows.findIndex(x=>String(x.id_user)===idUser)+2;
      const row = sh.getRange(rowNum,1,1,headers.length).getValues()[0];
      row[ix.nama]=nama; row[ix.username]=username; row[ix.peran]=role; row[ix.id_cabang]=cabangMulti[0]; row[ix.status]=status; if(ix.id_cabang_multi!==undefined) row[ix.id_cabang_multi]=role==='ADMIN'?JSON.stringify(cabangMulti):JSON.stringify([cabangMulti[0]]);
      if (password) { if (password.length < 6) throw new Error('Password minimal 6 karakter.'); const salt=Utilities.getUuid(); row[ix.salt]=salt; row[ix.password_hash]=hash_(password,salt); }
      sh.getRange(rowNum,1,1,headers.length).setValues([row]);
      bumpUserSessionVersion_(idUser);
      log_(u,'EDIT_USER','User',idUser,'Perubahan data pengguna (sesi perangkat lama dicabut)');
      return {ok:true,id_user:idUser,message:'Pengguna diperbarui. Sesi perangkat lama telah dicabut.'};
    }
    if (password.length < 6) throw new Error('Password wajib minimal 6 karakter.');
    const salt=Utilities.getUuid(), newId=id_('USR');
    append_('User',{id_user:newId,nama:nama,username:username,password_hash:hash_(password,salt),salt:salt,peran:role,id_cabang:cabangMulti[0],status:status,dibuat_pada:now_(),id_cabang_multi:JSON.stringify(role==='ADMIN'?cabangMulti:[cabangMulti[0]])});
    log_(u,'TAMBAH_USER','User',newId,'Pengguna baru dibuat');
    return {ok:true,id_user:newId,message:'Pengguna dibuat.'};
  } finally { lock.releaseLock(); }
}

function resetPasswordUser_(u,p) {
  requireOwner_(u);
  const idUser=String(p.id_user||'').trim(), password=String(p.password||'');
  if (!idUser) throw new Error('ID pengguna wajib diisi.');
  if (password.length < 6) throw new Error('Password minimal 6 karakter.');
  const rows=getRows_('User'), target=rows.find(x=>String(x.id_user)===idUser);
  if (!target) throw new Error('Pengguna tidak ditemukan.');
  if (String(target.peran).toUpperCase()==='OWNER') throw new Error('Reset Owner tidak diizinkan melalui modul ini.');
  const headers=CFG.SHEETS.User, ix={}; headers.forEach((h,i)=>ix[h]=i);
  const rowNum=rows.findIndex(x=>String(x.id_user)===idUser)+2, sh=db_().getSheetByName('User'), row=sh.getRange(rowNum,1,1,headers.length).getValues()[0];
  const salt=Utilities.getUuid(); row[ix.salt]=salt; row[ix.password_hash]=hash_(password,salt); sh.getRange(rowNum,1,1,headers.length).setValues([row]);
  bumpUserSessionVersion_(idUser);
  log_(u,'RESET_PASSWORD_USER','User',idUser,'Password pengguna direset'); return {ok:true,message:'Password berhasil direset.'};
}

function nonaktifkanUser_(u,p) {
  requireOwner_(u);
  const idUser=String(p.id_user||'').trim(); if (!idUser) throw new Error('ID pengguna wajib diisi.');
  const rows=getRows_('User'), target=rows.find(x=>String(x.id_user)===idUser);
  if (!target) throw new Error('Pengguna tidak ditemukan.');
  if (String(target.peran).toUpperCase()==='OWNER') throw new Error('Akun Owner tidak dapat dinonaktifkan melalui modul ini.');
  const headers=CFG.SHEETS.User, ix={}; headers.forEach((h,i)=>ix[h]=i);
  const rowNum=rows.findIndex(x=>String(x.id_user)===idUser)+2, sh=db_().getSheetByName('User'), row=sh.getRange(rowNum,1,1,headers.length).getValues()[0];
  row[ix.status]='NONAKTIF'; sh.getRange(rowNum,1,1,headers.length).setValues([row]);
  bumpUserSessionVersion_(idUser);
  log_(u,'NONAKTIF_USER','User',idUser,'Pengguna dinonaktifkan'); return {ok:true,message:'Pengguna dinonaktifkan.'};
}


/* ---------- WRITE-AHEAD JOURNAL & IDEMPOTENT PER-DETAIL RECOVERY ---------- */
function beginJournal_(tipe, refId, clientId, idCabang, idUser, payloadObj) {
  const id = id_('JRN');
  const waktu = now_();
  append_('Txn_Journal', {
    id_journal: id,
    tipe: tipe,
    ref_id: refId,
    client_id: clientId || '',
    id_cabang: idCabang || '',
    id_user: idUser || '',
    status: 'PENDING',
    payload_json: JSON.stringify(payloadObj),
    dibuat_pada: waktu,
    selesai_pada: '',
    error_msg: ''
  });
  SpreadsheetApp.flush();
  return id;
}

function commitJournal_(idJournal) {
  updateById_('Txn_Journal', 'id_journal', idJournal, {
    status: 'COMMITTED',
    selesai_pada: now_()
  });
  SpreadsheetApp.flush();
}

function findCommittedJournalByClient_(tipe, clientId) {
  if (!clientId) return null;
  return getRows_('Txn_Journal').find(j =>
    String(j.tipe) === String(tipe) &&
    String(j.client_id) === String(clientId) &&
    ['COMMITTED', 'RECOVERED'].indexOf(String(j.status)) >= 0
  ) || null;
}

/**
 * Helper idempoten untuk menyisipkan hanya baris detail yang id_detail-nya belum ada di sheet.
 */
function insertMissingDetailsById_(sheetName, fkField, refId, expectedDetails) {
  if (!Array.isArray(expectedDetails) || !expectedDetails.length) return 0;
  const existingRows = getRows_(sheetName).filter(d => String(d[fkField]) === String(refId));
  const existingIds = {};
  existingRows.forEach(d => {
    const did = String(d.id_detail || '').trim();
    if (did) existingIds[did] = true;
  });
  const missing = expectedDetails.filter(d => {
    const did = String(d.id_detail || '').trim();
    return did && !existingIds[did];
  });
  if (missing.length) {
    appendBatch_(sheetName, missing);
  }
  return missing.length;
}

/**
 * Memulihkan seluruh jurnal PENDING secara idempoten per id_detail.
 * Jika payload rusak atau tipe tidak dikenal, jurnal ditandai CORRUPT agar tidak selesai keliru.
 */
function recoverJournalsInternal_() {
  const journals = getRows_('Txn_Journal').filter(j => String(j.status) === 'PENDING');
  if (!journals.length) return { recovered: 0, corrupt: 0, failed: 0, details: [] };

  let recovered = 0;
  let corrupt = 0;
  let failed = 0;
  const details = [];

  journals.forEach(j => {
    try {
      let p = null;
      try {
        p = JSON.parse(j.payload_json || '');
      } catch (parseErr) {
        throw new Error('CORRUPT_PAYLOAD: JSON payload jurnal tidak valid.');
      }
      if (!p || typeof p !== 'object') {
        throw new Error('CORRUPT_PAYLOAD: Struktur objek payload kosong.');
      }

      const tipe = String(j.tipe || '').trim();
      const refId = String(j.ref_id || '').trim();
      if (!refId) throw new Error('CORRUPT_PAYLOAD: ref_id jurnal kosong.');

      if (tipe === 'TRANSAKSI') {
        if (!p.header || !Array.isArray(p.details) || !p.details.length || !Array.isArray(p.stockTargets)) {
          throw new Error('CORRUPT_PAYLOAD: Payload TRANSAKSI tidak lengkap (header/details/stockTargets).');
        }
        insertMissingDetailsById_('Detail_Transaksi', 'id_transaksi', refId, p.details);
        const existingHdr = getRows_('Transaksi').find(t => String(t.id_transaksi) === refId);
        if (!existingHdr) append_('Transaksi', p.header);
        if (p.stockTargets.length) applyStockTargetsBulk_(p.stockTargets);

      } else if (tipe === 'BATAL_TRANSAKSI') {
        if (!Array.isArray(p.stockTargets)) {
          throw new Error('CORRUPT_PAYLOAD: Payload BATAL_TRANSAKSI tidak memiliki stockTargets.');
        }
        // Validasi transaksi sebelum mutasi stok agar jurnal yang rusak
        // tidak dapat mengubah stok untuk transaksi yang tidak ada.
        const trx = getRows_('Transaksi').find(t => String(t.id_transaksi) === refId);
        if (!trx) throw new Error('CORRUPT_PAYLOAD: Transaksi target pembatalan tidak ditemukan: ' + refId);
        if (p.stockTargets.some(x => !x || !x.id_cabang || !x.id_barang || !Number.isFinite(Number(x.stok)))) {
          throw new Error('CORRUPT_PAYLOAD: stockTargets BATAL_TRANSAKSI tidak valid.');
        }
        if (p.stockTargets.length) applyStockTargetsBulk_(p.stockTargets);
        if (trx.status !== 'DIBATALKAN') {
          updateById_('Transaksi', 'id_transaksi', refId, { status: 'DIBATALKAN' });
        }

      } else if (tipe === 'EDIT_TRANSAKSI') {
        if (!p.header || !Array.isArray(p.details) || !p.details.length || !Array.isArray(p.stockTargets)) {
          throw new Error('CORRUPT_PAYLOAD: Payload EDIT_TRANSAKSI tidak lengkap.');
        }
        replaceDetailTransaksiById_(refId, p.details);
        updateById_('Transaksi', 'id_transaksi', refId, p.header);
        if (p.stockTargets.length) applyStockTargetsBulk_(p.stockTargets);

      } else if (tipe === 'STOK_MASUK') {
        if (!p.header || !Array.isArray(p.details) || !p.details.length || !Array.isArray(p.stockTargets)) {
          throw new Error('CORRUPT_PAYLOAD: Payload STOK_MASUK tidak lengkap.');
        }
        insertMissingDetailsById_('Detail_Stok_Masuk', 'id_masuk', refId, p.details);
        const existingHdr = getRows_('Stok_Masuk').find(t => String(t.id_masuk) === refId);
        if (!existingHdr) append_('Stok_Masuk', p.header);
        if (p.stockTargets.length) applyStockTargetsBulk_(p.stockTargets);

      } else if (tipe === 'RETUR') {
        if (!p.header || !Array.isArray(p.details) || !p.details.length || !Array.isArray(p.stockTargets)) {
          throw new Error('CORRUPT_PAYLOAD: Payload RETUR tidak lengkap.');
        }
        insertMissingDetailsById_('Detail_Retur', 'id_retur', refId, p.details);
        const existingHdr = getRows_('Retur_Barang').find(t => String(t.id_retur) === refId);
        if (!existingHdr) append_('Retur_Barang', p.header);
        if (p.stockTargets.length) applyStockTargetsBulk_(p.stockTargets);

      } else if (tipe === 'TRANSFER') {
        if (!p.header || !Array.isArray(p.details) || !p.details.length || !Array.isArray(p.stockTargets)) {
          throw new Error('CORRUPT_PAYLOAD: Payload TRANSFER tidak lengkap.');
        }
        insertMissingDetailsById_('Detail_Transfer', 'id_transfer', refId, p.details);
        const existingHdr = getRows_('Transfer_Stok').find(t => String(t.id_transfer) === refId);
        if (!existingHdr) append_('Transfer_Stok', p.header);
        if (p.stockTargets.length) applyStockTargetsBulk_(p.stockTargets);

      } else if (tipe === 'IMPORT_BARANG') {
        if (!Array.isArray(p.items) || !Array.isArray(p.importLogs)) throw new Error('CORRUPT_PAYLOAD: Payload IMPORT_BARANG tidak lengkap.');
        const existingIds={}; getRows_('Barang').forEach(b=>{if(b.id_barang)existingIds[String(b.id_barang)]=true;});
        const missing=p.items.filter(b=>b.id_barang&&!existingIds[String(b.id_barang)]);
        if(missing.length)appendBatch_('Barang',missing);
        appendMissingImportLogs_(p.importLogs);
      } else if (tipe === 'IMPORT_PERUBAHAN_BARANG') {
        if (!Array.isArray(p.items) || !Array.isArray(p.importLogs)) throw new Error('CORRUPT_PAYLOAD: Payload IMPORT_PERUBAHAN_BARANG tidak lengkap.');
        p.items.forEach(obj=>{ if(!obj.id_barang)throw new Error('CORRUPT_PAYLOAD: Item perubahan tanpa id_barang.'); upsert_('Barang','id_barang',obj.id_barang,obj); });
        appendMissingImportLogs_(p.importLogs);
      } else if (tipe === 'KOREKSI_STOK' || tipe === 'SAVE_STOK_CABANG' || tipe === 'IMPORT_STOK') {
        if (!Array.isArray(p.stockTargets)) {
          throw new Error('CORRUPT_PAYLOAD: Payload ' + tipe + ' tidak memiliki stockTargets.');
        }
        const seenTargets = {};
        p.stockTargets.forEach((t, i) => {
          if (!t || !String(t.id_cabang || '').trim() || !String(t.id_barang || '').trim() || !Number.isFinite(Number(t.stok)) || Number(t.stok) < 0) {
            throw new Error('CORRUPT_PAYLOAD: stockTargets invalid pada baris ' + (i + 1));
          }
          const key = String(t.id_cabang) + '|' + String(t.id_barang);
          if (seenTargets[key]) throw new Error('CORRUPT_PAYLOAD: stockTargets duplikat: ' + key);
          seenTargets[key] = true;
        });
        if (p.stockTargets.length) applyStockTargetsBulk_(p.stockTargets);
        if (Array.isArray(p.importLogs) && p.importLogs.length) appendMissingImportLogs_(p.importLogs);

      } else {
        throw new Error('CORRUPT_TYPE: Tipe jurnal tidak dikenal: ' + tipe);
      }

      updateById_('Txn_Journal', 'id_journal', j.id_journal, {
        status: 'RECOVERED',
        selesai_pada: now_(),
        error_msg: ''
      });
      recovered++;
      details.push({ id_journal: j.id_journal, tipe: tipe, ref_id: refId, status: 'RECOVERED' });
    } catch (e) {
      const msg = e.message || String(e);
      if (msg.indexOf('CORRUPT_') === 0) {
        corrupt++;
        updateById_('Txn_Journal', 'id_journal', j.id_journal, {
          status: 'CORRUPT',
          selesai_pada: now_(),
          error_msg: msg
        });
        details.push({ id_journal: j.id_journal, tipe: j.tipe, ref_id: j.ref_id, status: 'CORRUPT', error: msg });
      } else {
        failed++;
        updateById_('Txn_Journal', 'id_journal', j.id_journal, {
          error_msg: msg
        });
        details.push({ id_journal: j.id_journal, tipe: j.tipe, ref_id: j.ref_id, status: 'ERROR', error: msg });
      }
    }
  });

  SpreadsheetApp.flush();
  return { recovered: recovered, corrupt: corrupt, failed: failed, details: details };
}

/* ---------- DATA API ---------- */
function bootstrap_(u) {
  const cabang = cabangAllowedList_(u);
  const idCabang = String(u.peran||'').toUpperCase()==='OWNER' ? '' : (String(u.peran||'').toUpperCase()==='ADMIN' ? (u.id_cabang||adminCabang_(u)[0]||'') : u.id_cabang);
  let barang;
  if (u.peran === 'OWNER') {
    const master = getRows_('Barang').filter(x => x.status !== 'HAPUS');
    const stok = getRows_('Stok_Cabang');
    const total = {};
    stok.forEach(x => { const id = String(x.id_barang || ''); if (id) total[id] = (total[id] || 0) + num_(x.stok); });
    barang = master.map(x => Object.assign({}, x, {stok: total[String(x.id_barang)] || 0, id_cabang: '', nama_cabang: ''}));
  } else {
    barang = listBarang_(u, {id_cabang: idCabang}).data;
  }
  return {
    ok: true,
    version: CFG.VERSION,
    server_time: now_(),
    user: u,
    cabang: cabang,
    id_cabang_aktif: idCabang,
    barang: barang,
    supplier: listSupplier_(u).data,
    promo: listPromo_(u, {id_cabang: idCabang}).data
  };
}

function listCabang_(u) {
  const rows = cabangAllowedList_(u);
  return {ok:true,data:rows};
}

function listCabangStok_(u) {
  requireOwner_(u);
  const active = getRows_('Cabang').filter(x => x.status !== 'NONAKTIF' && x.status !== 'HAPUS');
  const ids = {};
  getRows_('Stok_Cabang').forEach(x => { if (String(x.id_cabang || '').trim() && String(x.id_barang || '').trim() && num_(x.stok) > 0) ids[String(x.id_cabang).trim()] = true; });
  return {ok:true,data:active.filter(x => ids[String(x.id_cabang).trim()]).map(x => ({id_cabang:String(x.id_cabang),nama_cabang:String(x.nama_cabang || x.id_cabang)}))};
}

function saveCabang_(u,p) {
  requireOwner_(u);
  p = p || {};
  const nama = String(p.nama_cabang || '').trim();
  if (!nama) throw new Error('Nama cabang wajib diisi.');
  const id = String(p.id_cabang || id_('CBG')).trim();
  const lock = LockService.getScriptLock(); lock.waitLock(25000);
  try {
    const row = {id_cabang:id,nama_cabang:nama,alamat:String(p.alamat||''),telepon:String(p.telepon||''),status:p.status||'AKTIF',dibuat_pada:p.dibuat_pada||now_()};
    upsert_('Cabang','id_cabang',id,row);
    SpreadsheetApp.flush();
    log_(u,'SIMPAN','Cabang',id,nama);
    return {ok:true,id_cabang:id};
  } finally { lock.releaseLock(); }
}

function listBarang_(u,p) {
  p = p || {};
  const cabang = cabangAkses_(u,p.id_cabang || '', false);
  const barang = getRows_('Barang').filter(x => x.status !== 'HAPUS');
  const cabangRows = getRows_('Cabang').filter(x => x.status !== 'NONAKTIF' && x.status !== 'HAPUS');
  const stokRows = getRows_('Stok_Cabang');

 const targetCabang = cabang ? cabangRows.filter(x => String(x.id_cabang) === String(cabang)) :
    (u.peran === 'OWNER' ? cabangRows :
      (u.peran === 'ADMIN' ? cabangRows.filter(x => adminCabang_(u).indexOf(String(x.id_cabang)) >= 0) :
        cabangRows.filter(x => String(x.id_cabang) === String(u.id_cabang))));
  const byKey = {};
  stokRows.forEach(x => {
    const key = String(x.id_cabang) + '|' + String(x.id_barang);
    if (byKey[key]) throw new Error('Duplikasi stok cabang ditemukan untuk '+key+'. Rapikan sheet Stok_Cabang sebelum melanjutkan.');
    byKey[key] = x;
  });

  const result = [];
  barang.forEach(b => {
    targetCabang.forEach(c => {
      const row = byKey[String(c.id_cabang)+'|'+String(b.id_barang)] || {};
      result.push(Object.assign({},b,{
        id_cabang:String(c.id_cabang),
        nama_cabang:String(c.nama_cabang || c.id_cabang),
        stok:row.stok === undefined ? 0 : num_(row.stok),
        lokasi_rak:String(row.lokasi_rak || '')
      }));
    });
  });
  return {ok:true,data:result};
}

function uploadFotoBarang_(u,p) {
  requireAdmin_(u);
  const mime = String(p.mimeType||'').toLowerCase();
  const allowed = ['image/jpeg','image/png','image/webp','image/gif'];
  if (allowed.indexOf(mime) < 0) throw new Error('Format foto harus JPG, PNG, WEBP, atau GIF.');
  const raw = String(p.base64||'').replace(/^data:[^;]+;base64,/,'').replace(/\s/g,'');
  if (!raw) throw new Error('Data foto kosong.');
  const bytes = Utilities.base64Decode(raw);
  if (bytes.length > 5*1024*1024) throw new Error('Ukuran foto maksimal 5 MB.');
  let folder = getFotoFolder_();
  const safeName = String(p.fileName||'foto-barang').replace(/[\\/:*?"<>|#%{}~&]/g,'_').slice(0,100);
  const file = folder.createFile(Utilities.newBlob(bytes,mime,safeName));
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK,DriveApp.Permission.VIEW);
  const url = file.getUrl();
  return {ok:true,url:url,fileId:file.getId(),fileName:file.getName()};
}

function getFotoFolder_() {
  const props = PropertiesService.getScriptProperties();
  const saved = props.getProperty('KPG_FOTO_FOLDER_ID');
  if (saved) {
    try { return DriveApp.getFolderById(saved); } catch(e) { props.deleteProperty('KPG_FOTO_FOLDER_ID'); }
  }
  const folder = DriveApp.createFolder('KasirPosGravion_FotoBarang');
  props.setProperty('KPG_FOTO_FOLDER_ID',folder.getId());
  return folder;
}

function saveLokasiRak_(u,p) {
  requireAdmin_(u);
  const cabang = cabangAkses_(u, String(p.id_cabang||''), true);
  const barang = String(p.id_barang||'').trim();
  if(!barang || !getRows_('Barang').some(x=>String(x.id_barang)===barang && x.status!=='HAPUS')) throw new Error('Barang tidak ditemukan.');
  const lokasi = String(p.lokasi_rak||'').trim();
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    simpanBarisStokCabang_(cabang,barang,{lokasi_rak:lokasi});
    log_(u,'UBAH LOKASI RAK','Stok_Cabang',barang,'Cabang '+cabang+'; lokasi '+(lokasi||'(kosong)'));
  } finally { lock.releaseLock(); }
  return {ok:true,id_cabang:cabang,id_barang:barang,lokasi_rak:lokasi};
}

function saveStokCabang_(u,p) {
  requireAdmin_(u);
  const cabang = cabangAkses_(u, String(p.id_cabang||''), true);
  const clientId = requireClientId_(p, 'saveStokCabang');
  const barang = String(p.id_barang||'').trim();
  if(!barang || !getRows_('Barang').some(x=>String(x.id_barang)===barang&&x.status!=='HAPUS')) {
    throw new Error('Barang tidak ditemukan atau sudah dihapus.');
  }
  const stok = num_(p.stok);
  if(!isFinite(stok)||stok<0||Math.floor(stok)!==stok) throw new Error('Stok harus berupa bilangan bulat nol atau lebih.');
  const lokasi = String(p.lokasi_rak||'').trim();
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    recoverJournalsInternal_();
    const dup = findCommittedJournalByClient_('SAVE_STOK_CABANG', clientId);
    if (dup) return { ok: true, duplicate: true, id_cabang: cabang, id_barang: barang, stok: stok, lokasi_rak: lokasi };

    const stokMap = getStokCabangMap_(cabang);
    const lama = stokMap[barang] !== undefined ? stokMap[barang].stok : 0;
    const targets = [{ id_cabang: cabang, id_barang: barang, stok: stok, lokasi_rak: lokasi }];
    const jId = beginJournal_('SAVE_STOK_CABANG', barang, clientId, cabang, u.id_user, { stockTargets: targets });
    applyStockTargetsBulk_(targets);
    commitJournal_(jId);
    log_(u,'UBAH STOK CABANG','Stok_Cabang',barang,'Cabang '+cabang+'; stok '+lama+' -> '+stok+'; rak '+(lokasi||'(kosong)'));
  } finally { lock.releaseLock(); }
  return {ok:true,id_cabang:cabang,id_barang:barang,stok:stok,lokasi_rak:lokasi};
}

function saveBarang_(u,p) {
  requireOwner_(u);
  p = p || {};
  const nama = String(p.nama_barang||'').trim();
  if (!nama) throw new Error('Nama barang wajib diisi.');
  const id = String(p.id_barang||id_('BRG')).trim();
  const row = {
    id_barang:id,kode_barang:String(p.kode_barang||'').trim(),barcode:String(p.barcode||'').trim(),nama_barang:nama,
    kategori:String(p.kategori||'Umum').trim(),satuan:String(p.satuan||'pcs').trim(),
    id_supplier:String(p.id_supplier||'').trim(),nama_supplier:String(p.nama_supplier||'').trim(),
    harga_beli:num_(p.harga_beli),harga_jual:num_(p.harga_jual),foto:String(p.foto||'').trim(),
    status:p.status||'AKTIF',diubah_pada:now_()
  };
  if (row.harga_beli < 0 || row.harga_jual < 0) throw new Error('Harga tidak boleh negatif.');
  const lock = LockService.getScriptLock(); lock.waitLock(25000);
  try {
    const existing = getRows_('Barang').filter(x => String(x.id_barang) !== id && x.status !== 'HAPUS');
    if (row.kode_barang && existing.some(x => String(x.kode_barang||'').trim().toLowerCase() === row.kode_barang.toLowerCase())) throw new Error('Kode barang sudah digunakan.');
    if (row.barcode && existing.some(x => String(x.barcode||'').trim().toLowerCase() === row.barcode.toLowerCase())) throw new Error('Barcode sudah digunakan.');
    upsert_('Barang','id_barang',id,row);
    SpreadsheetApp.flush();
    log_(u,'SIMPAN','Barang',id,nama);
    return {ok:true,id_barang:id};
  } finally { lock.releaseLock(); }
}

function listSupplier_(u) {
  return {ok:true,data:getRows_('Supplier').filter(x => x.status !== 'HAPUS')};
}

function saveSupplier_(u,p) {
  requireAdmin_(u);
  p = p || {};
  const nama = String(p.nama_supplier||'').trim();
  if (!nama) throw new Error('Nama supplier wajib diisi.');
  const id = String(p.id_supplier||id_('SUP')).trim();
  const lock = LockService.getScriptLock(); lock.waitLock(25000);
  try {
    upsert_('Supplier','id_supplier',id,{id_supplier:id,nama_supplier:nama,telepon:String(p.telepon||''),alamat:String(p.alamat||''),catatan:String(p.catatan||''),status:p.status||'AKTIF',dibuat_pada:p.dibuat_pada||now_()});
    SpreadsheetApp.flush();
    log_(u,'SIMPAN','Supplier',id,nama);
    return {ok:true,id_supplier:id};
  } finally { lock.releaseLock(); }
}

/* ---------- IMPORT & PEMBARUAN BARANG (BULK + JOURNAL + CLIENT_ID) ---------- */
function listBarangIds_(u, p) {
  const barang = getRows_('Barang').filter(x => x.status !== 'HAPUS');
  return {
    ok: true,
    ids: barang.map(x => String(x.id_barang)),
    total: barang.length,
    server_time: now_()
  };
}

function getBarangBelumLokal_(u, p) {
  p = p || {};
  const cabang = cabangAkses_(u, p.id_cabang || '', false);
  const lokalIds = Array.isArray(p.ids) ? p.ids.map(String) : [];
  const lokalSet = {};
  lokalIds.forEach(id => { lokalSet[id] = true; });

  const belumAda = getRows_('Barang').filter(x => x.status !== 'HAPUS' && !lokalSet[String(x.id_barang)]);
  if (!cabang) {
    return { ok: true, data: belumAda, total: belumAda.length, server_time: now_() };
  }

  const stokMap = getStokCabangMap_(cabang);
  const data = belumAda.map(b => {
    const st = stokMap[String(b.id_barang)] || { stok: 0, lokasi_rak: '' };
    return Object.assign({}, b, {
      id_cabang: cabang,
      stok: st.stok,
      lokasi_rak: st.lokasi_rak
    });
  });
  return { ok: true, data: data, total: data.length, server_time: now_() };
}

function importBarangBatch_(u, p) {
  requireOwner_(u);
  const clientId = requireClientId_(p, 'importBarangBatch');
  const rows = Array.isArray(p.rows || p.items) ? (p.rows || p.items) : [];
  if (!rows.length) throw new Error('Data import barang kosong.');
  if (rows.length > CFG.MAX_IMPORT_BATCH) throw new Error('Maksimal ' + CFG.MAX_IMPORT_BATCH + ' baris per batch import. Diterima: ' + rows.length);

  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    recoverJournalsInternal_();
    const dup = findCommittedJournalByClient_('IMPORT_BARANG', clientId);
    if (dup) return { ok: true, duplicate: true, berhasil: 0, gagal: 0, errors: [] };

    const existing = getRows_('Barang');
    const byKode = {}, byBarcode = {};
    existing.forEach(b => {
      if (b.status === 'HAPUS') return;
      const k = String(b.kode_barang || '').trim().toLowerCase(), bc = String(b.barcode || '').trim().toLowerCase();
      if (k) byKode[k] = b; if (bc) byBarcode[bc] = b;
    });
    const waktu = now_(), toInsert = [], logs = [], errors = [];
    rows.forEach((r, idx) => {
      const baris = Number(r.nomor_baris) || idx + 1;
      const nama = String(r.nama_barang || '').trim(), kode = String(r.kode_barang || '').trim(), barcode = String(r.barcode || '').trim();
      const hargaBeli = num_(r.harga_beli), hargaJual = num_(r.harga_jual);
      if (!nama) { errors.push({ baris, error: 'Nama barang wajib diisi.' }); return; }
      if (hargaBeli < 0 || hargaJual < 0) { errors.push({ baris, error: 'Harga beli/jual tidak boleh negatif.' }); return; }
      if (kode && byKode[kode.toLowerCase()]) { errors.push({ baris, error: 'Kode barang sudah ada: ' + kode }); return; }
      if (barcode && byBarcode[barcode.toLowerCase()]) { errors.push({ baris, error: 'Barcode sudah ada: ' + barcode }); return; }
      const id = id_('BRG');
      const obj = { id_barang:id, kode_barang:kode, barcode:barcode, nama_barang:nama, kategori:String(r.kategori||'Umum').trim(), satuan:String(r.satuan||'pcs').trim(), harga_beli:hargaBeli, harga_jual:hargaJual, foto:String(r.foto||'').trim(), status:'AKTIF', diubah_pada:waktu, id_supplier:String(r.id_supplier||'').trim(), nama_supplier:String(r.nama_supplier||'').trim() };
      if (kode) byKode[kode.toLowerCase()] = obj; if (barcode) byBarcode[barcode.toLowerCase()] = obj;
      toInsert.push(obj);
      logs.push({ id_import:id_('IMP'), nomor_baris:baris, tipe:'BARANG_BARU', id_cabang:'', id_barang:id, perubahan_stok:0, id_user:u.id_user, waktu:waktu });
    });
    if (!toInsert.length) return { ok:true, berhasil:0, gagal:errors.length, errors:errors };
    const refId = id_('IMPORT-BRG');
    const journalId = beginJournal_('IMPORT_BARANG', refId, clientId, '', u.id_user, { items:toInsert, importLogs:logs });
    try {
      appendBatch_('Barang', toInsert); appendBatch_('Import_Log', logs); SpreadsheetApp.flush();
      commitJournal_(journalId);
    } catch (writeErr) {
      updateById_('Txn_Journal','id_journal',journalId,{error_msg:String(writeErr.message||writeErr)});
      SpreadsheetApp.flush(); throw writeErr;
    }
    log_(u,'IMPORT BARANG','Barang','', 'Berhasil: '+toInsert.length+', Gagal: '+errors.length);
    return { ok:true, berhasil:toInsert.length, gagal:errors.length, errors:errors };
  } finally { lock.releaseLock(); }
}

function importPerubahanBarangBatch_(u, p) {
  requireOwner_(u);
  const clientId = requireClientId_(p, 'importPerubahanBarangBatch');
  const rows = Array.isArray(p.rows || p.items) ? (p.rows || p.items) : [];
  if (!rows.length) throw new Error('Data import perubahan barang kosong.');
  if (rows.length > CFG.MAX_IMPORT_BATCH) throw new Error('Maksimal ' + CFG.MAX_IMPORT_BATCH + ' baris per batch import. Diterima: ' + rows.length);
  const lock = LockService.getScriptLock(); lock.waitLock(25000);
  try {
    recoverJournalsInternal_();
    const dup = findCommittedJournalByClient_('IMPORT_PERUBAHAN_BARANG', clientId);
    if (dup) return { ok:true, duplicate:true, berhasil:0, gagal:0, errors:[] };
    const sh = db_().getSheetByName('Barang'), headers = CFG.SHEETS.Barang, lastRow = sh.getLastRow();
    const rawValues = lastRow >= 2 ? sh.getRange(2,1,lastRow-1,headers.length).getValues() : [];
    const ix = {}; headers.forEach((h,i)=>ix[h]=i); const indexById={}, indexByKode={};
    rawValues.forEach((r,idx)=>{ if(String(r[ix.status])==='HAPUS') return; indexById[String(r[ix.id_barang])]=idx; const kd=String(r[ix.kode_barang]||'').trim().toLowerCase(); if(kd) indexByKode[kd]=idx; });
    const waktu=now_(), logs=[], errors=[], updates=[];
    rows.forEach((r,idx)=>{
      const baris=Number(r.nomor_baris)||idx+1, id=String(r.id_barang||'').trim(), kode=String(r.kode_barang||'').trim().toLowerCase();
      const targetIdx=id&&indexById[id]!==undefined?indexById[id]:(kode&&indexByKode[kode]!==undefined?indexByKode[kode]:-1);
      if(targetIdx<0){errors.push({baris,error:'Barang tidak ditemukan untuk ID/Kode: '+(id||r.kode_barang||'-')});return;}
      const rowArr=rawValues[targetIdx], hargaBeli=r.harga_beli!==undefined&&r.harga_beli!==''?num_(r.harga_beli):num_(rowArr[ix.harga_beli]), hargaJual=r.harga_jual!==undefined&&r.harga_jual!==''?num_(r.harga_jual):num_(rowArr[ix.harga_jual]);
      if(hargaBeli<0||hargaJual<0){errors.push({baris,error:'Harga beli/jual tidak boleh negatif.'});return;}
      if(r.kode_barang!==undefined&&String(r.kode_barang).trim()!=='')rowArr[ix.kode_barang]=String(r.kode_barang).trim();
      if(r.barcode!==undefined)rowArr[ix.barcode]=String(r.barcode).trim();
      if(r.nama_barang!==undefined&&String(r.nama_barang).trim()!=='')rowArr[ix.nama_barang]=String(r.nama_barang).trim();
      if(r.kategori!==undefined&&String(r.kategori).trim()!=='')rowArr[ix.kategori]=String(r.kategori).trim();
      if(r.satuan!==undefined&&String(r.satuan).trim()!=='')rowArr[ix.satuan]=String(r.satuan).trim();
      rowArr[ix.harga_beli]=hargaBeli; rowArr[ix.harga_jual]=hargaJual;
      if(r.status!==undefined&&String(r.status).trim()!=='')rowArr[ix.status]=String(r.status).trim().toUpperCase();
      if(r.id_supplier!==undefined)rowArr[ix.id_supplier]=String(r.id_supplier).trim(); if(r.nama_supplier!==undefined)rowArr[ix.nama_supplier]=String(r.nama_supplier).trim(); rowArr[ix.diubah_pada]=waktu;
      const obj={}; headers.forEach((h,i)=>obj[h]=rowArr[i]); updates.push(obj);
      logs.push({id_import:id_('IMP'),nomor_baris:baris,tipe:'UBAH_BARANG',id_cabang:'',id_barang:String(rowArr[ix.id_barang]),perubahan_stok:0,id_user:u.id_user,waktu:waktu});
    });
    if(!updates.length) return {ok:true,berhasil:0,gagal:errors.length,errors:errors};
    const refId=id_('IMPORT-UBAH-BRG'), journalId=beginJournal_('IMPORT_PERUBAHAN_BARANG',refId,clientId,'',u.id_user,{items:updates,importLogs:logs});
    try {
      // Apply idempotently by primary key; this also makes recovery safe if interrupted.
      updates.forEach(obj=>upsert_('Barang','id_barang',obj.id_barang,obj));
      appendMissingImportLogs_(logs); SpreadsheetApp.flush(); commitJournal_(journalId);
    } catch(writeErr) { updateById_('Txn_Journal','id_journal',journalId,{error_msg:String(writeErr.message||writeErr)}); SpreadsheetApp.flush(); throw writeErr; }
    log_(u,'IMPORT UBAH BARANG','Barang','', 'Berhasil: '+updates.length+', Gagal: '+errors.length);
    return {ok:true,berhasil:updates.length,gagal:errors.length,errors:errors};
  } finally { lock.releaseLock(); }
}

function appendMissingImportLogs_(logs) {
  if (!Array.isArray(logs) || !logs.length) return;
  const incoming = {};
  logs.forEach((l, i) => {
    if (!l || !String(l.id_import || '').trim()) throw new Error('Import_Log: id_import kosong pada data log ke-' + (i + 1));
    const id = String(l.id_import);
    if (incoming[id]) throw new Error('Import_Log: id_import duplikat dalam payload: ' + id);
    incoming[id] = l;
  });
  const seen = {};
  getRows_('Import_Log').forEach(l => { if (l.id_import) seen[String(l.id_import)] = true; });
  const missing = logs.filter(l => !seen[String(l.id_import)]);
  if (missing.length) appendBatch_('Import_Log', missing);
  SpreadsheetApp.flush();
}

function importStokCabangBatch_(u, p) {
  requireAdmin_(u);
  const clientId = requireClientId_(p, 'importStokCabangBatch');
  const defaultCabang = cabangAkses_(u, p.id_cabang || '', false);
  const rows = Array.isArray(p.rows || p.items) ? (p.rows || p.items) : [];
  if (!rows.length) throw new Error('Data import stok cabang kosong.');
  if (rows.length > CFG.MAX_IMPORT_BATCH) {
    throw new Error('Maksimal ' + CFG.MAX_IMPORT_BATCH + ' baris per batch import. Diterima: ' + rows.length);
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    recoverJournalsInternal_();
    const dup = findCommittedJournalByClient_('IMPORT_STOK', clientId);
    if (dup) return { ok: true, duplicate: true, berhasil: 0, gagal: 0, errors: [] };

    const master = getRows_('Barang').filter(x => x.status !== 'HAPUS');
    const byId = {};
    const byKode = {};
    master.forEach(b => {
      byId[String(b.id_barang)] = b;
      if (String(b.kode_barang || '').trim()) byKode[String(b.kode_barang).trim().toLowerCase()] = b;
    });

    const allStokMap = getAllStokMap_();
    const seenPair = {};
    const waktu = now_();
    const stockTargets = [];
    const logs = [];
    const errors = [];
    let berhasil = 0;

    rows.forEach((r, idx) => {
      const baris = Number(r.nomor_baris) || (idx + 1);
      let cabangBaris = '';
      try {
        cabangBaris = cabangAkses_(u, r.id_cabang || defaultCabang, true);
      } catch (e) {
        errors.push({ baris: baris, error: e.message });
        return;
      }

      const id = String(r.id_barang || '').trim();
      const kode = String(r.kode_barang || '').trim().toLowerCase();
      const brg = id ? byId[id] : (kode ? byKode[kode] : null);
      if (!brg) {
        errors.push({ baris: baris, error: 'Barang tidak ditemukan: ' + (id || r.kode_barang || '-') });
        return;
      }

      const pairKey = cabangBaris + '|' + brg.id_barang;
      if (seenPair[pairKey]) {
        errors.push({ baris: baris, error: 'Duplikasi baris dalam file import untuk cabang ' + cabangBaris + ' & barang ' + brg.id_barang });
        return;
      }
      seenPair[pairKey] = true;

      const stokBaru = num_(r.stok);
      if (!isFinite(stokBaru) || stokBaru < 0 || Math.floor(stokBaru) !== stokBaru) {
        errors.push({ baris: baris, error: 'Stok harus bilangan bulat >= 0.' });
        return;
      }

      const stokLama = allStokMap[pairKey] !== undefined ? allStokMap[pairKey].stok : 0;
      const targetObj = { id_cabang: cabangBaris, id_barang: brg.id_barang, stok: stokBaru };
      if (r.lokasi_rak !== undefined) targetObj.lokasi_rak = String(r.lokasi_rak || '').trim();
      stockTargets.push(targetObj);

      logs.push({
        id_import: id_('IMP'),
        nomor_baris: baris,
        tipe: 'STOK_CABANG',
        id_cabang: cabangBaris,
        id_barang: brg.id_barang,
        perubahan_stok: stokBaru - stokLama,
        id_user: u.id_user,
        waktu: waktu
      });
      berhasil++;
    });

    if (stockTargets.length) {
      const batchRef = id_('IMP-BATCH');
      const jId = beginJournal_('IMPORT_STOK', batchRef, clientId, defaultCabang || 'MULTI', u.id_user, {
        stockTargets: stockTargets,
        importLogs: logs
      });
      applyStockTargetsBulk_(stockTargets);
      appendMissingImportLogs_(logs);
      SpreadsheetApp.flush();
      commitJournal_(jId);
    }

    log_(u, 'IMPORT STOK CABANG', 'Stok_Cabang', defaultCabang || 'MULTI', 'Berhasil: ' + berhasil + ', Gagal: ' + errors.length);
    return { ok: true, berhasil: berhasil, gagal: errors.length, errors: errors };
  } finally {
    lock.releaseLock();
  }
}

/* ---------- PROMO & SINKRONISASI LOCAL-FIRST ---------- */
function listPromo_(u,p) {
  p=p||{};
  const cabang=cabangAkses_(u,p.id_cabang||'',false);
  const rows=getRows_('Promo').filter(x=>x.status!=='HAPUS'&&x.status!=='NONAKTIF');
  const visible=rows.filter(x=>{
    const scope=String(x.id_cabang||'');
    return !!scope && (cabang ? scope===cabang : (u.peran==='OWNER' || (u.peran==='ADMIN' && adminCabang_(u).indexOf(scope)>=0) || scope===String(u.id_cabang)));
  });
  const stok=getRows_('Stok_Cabang');
  const sm={}; stok.forEach(x=>sm[String(x.id_cabang)+'|'+String(x.id_barang)]=num_(x.stok));
  return {ok:true,data:visible.map(x=>Object.assign({},x,{stok:sm[String(x.id_cabang)+'|'+String(x.id_barang)]||0}))};
}

function savePromo_(u,p) {
  requireOwner_(u);
  p = p || {};
  const barang=getRows_('Barang').find(x=>x.id_barang===String(p.id_barang||'')&&x.status!=='HAPUS');
  if(!barang) throw new Error('Barang promo tidak ditemukan.');
  const cabang=String(p.id_cabang||'').trim();
  if(!cabang || !getRows_('Cabang').some(x=>String(x.id_cabang)===cabang&&x.status!=='HAPUS')) throw new Error('Cabang promo wajib dipilih dan harus terdaftar.');
  const tipe=String(p.tipe_promo||'');
  if(['1','3'].indexOf(tipe)<0) throw new Error('Tipe promo yang tersedia adalah 1 (diskon persen) dan 3 (bundling).');
  const min=Math.floor(num_(p.min_qty)); if(min<1) throw new Error('Minimal qty harus minimal 1.');
  const besaran=num_(p.besaran_promo), bundling=num_(p.harga_bundling);
  if(tipe==='1' && (besaran<=0||besaran>100)) throw new Error('Diskon persen harus >0 dan maksimal 100.');
  if(tipe==='3' && bundling<=0) throw new Error('Promo bundling harus memiliki harga bundling.');
  const id=String(p.id_promo||id_('PRM'));
  const lock=LockService.getScriptLock(); lock.waitLock(25000);
  try {
    const existing=getRows_('Promo').find(x=>String(x.id_promo)===id);
    if(existing && String(existing.id_cabang||'')!==cabang) throw new Error('Promo tidak boleh dipindahkan cabang melalui edit. Buat promo baru untuk cabang tujuan.');
    upsert_('Promo','id_promo',id,{id_promo:id,id_barang:barang.id_barang,tipe_promo:tipe,min_qty:min,besaran_promo:besaran,harga_bundling:bundling,status:p.status||'AKTIF',supplier:String(p.supplier||barang.nama_supplier||''),nama_barang:barang.nama_barang,harga_beli:num_(barang.harga_beli),harga_jual:num_(barang.harga_jual),stok:0,diubah_pada:now_(),id_cabang:cabang});
    SpreadsheetApp.flush();
    log_(u,'SIMPAN PROMO','Promo',id,'Cabang '+cabang+'; '+barang.nama_barang);
    return {ok:true,id_promo:id,id_cabang:cabang};
  } finally { lock.releaseLock(); }
}

function syncPull_(u,p) {
  p = p || {};
  const cabang = cabangAkses_(u, p.id_cabang || '', false);
  const sinceMs = toEpochMs_(p.since);

  function changed(rows, field) {
    if (!sinceMs) return rows;
    return rows.filter(x => toEpochMs_(x[field]) >= sinceMs);
  }

  const semuaBarang = getRows_('Barang');
  const barang = changed(semuaBarang.filter(x => x.status !== 'HAPUS'), 'diubah_pada');
  const barang_hapus = changed(semuaBarang.filter(x => x.status === 'HAPUS'), 'diubah_pada').map(x => String(x.id_barang));
  const promo = changed(getRows_('Promo').filter(x => x.status !== 'HAPUS' && (!cabang ? u.peran === 'OWNER' : String(x.id_cabang || '') === String(cabang))), 'diubah_pada');
  const stok = getRows_('Stok_Cabang').filter(x => cabang ? String(x.id_cabang) === String(cabang) : u.peran === 'OWNER');

  return {
    ok: true,
    server_time: now_(),
    cabang: cabang,
    barang: barang,
    barang_hapus: barang_hapus,
    promo: promo,
    stok: stok,
    supplier: getRows_('Supplier').filter(x => x.status !== 'HAPUS'),
    cabang_list: cabangAllowedList_(u)
  };
}

function syncPush_(u,p) {
  const list = Array.isArray(p.transaksi) ? p.transaksi : [];
  const hasil = [];
  let berhasil = 0;
  let gagal = 0;

  list.forEach(t => {
    try {
      const payload = Object.assign({}, t, {
        action: 'simpanTransaksi',
        id_cabang: t.id_cabang || p.id_cabang || ''
      });
      const r = simpanTransaksi_(u, payload);
      if (r && r.ok) {
        berhasil++;
        hasil.push({
          client_id: t.client_id || '',
          ok: true,
          duplicate: !!r.duplicate,
          id_transaksi: r.data && r.data.id_transaksi,
          error: ''
        });
      } else {
        gagal++;
        hasil.push({
          client_id: t.client_id || '',
          ok: false,
          duplicate: false,
          id_transaksi: '',
          error: (r && r.error) || 'Gagal menyimpan transaksi.'
        });
      }
    } catch (e) {
      gagal++;
      hasil.push({
        client_id: t.client_id || '',
        ok: false,
        duplicate: false,
        id_transaksi: '',
        error: e.message || String(e)
      });
    }
  });

  return {
    ok: gagal === 0,
    total: list.length,
    berhasil: berhasil,
    gagal: gagal,
    hasil: hasil,
    server_time: now_()
  };
}

/* ---------- TRANSAKSI (WRITE-AHEAD JOURNAL + BULK STOCK) ---------- */
function verifikasiOwnerOtorisasi_(u, ownerUsername, ownerPassword) {
  if (u && String(u.peran).toUpperCase() === 'OWNER') return u;
  const uname = String(ownerUsername || '').trim().toLowerCase();
  const pw = String(ownerPassword || '');
  if (!uname || !pw) throw new Error('Otorisasi Owner wajib diisi (Username & Password Owner).');
  const owner = getRows_('User').find(x =>
    String(x.username || '').trim().toLowerCase() === uname &&
    String(x.peran || '').trim().toUpperCase() === 'OWNER' &&
    String(x.status || '').trim().toUpperCase() === 'AKTIF'
  );
  if (!owner || hash_(pw, String(owner.salt)) !== String(owner.password_hash)) {
    throw new Error('Username atau password Owner untuk otorisasi retur tidak valid.');
  }
  return owner;
}

/* ---------- TRANSAKSI (WRITE-AHEAD JOURNAL + BULK STOCK) ---------- */
function simpanTransaksi_(u,p) {
  const cabang = cabangAkses_(u, p.id_cabang || '', true);
  const clientId = requireClientId_(p, 'simpanTransaksi');

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    recoverJournalsInternal_();

    const existing = getRows_('Transaksi').find(x => String(x.client_id) === clientId);
    if (existing) {
      const existingItems = getRows_('Detail_Transaksi').filter(d => String(d.id_transaksi) === String(existing.id_transaksi));
      return { ok: true, duplicate: true, data: existing, items: existingItems };
    }

    const items = Array.isArray(p.items) ? p.items : [];
    if (!items.length) throw new Error('Keranjang transaksi kosong.');

    const hasReturItem = items.some(it => num_(it.qty) < 0);
    let authorizer = null;
    if (hasReturItem) {
      authorizer = verifikasiOwnerOtorisasi_(u, p.owner_username, p.owner_password);
    }

    const master = getRows_('Barang').filter(x => String(x.status || '').trim().toUpperCase() === 'AKTIF');
    const masterMap = {};
    master.forEach(b => { masterMap[String(b.id_barang)] = b; });

    const agg = {};
    let subtotal = 0;
    let totalBeli = 0;
    let totalRetur = 0;
    const detail = [];
    const id = id_('TRX');

    items.forEach(it => {
      const qty = num_(it.qty);
      const harga = num_(it.harga);
      const diskonItem = num_(it.diskon_item);
      if (qty === 0 || Math.floor(qty) !== qty || harga < 0 || diskonItem < 0) {
        throw new Error('Qty/harga/diskon barang tidak valid.');
      }
      // Pada qty negatif, diskon_item berarti diskon khusus retur (nilai total untuk qty tersebut).
      const b = masterMap[String(it.id_barang)];
      if (!b) throw new Error('Barang tidak ditemukan/aktif: ' + it.id_barang);

      const kotor = Math.abs(qty) * harga;
      if (diskonItem > kotor) throw new Error('Diskon item/retur melebihi subtotal barang: ' + b.nama_barang);

      agg[b.id_barang] = (agg[b.id_barang] || 0) + qty;
      const nilai = qty > 0 ? Math.max(0, kotor - diskonItem) : -Math.max(0, kotor - diskonItem);
      subtotal += nilai;
      if (qty > 0) totalBeli += nilai;
      else totalRetur += Math.max(0, kotor - diskonItem);

      detail.push({
        id_detail: id_('DTL'),
        id_transaksi: id,
        id_barang: b.id_barang,
        nama_barang: b.nama_barang,
        varian: qty < 0 ? 'Retur (transaksi)' : String(it.varian || ''),
        qty: qty,
        harga: harga,
        diskon_item: diskonItem,
        subtotal: nilai
      });
    });

    if (hasReturItem) {
      if (totalBeli <= 0) throw new Error('Transaksi retur tukar harus disertai pembelian barang pengganti.');
      if (totalBeli < totalRetur) throw new Error('Nilai bersih barang pengganti harus minimal sama dengan nilai retur setelah diskon. Pengembalian uang tidak diperbolehkan.');
    }

    const stokMap = getStokCabangMap_(cabang);
    const stockTargets = [];
    Object.keys(agg).forEach(pid => {
      const st = stokMap[pid] !== undefined ? stokMap[pid].stok : 0;
      if (agg[pid] > 0 && st < agg[pid]) {
        const b = masterMap[pid];
        throw new Error('Stok ' + (b ? b.nama_barang : pid) + ' tidak cukup. Sisa ' + st);
      }
      const stokBaru = st - agg[pid]; // jika agg[pid] negatif (-1), maka st - (-1) = st + 1
      if (stokBaru < 0) throw new Error('Stok akhir tidak boleh negatif.');
      stockTargets.push({ id_cabang: cabang, id_barang: pid, stok: stokBaru });
    });

    if (subtotal < 0) throw new Error('Subtotal transaksi tidak boleh negatif.');
    const diskon = Math.max(0, Math.min(num_(p.diskon), subtotal));
    const total = Math.max(0, subtotal - diskon);
    const metode = String(p.metode_bayar || 'TUNAI').toUpperCase();
    const bayar = num_(p.bayar);
    if (metode === 'TUNAI' && bayar < total) {
      throw new Error('Jumlah bayar tunai kurang dari total transaksi.');
    }
    const kembali = metode === 'TUNAI' ? Math.max(0, bayar - total) : 0;

    const waktu = p.waktu ? normalizeIso_(p.waktu) : now_();
    const noNota = p.no_nota || ('TRX-' + Utilities.formatDate(new Date(), CFG.TIMEZONE, 'yyMMdd-HHmmss'));
    const catatanFinal = hasReturItem
      ? ('[RETUR TUKAR · Otorisasi: ' + authorizer.nama + '] ' + String(p.catatan || '')).trim()
      : String(p.catatan || '');

    const trx = {
      id_transaksi: id,
      no_nota: noNota,
      waktu: waktu,
      id_cabang: cabang,
      id_user: u.id_user,
      nama_kasir: u.nama,
      subtotal: subtotal,
      diskon: diskon,
      total: total,
      metode_bayar: metode,
      bayar: bayar,
      kembali: kembali,
      status: 'SELESAI',
      client_id: clientId,
      catatan: catatanFinal
    };

    const jId = beginJournal_('TRANSAKSI', id, clientId, cabang, u.id_user, {
      header: trx,
      details: detail,
      stockTargets: stockTargets
    });

    appendBatch_('Detail_Transaksi', detail);
    append_('Transaksi', trx);
    applyStockTargetsBulk_(stockTargets);
    commitJournal_(jId);

    log_(u, hasReturItem ? 'SIMPAN_RETUR_TUKAR' : 'SIMPAN', 'Transaksi', id, noNota + (authorizer ? ' (Otorisasi: ' + authorizer.nama + ')' : ''));
    return { ok: true, data: trx, items: detail };
  } finally {
    lock.releaseLock();
  }
}

function riwayatTransaksi_(u, p) {
  p = p || {};
  const cabang = cabangAkses_(u, p.id_cabang || '', false);
  const tglTunggal = String(p.tanggal || '').trim();
  const tglDari = String(p.tanggal_dari || tglTunggal || '').trim();
  const tglSampai = String(p.tanggal_sampai || tglTunggal || '').trim();

  const cabangMap = {};
  getRows_('Cabang').forEach(c => {
    cabangMap[String(c.id_cabang)] = String(c.nama_cabang || c.id_cabang);
  });

  const rows = getRows_('Transaksi').filter(x => {
    if (cabang && String(x.id_cabang) !== String(cabang)) return false;
    const tgl = String(x.waktu || '').slice(0, 10);
    if (tglDari && tgl < tglDari) return false;
    if (tglSampai && tgl > tglSampai) return false;
    return true;
  });

  rows.sort((a, b) => String(b.waktu).localeCompare(String(a.waktu)));
  const sliced = rows.slice(0, Math.min(Number(p.limit) || 300, 1000));

  const idSet = {};
  sliced.forEach(t => { idSet[String(t.id_transaksi)] = true; });

  const detailMap = {};
  getRows_('Detail_Transaksi').forEach(d => {
    const idTrx = String(d.id_transaksi || '');
    if (!idSet[idTrx]) return;
    if (!detailMap[idTrx]) detailMap[idTrx] = [];
    detailMap[idTrx].push({
      pid: String(d.id_barang || ''),
      id_barang: String(d.id_barang || ''),
      nama: String(d.nama_barang || ''),
      nama_barang: String(d.nama_barang || ''),
      varian: String(d.varian || 'Reguler'),
      qty: num_(d.qty),
      harga: num_(d.harga),
      diskon_item: num_(d.diskon_item)
    });
  });

  const data = sliced.map(t => {
    const idTrx = String(t.id_transaksi || '');
    const idCab = String(t.id_cabang || '');
    return Object.assign({}, t, {
      id: idTrx,
      kasir: String(t.nama_kasir || t.id_user || 'Kasir'),
      metode: String(t.metode_bayar || 'TUNAI').toLowerCase(),
      nama_cabang: cabangMap[idCab] || idCab,
      items: detailMap[idTrx] || []
    });
  });

  return { ok: true, data: data };
}

function batalkanTransaksi_(u,p) {
  requireAdmin_(u);
  const clientId = requireClientId_(p, 'batalkanTransaksi');
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    recoverJournalsInternal_();
    const dup = findCommittedJournalByClient_('BATAL_TRANSAKSI', clientId);
    if (dup) return { ok: true, duplicate: true, id_transaksi: dup.ref_id };

    const t = getRows_('Transaksi').find(x => String(x.id_transaksi) === String(p.id_transaksi));
    if (!t) throw new Error('Transaksi tidak ditemukan.');
    if (t.status !== 'SELESAI') throw new Error('Transaksi sudah dibatalkan atau tidak aktif.');
    cabangAkses_(u, t.id_cabang, true);

    const adaRetur = getRows_('Retur_Barang').some(
      r => String(r.id_transaksi) === String(t.id_transaksi) && String(r.status) === 'SELESAI'
    );
    if (adaRetur) {
      throw new Error('Transaksi sudah memiliki riwayat retur dan tidak dapat dibatalkan penuh.');
    }

    const stokMap = getStokCabangMap_(t.id_cabang);
    const agg = {};
    getRows_('Detail_Transaksi').filter(x => String(x.id_transaksi) === String(t.id_transaksi)).forEach(d => {
      agg[d.id_barang] = (agg[d.id_barang] || 0) + num_(d.qty);
    });
    const stockTargets = Object.keys(agg).map(pid => ({
      id_cabang: t.id_cabang,
      id_barang: pid,
      stok: (stokMap[pid] !== undefined ? stokMap[pid].stok : 0) + agg[pid]
    }));

    const jId = beginJournal_('BATAL_TRANSAKSI', t.id_transaksi, clientId, t.id_cabang, u.id_user, {
      stockTargets: stockTargets
    });

    applyStockTargetsBulk_(stockTargets);
    updateById_('Transaksi', 'id_transaksi', t.id_transaksi, { status: 'DIBATALKAN' });
    commitJournal_(jId);

    log_(u, 'BATAL', 'Transaksi', t.id_transaksi, t.no_nota);
    return { ok: true, id_transaksi: t.id_transaksi };
  } finally { lock.releaseLock(); }
}

function replaceDetailTransaksiById_(idTransaksi, newDetails) {
  const sh = db_().getSheetByName('Detail_Transaksi');
  const headers = CFG.SHEETS.Detail_Transaksi;
  const lastRow = sh.getLastRow();
  const kept = [];
  if (lastRow >= 2) {
    const vals = sh.getRange(2, 1, lastRow - 1, headers.length).getValues();
    const idxTrx = headers.indexOf('id_transaksi');
    vals.forEach(r => {
      if (String(r[idxTrx]) !== String(idTransaksi)) kept.push(r);
    });
  }
  const newMatrix = newDetails.map(obj => headers.map(h => obj[h] === undefined ? '' : obj[h]));
  const finalRows = kept.concat(newMatrix);
  if (lastRow >= 2) {
    sh.getRange(2, 1, lastRow - 1, headers.length).clearContent();
  }
  if (finalRows.length) {
    sh.getRange(2, 1, finalRows.length, headers.length).setValues(finalRows);
  }
  SpreadsheetApp.flush();
}

function editTransaksi_(u, p) {
  requireOwner_(u);
  const clientId = requireClientId_(p, 'editTransaksi');
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    recoverJournalsInternal_();
    const dup = findCommittedJournalByClient_('EDIT_TRANSAKSI', clientId);
    if (dup) {
      const trxDup = getRows_('Transaksi').find(x => String(x.id_transaksi) === String(dup.ref_id));
      const itemsDup = getRows_('Detail_Transaksi').filter(d => String(d.id_transaksi) === String(dup.ref_id));
      return { ok: true, duplicate: true, data: trxDup, items: itemsDup };
    }

    const idTrx = String(p.id_transaksi || '').trim();
    const trx = getRows_('Transaksi').find(x => String(x.id_transaksi) === idTrx);
    if (!trx) throw new Error('Transaksi tidak ditemukan.');
    if (String(trx.status) !== 'SELESAI') throw new Error('Transaksi sudah dibatalkan dan tidak dapat diedit.');

    const adaRetur = getRows_('Retur_Barang').some(
      r => String(r.id_transaksi) === idTrx && String(r.status) === 'SELESAI'
    );
    if (adaRetur) throw new Error('Transaksi sudah memiliki dokumen retur dan tidak dapat diedit.');

    const items = Array.isArray(p.items) ? p.items : [];
    if (!items.length) throw new Error('Daftar barang transaksi tidak boleh kosong.');

    const cabang = String(trx.id_cabang);
    const oldDetails = getRows_('Detail_Transaksi').filter(d => String(d.id_transaksi) === idTrx);
    const oldQtyMap = {};
    oldDetails.forEach(d => {
      const pid = String(d.id_barang);
      oldQtyMap[pid] = (oldQtyMap[pid] || 0) + num_(d.qty);
    });

    const master = getRows_('Barang').filter(x => String(x.status || '').trim().toUpperCase() !== 'HAPUS');
    const masterMap = {};
    master.forEach(b => { masterMap[String(b.id_barang)] = b; });

    const newQtyMap = {};
    let subtotal = 0;
    const newDetails = [];

    items.forEach(it => {
      const qty = num_(it.qty);
      const harga = num_(it.harga);
      const diskonItem = num_(it.diskon_item);
      if (qty === 0 || Math.floor(qty) !== qty || harga < 0 || diskonItem < 0) {
        throw new Error('Qty atau harga barang pada edit transaksi tidak valid.');
      }
      const b = masterMap[String(it.id_barang)];
      if (!b) throw new Error('Barang tidak ditemukan: ' + it.id_barang);

      const kotor = Math.abs(qty) * harga;
      if (diskonItem > kotor) throw new Error('Diskon item melebihi subtotal barang.');

      newQtyMap[b.id_barang] = (newQtyMap[b.id_barang] || 0) + qty;
      const nilai = qty > 0 ? Math.max(0, kotor - diskonItem) : -Math.max(0, kotor - diskonItem);
      subtotal += nilai;

      newDetails.push({
        id_detail: id_('DTL'),
        id_transaksi: idTrx,
        id_barang: b.id_barang,
        nama_barang: b.nama_barang,
        varian: qty < 0 ? 'Retur (transaksi)' : String(it.varian || 'Reguler'),
        qty: qty,
        harga: harga,
        diskon_item: diskonItem,
        subtotal: nilai
      });
    });

    if (subtotal < 0) throw new Error('Total transaksi setelah edit tidak boleh minus.');

    const stokMap = getStokCabangMap_(cabang);
    const allPids = Object.assign({}, oldQtyMap, newQtyMap);
    const stockTargets = [];

    Object.keys(allPids).forEach(pid => {
      const oldQ = oldQtyMap[pid] || 0;
      const newQ = newQtyMap[pid] || 0;
      const diff = newQ - oldQ; // positif = butuh stok tambahan; negatif = stok kembali ke gudang
      if (diff === 0) return;
      const currentStok = stokMap[pid] !== undefined ? stokMap[pid].stok : 0;
      const stokSetelah = currentStok - diff;
      if (stokSetelah < 0) {
        const b = masterMap[pid];
        throw new Error('Stok ' + (b ? b.nama_barang : pid) + ' tidak mencukupi untuk perubahan ini (sisa ' + currentStok + ').');
      }
      stockTargets.push({ id_cabang: cabang, id_barang: pid, stok: stokSetelah });
    });

    const diskon = Math.max(0, Math.min(num_(p.diskon !== undefined ? p.diskon : trx.diskon), subtotal));
    const total = Math.max(0, subtotal - diskon);
    const metode = String(p.metode_bayar || trx.metode_bayar || 'TUNAI').toUpperCase();
    const bayar = p.bayar !== undefined ? num_(p.bayar) : (metode === 'TUNAI' ? Math.max(num_(trx.bayar), total) : total);
    if (metode === 'TUNAI' && bayar < total) throw new Error('Jumlah bayar tunai kurang dari total baru.');
    const kembali = metode === 'TUNAI' ? Math.max(0, bayar - total) : 0;
    const catatanBaru = String(p.catatan || '').trim();
    const catatanFinal = catatanBaru
      ? ('[DIEDIT OWNER ' + u.nama + ': ' + catatanBaru + '] ' + String(trx.catatan || '')).trim()
      : String(trx.catatan || '');

    const headerPatch = {
      subtotal: subtotal,
      diskon: diskon,
      total: total,
      metode_bayar: metode,
      bayar: bayar,
      kembali: kembali,
      catatan: catatanFinal
    };

    const jId = beginJournal_('EDIT_TRANSAKSI', idTrx, clientId, cabang, u.id_user, {
      header: headerPatch,
      details: newDetails,
      stockTargets: stockTargets
    });

    replaceDetailTransaksiById_(idTrx, newDetails);
    updateById_('Transaksi', 'id_transaksi', idTrx, headerPatch);
    applyStockTargetsBulk_(stockTargets);
    commitJournal_(jId);

    const updatedTrx = Object.assign({}, trx, headerPatch);
    log_(u, 'EDIT_TRANSAKSI', 'Transaksi', idTrx, (trx.no_nota || idTrx) + ' -> Total ' + total);
    return { ok: true, data: updatedTrx, items: newDetails };
  } finally {
    lock.releaseLock();
  }
}

/* ---------- STOK MASUK / RETUR / TRANSFER / KOREKSI (STRICT CLIENT_ID) ---------- */
function stokMasuk_(u,p) {
  requireAdmin_(u);
  const cabang = cabangAkses_(u, p.id_cabang || '', true);
  const clientId = requireClientId_(p, 'stokMasuk');
  const items = Array.isArray(p.items) ? p.items : [];
  if (!items.length) throw new Error('Detail barang masuk kosong.');
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    recoverJournalsInternal_();
    const existing = getRows_('Stok_Masuk').find(x => String(x.client_id) === clientId);
    if (existing) return { ok: true, duplicate: true, id_masuk: existing.id_masuk, total: num_(existing.total) };

    const master = getRows_('Barang');
    const validated = items.map(x => {
      const b = master.find(z => String(z.id_barang) === String(x.id_barang) && z.status === 'AKTIF');
      const q = num_(x.qty), h = num_(x.harga_beli);
      if (!b) throw new Error('Barang tidak ditemukan/aktif: ' + x.id_barang);
      if (q <= 0 || h < 0) throw new Error('Qty/harga beli tidak valid.');
      return { b: b, qty: q, harga: h };
    });
    const id = id_('IN'), total = validated.reduce((s,x) => s + x.qty * x.harga, 0);
    const details = [];
    const agg = {};
    validated.forEach(x => {
      details.push({ id_detail: id_('DTL'), id_masuk: id, id_barang: x.b.id_barang, nama_barang: x.b.nama_barang, qty: x.qty, harga_beli: x.harga, subtotal: x.qty * x.harga });
      agg[x.b.id_barang] = (agg[x.b.id_barang] || 0) + x.qty;
    });
    const header = { id_masuk: id, no_masuk: p.no_masuk || id, waktu: now_(), id_cabang: cabang, id_supplier: p.id_supplier || '', nama_supplier: p.nama_supplier || '', id_user: u.id_user, total: total, catatan: p.catatan || '', client_id: clientId };
    const stokMap = getStokCabangMap_(cabang);
    const stockTargets = Object.keys(agg).map(pid => ({
      id_cabang: cabang,
      id_barang: pid,
      stok: (stokMap[pid] !== undefined ? stokMap[pid].stok : 0) + agg[pid]
    }));

    const jId = beginJournal_('STOK_MASUK', id, clientId, cabang, u.id_user, {
      header: header,
      details: details,
      stockTargets: stockTargets
    });

    appendBatch_('Detail_Stok_Masuk', details);
    append_('Stok_Masuk', header);
    applyStockTargetsBulk_(stockTargets);
    commitJournal_(jId);

    log_(u, 'STOK MASUK', 'Persediaan', id, 'Penerimaan ' + validated.length + ' baris barang');
    return { ok: true, id_masuk: id, total: total };
  } finally { lock.releaseLock(); }
}

function returBarang_(u,p) {
  requireAdmin_(u);
  const cabang = cabangAkses_(u, p.id_cabang || '', true);
  const clientId = requireClientId_(p, 'returBarang');
  const items = Array.isArray(p.items) ? p.items : [];
  if (!items.length) throw new Error('Item retur kosong.');
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    recoverJournalsInternal_();
    const existing = getRows_('Retur_Barang').find(x => String(x.client_id) === clientId);
    if (existing) return { ok: true, duplicate: true, id_retur: existing.id_retur, total_retur: existing.total_retur };

    const trx = getRows_('Transaksi').find(x => x.id_transaksi === p.id_transaksi && x.id_cabang === cabang && x.status === 'SELESAI');
    if (!trx) throw new Error('Transaksi asal tidak ditemukan/aktif.');
    const asal = getRows_('Detail_Transaksi').filter(d => d.id_transaksi === trx.id_transaksi);
    const returHeaders = getRows_('Retur_Barang').filter(r => r.id_transaksi === trx.id_transaksi && r.status === 'SELESAI');
    const returIds = {}; returHeaders.forEach(r => returIds[r.id_retur] = true);
    const returLama = getRows_('Detail_Retur').filter(d => returIds[d.id_retur]);

    const returnedByProduct = {}; returLama.forEach(r => returnedByProduct[r.id_barang] = (returnedByProduct[r.id_barang] || 0) + num_(r.qty));
    const remaining = asal.map(d => {
      const prior = returnedByProduct[d.id_barang] || 0;
      const consumed = Math.min(prior, num_(d.qty));
      returnedByProduct[d.id_barang] = Math.max(0, prior - consumed);
      return { d: d, sisa: Math.max(0, num_(d.qty) - consumed) };
    });

    const valid = [];
    items.forEach(x => {
      let q = num_(x.qty);
      if (!(q > 0)) throw new Error('Qty retur harus lebih dari 0.');
      const candidates = remaining.filter(z => z.d.id_barang === x.id_barang && z.sisa > 0);
      const available = candidates.reduce((a,z) => a + z.sisa, 0);
      if (!candidates.length) throw new Error('Barang tidak ada pada transaksi asal: ' + x.id_barang);
      if (q > available) throw new Error('Qty retur melebihi sisa barang yang dapat diretur: ' + candidates[0].d.nama_barang);
      candidates.forEach(z => { if (q <= 0) return; const take = Math.min(q, z.sisa); valid.push({ d: z.d, qty: take }); z.sisa -= take; q -= take; });
    });

    const id = id_('RET');
    let total = 0;
    const subtotalLines = asal.reduce((sum,d) => sum + Math.max(0, num_(d.qty) * num_(d.harga) - num_(d.diskon_item)), 0);
    const diskonTrans = num_(trx.diskon);
    const stokTambahan = {};
    const detailReturRows = [];

    valid.forEach(x => {
      const d = x.d, gross = Math.max(0, num_(d.qty) * num_(d.harga) - num_(d.diskon_item));
      const proporsi = diskonTrans > 0 && subtotalLines > 0 ? (diskonTrans * gross / subtotalLines) / Math.max(1, num_(d.qty)) : 0;
      const nilaiSatuan = Math.max(0, (num_(d.qty) * num_(d.harga) - num_(d.diskon_item)) / Math.max(1, num_(d.qty)) - proporsi);
      const nilai = Math.round(nilaiSatuan * x.qty);
      total += nilai;
      detailReturRows.push({ id_detail: id_('DTL'), id_retur: id, id_barang: d.id_barang, nama_barang: d.nama_barang, qty: x.qty, nilai_satuan: num_(d.harga), diskon_proporsional: proporsi, subtotal: nilai });
      stokTambahan[d.id_barang] = (stokTambahan[d.id_barang] || 0) + x.qty;
    });

    const header = { id_retur: id, no_retur: p.no_retur || id, waktu: now_(), id_cabang: cabang, id_transaksi: trx.id_transaksi, id_user: u.id_user, total_retur: total, alasan: p.alasan || '', status: 'SELESAI', client_id: clientId };
    const stokMap = getStokCabangMap_(cabang);
    const stockTargets = Object.keys(stokTambahan).map(pid => ({
      id_cabang: cabang,
      id_barang: pid,
      stok: (stokMap[pid] !== undefined ? stokMap[pid].stok : 0) + stokTambahan[pid]
    }));

    const jId = beginJournal_('RETUR', id, clientId, cabang, u.id_user, {
      header: header,
      details: detailReturRows,
      stockTargets: stockTargets
    });

    appendBatch_('Detail_Retur', detailReturRows);
    append_('Retur_Barang', header);
    applyStockTargetsBulk_(stockTargets);
    commitJournal_(jId);

    log_(u, 'RETUR', 'Retur', id, 'Nilai retur ' + total);
    return { ok: true, id_retur: id, total_retur: total };
  } finally { lock.releaseLock(); }
}

function transferStok_(u,p) {
  requireAdmin_(u);
  const asal = cabangAkses_(u, p.cabang_asal || '', true);
  const tujuan = cabangAkses_(u, p.cabang_tujuan || '', true);
  if (tujuan === asal) {
    throw new Error('Cabang tujuan tidak boleh sama dengan cabang asal.');
  }
  const clientId = requireClientId_(p, 'transferStok');
  const items = Array.isArray(p.items) ? p.items : [];
  if (!items.length) throw new Error('Barang transfer kosong.');
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    recoverJournalsInternal_();
    const existing = getRows_('Transfer_Stok').find(x => String(x.client_id) === clientId);
    if (existing) return { ok: true, duplicate: true, id_transfer: existing.id_transfer };

    const master = getRows_('Barang'), agg = {};
    items.forEach(x => {
      const b = master.find(z => String(z.id_barang) === String(x.id_barang) && z.status === 'AKTIF');
      const q = num_(x.qty);
      if (!b) throw new Error('Barang tidak ditemukan/aktif.');
      if (q <= 0) throw new Error('Qty transfer tidak valid.');
      agg[b.id_barang] = (agg[b.id_barang] || 0) + q;
    });
    const stokAsalMap = getStokCabangMap_(asal);
    const stokTujuanMap = getStokCabangMap_(tujuan);
    const stockTargets = [];
    Object.keys(agg).forEach(pid => {
      const sAsal = stokAsalMap[pid] !== undefined ? stokAsalMap[pid].stok : 0;
      const sTujuan = stokTujuanMap[pid] !== undefined ? stokTujuanMap[pid].stok : 0;
      if (sAsal < agg[pid]) throw new Error('Stok tidak cukup untuk transfer barang ' + pid);
      stockTargets.push({ id_cabang: asal, id_barang: pid, stok: sAsal - agg[pid] });
      stockTargets.push({ id_cabang: tujuan, id_barang: pid, stok: sTujuan + agg[pid] });
    });
    const id = id_('TRF');
    const detailRows = Object.keys(agg).map(pid => {
      const b = master.find(z => String(z.id_barang) === pid);
      return { id_detail: id_('DTL'), id_transfer: id, id_barang: pid, nama_barang: b.nama_barang, qty: agg[pid] };
    });
    const header = { id_transfer: id, no_transfer: p.no_transfer || id, waktu: now_(), cabang_asal: asal, cabang_tujuan: tujuan, id_user: u.id_user, status: 'SELESAI', catatan: p.catatan || '', client_id: clientId };

    const jId = beginJournal_('TRANSFER', id, clientId, asal, u.id_user, {
      header: header,
      details: detailRows,
      stockTargets: stockTargets
    });

    appendBatch_('Detail_Transfer', detailRows);
    append_('Transfer_Stok', header);
    applyStockTargetsBulk_(stockTargets);
    commitJournal_(jId);

    log_(u, 'TRANSFER', 'Stok', id, asal + ' → ' + tujuan);
    return { ok: true, id_transfer: id };
  } finally { lock.releaseLock(); }
}

function koreksiStok_(u,p) {
  requireAdmin_(u);
  const cabang = cabangAkses_(u, p.id_cabang || '', true);
  const clientId = requireClientId_(p, 'koreksiStok');
  const id = String(p.id_barang || '').trim();
  const baru = num_(p.stok_baru);
  if (!String(p.alasan || '').trim()) throw new Error('Alasan koreksi stok wajib diisi.');
  if (!isFinite(baru) || baru < 0 || Math.floor(baru) !== baru) throw new Error('Stok baru harus berupa bilangan bulat nol atau lebih.');
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    recoverJournalsInternal_();
    const dup = findCommittedJournalByClient_('KOREKSI_STOK', clientId);
    if (dup) return { ok: true, duplicate: true, stok_baru: baru };

    if (!getRows_('Barang').some(x => String(x.id_barang) === id && x.status === 'AKTIF')) throw new Error('Barang tidak ditemukan/aktif.');
    const stokMap = getStokCabangMap_(cabang);
    const lama = stokMap[id] !== undefined ? stokMap[id].stok : 0;
    const targets = [{ id_cabang: cabang, id_barang: id, stok: baru }];

    const jId = beginJournal_('KOREKSI_STOK', id, clientId, cabang, u.id_user, { stockTargets: targets });
    applyStockTargetsBulk_(targets);
    commitJournal_(jId);

    log_(u, 'KOREKSI STOK', 'Stok', id, 'Cabang ' + cabang + '; stok ' + lama + ' menjadi ' + baru + '; ' + p.alasan);
    return { ok: true, stok_lama: lama, stok_baru: baru };
  } finally { lock.releaseLock(); }
}

function laporan_(u,p) {
  const cabang = cabangAkses_(u,p.id_cabang||'',false);
  const from = p.dari||'0000-00-00', to = p.sampai||'9999-99-99';

  const trxAktif = getRows_('Transaksi').filter(x =>
    (!cabang || String(x.id_cabang) === cabang) &&
    String(x.status) === 'SELESAI' &&
    String(x.waktu).slice(0,10) >= from &&
    String(x.waktu).slice(0,10) <= to
  );

  const returAktif = getRows_('Retur_Barang').filter(r =>
    (!cabang || String(r.id_cabang) === cabang) &&
    String(r.status) === 'SELESAI' &&
    String(r.waktu).slice(0,10) >= from &&
    String(r.waktu).slice(0,10) <= to
  );

  const omzetKotor = trxAktif.reduce((s,x) => s + num_(x.total), 0);
  const totalRetur = returAktif.reduce((s,r) => s + num_(r.total_retur), 0);
  const trxIds = {};
  trxAktif.forEach(x => { trxIds[String(x.id_transaksi)] = true; });
  const detailTukar = getRows_('Detail_Transaksi').filter(d => trxIds[String(d.id_transaksi)] && num_(d.qty) < 0);
  const returTukarBruto = detailTukar.reduce((s,d) => s + Math.abs(num_(d.qty) * num_(d.harga)), 0);
  const returTukarDiskon = detailTukar.reduce((s,d) => s + num_(d.diskon_item), 0);
  const returTukarNetto = Math.max(0, returTukarBruto - returTukarDiskon);
  const pembayaranTambahanTukar = trxAktif.filter(x => getRows_('Detail_Transaksi').some(d => String(d.id_transaksi) === String(x.id_transaksi) && num_(d.qty) < 0))
    .reduce((s,x) => s + num_(x.total), 0);

  return {
    ok: true,
    transaksi: trxAktif,
    retur: returAktif,
    omzet_kotor: omzetKotor,
    total_retur: totalRetur,
    retur_tukar_bruto: returTukarBruto,
    retur_tukar_diskon: returTukarDiskon,
    retur_tukar_netto: returTukarNetto,
    pembayaran_tambahan_tukar: pembayaranTambahanTukar,
    omzet: Math.max(0, omzetKotor - totalRetur),
    jumlah: trxAktif.length,
    jumlah_retur: returAktif.length
  };
}

function logAktivitas_(u,p) {
  requireOwner_(u);
  return {ok:true,data:getRows_('Log_Aktivitas').slice(-Math.min(Number(p.limit)||200,1000)).reverse()};
}

/* ---------- BASELINE STOK, AUDIT INTEGRITAS & RECOVERY ---------- */
/**
 * Mengatur saldo awal / titik nol (baseline) audit stok.
 * mode = 'snapshot' -> mengambil seluruh Stok_Cabang saat ini sebagai saldo awal audit.
 * mode = 'manual'   -> menerima array p.rows = [{id_cabang, id_barang, stok_awal, catatan}].
 */
function setStokBaseline_(u, p) {
  requireOwner_(u);
  p = p || {};
  const mode = String(p.mode || 'snapshot').toLowerCase();
  const filterCabang = String(p.id_cabang || '').trim();
  const catatan = String(p.catatan || 'Baseline audit stok').trim();

  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    const waktu = now_();
    let entries = [];

    if (mode === 'snapshot') {
      const stokRows = getRows_('Stok_Cabang').filter(s => !filterCabang || String(s.id_cabang) === filterCabang);
      entries = stokRows.map(s => ({
        id_cabang: String(s.id_cabang),
        id_barang: String(s.id_barang),
        stok_awal: num_(s.stok),
        catatan: catatan
      }));
    } else if (mode === 'manual') {
      const rows = Array.isArray(p.rows) ? p.rows : [];
      if (!rows.length) throw new Error('Data rows untuk baseline manual kosong.');
      entries = rows.map(r => {
        const cbg = String(r.id_cabang || filterCabang).trim();
        const brg = String(r.id_barang || '').trim();
        const awal = num_(r.stok_awal);
        if (!cbg || !brg) throw new Error('id_cabang dan id_barang wajib pada setiap baris baseline.');
        if (awal < 0) throw new Error('stok_awal tidak boleh negatif.');
        return { id_cabang: cbg, id_barang: brg, stok_awal: awal, catatan: String(r.catatan || catatan) };
      });
    } else {
      throw new Error('Mode baseline tidak dikenal. Gunakan "snapshot" atau "manual".');
    }

    const sh = db_().getSheetByName('Stok_Baseline');
    const headers = CFG.SHEETS.Stok_Baseline;
    const lastRow = sh.getLastRow();
    const existingVals = lastRow >= 2 ? sh.getRange(2, 1, lastRow - 1, headers.length).getValues() : [];
    const ix = {}; headers.forEach((h, i) => ix[h] = i);

    const rowMap = {};
    existingVals.forEach((r, idx) => {
      const k = String(r[ix.id_cabang]) + '|' + String(r[ix.id_barang]);
      rowMap[k] = idx;
    });

    const toAppend = [];
    let updated = false;

    entries.forEach(e => {
      const k = e.id_cabang + '|' + e.id_barang;
      const idx = rowMap[k];
      if (idx !== undefined && idx >= 0) {
        const row = existingVals[idx];
        row[ix.stok_awal] = e.stok_awal;
        row[ix.waktu_baseline] = waktu;
        row[ix.id_user] = u.id_user;
        row[ix.catatan] = e.catatan;
        updated = true;
      } else {
        rowMap[k] = -1;
        toAppend.push({
          id_baseline: id_('BSL'),
          id_cabang: e.id_cabang,
          id_barang: e.id_barang,
          stok_awal: e.stok_awal,
          waktu_baseline: waktu,
          id_user: u.id_user,
          catatan: e.catatan
        });
      }
    });

    if (updated && existingVals.length) {
      sh.getRange(2, 1, existingVals.length, headers.length).setValues(existingVals);
    }
    if (toAppend.length) {
      appendBatch_('Stok_Baseline', toAppend);
    }
    SpreadsheetApp.flush();

    log_(u, 'SET_BASELINE_STOK', 'Stok_Baseline', filterCabang || 'ALL', 'Mode: ' + mode + ', Total item: ' + entries.length);
    return { ok: true, mode: mode, total_item: entries.length, waktu_baseline: waktu };
  } finally {
    lock.releaseLock();
  }
}

function recoverPending_(u, p) {
  requireOwner_(u);
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    const res = recoverJournalsInternal_();
    log_(u, 'RECOVERY_JURNAL', 'Txn_Journal', '', 'Recovered: ' + res.recovered + ', Corrupt: ' + res.corrupt + ', Failed: ' + res.failed);
    return { ok: true, recovered: res.recovered, corrupt: res.corrupt, failed: res.failed, details: res.details };
  } finally {
    lock.releaseLock();
  }
}

function auditIntegritas_(u, p) {
  requireOwner_(u);
  p = p || {};
  const filterCabang = String(p.id_cabang || '').trim();

  const stokRows = getRows_('Stok_Cabang');
  const duplikatStok = [];
  const stokNegatif = [];
  const aktualMap = {};
  const seenKey = {};

  stokRows.forEach(r => {
    const key = String(r.id_cabang) + '|' + String(r.id_barang);
    if (seenKey[key]) duplikatStok.push({ key: key, id_stok: r.id_stok });
    seenKey[key] = true;
    const st = num_(r.stok);
    if (st < 0) stokNegatif.push({ key: key, stok: st });
    if (!filterCabang || String(r.id_cabang) === filterCabang) {
      aktualMap[key] = st;
    }
  });

  const allJournals = getRows_('Txn_Journal');
  const pendingJournals = allJournals.filter(j => String(j.status) === 'PENDING');
  const corruptJournals = allJournals.filter(j => String(j.status) === 'CORRUPT');
  const unknownJournals = allJournals.filter(j => CFG.VALID_JOURNAL_STATUS.indexOf(String(j.status)) < 0);

  // Muat baseline saldo awal per cabang|barang
  const baselineMap = {};
  const rekonMap = {};
  getRows_('Stok_Baseline').forEach(b => {
    if (filterCabang && String(b.id_cabang) !== filterCabang) return;
    const k = String(b.id_cabang) + '|' + String(b.id_barang);
    const ms = toEpochMs_(b.waktu_baseline);
    baselineMap[k] = { stok_awal: num_(b.stok_awal), waktu_ms: ms };
    rekonMap[k] = num_(b.stok_awal);
  });

  // Hanya hitung mutasi yang terjadi SETELAH waktu_baseline item tersebut (jika ada baseline)
  function addDelta(cbg, brg, delta, docTimeStr) {
    if (!cbg || !brg) return;
    if (filterCabang && String(cbg) !== filterCabang) return;
    const k = String(cbg) + '|' + String(brg);
    const base = baselineMap[k];
    if (base && base.waktu_ms > 0) {
      const docMs = toEpochMs_(docTimeStr);
      if (docMs && docMs <= base.waktu_ms) return;
    }
    rekonMap[k] = (rekonMap[k] || 0) + delta;
  }

  // 1. Stok Masuk (+)
  const masukHeader = {};
  getRows_('Stok_Masuk').forEach(m => {
    masukHeader[String(m.id_masuk)] = { cbg: String(m.id_cabang), waktu: m.waktu };
  });
  getRows_('Detail_Stok_Masuk').forEach(d => {
    const info = masukHeader[String(d.id_masuk)];
    if (info) addDelta(info.cbg, d.id_barang, num_(d.qty), info.waktu);
  });

  // 2. Transaksi Penjualan SELESAI (-)
  const trxHeader = {};
  getRows_('Transaksi').forEach(t => {
    if (String(t.status) === 'SELESAI') {
      trxHeader[String(t.id_transaksi)] = { cbg: String(t.id_cabang), waktu: t.waktu };
    }
  });
  getRows_('Detail_Transaksi').forEach(d => {
    const info = trxHeader[String(d.id_transaksi)];
    if (info) addDelta(info.cbg, d.id_barang, -num_(d.qty), info.waktu);
  });

  // 3. Retur Barang SELESAI (+)
  const returHeader = {};
  getRows_('Retur_Barang').forEach(r => {
    if (String(r.status) === 'SELESAI') {
      returHeader[String(r.id_retur)] = { cbg: String(r.id_cabang), waktu: r.waktu };
    }
  });
  getRows_('Detail_Retur').forEach(d => {
    const info = returHeader[String(d.id_retur)];
    if (info) addDelta(info.cbg, d.id_barang, num_(d.qty), info.waktu);
  });

  // 4. Transfer Stok SELESAI (Asal -, Tujuan +)
  const trfHeader = {};
  getRows_('Transfer_Stok').forEach(t => {
    if (String(t.status) === 'SELESAI') {
      trfHeader[String(t.id_transfer)] = { asal: String(t.cabang_asal), tujuan: String(t.cabang_tujuan), waktu: t.waktu };
    }
  });
  getRows_('Detail_Transfer').forEach(d => {
    const info = trfHeader[String(d.id_transfer)];
    if (info) {
      addDelta(info.asal, d.id_barang, -num_(d.qty), info.waktu);
      addDelta(info.tujuan, d.id_barang, num_(d.qty), info.waktu);
    }
  });

  // 5. Import Stok Cabang (delta tercatat di Import_Log)
  getRows_('Import_Log').forEach(l => {
    if (String(l.tipe) === 'STOK_CABANG') {
      addDelta(l.id_cabang, l.id_barang, num_(l.perubahan_stok), l.waktu);
    }
  });

  // 6. Koreksi Stok Manual dari Log_Aktivitas
  getRows_('Log_Aktivitas').forEach(l => {
    if (String(l.aksi) === 'KOREKSI STOK' || String(l.aksi) === 'UBAH STOK CABANG') {
      const m = String(l.keterangan || '').match(/Cabang\s+([^;]+);\s*stok\s+(-?\d+)\s*(?:menjadi|->)\s*(-?\d+)/i);
      if (m) {
        addDelta(m[1].trim(), l.referensi, Number(m[3]) - Number(m[2]), l.waktu);
      }
    }
  });

  const selisihStok = [];
  const allKeys = Object.assign({}, aktualMap, rekonMap);
  Object.keys(allKeys).forEach(k => {
    const aktual = aktualMap[k] || 0;
    const rekon = rekonMap[k] || 0;
    if (aktual !== rekon) {
      const parts = k.split('|');
      selisihStok.push({
        id_cabang: parts[0],
        id_barang: parts[1],
        memiliki_baseline: !!baselineMap[k],
        stok_baseline: baselineMap[k] ? baselineMap[k].stok_awal : 0,
        stok_aktual: aktual,
        stok_rekonstruksi: rekon,
        selisih: aktual - rekon
      });
    }
  });

  const sehat = !duplikatStok.length && !stokNegatif.length && !pendingJournals.length &&
                !corruptJournals.length && !unknownJournals.length && !selisihStok.length;

  return {
    ok: true,
    sehat: sehat,
    ringkasan: {
      duplikat_stok: duplikatStok.length,
      stok_negatif: stokNegatif.length,
      jurnal_pending: pendingJournals.length,
      jurnal_corrupt: corruptJournals.length,
      jurnal_unknown: unknownJournals.length,
      total_baseline: Object.keys(baselineMap).length,
      selisih_rekonstruksi: selisihStok.length
    },
    duplikat_stok: duplikatStok,
    stok_negatif: stokNegatif,
    jurnal_pending: pendingJournals.map(j => ({ id_journal: j.id_journal, tipe: j.tipe, ref_id: j.ref_id, dibuat_pada: j.dibuat_pada, error_msg: j.error_msg })),
    jurnal_corrupt: corruptJournals.map(j => ({ id_journal: j.id_journal, tipe: j.tipe, ref_id: j.ref_id, dibuat_pada: j.dibuat_pada, error_msg: j.error_msg })),
    jurnal_unknown: unknownJournals.map(j => ({ id_journal: j.id_journal, tipe: j.tipe, status: j.status, ref_id: j.ref_id })),
    selisih_stok: selisihStok
  };
}

function panelAuditOwner_(u, p) {
  requireOwner_(u);
  const audit = auditIntegritas_(u, p);
  const logs = getRows_('Log_Aktivitas');
  const securityLogs = logs.filter(l => ['LOGIN_GAGAL', 'LOGIN_LOCKED', 'RECOVERY_JURNAL', 'SET_BASELINE_STOK', 'KOREKSI STOK', 'BATAL'].indexOf(String(l.aksi)) >= 0)
    .slice(-50)
    .reverse();
  const journals = getRows_('Txn_Journal').slice(-50).reverse().map(j => ({
    id_journal: j.id_journal,
    tipe: j.tipe,
    ref_id: j.ref_id,
    client_id: j.client_id,
    id_cabang: j.id_cabang,
    status: j.status,
    dibuat_pada: j.dibuat_pada,
    selesai_pada: j.selesai_pada,
    error_msg: j.error_msg
  }));

  return {
    ok: true,
    version: CFG.VERSION,
    integritas: audit,
    jurnal_terakhir: journals,
    log_keamanan: securityLogs
  };
}

/* ---------- HELPERS ---------- */
function db_() {
  const id = CFG.SPREADSHEET_ID || PropertiesService.getScriptProperties().getProperty('KPG_DB_ID');
  if (id) return SpreadsheetApp.openById(id);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('Isi CFG.SPREADSHEET_ID atau buat script dari Spreadsheet.');
  return ss;
}

function getRows_(name) {
  const sh = db_().getSheetByName(name);
  if (!sh) throw new Error('Sheet ' + name + ' belum ada. Jalankan setupDatabase().');
  if (sh.getLastRow() < 2) return [];
  const headers = CFG.SHEETS[name];
  const values = sh.getRange(2, 1, sh.getLastRow() - 1, Math.max(sh.getLastColumn(), headers.length)).getValues();
  return values.map(r => {
    const o = {};
    headers.forEach((h, i) => {
      o[h] = r[i] instanceof Date ? Utilities.formatDate(r[i], CFG.TIMEZONE, "yyyy-MM-dd'T'HH:mm:ssXXX") : r[i];
    });
    return o;
  }).filter(o => Object.values(o).some(v => v !== ''));
}

function append_(name, obj) {
  const sh = db_().getSheetByName(name), headers = CFG.SHEETS[name];
  sh.appendRow(headers.map(h => obj[h] === undefined ? '' : obj[h]));
}

function appendBatch_(name, objs) {
  if (!objs || !objs.length) return;
  const sh = db_().getSheetByName(name), headers = CFG.SHEETS[name];
  const matrix = objs.map(obj => headers.map(h => obj[h] === undefined ? '' : obj[h]));
  const startRow = sh.getLastRow() + 1;
  sh.getRange(startRow, 1, matrix.length, headers.length).setValues(matrix);
}

function upsert_(name, key, id, obj) {
  const sh = db_().getSheetByName(name), rows = getRows_(name), i = rows.findIndex(x => String(x[key]) === String(id));
  const vals = CFG.SHEETS[name].map(h => obj[h] === undefined ? '' : obj[h]);
  if (i < 0) sh.appendRow(vals);
  else sh.getRange(i + 2, 1, 1, vals.length).setValues([vals]);
}

function updateById_(name, key, id, patch) {
  const sh = db_().getSheetByName(name), rows = getRows_(name), i = rows.findIndex(x => String(x[key]) === String(id));
  if (i < 0) throw new Error('Data tidak ditemukan.');
  const obj = Object.assign({}, rows[i], patch);
  sh.getRange(i + 2, 1, 1, CFG.SHEETS[name].length).setValues([CFG.SHEETS[name].map(h => obj[h] === undefined ? '' : obj[h])]);
}

function getAllStokMap_() {
  const map = {};
  getRows_('Stok_Cabang').forEach(r => {
    const key = String(r.id_cabang) + '|' + String(r.id_barang);
    if (map[key] !== undefined) {
      throw new Error('Data stok ganda terdeteksi untuk ' + key + '. Rapikan sheet Stok_Cabang terlebih dahulu.');
    }
    map[key] = { stok: num_(r.stok), lokasi_rak: String(r.lokasi_rak || '') };
  });
  return map;
}

function getStokCabangMap_(cabang) {
  const map = {};
  getRows_('Stok_Cabang').forEach(r => {
    if (String(r.id_cabang) === String(cabang)) {
      const pid = String(r.id_barang);
      if (map[pid] !== undefined) {
        throw new Error('Data stok ganda terdeteksi untuk cabang ' + cabang + ' dan barang ' + pid + '. Rapikan sheet Stok_Cabang terlebih dahulu.');
      }
      map[pid] = { stok: num_(r.stok), lokasi_rak: String(r.lokasi_rak || '') };
    }
  });
  return map;
}

function getStok_(cabang, barang) {
  const rows = getRows_('Stok_Cabang').filter(r => String(r.id_cabang) === String(cabang) && String(r.id_barang) === String(barang));
  if (rows.length > 1) throw new Error('Data stok ganda terdeteksi untuk cabang ' + cabang + ' dan barang ' + barang + '. Jalankan audit/perapian data stok sebelum transaksi.');
  return rows.length ? num_(rows[0].stok) : 0;
}

function applyStockTargetsBulk_(targets) {
  if (!targets || !targets.length) return;
  const sh = db_().getSheetByName('Stok_Cabang');
  const headers = CFG.SHEETS.Stok_Cabang;
  const last = sh.getLastRow();
  const values = last >= 2 ? sh.getRange(2, 1, last - 1, headers.length).getValues() : [];
  const ix = {}; headers.forEach((h, i) => ix[h] = i);

  const rowMap = {};
  for (let i = 0; i < values.length; i++) {
    const key = String(values[i][ix.id_cabang] || '') + '|' + String(values[i][ix.id_barang] || '');
    if (rowMap[key] !== undefined) {
      throw new Error('Tidak dapat mengubah stok: ditemukan duplikasi baris pada Stok_Cabang untuk ' + key);
    }
    rowMap[key] = i;
  }

  const waktu = now_();
  const toAppend = [];
  let updatedExisting = false;

  targets.forEach(t => {
    const stokBaru = num_(t.stok);
    if (stokBaru < 0) throw new Error('Stok tidak boleh negatif untuk ' + t.id_cabang + '|' + t.id_barang);
    const key = String(t.id_cabang) + '|' + String(t.id_barang);
    const idx = rowMap[key];

    if (idx !== undefined) {
      const row = values[idx];
      if (!String(row[ix.id_stok] || '')) row[ix.id_stok] = id_('STK');
      row[ix.stok] = stokBaru;
      if (t.lokasi_rak !== undefined) row[ix.lokasi_rak] = String(t.lokasi_rak);
      row[ix.diubah_pada] = waktu;
      updatedExisting = true;
    } else {
      const newObj = {
        id_stok: id_('STK'),
        id_cabang: String(t.id_cabang),
        id_barang: String(t.id_barang),
        stok: stokBaru,
        diubah_pada: waktu,
        lokasi_rak: t.lokasi_rak !== undefined ? String(t.lokasi_rak) : ''
      };
      rowMap[key] = -1;
      toAppend.push(newObj);
    }
  });

  if (updatedExisting && values.length) {
    sh.getRange(2, 1, values.length, headers.length).setValues(values);
  }
  if (toAppend.length) {
    appendBatch_('Stok_Cabang', toAppend);
  }
  SpreadsheetApp.flush();
}

function simpanBarisStokCabang_(cabang, barang, patch) {
  const sh = db_().getSheetByName('Stok_Cabang');
  const headers = CFG.SHEETS.Stok_Cabang;
  const last = sh.getLastRow();
  const values = last >= 2 ? sh.getRange(2, 1, last - 1, headers.length).getValues() : [];
  const ix = {}; headers.forEach((h, i) => ix[h] = i);
  let rowIndex = -1, row = null, matchCount = 0;
  for (let i = 0; i < values.length; i++) {
    if (String(values[i][ix.id_cabang] || '') === String(cabang) &&
        String(values[i][ix.id_barang] || '') === String(barang)) {
      matchCount++;
      if (!row) { rowIndex = i + 2; row = values[i].slice(); }
    }
  }
  if (matchCount > 1) throw new Error('Tidak dapat mengubah stok: ditemukan ' + matchCount + ' baris stok untuk pasangan cabang/barang yang sama. Rapikan data duplikat terlebih dahulu.');
  if (!row) {
    const obj = { id_stok: id_('STK'), id_cabang: cabang, id_barang: barang, stok: 0, diubah_pada: now_(), lokasi_rak: '' };
    Object.keys(patch || {}).forEach(k => obj[k] = patch[k]);
    append_('Stok_Cabang', obj);
    return;
  }
  if (!String(row[ix.id_stok] || '')) row[ix.id_stok] = id_('STK');
  Object.keys(patch || {}).forEach(k => { if (ix[k] !== undefined) row[ix[k]] = patch[k]; });
  row[ix.diubah_pada] = now_();
  sh.getRange(rowIndex, 1, 1, headers.length).setValues([row.slice(0, headers.length)]);
}

function log_(u, aksi, modul, ref, ket) {
  append_('Log_Aktivitas', { id_log: id_('LOG'), waktu: now_(), id_user: u.id_user, nama_user: u.nama, id_cabang: u.id_cabang, aksi: aksi, modul: modul, referensi: ref, keterangan: ket });
}

function id_(prefix) { return prefix + '-' + Utilities.getUuid().replace(/-/g, '').slice(0, 12).toUpperCase(); }
function now_() { return Utilities.formatDate(new Date(), CFG.TIMEZONE, "yyyy-MM-dd'T'HH:mm:ssXXX"); }
function normalizeIso_(val) {
  const ms = toEpochMs_(val);
  return ms ? Utilities.formatDate(new Date(ms), CFG.TIMEZONE, "yyyy-MM-dd'T'HH:mm:ssXXX") : now_();
}
function toEpochMs_(val) {
  if (!val) return 0;
  if (val instanceof Date) return val.getTime();
  const d = new Date(String(val));
  return isNaN(d.getTime()) ? 0 : d.getTime();
}
function num_(v) { const n = Number(v); return isFinite(n) ? n : 0; }
function hash_(value, salt) { return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + '|' + value, Utilities.Charset.UTF_8).map(b => ('0' + (b & 255).toString(16)).slice(-2)).join(''); }
function json_(obj) { return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON); }

function statusBackend() { return { ok: true, app: 'KasirPosGravion', version: CFG.VERSION, time: now_() }; }

function cekSkemaCabangPromo() {
  const sh = db_().getSheetByName('Promo');
  if (!sh) throw new Error('Sheet Promo tidak ditemukan.');
  const last = Math.max(sh.getLastColumn(), 1);
  const headers = sh.getRange(1, 1, 1, last).getValues()[0].map(v => String(v || '').trim());
  const ok = headers.indexOf('id_cabang') >= 0;
  return {
    ok: ok,
    sheet: 'Promo',
    kolom_id_cabang: ok ? 'tersedia' : 'belum ada',
    jumlah_kolom: last,
    pesan: ok ? 'Skema siap untuk promo per cabang.' : 'Jalankan setupDatabase() satu kali untuk menambahkan kolom id_cabang di ujung sheet Promo.'
  };
}

// 1. Export seluruh data master Barang
function handleExportBarangExcel_(user, p) {
  if (!user || String(user.peran || '').toUpperCase() !== 'OWNER') {
    throw new Error('Akses ditolak: khusus OWNER');
  }
  var sh = db_().getSheetByName('Barang');
  var values = sh.getDataRange().getValues();
  if (values.length < 2) return { ok: true, rows: [] };
  var headers = values[0].map(function(h) { return String(h).trim(); });
  var rows = [];
  for (var i = 1; i < values.length; i++) {
    if (!values[i][0]) continue;
    var obj = {};
    for (var c = 0; c < headers.length; c++) {
      obj[headers[c]] = values[i][c];
    }
    rows.push(obj);
  }
  return { ok: true, rows: rows };
}

function backupDataSnapshot_(u, p) {
  requireOwner_(u);
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    recoverJournalsInternal_();
    const sheetsToBackup = [
      'Cabang', 'User', 'Barang', 'Promo', 'Supplier',
      'Stok_Cabang', 'Stok_Baseline',
      'Transaksi', 'Detail_Transaksi',
      'Stok_Masuk', 'Detail_Stok_Masuk',
      'Retur_Barang', 'Detail_Retur',
      'Transfer_Stok', 'Detail_Transfer',
      'Txn_Journal', 'Import_Log'
    ].filter(name => !!CFG.SHEETS[name]);
    const snapshot = {
      app: 'KasirPosGravion',
      version: CFG.VERSION,
      backup_format: 2,
      created_at: now_(),
      created_by: u.id_user,
      sheet_schema: {},
      data: {}
    };
    sheetsToBackup.forEach(name => {
      snapshot.sheet_schema[name] = CFG.SHEETS[name];
      snapshot.data[name] = getRows_(name);
    });
    snapshot.checksum = snapshotChecksum_(snapshot);

    const folder = getBackupFolder_();
    const stamp = Utilities.formatDate(new Date(), CFG.TIMEZONE, 'yyyyMMdd-HHmmss');
    const fileName = 'BACKUP_KPG_' + stamp + '.json';
    const file = folder.createFile(fileName, JSON.stringify(snapshot), MimeType.PLAIN_TEXT);
    try { file.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE); } catch (e) {}
    log_(u, 'BACKUP_DATA', 'System', file.getId(), fileName);
    return { ok: true, file_id: file.getId(), file_name: fileName, created_at: snapshot.created_at, checksum: snapshot.checksum };
  } finally {
    lock.releaseLock();
  }
}

function getRequiredSnapshotSheets_() {
  return [
    'Cabang', 'User', 'Barang', 'Promo', 'Supplier',
    'Stok_Cabang', 'Stok_Baseline',
    'Transaksi', 'Detail_Transaksi',
    'Stok_Masuk', 'Detail_Stok_Masuk',
    'Retur_Barang', 'Detail_Retur',
    'Transfer_Stok', 'Detail_Transfer',
    'Txn_Journal', 'Import_Log'
  ].filter(name => !!CFG.SHEETS[name]);
}

function restoreDataSnapshot_(u, p) {
  requireOwner_(u);
  const startMs = Date.now();
  const fileId = String(p.file_id || '').trim();
  if (!fileId) throw new Error('file_id backup wajib diisi.');
  if (p.konfirmasi_restore !== 'YA_SAYA_PAHAM') {
    throw new Error('Konfirmasi restore wajib diisi ("YA_SAYA_PAHAM").');
  }
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    const file = DriveApp.getFileById(fileId);
    const snapshot = JSON.parse(file.getBlob().getDataAsString());
    validateSnapshot_(snapshot);

    const backupMs = toEpochMs_(snapshot.created_at);
    if (!backupMs || backupMs <= 0) throw new Error('Timestamp backup tidak valid.');
    const latestTrxMs = getRows_('Transaksi').reduce((max, t) => Math.max(max, toEpochMs_(t.waktu)), 0);
    const latestJrnMs = getRows_('Txn_Journal').reduce((max, j) => Math.max(max, toEpochMs_(j.dibuat_pada)), 0);
    const latestLiveMs = Math.max(latestTrxMs, latestJrnMs);
    if (latestLiveMs > backupMs && p.paksa_timpa !== true) {
      throw new Error('Restore dibatalkan otomatis: terdapat transaksi/mutasi yang lebih baru daripada waktu backup (' + snapshot.created_at + '). Gunakan paksa_timpa: true jika benar-benar ingin menimpa.');
    }

    // Simpan backup darurat di folder privat Drive dan salin matriks mentah (raw 2D array) di memori agar hemat RAM & cepat
    const emergency = createSnapshotUnlocked_(u);
    const ss = db_();
    const requiredSheets = getRequiredSnapshotSheets_();
    const liveBackupMatrix = {};

    requiredSheets.forEach(name => {
      const sh = ss.getSheetByName(name);
      if (!sh) throw new Error('Sheet tujuan restore tidak ditemukan: ' + name);
      const lastRow = sh.getLastRow();
      const cols = Math.max(sh.getLastColumn(), CFG.SHEETS[name].length);
      liveBackupMatrix[name] = lastRow >= 2 ? sh.getRange(2, 1, lastRow - 1, cols).getValues() : [];
    });

    // Jaga batas waktu eksekusi GAS (maks 6 menit; batalkan sebelum menulis jika waktu persiapan sudah > 3.5 menit)
    if (Date.now() - startMs > 210000) {
      throw new Error('Restore dibatalkan sebelum menulis data karena waktu persiapan mendekati batas eksekusi server. Backup darurat tetap tersimpan: ' + emergency.file_name);
    }

    try {
      requiredSheets.forEach(name => {
        const sh = ss.getSheetByName(name);
        const headers = CFG.SHEETS[name];
        const rows = snapshot.data[name] || [];
        if (sh.getLastRow() >= 2) {
          sh.getRange(2, 1, sh.getLastRow() - 1, Math.max(sh.getLastColumn(), headers.length)).clearContent();
        }
        if (rows.length > 0) {
          const matrix = rows.map(obj => headers.map(h => obj[h] === undefined ? '' : obj[h]));
          sh.getRange(2, 1, matrix.length, headers.length).setValues(matrix);
        }
      });
      SpreadsheetApp.flush();
    } catch (restoreErr) {
      let rollbackOk = true;
      try {
        requiredSheets.forEach(name => {
          const sh = ss.getSheetByName(name);
          const headers = CFG.SHEETS[name];
          const oldMatrix = liveBackupMatrix[name] || [];
          if (sh.getLastRow() >= 2) {
            sh.getRange(2, 1, sh.getLastRow() - 1, Math.max(sh.getLastColumn(), headers.length)).clearContent();
          }
          if (oldMatrix.length > 0) {
            const trimmedMatrix = oldMatrix.map(r => r.slice(0, headers.length));
            sh.getRange(2, 1, trimmedMatrix.length, headers.length).setValues(trimmedMatrix);
          }
        });
        SpreadsheetApp.flush();
      } catch (rbErr) {
        rollbackOk = false;
      }
      throw new Error(
        'Restore gagal di tengah proses (' + (restoreErr.message || restoreErr) + '). ' +
        (rollbackOk
          ? 'Data berhasil dikembalikan otomatis ke kondisi sebelum restore.'
          : 'Rollback otomatis gagal sebagian! Pulihkan manual dari file darurat: ' + emergency.file_name + ' (ID: ' + emergency.file_id + ').')
      );
    }

    log_(u, 'RESTORE_DATA', 'System', fileId, 'Restore penuh dari ' + file.getName() + '; emergency backup=' + emergency.file_id);
    return {
      ok: true,
      restored_from: file.getName(),
      backup_time: snapshot.created_at,
      sheets_restored: requiredSheets.length,
      emergency_backup_file_id: emergency.file_id
    };
  } finally {
    lock.releaseLock();
  }
}

function snapshotChecksum_(snapshot) {
  const payload = JSON.stringify({ app: snapshot.app, version: snapshot.version, backup_format: snapshot.backup_format, created_at: snapshot.created_at, created_by: snapshot.created_by, sheet_schema: snapshot.sheet_schema, data: snapshot.data });
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, payload, Utilities.Charset.UTF_8);
  return Utilities.base64EncodeWebSafe(digest);
}

function validateSnapshot_(snapshot) {
  if (!snapshot || snapshot.app !== 'KasirPosGravion' || snapshot.backup_format !== 2 || !snapshot.data || !snapshot.sheet_schema) throw new Error('Format file backup tidak valid atau versi backup tidak didukung.');
  if (!snapshot.checksum || snapshotChecksum_(snapshot) !== snapshot.checksum) throw new Error('Checksum backup tidak cocok. File backup rusak atau berubah. Restore dibatalkan.');

  const requiredSheets = getRequiredSnapshotSheets_();
  requiredSheets.forEach(reqName => {
    if (!Object.prototype.hasOwnProperty.call(snapshot.data, reqName) || !Object.prototype.hasOwnProperty.call(snapshot.sheet_schema, reqName)) {
      throw new Error('File backup tidak lengkap: sheet "' + reqName + '" tidak ditemukan. Restore dibatalkan.');
    }
  });

  Object.keys(snapshot.data).forEach(name => {
    if (!CFG.SHEETS[name]) throw new Error('Backup memuat sheet yang tidak dikenal: ' + name);
    if (!Array.isArray(snapshot.data[name])) throw new Error('Format data sheet tidak valid: ' + name);
    const expected = CFG.SHEETS[name];
    const savedSchema = snapshot.sheet_schema[name];
    if (!Array.isArray(savedSchema) || savedSchema.join('|') !== expected.join('|')) throw new Error('Skema sheet berbeda untuk ' + name + '. Restore dibatalkan.');
    snapshot.data[name].forEach((row, i) => {
      if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('Baris backup tidak valid pada ' + name + ', baris ' + (i + 2));
    });
  });
}

function createSnapshotUnlocked_(u) {
  const names = getRequiredSnapshotSheets_();
  const snapshot = { app: 'KasirPosGravion', version: CFG.VERSION, backup_format: 2, created_at: now_(), created_by: u.id_user, sheet_schema: {}, data: {} };
  names.forEach(name => { snapshot.sheet_schema[name] = CFG.SHEETS[name]; snapshot.data[name] = getRows_(name); });
  snapshot.checksum = snapshotChecksum_(snapshot);
  const stamp = Utilities.formatDate(new Date(), CFG.TIMEZONE, 'yyyyMMdd-HHmmss');
  const file = getBackupFolder_().createFile('BACKUP_KPG_EMERGENCY_' + stamp + '.json', JSON.stringify(snapshot), MimeType.PLAIN_TEXT);
  file.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE);
  return { file_id: file.getId(), file_name: file.getName(), created_at: snapshot.created_at };
}

function getBackupFolder_() {
  const props = PropertiesService.getScriptProperties();
  const saved = props.getProperty('KPG_BACKUP_FOLDER_ID');
  let folder = null;
  if (saved) {
    try {
      folder = DriveApp.getFolderById(saved);
    } catch (e) {
      props.deleteProperty('KPG_BACKUP_FOLDER_ID');
    }
  }
  if (!folder) {
    folder = DriveApp.createFolder('KasirPosGravion_Backup');
    props.setProperty('KPG_BACKUP_FOLDER_ID', folder.getId());
  }
  // Pastikan folder backup bersifat privat khusus pemilik (karena memuat data akun & hash password)
  try {
    folder.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE);
  } catch (e) {}
  return folder;
}