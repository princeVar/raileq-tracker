package `in`.raileq.tracker

import android.annotation.SuppressLint
import android.app.Dialog
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.net.http.SslError
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.Window
import android.webkit.CookieManager
import android.webkit.SslErrorHandler
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import org.json.JSONArray
import org.json.JSONObject

/**
 * In-app Chromium WebView sheet for official Indian Railways PNR Enquiry
 * (https://www.indianrail.gov.in/enquiry/PNR/PnrEnquiry.html?locale=en)
 * with built-in Retry, ConfirmTkt switch, and Open-in-Chrome fallbacks.
 */
class PnrCheckerDialog(
    private val context: Context,
    private val pnr: String,
    private val eqId: String,
    private val onEvent: (JSONObject) -> Unit
) {
    private val indianRailUrl = "https://www.indianrail.gov.in/enquiry/PNR/PnrEnquiry.html?locale=en"
    private val confirmTktUrl = "https://www.confirmtkt.com/pnr-status/$pnr"

    private val handler = Handler(Looper.getMainLooper())
    private var dialog: Dialog? = null
    private var webView: WebView? = null
    private var headerLayout: LinearLayout? = null
    private var titleView: TextView? = null
    private var subtitleView: TextView? = null
    private var closeBtn: TextView? = null
    private var progressBar: ProgressBar? = null
    private var btnIndianRail: TextView? = null
    private var btnConfirmTkt: TextView? = null

    private var activeSource = "indianrail" // "indianrail" | "confirmtkt"
    private var captured = false
    private var confirmedByJs = false
    private var closed = false
    private var formInjected = false

    private val pollRunnable = object : Runnable {
        override fun run() {
            if (captured || closed) return
            inspectPage()
            if (!captured && !closed) {
                handler.postDelayed(this, 1400L)
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    fun show() {
        val dlg = Dialog(context)
        dlg.requestWindowFeature(Window.FEATURE_NO_TITLE)
        dlg.setCancelable(true)
        dlg.setOnCancelListener {
            if (confirmedByJs) emitClosed(ok = true, reason = "done_by_user")
            else emitClosed(ok = false, reason = "closed_by_user")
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

        // Top Header Bar
        val header = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(Color.parseColor("#0F2537"))
            setPadding(dp(14), dp(10), dp(10), dp(10))
        }
        headerLayout = header

        val titleCol = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }

        val titleTv = TextView(context).apply {
            text = "Indian Railways · PNR $pnr"
            setTextColor(Color.WHITE)
            textSize = 14.5f
            setTypeface(null, Typeface.BOLD)
        }
        titleView = titleTv

        subtitleView = TextView(context).apply {
            text = "Loading official PNR enquiry…"
            setTextColor(Color.parseColor("#E4BE6A"))
            textSize = 11.5f
        }

        titleCol.addView(titleTv)
        titleCol.addView(subtitleView)
        header.addView(titleCol)

        val cBtn = TextView(context).apply {
            text = "Close ✕"
            setTextColor(Color.WHITE)
            textSize = 12.5f
            setTypeface(null, Typeface.BOLD)
            setPadding(dp(11), dp(7), dp(11), dp(7))
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#254967"))
                cornerRadius = dp(8).toFloat()
            }
            setOnClickListener {
                if (confirmedByJs) emitClosed(ok = true, reason = "done_by_user")
                else emitClosed(ok = false, reason = "closed_by_user")
            }
        }
        closeBtn = cBtn
        header.addView(cBtn)

        // Slim Utility Toolbar: [IndianRail] [ConfirmTkt] | [↻ Retry] [🌐 Browser]
        val toolbar = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(Color.parseColor("#F1F5F9"))
            setPadding(dp(10), dp(6), dp(10), dp(6))
        }

        fun makeToolChip(label: String, onClick: () -> Unit): TextView {
            return TextView(context).apply {
                text = label
                textSize = 11.5f
                setTypeface(null, Typeface.BOLD)
                setPadding(dp(9), dp(5), dp(9), dp(5))
                val lp = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                )
                lp.marginEnd = dp(6)
                layoutParams = lp
                setOnClickListener { onClick() }
            }
        }

        val irBtn = makeToolChip("IndianRail") { loadSource("indianrail") }
        val ctBtn = makeToolChip("ConfirmTkt") { loadSource("confirmtkt") }
        btnIndianRail = irBtn
        btnConfirmTkt = ctBtn

        val spacer = View(context).apply {
            layoutParams = LinearLayout.LayoutParams(0, 1, 1f)
        }

        val retryBtn = makeToolChip("↻ Retry") { loadSource(activeSource) }.apply {
            setTextColor(Color.parseColor("#0F2537"))
            background = GradientDrawable().apply {
                setColor(Color.WHITE)
                setStroke(dp(1), Color.parseColor("#CBD5E1"))
                cornerRadius = dp(7).toFloat()
            }
        }

        val browserBtn = makeToolChip("🌐 Browser") {
            openInExternalBrowser()
        }.apply {
            setTextColor(Color.parseColor("#0F2537"))
            (layoutParams as LinearLayout.LayoutParams).marginEnd = 0
            background = GradientDrawable().apply {
                setColor(Color.WHITE)
                setStroke(dp(1), Color.parseColor("#CBD5E1"))
                cornerRadius = dp(7).toFloat()
            }
        }

        toolbar.addView(irBtn)
        toolbar.addView(ctBtn)
        toolbar.addView(spacer)
        toolbar.addView(retryBtn)
        toolbar.addView(browserBtn)

        progressBar = ProgressBar(context, null, android.R.attr.progressBarStyleHorizontal).apply {
            isIndeterminate = true
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(4))
        }

        val wv = WebView(context).apply {
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f)
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.databaseEnabled = true
            settings.loadsImagesAutomatically = true
            settings.javaScriptCanOpenWindowsAutomatically = true
            settings.loadWithOverviewMode = true
            settings.useWideViewPort = true
            settings.setSupportZoom(true)
            settings.builtInZoomControls = true
            settings.displayZoomControls = false
            settings.cacheMode = WebSettings.LOAD_DEFAULT
            settings.mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
            settings.userAgentString =
                "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"
        }

        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(wv, true)

        wv.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView?, newProgress: Int) {
                super.onProgressChanged(view, newProgress)
                if (newProgress >= 95 && !confirmedByJs) {
                    progressBar?.visibility = View.GONE
                }
            }
        }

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
                    val desc = error?.description?.toString() ?: "Load failed"
                    showLoadError("Could not open ($desc) — tap Retry, ConfirmTkt, or Browser")
                }
            }

            override fun onReceivedHttpError(
                view: WebView?,
                request: WebResourceRequest?,
                errorResponse: WebResourceResponse?
            ) {
                super.onReceivedHttpError(view, request, errorResponse)
                if (request?.isForMainFrame == true && !confirmedByJs && !closed) {
                    val code = errorResponse?.statusCode ?: 0
                    if (code >= 400) {
                        progressBar?.visibility = View.GONE
                        showLoadError("Site returned HTTP $code — tap ConfirmTkt or Browser")
                    }
                }
            }

            override fun onReceivedSslError(
                view: WebView?,
                handler: SslErrorHandler?,
                error: SslError?
            ) {
                handler?.cancel()
                if (!confirmedByJs && !closed) {
                    this@PnrCheckerDialog.handler.removeCallbacks(pollRunnable)
                    progressBar?.visibility = View.GONE
                    showLoadError("SSL trust error on site — tap ConfirmTkt or Browser")
                }
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                if (!captured && !closed && url != null && url.startsWith("http")) {
                    progressBar?.visibility = View.GONE
                    subtitleView?.text = if (activeSource == "indianrail") {
                        "Filling PNR — enter CAPTCHA & tap Submit"
                    } else {
                        "Reading ConfirmTkt current status…"
                    }
                    handler.removeCallbacks(pollRunnable)
                    handler.postDelayed(pollRunnable, 700L)
                }
            }
        }

        root.addView(header)
        root.addView(toolbar)
        root.addView(progressBar)
        root.addView(wv)

        dlg.setContentView(root)
        val screenHeight = context.resources.displayMetrics.heightPixels
        dlg.window?.apply {
            setLayout(ViewGroup.LayoutParams.MATCH_PARENT, (screenHeight * 0.91).toInt())
            setGravity(Gravity.BOTTOM)
            setBackgroundDrawableResource(android.R.color.white)
        }

        dialog = dlg
        webView = wv
        dlg.show()

        loadSource("indianrail")
    }

    private fun styleSourceChips() {
        val density = context.resources.displayMetrics.density
        val dp = { v: Int -> (v * density).toInt() }
        val activeBg = {
            GradientDrawable().apply {
                setColor(Color.parseColor("#0F2537"))
                cornerRadius = dp(7).toFloat()
            }
        }
        val inactiveBg = {
            GradientDrawable().apply {
                setColor(Color.WHITE)
                setStroke(dp(1), Color.parseColor("#CBD5E1"))
                cornerRadius = dp(7).toFloat()
            }
        }

        btnIndianRail?.apply {
            background = if (activeSource == "indianrail") activeBg() else inactiveBg()
            setTextColor(if (activeSource == "indianrail") Color.WHITE else Color.parseColor("#334155"))
        }
        btnConfirmTkt?.apply {
            background = if (activeSource == "confirmtkt") activeBg() else inactiveBg()
            setTextColor(if (activeSource == "confirmtkt") Color.WHITE else Color.parseColor("#334155"))
        }
    }

    private fun loadSource(source: String) {
        activeSource = source
        captured = false
        formInjected = false
        handler.removeCallbacks(pollRunnable)
        styleSourceChips()

        if (!confirmedByJs) {
            headerLayout?.setBackgroundColor(Color.parseColor("#0F2537"))
            subtitleView?.setTextColor(Color.parseColor("#E4BE6A"))
        }
        progressBar?.visibility = View.VISIBLE

        if (source == "indianrail") {
            titleView?.text = "Indian Railways · PNR $pnr"
            subtitleView?.text = "Loading official PNR enquiry…"
            webView?.loadUrl(indianRailUrl)
        } else {
            titleView?.text = "ConfirmTkt · PNR $pnr"
            subtitleView?.text = "Loading ConfirmTkt live status…"
            webView?.loadUrl(confirmTktUrl)
        }
    }

    private fun showLoadError(message: String) {
        headerLayout?.setBackgroundColor(Color.parseColor("#991B1B"))
        subtitleView?.setTextColor(Color.parseColor("#FEE2E2"))
        subtitleView?.text = message
    }

    private fun openInExternalBrowser() {
        try {
            val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
            cm?.setPrimaryClip(ClipData.newPlainText("PNR", pnr))
            Toast.makeText(context, "PNR $pnr copied — opening in browser", Toast.LENGTH_LONG).show()
            val target = if (activeSource == "indianrail") indianRailUrl else confirmTktUrl
            context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(target)))
        } catch (_: Exception) {
            Toast.makeText(context, "No browser available", Toast.LENGTH_SHORT).show()
        }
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
            closeBtn?.text = "Done ✓"
        }
    }

    fun resumePolling() {
        handler.post {
            if (closed || confirmedByJs) return@post
            captured = false
            subtitleView?.text = if (activeSource == "indianrail") {
                "Enter CAPTCHA & tap Submit to check status"
            } else {
                "Waiting for passenger status…"
            }
            handler.removeCallbacks(pollRunnable)
            handler.postDelayed(pollRunnable, 1400L)
        }
    }

    private fun inspectPage() {
        val wv = webView ?: return
        val safePnr = pnr.replace("'", "")

        if (!formInjected) {
            val fillScript = if (activeSource == "indianrail") {
                """
                (function() {
                  var inp = document.getElementById('inputPnrNo')
                    || document.querySelector('input[placeholder*="PNR" i], input[maxlength="10"]');
                  if (!inp) return 'not_ready';
                  if (inp.value !== '$safePnr') {
                    var setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
                    setter.call(inp, '$safePnr');
                    inp.dispatchEvent(new Event('input', { bubbles: true }));
                    inp.dispatchEvent(new Event('change', { bubbles: true }));
                  }
                  var submitBtn = document.getElementById('modal1') || document.getElementById('submitPnrNo');
                  if (submitBtn && submitBtn.offsetParent !== null) {
                    submitBtn.click();
                    setTimeout(function() {
                      var cap = document.getElementById('inputCaptcha');
                      if (cap) cap.focus();
                    }, 550);
                    return 'submitted_for_captcha';
                  }
                  return 'waiting_button';
                })();
                """.trimIndent()
            } else {
                """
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
            }

            wv.evaluateJavascript(fillScript) { res ->
                if (res != null && (res.contains("submitted_for_captcha") || res.contains("submitted"))) {
                    formInjected = true
                    subtitleView?.text = if (activeSource == "indianrail") {
                        "Enter CAPTCHA & tap Submit"
                    } else {
                        "Submitted PNR — reading status…"
                    }
                }
            }
        }

        // Strict Current-Status-only DOM extractor (supports IndianRail #psgnDetailsTable + ConfirmTkt)
        val readScript = """
            (function() {
              var currentStatuses = [];
              var statusRe = /\b(CNF|Confirmed|Confirm|RAC|GNWL|RLWL|PQWL|TQWL|WL|CAN|Cancelled)\b/i;
              var berthOnlyRe = /\b[A-Z]{1,2}\d{1,2}[\s,\/-]+\d{1,3}\b/i;

              var tables = [];
              var official = document.getElementById('psgnDetailsTable') || document.getElementById('passengerDetailsTable');
              if (official) tables.push(official);
              Array.from(document.querySelectorAll('table')).forEach(function(tb) {
                if (tb !== official) tables.push(tb);
              });

              for (var t = 0; t < tables.length; t++) {
                var tbl = tables[t];
                if (tbl.offsetParent === null) continue;
                var rows = Array.from(tbl.querySelectorAll('tr'));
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
                    if (hTxt.indexOf('coach') !== -1 && hTxt.indexOf('booking') === -1 && hTxt.indexOf('current') === -1) {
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

              // Card/Div fallback for ConfirmTkt mobile layout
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

                if (domArr.length() > 0 || looksLikeFlushedOrInvalid(pageText)) {
                    captured = true
                    handler.removeCallbacks(pollRunnable)
                    subtitleView?.text = "Updating status in RailEQ…"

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
                // Keep polling
            }
        }
    }

    private fun looksLikeFlushedOrInvalid(text: String): Boolean {
        if (text.length < 40) return false
        val lower = text.lowercase()
        return Regex("\\b(flushed\\s*pnr|invalid\\s*pnr|pnr\\s*(number\\s*)?(not\\s*found|does\\s*not\\s*exist|expired|not\\s*yet\\s*generated))\\b")
            .containsMatchIn(lower)
    }

    fun cancel() {
        emitClosed(ok = false, reason = "cancelled")
    }

    fun dismissQuietly() {
        closed = true
        handler.removeCallbacks(pollRunnable)
        dismissInternal()
    }

    private fun emitClosed(ok: Boolean, reason: String) {
        if (closed) {
            dismissInternal()
            return
        }
        closed = true
        handler.removeCallbacks(pollRunnable)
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
