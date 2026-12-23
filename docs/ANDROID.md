# Android release

Every push to `main` runs **Test and build APK**: it tests the real backend and app, builds the signed APK, then starts it on an Android 15 emulator. Download it from the run page under **Artifacts > muxi-release-apk**.

## Keep one signing key

Android only installs an update signed with the same key. Until you add yours, each build uses a one-time key, so a new build means uninstalling the old one first. To fix this once:

```bash
keytool -genkeypair -keystore muxi.jks -alias muxi -keyalg RSA -keysize 3072 -validity 10000
base64 -w0 muxi.jks   # macOS: base64 -i muxi.jks
```

In GitHub open **Settings > Secrets and variables > Actions** and add:

| Secret | Value |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | the base64 text |
| `ANDROID_KEYSTORE_PASSWORD` | the password you chose |
| `ANDROID_KEY_ALIAS` | `muxi` |

Use the same password for the key and the keystore. Back up `muxi.jks` outside this repository: if it is lost, installed apps can never be updated.

## Build locally

Needs Node 24, JDK 21 and the Android SDK: `npm ci && npm run android:sync`, then `cd android && ./gradlew assembleRelease`.
