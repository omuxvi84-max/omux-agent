# Capacitor talks to the WebView through JS bridges. Shrinking those classes
# would crash the signed APK after minifyEnabled is turned on.
-keep class com.getcapacitor.** { *; }
-keep class org.apache.cordova.** { *; }
-keep class com.omuxvi.muxi.** { *; }
-dontwarn com.getcapacitor.**
-dontwarn org.apache.cordova.**
-keepattributes *Annotation*
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
