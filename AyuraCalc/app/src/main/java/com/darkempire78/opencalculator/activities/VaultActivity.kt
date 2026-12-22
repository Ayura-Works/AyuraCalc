package com.darkempire78.opencalculator.activities

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.SharedPreferences
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.webkit.WebViewAssetLoader
import com.darkempire78.opencalculator.stealth.ScreenOffReceiver
import com.darkempire78.opencalculator.stealth.StealthNotificationManager
import com.darkempire78.opencalculator.stealth.StealthPollWorker

class VaultActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private lateinit var stealthCoverOverlay: View
    private lateinit var prefs: SharedPreferences
    private lateinit var screenOffReceiver: ScreenOffReceiver
    private lateinit var assetLoader: WebViewAssetLoader

    private var isLockedOut = false
    private var isPickingFile = false
    private var isScreenOffReceiverRegistered = false
    private var isInVaultMode = false
    private var isRequestingSystemPermission = false

    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var pendingWebPermissionRequest: PermissionRequest? = null

    private val notificationPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { _ ->
        isRequestingSystemPermission = false
        // Permission outcome is checked dynamically before showing notifications.
    }

    private val webPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { grants ->
        val pending = pendingWebPermissionRequest
        pendingWebPermissionRequest = null
        if (pending == null) {
            return@registerForActivityResult
        }

        val allGranted = grants.isNotEmpty() && grants.values.all { it }
        if (allGranted) {
            pending.grant(pending.resources)
        } else {
            pending.deny()
        }
    }

    private val filePickerLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        isPickingFile = false
        val callback = filePathCallback
        filePathCallback = null
        if (callback == null) {
            return@registerForActivityResult
        }

        if (result.resultCode != Activity.RESULT_OK || result.data == null) {
            callback.onReceiveValue(null)
            return@registerForActivityResult
        }

        val data = result.data
        val clipData = data?.clipData
        val uris: Array<Uri>? = when {
            clipData != null && clipData.itemCount > 0 -> {
                Array(clipData.itemCount) { index -> clipData.getItemAt(index).uri }
            }
            data?.data != null -> arrayOf(data.data!!)
            else -> WebChromeClient.FileChooserParams.parseResult(result.resultCode, data)
        }

        callback.onReceiveValue(uris)
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        window.setFlags(
            WindowManager.LayoutParams.FLAG_SECURE,
            WindowManager.LayoutParams.FLAG_SECURE
        )

        prefs = getSharedPreferences(StealthPollWorker.PREFS_NAME, Context.MODE_PRIVATE)
        StealthNotificationManager.ensureChannel(this)

        assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        val rootContainer = FrameLayout(this).apply {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
            setBackgroundColor(Color.parseColor("#121212"))
        }

        webView = WebView(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
            setBackgroundColor(Color.parseColor("#121212"))
        }

        stealthCoverOverlay = View(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
            setBackgroundColor(Color.parseColor("#121212"))
            visibility = View.GONE
            isClickable = true
            isFocusable = true
        }

        rootContainer.addView(webView)
        rootContainer.addView(stealthCoverOverlay)
        setContentView(rootContainer)

        configureWebView()
        registerScreenOffLockReceiver()
        registerBackNavigationHandler()

        webView.loadUrl("https://appassets.androidplatform.net/assets/vault/index.html")
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebView() {
        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = true
        }

        webView.addJavascriptInterface(VaultBridge(), "AndroidVault")

        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest
            ): WebResourceResponse? {
                return assetLoader.shouldInterceptRequest(request.url)
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                runOnUiThread {
                    handleWebPermissionRequest(request)
                }
            }

            override fun onShowFileChooser(
                webView: WebView,
                filePathCallback: ValueCallback<Array<Uri>>,
                fileChooserParams: FileChooserParams
            ): Boolean {
                this@VaultActivity.filePathCallback?.onReceiveValue(null)
                this@VaultActivity.filePathCallback = filePathCallback

                val allowedMimes = arrayOf("image/*", "video/*", "audio/*")
                val pickerIntent = Intent(Intent.ACTION_GET_CONTENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                    putExtra(Intent.EXTRA_MIME_TYPES, allowedMimes)
                }

                return try {
                    isPickingFile = true
                    filePickerLauncher.launch(Intent.createChooser(pickerIntent, "Select Media"))
                    true
                } catch (_: ActivityNotFoundException) {
                    isPickingFile = false
                    this@VaultActivity.filePathCallback?.onReceiveValue(null)
                    this@VaultActivity.filePathCallback = null
                    false
                }
            }
        }
    }

    private fun handleWebPermissionRequest(request: PermissionRequest) {
        val requiredAndroidPermissions = mutableListOf<String>()

        for (resource in request.resources) {
            when (resource) {
                PermissionRequest.RESOURCE_VIDEO_CAPTURE -> {
                    requiredAndroidPermissions.add(Manifest.permission.CAMERA)
                }
                PermissionRequest.RESOURCE_AUDIO_CAPTURE -> {
                    requiredAndroidPermissions.add(Manifest.permission.RECORD_AUDIO)
                }
            }
        }

        if (requiredAndroidPermissions.isEmpty()) {
            request.deny()
            return
        }

        val missingPermissions = requiredAndroidPermissions.filter { permission ->
            ContextCompat.checkSelfPermission(this, permission) !=
                PackageManager.PERMISSION_GRANTED
        }

        if (missingPermissions.isEmpty()) {
            request.grant(request.resources)
        } else {
            pendingWebPermissionRequest?.deny()
            pendingWebPermissionRequest = request
            isRequestingSystemPermission = true
            webPermissionLauncher.launch(missingPermissions.toTypedArray())
        }
    }

    private fun registerScreenOffLockReceiver() {
        screenOffReceiver = ScreenOffReceiver {
            runOnUiThread {
                lockAndExitToCalculator()
            }
        }

        ContextCompat.registerReceiver(
            this,
            screenOffReceiver,
            IntentFilter(Intent.ACTION_SCREEN_OFF),
            ContextCompat.RECEIVER_NOT_EXPORTED
        )
        isScreenOffReceiverRegistered = true
    }

    private fun registerBackNavigationHandler() {
        onBackPressedDispatcher.addCallback(
            this,
            object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    if (!isInVaultMode) {
                        moveTaskToBack(true)
                        return
                    }
                    if (webView.canGoBack()) {
                        webView.goBack()
                    } else {
                        lockAndExitToCalculator()
                    }
                }
            }
        )
    }

    private fun requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            return
        }

        val granted = ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.POST_NOTIFICATIONS
        ) == PackageManager.PERMISSION_GRANTED

        if (!granted) {
            isRequestingSystemPermission = true
            notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }

    override fun onResume() {
        super.onResume()
        prefs.edit().putBoolean(StealthPollWorker.KEY_IN_VAULT, isInVaultMode).apply()
        webView.resumeTimers()
        webView.onResume()
        if (isInVaultMode) {
            StealthNotificationManager.clearNotification(this)
            stealthCoverOverlay.visibility = View.GONE
        } else {
            webView.evaluateJavascript(
                "window.VaultApp && window.VaultApp.exitToCalculator && window.VaultApp.exitToCalculator();"
            ) {
                stealthCoverOverlay.visibility = View.GONE
            }
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (!hasFocus) {
            if (isInVaultMode && !isRequestingSystemPermission && !isPickingFile) {
                stealthCoverOverlay.visibility = View.VISIBLE
            }
        } else {
            isRequestingSystemPermission = false
            stealthCoverOverlay.visibility = View.GONE
        }
    }

    override fun onUserLeaveHint() {
        super.onUserLeaveHint()
        if (isInVaultMode && !isPickingFile && !isRequestingSystemPermission) {
            stealthCoverOverlay.visibility = View.VISIBLE
            lockAndExitToCalculator()
        }
    }

    override fun onStop() {
        super.onStop()
        if (isInVaultMode && !isPickingFile && !isRequestingSystemPermission) {
            lockAndExitToCalculator()
        }
    }

    private fun lockAndExitToCalculator() {
        if (!isInVaultMode) {
            stealthCoverOverlay.visibility = View.GONE
            return
        }
        isInVaultMode = false
        stealthCoverOverlay.visibility = View.VISIBLE
        prefs.edit().putBoolean(StealthPollWorker.KEY_IN_VAULT, false).apply()

        try {
            webView.evaluateJavascript(
                "window.VaultApp && window.VaultApp.exitToCalculator && window.VaultApp.exitToCalculator();"
            ) {
                stealthCoverOverlay.visibility = View.GONE
            }
        } catch (_: Exception) {
            stealthCoverOverlay.visibility = View.GONE
        }
    }

    override fun onDestroy() {
        prefs.edit().putBoolean(StealthPollWorker.KEY_IN_VAULT, false).apply()

        pendingWebPermissionRequest?.deny()
        pendingWebPermissionRequest = null

        filePathCallback?.onReceiveValue(null)
        filePathCallback = null

        if (isScreenOffReceiverRegistered) {
            try {
                unregisterReceiver(screenOffReceiver)
            } catch (_: IllegalArgumentException) {
                // Receiver was already unregistered.
            }
            isScreenOffReceiverRegistered = false
        }

        try {
            webView.removeJavascriptInterface("AndroidVault")
            (webView.parent as? ViewGroup)?.removeView(webView)
            webView.stopLoading()
            webView.destroy()
        } catch (_: Exception) {
            // Ignore cleanup exceptions during activity teardown.
        }

        super.onDestroy()
    }

    private inner class VaultBridge {

        @JavascriptInterface
        fun getBackendUrl(): String {
            return StealthPollWorker.BACKEND_BASE_URL
        }

        @JavascriptInterface
        fun saveSession(jwt: String) {
            val trimmed = jwt.trim()
            if (trimmed.isEmpty()) {
                return
            }
            prefs.edit().putString(StealthPollWorker.KEY_JWT, trimmed).apply()
            StealthPollWorker.schedule(applicationContext)
            StealthNotificationManager.clearNotification(applicationContext)
        }

        @JavascriptInterface
        fun getSavedSession(): String {
            return prefs.getString(StealthPollWorker.KEY_JWT, "") ?: ""
        }

        @JavascriptInterface
        fun clearSession() {
            prefs.edit().remove(StealthPollWorker.KEY_JWT).apply()
            StealthPollWorker.cancel(applicationContext)
            StealthNotificationManager.clearNotification(applicationContext)
        }

        @JavascriptInterface
        fun setVaultMode(active: Boolean) {
            runOnUiThread {
                isInVaultMode = active
                prefs.edit().putBoolean(StealthPollWorker.KEY_IN_VAULT, active).apply()
                if (active) {
                    StealthNotificationManager.clearNotification(this@VaultActivity)
                    stealthCoverOverlay.visibility = View.GONE
                    requestNotificationPermissionIfNeeded()
                } else {
                    stealthCoverOverlay.visibility = View.GONE
                }
            }
        }

        @JavascriptInterface
        fun lockNow() {
            runOnUiThread {
                lockAndExitToCalculator()
            }
        }
    }
}
