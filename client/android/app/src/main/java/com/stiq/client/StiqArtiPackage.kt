package com.stiq.client

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

/**
 * Registers StiqArtiModule with the React Native bridge.
 *
 * Registration alone is inert: `createTorBackend()` only routes to StiqArti when USE_ARTI_BACKEND is
 * true, and StiqArtiModule loads `libarti_mobile.so` lazily on the first startTor(). So a shipped
 * build carrying this package pays a module instantiation and nothing else — no native library
 * load, no threads, no Tor.
 *
 * It has to be registered even so, because `NativeModules.StiqArti` being undefined is exactly how
 * an Arti-flagged build degrades to UnavailableTorBackend and goes offline. Flipping the flag
 * without this line produces an app that is silently, permanently disconnected.
 */
class StiqArtiPackage : ReactPackage {
    override fun createNativeModules(context: ReactApplicationContext): List<NativeModule> =
        listOf(StiqArtiModule(context))

    override fun createViewManagers(context: ReactApplicationContext): List<ViewManager<*, *>> =
        emptyList()
}
