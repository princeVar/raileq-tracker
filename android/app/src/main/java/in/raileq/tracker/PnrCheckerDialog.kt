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
 * In-app Chromium WebView sheet for official Indian Railways PNR Enquiry
 * (https://www.indianrail.gov.in/enquiry/PNR/PnrEnquiry.html).
 *
 * Flow:
 * 1. Opens the official IndianRail PNR Enquiry page.
 * 2. Auto-fills the 10-digit PNR and clicks initial Submit so the official CAPTCHA dialog appears.
 * 3. Waits patiently while the user enters the CAPTCHA manually and submits.
 * 4. Once IndianRail renders the official status table, extracts ONLY the "Current Status"
 *    column (ignoring Booking Status), updates RailEQ, turns the header emerald green with
 *    the result, and keeps the official page open until the user taps Done ✓.
 */
class PnrCheckerDialog(
    private val context: Context,
    private val pnr: String,
    private val eqId: String,
    private val onEvent: (JSONObject) -> Unit
) {
    private val handler = Handler(Looper.getMainLooper())
    private var dialog: Dialog? = null
    private var webView: WebView? = null
    private var headerLayout: LinearLayout? = null
    private var subtitleView: TextView? = null
    private var closeBtn: TextView? = null
    private var progressBar: ProgressBar? = null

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
            text = "Indian Railways · PNR $pnr"
            setTextColor(Color.WHITE)
            textSize = 14.5f
            setTypeface(null, Typeface.BOLD)
        }

        subtitleView = TextView(context).apply {
            text = "Opening official PNR enquiry…"
            setTextColor(Color.parseColor("#E4BE6A"))
            textSize = 12f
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
                if (confirmedByJs) {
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
                    progressBar?.visibility = View.GONE
                    subtitleView?.text = "Filling PNR — enter CAPTCHA & Submit"
                    handler.removeCallbacks(pollRunnable)
                    handler.postDelayed(pollRunnable, 600L)
                }
            }
        }

        root.addView(header)
        root.addView(progressBar)
        root.addView(wv)

        dlg.setContentView(root)
        val screenHeight = context.resources.displayMetrics.heightPixels
        dlg.window?.apply {
            setLayout(ViewGroup.LayoutParams.MATCH_PARENT, (screenHeight * 0.90).toInt())
            setGravity(Gravity.BOTTOM)
            setBackgroundDrawableResource(android.R.color.white)
        }

        dialog = dlg
        webView = wv
        dlg.show()

        wv.loadUrl("https://www.indianrail.gov.in/enquiry/PNR/PnrEnquiry.html")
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

    /** Called by JS if initial capture had 0 passenger statuses -> keep waiting for CAPTCHA submit. */
    fun resumePolling() {
        handler.post {
            if (closed || confirmedByJs) return@post
            captured = false
            subtitleView?.text = "Enter CAPTCHA & tap Submit to check status"
            handler.removeCallbacks(pollRunnable)
            handler.postDelayed(pollRunnable, 1400L)
        }
    }

    private fun inspectPage() {
        val wv = webView ?: return
        val safePnr = pnr.replace("'", "")

        // Step 1: Fill the official IndianRail PNR input box and click initial Submit so CAPTCHA opens
        if (!formInjected) {
            val fillScript = """
                (function() {
                  var inp = document.getElementById('inputPnrNo')
                    || document.querySelector('input[name="lccp_pnrno1"], input[placeholder*="PNR" i], input[maxlength="10"]');
                  if (!inp) return 'not_ready';
                  var setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
                  setter.call(inp, '$safePnr');
                  inp.dispatchEvent(new Event('input', { bubbles: true }));
                  inp.dispatchEvent(new Event('change', { bubbles: true }));

                  var submitBtn = document.getElementById('modal1')
                    || Array.from(document.querySelectorAll('input[type="button"], input[type="submit"], button')).find(function(b) {
                         var txt = (b.value || b.innerText || '').trim();
                         return /^submit$/i.test(txt) && b.offsetParent !== null;
                       });
                  if (submitBtn) {
                    submitBtn.click();
                    setTimeout(function() {
                      var cap = document.getElementById('inputCaptcha') || document.querySelector('input[placeholder*="Captcha" i]');
                      if (cap) { cap.focus(); }
                    }, 550);
                    return 'submitted_for_captcha';
                  }
                  return 'filled_only';
                })();
            """.trimIndent()
            wv.evaluateJavascript(fillScript) { res ->
                if (res != null && (res.contains("submitted_for_captcha") || res.contains("filled_only"))) {
                    formInjected = true
                    subtitleView?.text = "Enter CAPTCHA & tap Submit"
                }
            }
        }

        // Step 2: Check if official IndianRail result table has rendered after user submitted CAPTCHA
        val readScript = """
            (function() {
              var currentStatuses = [];
              var statusRe = /\b(CNF|Confirmed|Confirm|RAC|GNWL|RLWL|PQWL|TQWL|WL|CAN|Cancelled)\b/i;
              var berthOnlyRe = /\b[A-Z]{1,2}\d{1,2}[\s,\/-]+\d{1,3}\b/i;

              // Official IndianRail table: #passengerDetailsTable or any visible table with "Current Status" header
              var tables = [];
              var official = document.getElementById('passengerDetailsTable');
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
                    if (hTxt.indexOf('coach') !== -1 && hTxt.indexOf('booking') === -1) {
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

                if (domArr.length() > 0 || looksLikeFlushedOrResult(pageText)) {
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
                // Keep waiting while user solves CAPTCHA
            }
        }
    }

    private fun looksLikeFlushedOrResult(text: String): Boolean {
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
