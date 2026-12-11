# Gravion Kasir Android

Android WebView wrapper for the production web app:

https://virionbookstore.github.io/KasirPosGravion/

## Build otomatis

GitHub Actions workflow `.github/workflows/build-apk.yml` builds a debug APK on each relevant push and manual run. When all signing secrets are configured, it also builds a signed release APK.

Artifacts:
- `Gravion-Kasir-debug-apk`: for installation/testing only; it may not update an already-installed signed APK.
- `Gravion-Kasir-signed-release-apk`: intended for updating the existing installation only when the keystore, alias, and passwords are the same as the previously distributed APK.

Required repository Actions secrets for the signed release:
- `ANDROID_KEYSTORE_BASE64`
- `ANDROID_KEYSTORE_PASSWORD`
- `ANDROID_KEY_ALIAS`
- `ANDROID_KEY_PASSWORD`

**Do not create a new keystore** if the goal is to update the currently installed APK. A different signing key causes Android's package/signature conflict.

## Android bridge

The native bridge supports saving receipt images to the Gallery, sharing receipt images, sending a receipt image to a manually entered WhatsApp number, and camera permission requests. The current production `app.js` button IDs are wired in the WebView observer.

## Important testing notes

- The Android app loads the hosted production web app; this branch does not deploy or change GitHub Pages or GAS.
- WebView storage is separate from Chrome/PWA storage. Do not uninstall the existing app or clear its data before verifying login, sync, and transactions.
- Debug APK signing differs from a previously installed release APK. Use the signed release artifact only after confirming it uses the original release keystore.
- Test on a spare device or after backup: login/session persistence, camera scan permission, save receipt to Gallery, WhatsApp image send to a manually typed number, and receipt printing.
- Printer integration is not included in this stage.
