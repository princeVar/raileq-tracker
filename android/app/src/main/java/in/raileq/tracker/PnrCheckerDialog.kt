package `in`.raileq.tracker

import android.annotation.SuppressLint
import android.app.Dialog
import android.content.Context
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.ViewGroup
import android.view.Window
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import org.json.JSONObject

/**
 * In-app Chromium WebView sheet that opens ConfirmTkt PNR status directly,
 * auto-fills PNR if ConfirmTkt lands on the form, reads rendered passenger &
 * charting status cleanly, and returns it to RailEQ.
 */
class PnrCheckerDialog(
    private val context: Context,
    private val pnr: String,
    private val eqId: String,
    private val autoClose: Boolean,
    private val onResult: (JSONObject) -> Unit
) {
    private val handler = Handler(Looper.getMainLooper())
    private var dialog: Dialog? = null
    private var webView: WebView? = null
    private var subtitleView: TextView? = null
    private var progressBar: ProgressBar? = null
    private var finished = false
    private var pollCount = 0
    private var formInjected = false

    private val maxPolls = 18 // ~23 seconds

    private val pollRunnable = object : Runnable {
        override fun run() {
            if (finished) return
            pollCount++
            inspectPage()
            if (!finished && pollCount < maxPolls) {
                handler.postDelayed(this, 1300L)
            } else if (!finished) {
                subtitleView?.text = "Tap Close after viewing status manually"
                progressBar?.visibility = android.view.View.GONE
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    fun show() {
        val dlg = Dialog(context)
        dlg.requestWindowFeature(Window.FEATURE_NO_TITLE)
        dlg.setCancelable(true)
        dlg.setOnCancelListener {
            finishWithError("closed_by_user")
        }

        val density = context.resources.displayMetrics.density
        val dp = { v: Int -> (v * density).toInt() }

        val root = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
            setBackgroundColor(Color.WHITE)
        }

        // Top Navy Header Bar
        val header = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(Color.parseColor("#0F2537"))
            setPadding(dp(16), dp(12), dp(12), dp(12))
        }

        val titleCol = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }

        val titleTv = TextView(context).apply {
            text = "ConfirmTkt · PNR $pnr"
            setTextColor(Color.WHITE)
            textSize = 15.5f
            setTypeface(null, android.graphics.Typeface.BOLD)
        }

        subtitleView = TextView(context).apply {
            text = "Loading live PNR status…"
            setTextColor(Color.parseColor("#E4BE6A"))
            textSize = 12f
        }

        titleCol.addView(titleTv)
        titleCol.addView(subtitleView)

        val closeBtn = TextView(context).apply {
            text = "Close ✕"
            setTextColor(Color.WHITE)
            textSize = 13f
            setTypeface(null, android.graphics.Typeface.BOLD)
            setPadding(dp(12), dp(7), dp(12), dp(7))
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#254967"))
                cornerRadius = dp(8).toFloat()
            }
            setOnClickListener {
                finishWithError("closed_by_user")
            }
        }

        header.addView(titleCol)
        header.addView(closeBtn)

        progressBar = ProgressBar(context, null, android.R.attr.progressBarStyleHorizontal).apply {
            isIndeterminate = true
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(4))
        }

        val wv = WebView(context).apply {
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f)
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.databaseEnabled = true
            settings.loadWithOverviewMode = true
            settings.useWideViewPort = true
            settings.mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
            // Clean mobile Chrome UA (strip '; wv' marker)
            val defaultUa = settings.userAgentString
            settings.userAgentString = defaultUa.replace("; wv", "")
        }

        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(wv, true)

        wv.webChromeClient = WebChromeClient()
        wv.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val url = request?.url?.toString() ?: return false
                // Stay inside WebView for confirmtkt pages; block app-store deep links
                return !url.startsWith("http://") && !url.startsWith("https://")
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                if (!finished) {
                    subtitleView?.text = "Reading passenger status…"
                    handler.removeCallbacks(pollRunnable)
                    handler.postDelayed(pollRunnable, 900L)
                }
            }
        }

        root.addView(header)
        root.addView(progressBar)
        root.addView(wv)

        dlg.setContentView(root)
        val screenHeight = context.resources.displayMetrics.heightPixels
        dlg.window?.apply {
            setLayout(ViewGroup.LayoutParams.MATCH_PARENT, (screenHeight * 0.86).toInt())
            setGravity(Gravity.BOTTOM)
            setBackgroundDrawableResource(android.R.color.white)
        }

        dialog = dlg
        webView = wv
        dlg.show()

        // Direct ConfirmTkt PNR status URL (auto-loads without CAPTCHA)
        wv.loadUrl("https://www.confirmtkt.com/pnr-status/$pnr")
    }

    private fun inspectPage() {
        val wv = webView ?: return
        val safePnr = pnr.replace("'", "")

        // Step 1: If ConfirmTkt redirected to the blank form, fill the PNR box and submit once
        if (!formInjected) {
            val fillScript = """
                (function() {
                  var inp = document.querySelector('input[placeholder*="PNR" i], input[name*="pnr" i], input[id*="pnr" i], input[type="tel"], input[type="number"]');
                  if (inp && (!inp.value || inp.value.replace(/\D/g, '') !== '$safePnr')) {
                    var setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
                    setter.call(inp, '$safePnr');
                    inp.dispatchEvent(new Event('input', { bubbles: true }));
                    inp.dispatchEvent(new Event('change', { bubbles: true }));
                    var btns = Array.from(document.querySelectorAll('button, input[type="submit"], a'));
                    var submitBtn = btns.find(function(b) {
                      return /check\s*pnr|submit|search|get\s*status/i.test((b.innerText || b.value || '').trim());
                    });
                    if (submitBtn) { submitBtn.click(); return 'submitted'; }
                  }
                  return 'none';
                })();
            """.trimIndent()
            wv.evaluateJavascript(fillScript) { res ->
                if (res != null && res.contains("submitted")) {
                    formInjected = true
                    subtitleView?.text = "Submitted PNR — awaiting result…"
                }
            }
        }

        // Step 2: Read rendered body text and check if passenger/chart status is present
        val readScript = """
            (function() {
              var txt = (document.body && document.body.innerText) ? document.body.innerText : '';
              return JSON.stringify({
                url: location.href,
                text: txt.slice(0, 14000)
              });
            })();
        """.trimIndent()

        wv.evaluateJavascript(readScript) { raw ->
            if (finished || raw == null || raw == "null") return@evaluateJavascript
            try {
                // evaluateJavascript double-encodes string result
                val unescaped = JSONObject("{\"v\":$raw}").getString("v")
                val obj = JSONObject(unescaped)
                val pageText = obj.optString("text", "")

                if (looksLikePnrResult(pageText, pnr)) {
                    finished = true
                    handler.removeCallbacks(pollRunnable)
                    subtitleView?.text = "✓ Status captured — updating RailEQ…"
                    progressBar?.visibility = android.view.View.GONE

                    val payload = JSONObject().apply {
                        put("ok", true)
                        put("eqId", eqId)
                        put("pnr", pnr)
                        put("pageText", pageText)
                    }
                    onResult(payload)

                    if (autoClose) {
                        handler.postDelayed({ dismissInternal() }, 550L)
                    }
                }
            } catch (_: Exception) {
                // Keep polling until rendered
            }
        }
    }

    private fun looksLikePnrResult(text: String, expectedPnr: String): Boolean {
        if (text.length < 40) return false
        val lower = text.lowercase()
        val hasInvalid = Regex("\\b(flushed\\s*pnr|invalid\\s*pnr|pnr\\s*(number\\s*)?(not\\s*found|does\\s*not\\s*exist|expired))\\b")
            .containsMatchIn(lower)
        if (hasInvalid) return true

        val digitsOnly = text.replace(Regex("\\D"), "")
        val hasPnr = digitsOnly.contains(expectedPnr)
        val hasChart = lower.contains("chart prepared") || lower.contains("chart not prepared")
        val hasStatusWord = Regex("\\b(cnf|confirmed|rac\\s*\\d*|gnwl\\s*\\d+|rlwl\\s*\\d+|pqwl\\s*\\d+|tqwl\\s*\\d+|wl\\s*\\d+|can/mod|cancelled)\\b", RegexOption.IGNORE_CASE)
            .containsMatchIn(text)
        val hasPassengerLabel = lower.contains("passenger 1") || lower.contains("current status") || lower.contains("booking status")

        return (hasPnr && (hasChart || (hasStatusWord && hasPassengerLabel))) || (hasChart && hasStatusWord)
    }

    fun cancel() {
        finishWithError("cancelled")
    }

    private fun finishWithError(reason: String) {
        if (finished) {
            dismissInternal()
            return
        }
        finished = true
        handler.removeCallbacks(pollRunnable)
        val payload = JSONObject().apply {
            put("ok", false)
            put("eqId", eqId)
            put("pnr", pnr)
            put("reason", reason)
        }
        onResult(payload)
        dismissInternal()
    }

    private fun dismissInternal() {
        try {
            webView?.stopLoading()
            webView?.destroy()
            webView = null
        } catch (_: Exception) {
        }
        try {
            dialog?.dismiss()
            dialog = null
        } catch (_: Exception) {
        }
    }
}
