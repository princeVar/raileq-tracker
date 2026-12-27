# RailEQ — Personal EQ & Goodwill Ledger (Android APK + Offline PWA)

A private, 100% local-first **Android app (`.apk`)** and offline mobile web app built for an **IRTS Officer** to track daily Emergency Quota (EQ) recommendations, check official Indian Railways PNR status, and maintain a searchable **Goodwill Bank** of people you obliged.

---

## Download & Install on Android

* **Direct APK Download:** https://github.com/princeVar/raileq-tracker/releases/latest/download/RailEQ.apk
* **Web / iPhone PWA:** https://princevar.github.io/raileq-tracker/

*(Once installed on Android, open **⚙ Settings → Check for Updates** anytime to automatically download and install future versions in place with zero data loss.)*

---

## Key Features

- **Decluttered Datewise Agenda:** Opens straight to a calm, date-grouped view (**Past / Charted**, **Today**, **Tomorrow**, **Upcoming**) with a slim summary strip and compact expandable EQ rows.
- **Official Indian Railways PNR Enquiry (Android APK):**
  - Tap **`🔍 Check Status`** on any Pending EQ to open official **`indianrail.gov.in/enquiry/PNR/PnrEnquiry.html`** inside the app, pre-filled with the 10-digit PNR and ready for your CAPTCHA.
  - Once IndianRail displays the result table, RailEQ reads **strictly the `Current Status` column** (ignoring `Booking Status`), automatically updates your EQ (`✓ Done`, `½ Partial`, `✕ Not Done`, or live `WL/RAC` badge + berths), and keeps the official page open until you tap **`Done ✓`**.
- **Built-In Self-Updater:** **⚙ Settings → Check for Updates** checks GitHub for newer releases, downloads the signed APK with live progress, and launches the Android installer in 1 tap.
- **WhatsApp Share & Smart Paste:** Long-press any EQ message in **WhatsApp → Share → RailEQ** (or paste into `+`) to auto-extract PNR, Train No., Journey Date, Class, Pax count, Route, Channel, and match existing contacts.
- **Searchable Goodwill Bank ("Who can help me?"):** Separates **Obliged Person** from **Passenger**, tags contacts by help domain (*Medical, Police, Civil Admin, Railways, Judiciary, Education, Banking...*), tracks **Help Taken Back (Reciprocity)**, and records **Cross-Zone Colleagues** who helped you.
- **100% Private & Offline:** All records stay strictly on your phone. Includes a **4-Digit Privacy PIN Lock** (with auto re-lock on resume), **Dark Mode**, and 1-click **4-sheet Excel (`.xlsx`)** / **JSON Backup & Restore**.
