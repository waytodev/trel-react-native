package to.trel.reactnative

import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import org.json.JSONObject
import to.trel.Breadcrumb
import to.trel.Trel
import to.trel.TrelLevel
import to.trel.TrelOptions

/**
 * Bridge between `@trel-to/react-native` and the Android SDK. JS builds OTLP records and events;
 * this module hands them to the native queue so JS errors and native crashes share one session.
 */
class TrelNativeModule(reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = NAME

    @ReactMethod
    fun init(options: ReadableMap) {
        val screenshot = if (options.hasKey("screenshot")) options.getBoolean("screenshot") else true
        val mask = if (options.hasKey("maskAllText")) options.getBoolean("maskAllText") else false
        val replay = if (options.hasKey("replaySampleRate")) options.getDouble("replaySampleRate") else 0.0
        if (Trel.isStarted) {
            Trel.configureCapture(screenshot, mask, replay)
            return
        }
        val apiKey = options.getString("apiKey") ?: return
        val trelOptions = TrelOptions(
            apiKey = apiKey,
            environment = options.getString("environment") ?: "production",
            release = options.getString("release"),
            service = options.getString("service"),
            endpoint = options.getString("endpoint") ?: "https://ingest.trel.to",
            enableAnr = if (options.hasKey("enableAnr")) options.getBoolean("enableAnr") else true,
            enableNetworkBreadcrumbs = if (options.hasKey("enableNativeNetwork")) options.getBoolean("enableNativeNetwork") else false,
            debug = if (options.hasKey("debug")) options.getBoolean("debug") else false,
            screenshotOnError = if (options.hasKey("screenshot")) options.getBoolean("screenshot") else true,
            maskAllText = if (options.hasKey("maskAllText")) options.getBoolean("maskAllText") else false,
            replaySampleRate = if (options.hasKey("replaySampleRate")) options.getDouble("replaySampleRate") else 0.0,
            platform = "react-native",
            sdkName = "trel-react-native",
        )
        Trel.init(reactApplicationContext, trelOptions)
    }

    @ReactMethod
    fun enqueue(kind: String, recordsJson: String) {
        Trel.enqueueRecords(kind, recordsJson)
    }

    @ReactMethod
    fun captureException(type: String, message: String, stacktrace: String, mechanism: String, attributesJson: String, fatal: Boolean) {
        Trel.captureRuntimeException(
            type = type,
            message = message,
            stacktrace = stacktrace,
            mechanism = mechanism,
            attributes = parseMap(attributesJson),
            fatal = fatal,
        )
    }

    @ReactMethod
    fun addBreadcrumb(message: String, category: String, level: String, dataJson: String) {
        Trel.addBreadcrumb(
            Breadcrumb(
                message = message,
                category = category,
                level = when (level) {
                    "debug" -> TrelLevel.DEBUG
                    "warning", "warn" -> TrelLevel.WARN
                    "error" -> TrelLevel.ERROR
                    else -> TrelLevel.INFO
                },
                data = parseMap(dataJson),
            ),
        )
    }

    @ReactMethod
    fun setUser(id: String?, email: String?, name: String?) {
        Trel.setUser(id, email, name)
    }

    @ReactMethod
    fun setTag(key: String, value: String?) {
        Trel.setTag(key, value)
    }

    @ReactMethod
    fun setContext(name: String, json: String?) {
        Trel.setContext(name, json)
    }

    @ReactMethod
    fun setScreen(name: String?) {
        Trel.setScreen(name)
    }

    @ReactMethod
    fun setRuntime(json: String) {
        Trel.setRuntime(json)
    }

    @ReactMethod
    fun captureScreenshot(mask: Boolean, id: String) {
        Trel.captureScreenshot(mask, id)
    }

    @ReactMethod
    fun enqueueAttachment(type: String, bodyBase64: String, metaJson: String) {
        val bytes = runCatching { android.util.Base64.decode(bodyBase64, android.util.Base64.DEFAULT) }.getOrNull() ?: return
        val meta = parseMap(metaJson)
        Trel.enqueueAttachment(type, bytes, meta?.get("eventId") as? String, meta?.get("traceId") as? String, false)
    }

    @ReactMethod
    fun enqueueFile(type: String, path: String, metaJson: String) {
        val meta = parseMap(metaJson)
        Trel.enqueueFile(type, path, meta?.get("eventId") as? String, meta?.get("traceId") as? String)
    }

    @ReactMethod
    fun frameStats(promise: Promise) {
        val (slow, frozen) = Trel.consumeFrameStats()
        val map = Arguments.createMap()
        map.putInt("slow", slow)
        map.putInt("frozen", frozen)
        promise.resolve(map)
    }

    @ReactMethod
    fun setReplayPaused(paused: Boolean) {
        Trel.setReplayPaused(paused)
    }

    @ReactMethod
    fun flush(promise: Promise) {
        Thread {
            Trel.flush(3_000)
            promise.resolve(true)
        }.start()
    }

    @ReactMethod
    fun getInfo(promise: Promise) {
        val map = Arguments.createMap()
        map.putString("release", Trel.release ?: "")
        map.putString("sessionId", Trel.sessionId ?: "")
        map.putString("platform", "android")
        map.putDouble("processStartMs", (System.currentTimeMillis() - Trel.uptimeMs()).toDouble())
        map.putBoolean("newArchitecture", isNewArchitecture())
        promise.resolve(map)
    }

    private fun parseMap(json: String?): Map<String, Any?>? {
        if (json.isNullOrBlank() || json == "{}") return null
        return try {
            val obj = JSONObject(json)
            val out = LinkedHashMap<String, Any?>()
            for (key in obj.keys()) out[key] = obj.opt(key)
            out
        } catch (_: Throwable) {
            null
        }
    }

    private fun isNewArchitecture(): Boolean = runCatching {
        val flags = Class.forName("com.facebook.react.internal.featureflags.ReactNativeFeatureFlags")
        val method = flags.methods.firstOrNull { it.name == "enableBridgelessArchitecture" && it.parameterTypes.isEmpty() }
        method?.invoke(null) as? Boolean ?: false
    }.getOrDefault(false)

    companion object {
        const val NAME = "TrelNative"
    }
}
