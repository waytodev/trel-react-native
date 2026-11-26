package to.trel.reactnative

import android.util.Log
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.ReadableType
import org.json.JSONObject
import to.trel.Breadcrumb
import to.trel.Trel
import to.trel.TrelLevel
import to.trel.TrelOptions

/**
 * Bridge between `@trel-to/react-native` and the Android SDK. JS builds OTLP records and events;
 * this module hands them to the native queue so JS errors and native crashes share one session.
 *
 * Every method takes nullable arguments and catches everything: an exception here runs on the
 * native-modules thread, where it is fatal to the host app.
 */
class TrelNativeModule(reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = NAME

    private inline fun safe(method: String, block: () -> Unit) {
        try {
            block()
        } catch (t: Throwable) {
            Log.w(TAG, "$method failed", t)
        }
    }

    @ReactMethod
    fun init(options: ReadableMap?) = safe("init") {
        if (options == null) return@safe
        val screenshot = options.bool("screenshot", true)
        val mask = options.bool("maskAllText", false)
        val replay = options.double("replaySampleRate", 0.0)
        if (Trel.isStarted) {
            Trel.configureCapture(screenshot, mask, replay)
            return@safe
        }
        val apiKey = options.string("apiKey")?.trim()
        if (apiKey.isNullOrEmpty()) return@safe
        val trelOptions = TrelOptions(
            apiKey = apiKey,
            environment = options.string("environment") ?: "production",
            release = options.string("release"),
            service = options.string("service"),
            endpoint = options.string("endpoint") ?: "https://ingest.trel.to",
            enableAnr = options.bool("enableAnr", true),
            enableNetworkBreadcrumbs = options.bool("enableNativeNetwork", false),
            debug = options.bool("debug", false),
            screenshotOnError = screenshot,
            maskAllText = mask,
            replaySampleRate = replay,
            platform = "react-native",
            sdkName = "trel-react-native",
        )
        Trel.init(reactApplicationContext, trelOptions)
    }

    @ReactMethod
    fun enqueue(kind: String?, recordsJson: String?) = safe("enqueue") {
        Trel.enqueueRecords(kind ?: "logs", recordsJson ?: return@safe)
    }

    @ReactMethod
    fun captureException(type: String?, message: String?, stacktrace: String?, mechanism: String?, attributesJson: String?, fatal: Boolean) =
        safe("captureException") {
            Trel.captureRuntimeException(
                type = type ?: "Error",
                message = message ?: "",
                stacktrace = stacktrace ?: "",
                mechanism = mechanism ?: "handled",
                attributes = parseMap(attributesJson),
                fatal = fatal,
            )
        }

    @ReactMethod
    fun addBreadcrumb(message: String?, category: String?, level: String?, dataJson: String?) = safe("addBreadcrumb") {
        Trel.addBreadcrumb(
            Breadcrumb(
                message = message ?: "",
                category = category ?: "default",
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
    fun setUser(id: String?, email: String?, name: String?) = safe("setUser") {
        Trel.setUser(id, email, name)
    }

    @ReactMethod
    fun setTag(key: String?, value: String?) = safe("setTag") {
        Trel.setTag(key ?: return@safe, value)
    }

    @ReactMethod
    fun setContext(name: String?, json: String?) = safe("setContext") {
        Trel.setContext(name ?: return@safe, json)
    }

    @ReactMethod
    fun setScreen(name: String?) = safe("setScreen") {
        Trel.setScreen(name)
    }

    @ReactMethod
    fun setRuntime(json: String?) = safe("setRuntime") {
        Trel.setRuntime(json ?: return@safe)
    }

    @ReactMethod
    fun captureScreenshot(mask: Boolean, id: String?) = safe("captureScreenshot") {
        Trel.captureScreenshot(mask, id)
    }

    @ReactMethod
    fun enqueueAttachment(type: String?, bodyBase64: String?, metaJson: String?) = safe("enqueueAttachment") {
        val bytes = android.util.Base64.decode(bodyBase64 ?: return@safe, android.util.Base64.DEFAULT)
        val meta = parseMap(metaJson)
        Trel.enqueueAttachment(type ?: "attachment", bytes, meta?.get("eventId") as? String, meta?.get("traceId") as? String, false)
    }

    @ReactMethod
    fun enqueueFile(type: String?, path: String?, metaJson: String?) = safe("enqueueFile") {
        val meta = parseMap(metaJson)
        Trel.enqueueFile(type ?: "attachment", path ?: return@safe, meta?.get("eventId") as? String, meta?.get("traceId") as? String)
    }

    @ReactMethod
    fun frameStats(promise: Promise) {
        try {
            val (slow, frozen) = Trel.consumeFrameStats()
            val map = Arguments.createMap()
            map.putInt("slow", slow)
            map.putInt("frozen", frozen)
            promise.resolve(map)
        } catch (t: Throwable) {
            resolveQuietly(promise, null)
        }
    }

    @ReactMethod
    fun setReplayPaused(paused: Boolean) = safe("setReplayPaused") {
        Trel.setReplayPaused(paused)
    }

    @ReactMethod
    fun flush(promise: Promise) {
        try {
            Thread({
                val ok = runCatching { Trel.flush(3_000) }.isSuccess
                resolveQuietly(promise, ok)
            }, "trel-flush").start()
        } catch (t: Throwable) {
            resolveQuietly(promise, false)
        }
    }

    @ReactMethod
    fun getInfo(promise: Promise) {
        try {
            val map = Arguments.createMap()
            map.putString("release", Trel.release ?: "")
            map.putString("sessionId", Trel.sessionId ?: "")
            map.putString("platform", "android")
            map.putDouble("processStartMs", (System.currentTimeMillis() - Trel.uptimeMs()).toDouble())
            map.putBoolean("newArchitecture", isNewArchitecture())
            promise.resolve(map)
        } catch (t: Throwable) {
            resolveQuietly(promise, null)
        }
    }

    private fun resolveQuietly(promise: Promise, value: Any?) {
        try {
            promise.resolve(value)
        } catch (_: Throwable) {
            // promise already settled or bridge torn down
        }
    }

    private fun ReadableMap.string(key: String): String? =
        if (hasKey(key) && getType(key) == ReadableType.String) getString(key) else null

    private fun ReadableMap.bool(key: String, fallback: Boolean): Boolean =
        if (hasKey(key) && getType(key) == ReadableType.Boolean) getBoolean(key) else fallback

    private fun ReadableMap.double(key: String, fallback: Double): Double =
        if (hasKey(key) && getType(key) == ReadableType.Number) getDouble(key) else fallback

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
        private const val TAG = "Trel"
    }
}
