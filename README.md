# BPP Site Photos

Progressive web app for taking construction photos by structure and syncing them to a shared OneDrive folder.

- Pick a structure from the list or from a zone on the plot plan, take or choose photos, tap Sync.
- Photos go to `BPP Site Photos/<Zone>/<Structure>/YYYY-MM-DD_HHMMSS.jpg` (time the photo was taken).
- Works offline: photos wait in the phone (IndexedDB) and upload later.
- Zones, structures and zone boundaries live in `BPP Site Photos/_app/config.json`, edited in the app by admins.
- Try it without setup: open the site with `?demo=1`.

Setup: fill `js/config.js` (clientId, shareUrl), host the folder on HTTPS (GitHub Pages), register the
redirect URI as a Single-page application in Microsoft Entra. Full steps are in the installation guide.

No build step. Libraries: @azure/msal-browser 4.30.0 (MIT, vendor/), Geist font (SIL OFL, fonts/).
