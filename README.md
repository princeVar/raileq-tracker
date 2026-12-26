# RailEQ — Personal EQ & Goodwill Ledger (Offline Mobile PWA)

A private, 100% local-first mobile web app built for an **IRTS Officer** to track daily Emergency Quota (EQ) recommendations, confirm what got done, and maintain a searchable **Goodwill Bank** of people you obliged (tagged by where they can help you).

---

## Key Features

- **5-Second WhatsApp Smart Paste:** Copy any WhatsApp EQ request message and paste it into the `+` screen — automatically extracts **10-digit PNR**, **5-digit Train No.**, **Journey Date**, **Class (`1A/2A/3A/3E/CC/EC/SL`)**, **Pax count**, **Route**, **HQ/Colleague Channel**, and matches existing contacts.
- **Obliged Person vs. Passenger Separation:** Credits the requester (e.g., *Dr. Anil Sharma, AIIMS*) in your Goodwill Bank even when the EQ is for their brother/friend.
- **Post-Charting Pending Queue:** Home screen highlights pending EQs awaiting confirmation with 1-tap **`✓ Done`**, **`½ Partial`**, and **`✕ Not Done`** buttons, plus a 1-tap **WhatsApp Update** message composer.
- **Searchable Goodwill Bank ("Who can help me?"):** Search instantly by help domain (*Medical, Police, Civil Admin, Judiciary, Railways, Education, Banking...*) or city (*"Medical Delhi"*), ranked by how many EQs you got done for them. Also logs **Help Taken Back (Reciprocity)** and **Cross-Zone Railway Colleagues** who helped you.
- **100% Private & Offline:** All records stay strictly on your device (IndexedDB + localStorage mirror). Includes an optional **4-Digit Privacy PIN Lock** and **Dark Mode**.
- **1-Click Excel & Backup:** Download a genuine 4-sheet **`.xlsx` Excel workbook** (*Summary, EQ Ledger, People Goodwill Bank, Help Taken Back*), `.csv`, or full `.json` backup/restore.

---

## How to Run Locally (Laptop + Phone on Same Wi-Fi)

```powershell
node server.mjs
```

Open `http://localhost:4173` on your laptop, or the printed `http://<your-ip>:4173` URL on your phone.

---

## How to Install on Your Phone Home Screen (Permanent Offline App)

Because RailEQ has **zero backend and zero server database** (100% of your data lives strictly inside your phone's local storage), the easiest way to install it as a real standalone app on Android or iPhone is to host the static app files on a free private HTTPS link:

1. **Netlify Drop (Fastest — 30 seconds, no Git needed):**
   - Go to [app.netlify.com/drop](https://app.netlify.com/drop)
   - Drag and drop this entire `EQ tracker` folder.
   - Open the generated `https://...netlify.app` link on your phone:
     - **Android (Chrome):** Tap **⋮ Menu → Add to Home screen → Install**.
     - **iPhone (Safari):** Tap **Share → Add to Home Screen**.
   - Once opened once, the built-in Service Worker caches everything so it works **100% offline** even in low-network areas or on trains.
2. **GitHub Pages / Cloudflare Pages:** Works identically — deploy the folder as a static site.

> **Tip:** Since data is stored locally on your phone for maximum privacy, tap the **⚙ Settings** icon every couple of weeks and download a **JSON Backup** (or Excel `.xlsx`) to your phone/Google Drive so your records stay safe if you ever change phones.
