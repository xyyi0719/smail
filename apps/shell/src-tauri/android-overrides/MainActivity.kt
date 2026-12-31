package com.smail.app

import android.os.Bundle
import android.view.View
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  private var appWebView: WebView? = null

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    appWebView = webView
    // 告知前端状态栏 / 导航栏 / 键盘安全区已由原生 WindowInsets 接管，避免双倍留白
    webView.post {
      webView.evaluateJavascript(
        "document.documentElement.dataset.nativeInsets='true';",
        null,
      )
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)

    // 精确适配 Android 15/16 全面屏状态栏、挖孔区、底部手势条与软键盘高度
    val rootView: View? = findViewById(android.R.id.content)
    if (rootView != null) {
      ViewCompat.setOnApplyWindowInsetsListener(rootView) { view, windowInsets ->
        val insets = windowInsets.getInsets(
          WindowInsetsCompat.Type.systemBars()
            or WindowInsetsCompat.Type.displayCutout()
            or WindowInsetsCompat.Type.ime(),
        )
        view.setPadding(insets.left, insets.top, insets.right, insets.bottom)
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
