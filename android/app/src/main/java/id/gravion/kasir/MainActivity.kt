package id.gravion.kasir

import android.Manifest
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothSocket
import android.annotation.SuppressLint
import android.content.ContentValues
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.MediaStore
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.PermissionRequest
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.activity.ComponentActivity
import androidx.core.content.FileProvider
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.ViewCompat
import java.io.File
import java.io.FileOutputStream
import java.util.Locale
import java.util.UUID
import java.util.concurrent.Executors

class MainActivity : ComponentActivity() {
    private lateinit var webView: WebView
    private lateinit var root: FrameLayout
    private var printWebView: WebView? = null
    private var pendingCameraRequest: PermissionRequest? = null
    private val cameraRequestCode = 4102
    private val bluetoothRequestCode = 4103
    private val bluetoothExecutor = Executors.newSingleThreadExecutor()
    @Volatile private var printerSocket: BluetoothSocket? = null
    private var pendingBluetoothCallback: String? = null
    private val sppUuid: UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB")
    private val appUrl = "https://virionbookstore.github.io/KasirPosGravion/"
    private val appHost = "virionbookstore.github.io"

    private inner class AndroidBridge {
        @JavascriptInterface
        fun onPageChanged(page: String) { }

        @JavascriptInterface
        fun selectBluetoothPrinter(callbackId: String) {
            runOnUiThread {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
                    checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED) {
                    pendingBluetoothCallback = callbackId
                    requestPermissions(arrayOf(Manifest.permission.BLUETOOTH_CONNECT), bluetoothRequestCode)
                } else showPairedBluetoothPrinters(callbackId)
            }
        }

        @JavascriptInterface
        fun writeBluetoothData(base64: String, callbackId: String) {
            bluetoothExecutor.execute {
                try {
                    val socket = printerSocket ?: throw IllegalStateException("Printer belum terhubung")
                    val bytes = android.util.Base64.decode(base64, android.util.Base64.DEFAULT)
                    val output = socket.outputStream
                    var offset = 0
                    while (offset < bytes.size) {
                        val end = minOf(offset + 512, bytes.size)
                        output.write(bytes, offset, end - offset)
                        output.flush()
                        offset = end
                    }
                    postBluetoothResult(callbackId, true, "Data struk terkirim")
                } catch (e: Exception) {
                    postBluetoothResult(callbackId, false, e.message ?: "Gagal mengirim data ke printer")
                }
            }
        }

