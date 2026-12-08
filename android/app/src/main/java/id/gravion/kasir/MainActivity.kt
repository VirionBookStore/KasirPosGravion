package id.gravion.kasir

import android.Manifest
import android.annotation.SuppressLint
import android.content.pm.PackageManager
import android.graphics.Color
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.PermissionRequest
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.ViewCompat

class MainActivity : ComponentActivity() {
    private lateinit var webView: WebView
    private lateinit var root: FrameLayout
    private lateinit var backButton: Button
    private var printWebView: WebView? = null
    private var pendingCameraRequest: PermissionRequest? = null
    private val cameraRequestCode = 4102
    private var activePage: String = "kasir"
    private val appUrl = "https://raw.githack.com/VirionBookStore/KasirPosGravion/android-apk-build/index.html"
    private val appHost = "raw.githack.com"

    private inner class AndroidBridge {
        @JavascriptInterface
        fun onPageChanged(page: String) {
            runOnUiThread {
                activePage = page
                updateBackButton()
            }
        }
    }

    private fun updateBackButton() {
        if (!this::backButton.isInitialized) return
        backButton.visibility =
            if (printWebView != null) View.VISIBLE else View.GONE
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
            override fun shouldOverrideUrlLoading(
                view: WebView,
                request: WebResourceRequest
            ): Boolean {
                val uri = request.url
                return uri.scheme != "https" || uri.host != appHost
            }

            override fun onPageFinished(view: WebView, url: String) {
                super.onPageFinished(view, url)
                if (view === webView) installPageObserver(view)
            }
        }
    }

    private fun installPageObserver(view: WebView) {
        val script = """
            (function() {
              if (window.__gravionAndroidNavInstalled) return;
              window.__gravionAndroidNavInstalled = true;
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
              new MutationObserver(report).observe(app, {
                subtree: true, attributes: true, attributeFilter: ['class']
              });
              report();
            })();
        """.trimIndent()
        view.evaluateJavascript(script, null)
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        // Beri ruang aman untuk status bar, notch, dan navigation bar Android.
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
        root.addView(webView, FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        ))

        backButton = Button(this).apply {
            text = "‹  Kembali"
            isAllCaps = false
            textSize = 14f
            setTextColor(Color.WHITE)
            setBackgroundColor(Color.rgb(31, 95, 63))
            elevation = 10f
            visibility = View.GONE
            setOnClickListener {
                val child = printWebView
                if (child != null) {
                    if (child.canGoBack()) child.goBack() else closePrintWindow()
                } else {
                    webView.evaluateJavascript(
                        "document.querySelector('.nav[data-hal=\\\"kasir\\\"]')?.click();",
                        null
                    )
                }
            }
        }
        val buttonParams = FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT,
            ViewGroup.LayoutParams.WRAP_CONTENT,
            Gravity.BOTTOM or Gravity.END
        ).apply {
            marginEnd = dp(14)
            bottomMargin = dp(18)
        }
        root.addView(backButton, buttonParams)
        setContentView(root)
        ViewCompat.requestApplyInsets(root)

        if (savedInstanceState == null) {
            webView.loadUrl(appUrl)
        } else {
            webView.restoreState(savedInstanceState)
        }
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    private fun createMainChromeClient(): WebChromeClient {
        return object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                runOnUiThread {
                    val allowed = request.resources.filter { it == PermissionRequest.RESOURCE_VIDEO_CAPTURE }
                    if (request.origin.host != appHost || allowed.isEmpty()) {
                        request.deny()
                    } else if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                        request.grant(allowed.toTypedArray())
                    } else {
                        pendingCameraRequest?.deny()
                        pendingCameraRequest = request
                        requestPermissions(arrayOf(Manifest.permission.CAMERA), cameraRequestCode)
                    }
                }
            }

            override fun onCreateWindow(
                view: WebView,
                isDialog: Boolean,
                isUserGesture: Boolean,
                resultMsg: android.os.Message
            ): Boolean {
                if (printWebView != null) closePrintWindow()
                val child = WebView(this@MainActivity)
                configureWebView(child)
                child.webChromeClient = object : WebChromeClient() {
                    override fun onCloseWindow(window: WebView) {
                        closePrintWindow()
                    }
                }
                printWebView = child
                root.addView(child, FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT
                ))
                child.bringToFront()
                backButton.bringToFront()
                updateBackButton()
                val transport = resultMsg.obj as WebView.WebViewTransport
                transport.webView = child
                resultMsg.sendToTarget()
                return true
            }
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == cameraRequestCode) {
            val request = pendingCameraRequest
            pendingCameraRequest = null
            if (request != null) {
                if (grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
                    request.grant(arrayOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE))
                } else {
                    request.deny()
                }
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
        updateBackButton()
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
        if (this::webView.isInitialized && webView.canGoBack()) {
            webView.goBack()
        } else {
            super.onBackPressed()
        }
    }

    override fun onDestroy() {
        printWebView?.let {
            root.removeView(it)
            it.destroy()
            printWebView = null
        }
        if (this::webView.isInitialized) webView.destroy()
        super.onDestroy()
    }
}
