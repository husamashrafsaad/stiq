# Add project specific ProGuard rules here.
# By default, the flags in this file are appended to flags specified
# in /usr/local/Cellar/android-sdk/24.3.3/tools/proguard/proguard-android.txt
# You can edit the include path and order by changing the proguardFiles
# directive in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# Add any project specific keep options here:

# ── Keeps for a minified release build (minifyEnabled + shrinkResources) ──────────────────────────
# R8 cannot see classes reached only via reflection or JNI, so it would strip them and the release
# APK would crash at runtime where a debug APK (never minified) works. These are the non-framework
# reflection/JNI entry points this app relies on. (React Native's bundled proguard-android.txt
# already keeps the RN framework, @DoNotStrip/JNI classes, Hermes and the JS bridge.)

# Bundled Tor daemon + pluggable transports (loaded via JNI / service reflection).
-keep class org.torproject.** { *; }
-keep class IPtProxy.** { *; }

# This app's native modules — registered from Kotlin and bridged by name from JS, so keep the
# module + package classes and their members intact.
-keep class com.stiq.client.**Module { *; }
-keep class com.stiq.client.**Package { *; }

# op-sqlite (SQLCipher) — the encrypted event store's native adapter.
-keep class com.op.** { *; }
-keep class io.requery.android.database.** { *; }