        @JavascriptInterface
        fun saveReceiptImage(dataUrl: String, fileName: String) {
            try {
                val bytes = decodePng(dataUrl)
                val safeName = safeFileName(fileName)
                val values = ContentValues().apply {
                    put(MediaStore.Images.Media.DISPLAY_NAME, safeName)
                    put(MediaStore.Images.Media.MIME_TYPE, "image/png")
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        put(MediaStore.Images.Media.RELATIVE_PATH, "Pictures/Gravion")
                        put(MediaStore.Images.Media.IS_PENDING, 1)
                    }
                }
                val resolver = contentResolver
                val collection = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q)
                    MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
                else MediaStore.Images.Media.EXTERNAL_CONTENT_URI
                val uri = resolver.insert(collection, values)
                    ?: throw IllegalStateException("Tidak dapat membuat file di Galeri")
                resolver.openOutputStream(uri)?.use { it.write(bytes) }
                    ?: throw IllegalStateException("Tidak dapat menulis gambar")
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    val done = ContentValues().apply { put(MediaStore.Images.Media.IS_PENDING, 0) }
                    resolver.update(uri, done, null, null)
                }
                runOnUiThread { Toast.makeText(this@MainActivity, "Struk tersimpan di Galeri > Gravion", Toast.LENGTH_LONG).show() }
            } catch (e: Exception) {
                runOnUiThread { Toast.makeText(this@MainActivity, "Gagal menyimpan struk: ${e.message}", Toast.LENGTH_LONG).show() }
            }
        }

        @JavascriptInterface
        fun shareReceiptImage(dataUrl: String, fileName: String, caption: String) {
            shareReceipt(dataUrl, fileName, caption, null)
        }

        @JavascriptInterface
        fun sendReceiptToWhatsApp(dataUrl: String, fileName: String, phoneNumber: String, caption: String) {
            val phone = normalizeWhatsAppNumber(phoneNumber)
            if (phone.length !in 10..15) {
                runOnUiThread { Toast.makeText(this@MainActivity, "Nomor WhatsApp tidak valid. Gunakan kode negara, contoh 62812xxxx.", Toast.LENGTH_LONG).show() }
                return
            }
            shareReceipt(dataUrl, fileName, caption, phone)
        }

        private fun shareReceipt(dataUrl: String, fileName: String, caption: String, phone: String?) {
            try {
                val bytes = decodePng(dataUrl)
                val dir = File(cacheDir, "shared_receipts").apply { mkdirs() }
                val file = File(dir, safeFileName(fileName))
                FileOutputStream(file).use { it.write(bytes) }
                val uri = FileProvider.getUriForFile(this@MainActivity, "$packageName.fileprovider", file)
                val send = Intent(Intent.ACTION_SEND).apply {
                    type = "image/png"
                    putExtra(Intent.EXTRA_STREAM, uri)
                    if (caption.isNotBlank()) putExtra(Intent.EXTRA_TEXT, caption)
                    clipData = android.content.ClipData.newUri(contentResolver, "Gambar struk", uri)
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
                runOnUiThread {
                    if (phone != null) {
                        // WhatsApp's Android share intent supports a JID for a direct chat.
                        val direct = Intent(send).apply {
                            setPackage("com.whatsapp")
                            putExtra("jid", "$phone@s.whatsapp.net")
                        }
                        try {
                            startActivity(direct)
                        } catch (_: Exception) {
                            Toast.makeText(this@MainActivity, "Tidak dapat membuka chat langsung. Pilih WhatsApp dari menu berbagi.", Toast.LENGTH_LONG).show()
                            startActivity(Intent.createChooser(send, "Kirim gambar struk"))
                        }
                    } else {
                        startActivity(Intent.createChooser(send, "Bagikan gambar struk"))
                    }
                }
            } catch (e: Exception) {
                runOnUiThread { Toast.makeText(this@MainActivity, "Gagal membagikan struk: ${e.message}", Toast.LENGTH_LONG).show() }
            }
        }

        private fun normalizeWhatsAppNumber(raw: String): String {
            var digits = raw.filter { it.isDigit() }
            if (digits.startsWith("00")) digits = digits.drop(2)
            if (digits.startsWith("0")) digits = "62" + digits.drop(1)
            return digits
        }
    }

    private fun postBluetoothResult(callbackId: String, ok: Boolean, message: String) {
        val id = org.json.JSONObject.quote(callbackId)
        val msg = org.json.JSONObject.quote(message)
        runOnUiThread {
            if (this::webView.isInitialized) {
                webView.evaluateJavascript("window.__gravionBluetoothResult && window.__gravionBluetoothResult($id,$ok,$msg);", null)
            }
        }
    }

    @SuppressLint("MissingPermission")
    private fun showPairedBluetoothPrinters(callbackId: String) {
        try {
            val manager = getSystemService(BLUETOOTH_SERVICE) as BluetoothManager
            val adapter: BluetoothAdapter = manager.adapter ?: throw IllegalStateException("Bluetooth tidak tersedia di perangkat ini")
            if (!adapter.isEnabled) throw IllegalStateException("Aktifkan Bluetooth HP terlebih dahulu")
            val devices = adapter.bondedDevices.toList().sortedBy { it.name ?: it.address }
            if (devices.isEmpty()) throw IllegalStateException("Belum ada printer yang dipasangkan. Pasangkan RPP02N melalui Pengaturan Bluetooth HP terlebih dahulu.")
            val labels = devices.map { "${it.name ?: "Perangkat Bluetooth"} — ${it.address}" }.toTypedArray()
            AlertDialog.Builder(this)
                .setTitle("Pilih printer Bluetooth")
                .setItems(labels) { _, which ->
                    val device = devices[which]
                    Toast.makeText(this, "Menghubungkan ke ${device.name ?: device.address}…", Toast.LENGTH_SHORT).show()
                    bluetoothExecutor.execute {
                        try {
                            printerSocket?.close()
                            val socket = device.createRfcommSocketToServiceRecord(sppUuid)
                            socket.connect()
                            printerSocket = socket
                            postBluetoothResult(callbackId, true, device.name ?: device.address)
                        } catch (e: Exception) {
                            printerSocket = null
                            postBluetoothResult(callbackId, false, "Gagal menghubungkan printer: ${e.message}")
                        }
                    }
                }
                .setNegativeButton("Batal") { _, _ -> postBluetoothResult(callbackId, false, "Pemilihan printer dibatalkan") }
                .show()
        } catch (e: Exception) {
            postBluetoothResult(callbackId, false, e.message ?: "Bluetooth tidak dapat digunakan")
        }
    }

    private fun decodePng(dataUrl: String): ByteArray {
        val encoded = dataUrl.substringAfter("base64,", "")
        require(encoded.isNotBlank()) { "Data gambar tidak valid" }
        return android.util.Base64.decode(encoded, android.util.Base64.DEFAULT)
    }

    private fun safeFileName(value: String): String {
        val cleaned = value.replace(Regex("[^A-Za-z0-9._-]"), "_").take(80)
        return (if (cleaned.endsWith(".png", true)) cleaned else "$cleaned.png")
            .ifBlank { "Struk-Gravion.png" }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebView(view: WebView) {
        view.settings.javaScriptEnabled = true
        view.settings.domStorageEnabled = true
        view.settings.databaseEnabled = true
        view.settings.loadsImagesAutomatically = true
        view.settings.javaScriptCanOpenWindowsAutomatically = true
        view.settings.setSupportMultipleWindows(true)
        view.addJavascriptInterface(AndroidBridge(), "GravionAndroid")
        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(view, true)
        view.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val uri = request.url
                return uri.scheme != "https" || uri.host != appHost
            }
            override fun onPageFinished(view: WebView, url: String) {
                super.onPageFinished(view, url)
                if (view === webView && Uri.parse(url).host == appHost) installPageObserver(view)
            }
        }
    }

    private fun installPageObserver(view: WebView) {
        val script = """
            (function() {
              if (window.__gravionAndroidHooksInstalled) return;
              // Web Bluetooth compatibility layer backed by Android Bluetooth Classic (SPP).
              if (window.GravionAndroid && !navigator.bluetooth) {
                var btSeq = 0, btPending = {};
                window.__gravionBluetoothResult = function(id, ok, value) {
                  var p = btPending[id];
                  if (!p) return;
                  delete btPending[id];
                  if (ok) p.resolve(value); else p.reject(new Error(value || 'Operasi Bluetooth gagal'));
                };
                function nativeCall(method, payload) {
                  return new Promise(function(resolve, reject) {
                    var id = 'bt-' + (++btSeq);
                    btPending[id] = { resolve: resolve, reject: reject };
                    try { window.GravionAndroid[method](payload || id, payload ? id : undefined); }
                    catch (e) { delete btPending[id]; reject(e); }
                  });
                }
                var fakeCharacteristic = {
                  properties: { write: true, writeWithoutResponse: true },
                  writeValue: function(value) { return this.writeValueWithoutResponse(value); },
                  writeValueWithoutResponse: function(value) {
                    var bytes = value instanceof ArrayBuffer ? new Uint8Array(value) : new Uint8Array(value.buffer || value);
                    var binary = '';
                    for (var i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
                    var encoded = btoa(binary);
                    return new Promise(function(resolve, reject) {
                      var id = 'bt-' + (++btSeq);
                      btPending[id] = { resolve: resolve, reject: reject };
                      try { window.GravionAndroid.writeBluetoothData(encoded, id); }
                      catch (e) { delete btPending[id]; reject(e); }
                    });
                  }
                };
                var fakeDevice = null;
                var fakeService = { getCharacteristics: function() { return Promise.resolve([fakeCharacteristic]); } };
                var fakeServer = { getPrimaryServices: function() { return Promise.resolve([fakeService]); } };
                var bluetoothCompat = {
                  requestDevice: function() {
                    return new Promise(function(resolve, reject) {
                      var id = 'bt-' + (++btSeq);
                      btPending[id] = { resolve: function(name) {
                        fakeDevice = { name: name, gatt: {
                          connect: function() { return Promise.resolve(fakeServer); },
                          disconnect: function() {}
                        }};
                        resolve(fakeDevice);
                      }, reject: reject };
                      try { window.GravionAndroid.selectBluetoothPrinter(id); }
                      catch (e) { delete btPending[id]; reject(e); }
                    });
                  }
                };
                try { Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: bluetoothCompat }); }
                catch (e) { navigator.bluetooth = bluetoothCompat; }
              }
              window.__gravionAndroidHooksInstalled = true;
              window.__gravionReceiptDataUrl = '';
              window.__gravionReceiptName = 'Struk-Gravion.png';
              function captureReceipt() {
                document.querySelectorAll('img').forEach(function(img) {
                  var src = img.getAttribute('src') || '';
                  if (src.indexOf('data:image/png;base64,') === 0) {
                    window.__gravionReceiptDataUrl = src;
                    var alt = img.getAttribute('alt') || 'Struk-Gravion';
                    window.__gravionReceiptName = alt.replace(/^Gambar /i, '').replace(/^Struk /i, 'Struk-') + '.png';
                  }
                });
              }
              document.addEventListener('click', function(e) {
                var el = e.target && e.target.closest ? e.target.closest('button') : null;
                if (!el) return;
                var id = el.id || '';
                if (id !== 'btnUnduhStrukImg' && id !== 'btnKirimWaSekarang') return;
                captureReceipt();
                var data = window.__gravionReceiptDataUrl;
                if (!data || !window.GravionAndroid) return;
                e.preventDefault();
                e.stopPropagation();
                e.stopImmediatePropagation();
                var name = window.__gravionReceiptName || 'Struk-Gravion.png';
                if (id === 'btnUnduhStrukImg') {
                  window.GravionAndroid.saveReceiptImage(data, name);
                } else {
                  var phone = document.getElementById('waNoHp');
                  var number = phone && phone.value ? phone.value.trim() : '';
                  var caption = 'Struk transaksi Gravion';
                  if (id === 'btnKirimWaSekarang') {
                    if (!number) {
                      alert('Masukkan nomor WhatsApp terlebih dahulu.');
                      return;
                    }
                    window.GravionAndroid.sendReceiptToWhatsApp(data, name, number, caption);
                  } else {
                    window.GravionAndroid.shareReceiptImage(data, name, caption);
                  }
                }
              }, true);
              var observer = new MutationObserver(captureReceipt);
              observer.observe(document.documentElement, {subtree:true, childList:true, attributes:true, attributeFilter:['src']});
              captureReceipt();
              function report() {
                var active = document.querySelector('.nav.aktif[data-hal]');
                var page = active ? active.getAttribute('data-hal') : 'kasir';
                if (window.GravionAndroid) window.GravionAndroid.onPageChanged(page);
              }
              document.addEventListener('click', function(e) {
                var nav = e.target && e.target.closest ? e.target.closest('.nav[data-hal]') : null;
                if (nav) setTimeout(report, 80);
              }, true);
              var app = document.getElementById('aplikasi') || document.body;
              new MutationObserver(report).observe(app, {subtree:true, attributes:true, attributeFilter:['class']});
              report();
            })();
        """.trimIndent()
        view.evaluateJavascript(script, null)
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        window.statusBarColor = Color.rgb(18, 24, 32)
        window.navigationBarColor = Color.rgb(18, 24, 32)
        WindowCompat.getInsetsController(window, window.decorView).isAppearanceLightStatusBars = false
        root = FrameLayout(this)
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }
        webView = WebView(this)
        configureWebView(webView)
        webView.webChromeClient = createMainChromeClient()
        root.addView(webView, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        setContentView(root)
        ViewCompat.requestApplyInsets(root)
        if (savedInstanceState == null) webView.loadUrl(appUrl) else webView.restoreState(savedInstanceState)
    }

    private fun createMainChromeClient(): WebChromeClient = object : WebChromeClient() {
        override fun onPermissionRequest(request: PermissionRequest) {
            runOnUiThread {
                val allowed = request.resources.filter { it == PermissionRequest.RESOURCE_VIDEO_CAPTURE }
                if (request.origin.host != appHost || allowed.isEmpty()) request.deny()
                else if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) request.grant(allowed.toTypedArray())
                else {
                    pendingCameraRequest?.deny()
                    pendingCameraRequest = request
                    requestPermissions(arrayOf(Manifest.permission.CAMERA), cameraRequestCode)
                }
            }
        }
        override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: android.os.Message): Boolean {
            if (printWebView != null) closePrintWindow()
            val child = WebView(this@MainActivity)
            configureWebView(child)
            child.webChromeClient = object : WebChromeClient() {
                override fun onCloseWindow(window: WebView) { closePrintWindow() }
            }
            printWebView = child
            root.addView(child, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            child.bringToFront()
            (resultMsg.obj as WebView.WebViewTransport).webView = child
            resultMsg.sendToTarget()
            return true
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == bluetoothRequestCode) {
            val callback = pendingBluetoothCallback
            pendingBluetoothCallback = null
            if (callback != null) {
                if (grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED) showPairedBluetoothPrinters(callback)
                else postBluetoothResult(callback, false, "Izin Bluetooth diperlukan untuk menghubungkan printer")
            }
            return
        }
        if (requestCode == cameraRequestCode) {
            val request = pendingCameraRequest
            pendingCameraRequest = null
            if (request != null) {
                if (grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED) request.grant(arrayOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE))
                else request.deny()
            }
        }
    }

    private fun closePrintWindow() {
        val child = printWebView ?: return
        printWebView = null
        root.removeView(child)
        child.stopLoading()
        child.destroy()
        webView.visibility = View.VISIBLE
    }

    override fun onSaveInstanceState(outState: Bundle) {
        webView.saveState(outState)
        super.onSaveInstanceState(outState)
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        val child = printWebView
        if (child != null) {
            if (child.canGoBack()) child.goBack() else closePrintWindow()
            return
        }
        if (this::webView.isInitialized && webView.canGoBack()) webView.goBack() else super.onBackPressed()
    }

    override fun onDestroy() {
        try { printerSocket?.close() } catch (_: Exception) { }
        bluetoothExecutor.shutdown()
        printWebView?.let { root.removeView(it); it.destroy(); printWebView = null }
        if (this::webView.isInitialized) webView.destroy()
        super.onDestroy()
    }
}
