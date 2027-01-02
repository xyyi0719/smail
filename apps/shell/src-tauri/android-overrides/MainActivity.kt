package com.smail.app

import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.view.View
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import kotlin.math.roundToInt

class MainActivity : TauriActivity() {
  private var appWebView: WebView? = null
  private var lastSafeTopDp: Int = 0
  private var lastSafeBottomDp: Int = 0

  private fun syncInsetsToWebView(webView: WebView?) {
    val wv = webView ?: return
    val top = lastSafeTopDp
    val bottom = lastSafeBottomDp
    wv.post {
      wv.evaluateJavascript(
        "(function(){var r=document.documentElement;r.dataset.nativeInsets='true';r.style.setProperty('--safe-top','${top}px');r.style.setProperty('--safe-bottom','${bottom}px');})();",
        null,
      )
    }
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    appWebView = webView
    syncInsetsToWebView(webView)
    webView.postDelayed({ syncInsetsToWebView(webView) }, 400L)
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge(
      statusBarStyle = SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT),
      navigationBarStyle = SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT),
    )
    super.onCreate(savedInstanceState)

    // 关闭 Android 10+ 系统强制在手势条下方叠加的白/半透明对比度底条，实现真正沉浸式边缘延伸
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      window.isNavigationBarContrastEnforced = false
      window.isStatusBarContrastEnforced = false
    }

    // 全面屏沉浸式：WebView 背景直达顶部状态栏与底部手势条，仅对软键盘加底内边距，
    // 状态栏与手势条安全区通过 CSS 变量交由前端精确避让，消除底部小白条。
    val rootView: View? = findViewById(android.R.id.content)
    if (rootView != null) {
      ViewCompat.setOnApplyWindowInsetsListener(rootView) { view, windowInsets ->
        val sysInsets = windowInsets.getInsets(
          WindowInsetsCompat.Type.systemBars()
            or WindowInsetsCompat.Type.displayCutout(),
        )
        val imeInsets = windowInsets.getInsets(WindowInsetsCompat.Type.ime())
        val density = resources.displayMetrics.density.coerceAtLeast(1f)
        lastSafeTopDp = (sysInsets.top / density).roundToInt()
        lastSafeBottomDp = (sysInsets.bottom / density).roundToInt()
        val imeBottom = if (imeInsets.bottom > 0) imeInsets.bottom else 0
        view.setPadding(sysInsets.left, 0, sysInsets.right, imeBottom)
        syncInsetsToWebView(appWebView)
        WindowInsetsCompat.CONSUMED
      }
      ViewCompat.requestApplyInsets(rootView)
    }

    // 拦截系统返回手势 / 返回键：先交由前端按浮层/详情栈逐级返回，仅在根列表时退至后台
    onBackPressedDispatcher.addCallback(
      this,
      object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() {
          val wv = appWebView
          if (wv == null) {
            moveTaskToBack(true)
            return
          }
          wv.evaluateJavascript(
            "(function(){try{return typeof window.__smailHandleBack==='function'&&window.__smailHandleBack()===true;}catch(_){return false;}})()",
          ) { result ->
            if (result != "true") {
              moveTaskToBack(true)
            }
          }
        }
      },
    )
  }
}
