# Installing REVELation Snapshot Presenter on Android

The app isn't in the Play Store. You install it from the APK file you were given. This is called
side-loading.

**You need:** an Android phone or tablet with Android 8 or newer and a 64-bit processor (almost
any phone from the last several years).

## Install

1. Copy the file `revelation-snapshot-<version>-release.apk` to the phone. You can download it, receive
   it by email or chat, or copy it over USB.
2. On the phone, open the file. You can tap the download notification, or open it from the
   **Files** app.
3. Android will say that your browser or Files app isn't allowed to install apps. Tap
   **Settings**, turn on **Allow from this source**, and go back.
4. Tap **Install**. If Google Play Protect asks to scan the app, let it. It may say the app is
   from an unknown developer. That's expected for an app outside the Play Store.
5. Open **REVELation** from your app list. The first start takes a few seconds while it sets
   itself up.

## Updating

Open the newer APK the same way and tap **Update**. Your presentations, media and pairings stay.

If Android says the app **conflicts with an existing package** or **isn't compatible**, that copy
was signed by someone else. Get the APK from the same source as before. Uninstalling the old app
also deletes its presentations and pairings.

## Using it

- **Add presentations** with the **+** button: import a `.revel` or `.zip` file, a web address,
  or scan the QR code a computer shows when you press **A** in a presentation (the computer must
  be in network mode).
- **Tap a presentation** to show it on the phone or to present with the remote.
- **Peering** (in the **+** menu) lets computers running REVELation on the same Wi-Fi pair with
  the phone. Then **Peer Push** in the remote opens your presentation on them.
- **CCLI licence:** long-press any presentation and choose **Set Browser CCLI License**.

## For the careful: check the signature

Official builds are signed with a certificate whose SHA-256 fingerprint is:

```
42:7B:AC:83:9D:EF:85:C1:51:EB:26:B6:3C:46:B9:CA:8D:A2:DE:DB:77:9E:C0:DF:25:B9:72:C1:AC:E6:F5:21
```

With the Android SDK's build tools: `apksigner verify --print-certs <file>.apk` shows it as
`Signer #1 certificate SHA-256 digest`.
