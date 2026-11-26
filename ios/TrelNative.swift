import Foundation
import React
import Trel

/// Bridge between `@trel-to/react-native` and the iOS SDK. JS builds OTLP records and events;
/// this module hands them to the native queue so JS errors and native crashes share one session.
@objc(TrelNative)
final class TrelNative: NSObject {

    @objc static func requiresMainQueueSetup() -> Bool { false }

    @objc(init:)
    func start(_ options: NSDictionary) {
        let screenshot = (options["screenshot"] as? Bool) ?? true
        let mask = (options["maskAllText"] as? Bool) ?? false
        let replay = (options["replaySampleRate"] as? Double) ?? (options["replaySampleRate"] as? NSNumber)?.doubleValue ?? 0
        if let running = Trel.shared {
            running.configureCapture(screenshotOnError: screenshot, maskAllText: mask, replaySampleRate: replay)
            return
        }
        guard let raw = options["apiKey"] as? String else { return }
        let apiKey = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !apiKey.isEmpty else { return }
        var o = TrelOptions(apiKey: apiKey, environment: options["environment"] as? String ?? "production")
        o.release = options["release"] as? String
        o.service = options["service"] as? String
        if let endpoint = options["endpoint"] as? String, let url = URL(string: endpoint) { o.endpoint = url }
        o.enableAppHangs = (options["enableAppHangs"] as? Bool) ?? true
        o.enableNetwork = (options["enableNativeNetwork"] as? Bool) ?? false
        o.enableViewControllerBreadcrumbs = false // RN screens come from JS navigation breadcrumbs
        o.debug = (options["debug"] as? Bool) ?? false
        o.screenshotOnError = (options["screenshot"] as? Bool) ?? true
        o.maskAllText = (options["maskAllText"] as? Bool) ?? false
        o.replaySampleRate = (options["replaySampleRate"] as? Double) ?? (options["replaySampleRate"] as? NSNumber)?.doubleValue ?? 0
        o.platform = "react-native"
        o.sdkName = "trel-react-native"
        Trel.start(o)
    }

    @objc(enqueue:recordsJson:)
    func enqueue(_ kind: String, recordsJson: String) {
        Trel.shared?.enqueueRecords(kind: kind, recordsJson: recordsJson)
    }

    @objc(captureException:message:stacktrace:mechanism:attributesJson:fatal:)
    func captureException(_ type: String, message: String, stacktrace: String, mechanism: String, attributesJson: String, fatal: Bool) {
        Trel.shared?.captureRuntimeException(
            type: type,
            message: message,
            stacktrace: stacktrace,
            mechanism: mechanism,
            attributes: parse(attributesJson),
            fatal: fatal
        )
    }

    @objc(addBreadcrumb:category:level:dataJson:)
    func addBreadcrumb(_ message: String, category: String, level: String, dataJson: String) {
        let lvl: TrelLevel
        switch level {
        case "debug": lvl = .debug
        case "warning", "warn": lvl = .warn
        case "error": lvl = .error
        default: lvl = .info
        }
        Trel.shared?.addBreadcrumb(Breadcrumb(message: message, category: category, level: lvl, data: parse(dataJson)))
    }

    @objc(setUser:email:name:)
    func setUser(_ id: String?, email: String?, name: String?) {
        Trel.shared?.setUser(id: id, email: email, name: name)
    }

    @objc(setTag:value:)
    func setTag(_ key: String, value: String?) {
        Trel.shared?.setTag(key, value)
    }

    @objc(setContext:json:)
    func setContext(_ name: String, json: String?) {
        Trel.shared?.setContext(name: name, json: json)
    }

    @objc(setScreen:)
    func setScreen(_ name: String?) {
        Trel.shared?.setScreen(name)
    }

    @objc(setRuntime:)
    func setRuntime(_ json: String) {
        Trel.shared?.setRuntime(json)
    }

    @objc(captureScreenshot:id:)
    func captureScreenshot(_ mask: Bool, id: String) {
        Trel.shared?.captureScreenshot(maskText: mask, id: id)
    }

    @objc(enqueueAttachment:bodyBase64:metaJson:)
    func enqueueAttachment(_ type: String, bodyBase64: String, metaJson: String) {
        guard let body = Data(base64Encoded: bodyBase64) else { return }
        let meta = parse(metaJson)
        Trel.shared?.enqueueAttachment(type: type, body: body, eventId: meta?["eventId"] as? String, traceId: meta?["traceId"] as? String)
    }

    @objc(enqueueFile:path:metaJson:)
    func enqueueFile(_ type: String, path: String, metaJson: String) {
        let meta = parse(metaJson)
        Trel.shared?.enqueueFile(type: type, path: path, eventId: meta?["eventId"] as? String, traceId: meta?["traceId"] as? String)
    }

    @objc(frameStats:rejecter:)
    func frameStats(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        let stats = Trel.shared?.consumeFrameStats() ?? (slow: 0, frozen: 0)
        resolve(["slow": stats.slow, "frozen": stats.frozen])
    }

    @objc(setReplayPaused:)
    func setReplayPaused(_ paused: Bool) {
        Trel.shared?.setReplayPaused(paused)
    }

    @objc(flush:rejecter:)
    func flush(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        DispatchQueue.global(qos: .utility).async {
            Trel.shared?.flush(timeout: 3)
            resolve(true)
        }
    }

    @objc(getInfo:rejecter:)
    func getInfo(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        let uptime = Trel.shared?.uptimeMs ?? 0
        resolve([
            "release": Trel.shared?.resourceRelease ?? "",
            "sessionId": Trel.sessionId ?? "",
            "platform": "ios",
            "processStartMs": Int(Date().timeIntervalSince1970 * 1000) - uptime,
            "newArchitecture": (Bundle.main.object(forInfoDictionaryKey: "RCTNewArchEnabled") as? Bool) ?? false,
        ])
    }

    private func parse(_ json: String) -> [String: Any]? {
        guard json != "{}", let data = json.data(using: .utf8) else { return nil }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }
}
