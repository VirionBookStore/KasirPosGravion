# Gravion Kasir Android

Android WebView wrapper for the existing production web app:

https://virionbookstore.github.io/KasirPosGravion/

## Build

The GitHub Actions workflow at `.github/workflows/build-apk.yml` builds a debug APK.
It uses JDK 17, Android SDK 35, and Gradle 8.9.

The APK is uploaded as a GitHub Actions artifact named `Gravion-Kasir-debug-apk`.

## Important

- This Android project is separate from the production web app.
- It does not change the GitHub Pages app or its GAS backend.
- WebView data (including IndexedDB and local storage) is separate from Chrome/PWA data.
- Do not uninstall the existing PWA or clear its data until APK login, synchronization, and transaction tests have passed.
- Bluetooth receipt printing is not included in this first build. It will be added and tested as a separate stage.
