package `in`.raileq.tracker

import android.annotation.SuppressLint
import android.app.Dialog
import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.Window
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import org.json.JSONArray
import org.json.JSONObject

/**
 * In-app Chromium WebView sheet for ConfirmTkt PNR status checking.
 * - Extracts ONLY the "Current Status" column/fields from the DOM (never Booking Status).
 * - Waits for JS to verify parsed passenger data before turning header emerald green
 *   (prevents false green banners on skeleton loads).
 * - Detects offline/network errors immediately via onReceivedError.
 * - Keeps window open in single-check mode until user taps Done ✓; auto-advances in Check All
 *   with a Pause button to inspect any PNR.
 */
class PnrCheckerDialog(
    private val context: Context,
    private val pnr: String,
    private val eqId: String,
    private val autoClose: Boolean,
    private val onEvent: (JSONObject) -> Unit
) {
    private val handler = Handler(Looper.getMainLooper())
    private var dialog: Dialog? = null
    private var webView: WebView? = null
    private var headerLayout: LinearLayout? = null
    private var subtitleView: TextView? = null
    private var pauseBtn: TextView? = null
    private var closeBtn: TextView? = null
    private var progressBar: ProgressBar? = null

    private var captured = false
    private var confirmedByJs = false
    private var closed = false
    private var pausedByUser = false
    private var pollCount = 0
    private var formInjected = false

    private val maxPolls = 18 // ~23 seconds

    private val autoAdvanceRunnable = Runnable {
        if (!closed && !pausedByUser) {
            emitClosed(ok = true, reason = "auto_advance")
        }
    }

    private val pollRunnable = object : Runnable {
        override fun run() {
            if (captured || closed) return
            pollCount++
            inspectPage()
            if (!captured && !closed && pollCount < maxPolls) {
                handler.postDelayed(this, 1300L)
            } else if (!captured && !closed) {
                subtitleView?.text = "View status below, then tap Close"
                progressBar?.visibility = View.GONE
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    fun show() {
        val dlg = Dialog(context)
        dlg.requestWindowFeature(Window.FEATURE_NO_TITLE)
        dlg.setCancelable(true)
        dlg.setOnCancelListener {
            if (confirmedByJs) {
                emitClosed(ok = true, reason = "done_by_user")
            } else {
                emitClosed(ok = false, reason = "closed_by_user")
            }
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

        val header = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(Color.parseColor("#0F2537"))
            setPadding(dp(14), dp(11), dp(11), dp(11))
        }
        headerLayout = header

        val titleCol = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }

        val titleTv = TextView(context).apply {
            text = "PNR $pnr"
            setTextColor(Color.WHITE)
            textSize = 15f
            setTypeface(null, Typeface.BOLD)
        }

        subtitleView = TextView(context).apply {
            text = "Loading ConfirmTkt live status…"
            setTextColor(Color.parseColor("#E4BE6A"))
            textSize = 12f
        }

        titleCol.addView(titleTv)
        titleCol.addView(subtitleView)
        header.addView(titleCol)

        if (autoClose) {
            val pBtn = TextView(context).apply {
                text = "Pause"
                setTextColor(Color.WHITE)
                textSize = 12.5f
                setTypeface(null, Typeface.BOLD)
                setPadding(dp(10), dp(7), dp(10), dp(7))
                val lp = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                )
                lp.marginEnd = dp(6)
                layoutParams = lp
                background = GradientDrawable().apply {
                    setColor(Color.parseColor("#335573"))
                    cornerRadius = dp(8).toFloat()
                }
                setOnClickListener {
                    if (!pausedByUser) {
                        pausedByUser = true
                        handler.removeCallbacks(autoAdvanceRunnable)
                        text = "Next →"
                        subtitleView?.text = "Paused — tap Next → when ready"
                    } else {
                        emitClosed(ok = true, reason = "next_by_user")
                    }
                }
            }
            pauseBtn = pBtn
            header.addView(pBtn)
        }

        val cBtn = TextView(context).apply {
            text = if (autoClose) "Stop ✕" else "Close ✕"
            setTextColor(Color.WHITE)
            textSize = 12.5f
            setTypeface(null, Typeface.BOLD)
            setPadding(dp(11), dp(7), dp(11), dp(7))
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#254967"))
                cornerRadius = dp(8).toFloat()
            }
            setOnClickListener {
                if (confirmedByJs && !autoClose) {
                    emitClosed(ok = true, reason = "done_by_user")
                } else {
                    emitClosed(ok = false, reason = "closed_by_user")
                }
            }
        }
        closeBtn = cBtn
        header.addView(cBtn)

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
            val defaultUa = settings.userAgentString
            settings.userAgentString = defaultUa.replace("; wv", "")
        }

        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(wv, true)

        wv.webChromeClient = WebChromeClient()
        wv.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val url = request?.url?.toString() ?: return false
                return !url.startsWith("http://") && !url.startsWith("https://")
            }

            override fun onReceivedError(
                view: WebView?,
                request: WebResourceRequest?,
                error: WebResourceError?
            ) {
                super.onReceivedError(view, request, error)
                if (request?.isForMainFrame == true && !confirmedByJs && !closed) {
                    handler.removeCallbacks(pollRunnable)
                    progressBar?.visibility = View.GONE
                    headerLayout?.setBackgroundColor(Color.parseColor("#991B1B"))
                    subtitleView?.setTextColor(Color.parseColor("#FEE2E2"))
                    subtitleView?.text = "No internet connection — check network & close"
                }
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                if (!captured && !closed && url != null && url.startsWith("http")) {
                    subtitleView?.text = "Reading current status…"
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
            setLayout(ViewGroup.LayoutParams.MATCH_PARENT, (screenHeight * 0.88).toInt())
            setGravity(Gravity.BOTTOM)
            setBackgroundDrawableResource(android.R.color.white)
        }

        dialog = dlg
        webView = wv
        dlg.show()

        wv.loadUrl("https://www.confirmtkt.com/pnr-status/$pnr")
    }

    /** Called by JS only after parsePnrPageText confirms valid passenger/invalid PNR data. */
    fun updateCapturedBanner(summaryText: String) {
        handler.post {
            if (closed) return@post
            confirmedByJs = true
            captured = true
            handler.removeCallbacks(pollRunnable)
            progressBar?.visibility = View.GONE
            headerLayout?.setBackgroundColor(Color.parseColor("#166534"))
            subtitleView?.setTextColor(Color.parseColor("#DCFCE7"))
            subtitleView?.text = summaryText
            if (!autoClose) {
                closeBtn?.text = "Done ✓"
            } else if (!pausedByUser) {
                handler.removeCallbacks(autoAdvanceRunnable)
                handler.postDelayed(autoAdvanceRunnable, 1500L)
            }
        }
    }

    /** Called by JS if initial capture was a premature skeleton with 0 passengers. */
    fun resumePolling() {
        handler.post {
            if (closed || confirmedByJs) return@post
            captured = false
            subtitleView?.text = "Waiting for passenger status…"
            if (pollCount < maxPolls) {
                handler.removeCallbacks(pollRunnable)
                handler.postDelayed(pollRunnable, 1200L)
            } else {
                progressBar?.visibility = View.GONE
                subtitleView?.text = "View status below, then tap Close"
            }
        }
    }

    private fun inspectPage() {
        val wv = webView ?: return
        val safePnr = pnr.replace("'", "")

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

        // DOM-aware extractor: reads ONLY "Current Status" column/fields, including berth-only cells
        val readScript = """
            (function() {
              var currentStatuses = [];
              var statusRe = /\b(CNF|Confirmed|Confirm|RAC|GNWL|RLWL|PQWL|TQWL|WL|CAN|Cancelled)\b/i;
              var berthOnlyRe = /\b[A-Z]{1,2}\d{1,2}[\s,\/-]+\d{1,3}\b/i;

              // Method 1: HTML <table> with a "Current Status" column header
              var tables = Array.from(document.querySelectorAll('table'));
              for (var t = 0; t < tables.length; t++) {
                var rows = Array.from(tables[t].querySelectorAll('tr'));
                var currCol = -1;
                var coachCol = -1;
                var headerRowIdx = -1;
                for (var r = 0; r < Math.min(rows.length, 3); r++) {
                  var cells = Array.from(rows[r].querySelectorAll('th, td'));
                  for (var c = 0; c < cells.length; c++) {
                    var hTxt = (cells[c].innerText || '').trim().toLowerCase();
                    if (hTxt.indexOf('current') !== -1 && hTxt.indexOf('booking') === -1) {
                      currCol = c;
                      headerRowIdx = r;
                    }
                    if (hTxt.indexOf('coach') !== -1 || hTxt.indexOf('berth') !== -1) {
                      coachCol = c;
                    }
                  }
                  if (currCol !== -1) break;
                }
                if (currCol !== -1) {
                  for (var dr = headerRowIdx + 1; dr < rows.length; dr++) {
                    var dCells = Array.from(rows[dr].querySelectorAll('td, th'));
                    if (dCells.length > currCol) {
                      var val = (dCells[currCol].innerText || '').replace(/\s+/g, ' ').trim();
                      if (coachCol !== -1 && coachCol !== currCol && dCells.length > coachCol) {
                        var coachVal = (dCells[coachCol].innerText || '').replace(/\s+/g, ' ').trim();
                        if (coachVal && !/^[-—n\/a]+$/i.test(coachVal) && val.indexOf(coachVal) === -1) {
                          val = val + ' ' + coachVal;
                        }
                      }
                      if (statusRe.test(val) || berthOnlyRe.test(val)) currentStatuses.push(val);
                    }
                  }
                  if (currentStatuses.length > 0) break;
                }
              }

              // Method 2: Card/Div layout where elements carry explicit "Current Status" label
              if (currentStatuses.length === 0) {
                var allEls = Array.from(document.querySelectorAll('div, span, p, th, td, label, dt'));
                for (var i = 0; i < allEls.length; i++) {
                  var el = allEls[i];
                  if (el.children.length > 1) continue;
                  var lbl = (el.innerText || '').replace(/\s+/g, ' ').trim().toLowerCase();
                  if (lbl === 'current status' || lbl === 'current status:') {
                    var next = el.nextElementSibling;
                    if (next) {
                      var nTxt = (next.innerText || '').replace(/\s+/g, ' ').trim();
                      if ((statusRe.test(nTxt) || berthOnlyRe.test(nTxt)) && !/booking\s*status/i.test(nTxt)) {
                        currentStatuses.push(nTxt);
                        continue;
                      }
                    }
                    var parent = el.parentElement;
                    if (parent) {
                      var pTxt = (parent.innerText || '').replace(/current\s*status\s*:?/i, '').replace(/\s+/g, ' ').trim();
                      if (pTxt.length <= 45 && (statusRe.test(pTxt) || berthOnlyRe.test(pTxt)) && !/booking\s*status/i.test(pTxt)) {
                        currentStatuses.push(pTxt);
                      }
                    }
                  }
                }
              }

              var txt = (document.body && document.body.innerText) ? document.body.innerText : '';
              return JSON.stringify({
                url: location.href,
                currentStatuses: currentStatuses,
                text: txt.slice(0, 14000)
              });
            })();
        """.trimIndent()

        wv.evaluateJavascript(readScript) { raw ->
            if (captured || closed || raw == null || raw == "null") return@evaluateJavascript
            try {
                val unescaped = JSONObject("{\"v\":$raw}").getString("v")
                val obj = JSONObject(unescaped)
                val pageText = obj.optString("text", "")
                val domArr = obj.optJSONArray("currentStatuses") ?: JSONArray()

                if (domArr.length() > 0 || looksLikePnrResult(pageText, pnr)) {
                    captured = true
                    handler.removeCallbacks(pollRunnable)
                    subtitleView?.text = "Verifying passenger status…"

                    val payload = JSONObject().apply {
                        put("ok", true)
                        put("phase", "captured")
                        put("eqId", eqId)
                        put("pnr", pnr)
                        put("pageText", pageText)
                        put("currentStatuses", domArr)
                    }
                    onEvent(payload)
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
        val hasStatusWord = Regex("\\b(cnf|confirmed|confirm|rac\\s*\\d*|gnwl\\s*\\d+|rlwl\\s*\\d+|pqwl\\s*\\d+|tqwl\\s*\\d+|wl\\s*\\d+|can/mod|cancelled)\\b", RegexOption.IGNORE_CASE)
            .containsMatchIn(text)
        val hasPassengerLabel = lower.contains("passenger 1") || lower.contains("current status") || lower.contains("booking status")

        return (hasPnr && hasStatusWord && (hasChart || hasPassengerLabel)) || (hasChart && hasStatusWord)
    }

    fun cancel() {
        emitClosed(ok = false, reason = "cancelled")
    }

    /** Safe teardown during Activity.onDestroy() without leaking window or firing JS callbacks. */
    fun dismissQuietly() {
        closed = true
        handler.removeCallbacks(pollRunnable)
        handler.removeCallbacks(autoAdvanceRunnable)
        dismissInternal()
    }

    private fun emitClosed(ok: Boolean, reason: String) {
        if (closed) {
            dismissInternal()
            return
        }
        closed = true
        handler.removeCallbacks(pollRunnable)
        handler.removeCallbacks(autoAdvanceRunnable)
        val payload = JSONObject().apply {
            put("ok", ok)
            put("phase", "closed")
            put("eqId", eqId)
            put("pnr", pnr)
            put("reason", reason)
        }
        onEvent(payload)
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
