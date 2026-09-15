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
        guard Trel.shared == nil, let apiKey = options["apiKey"] as? String else { return }
        var o = TrelOptions(apiKey: apiKey, environment: options["environment"] as? String ?? "production")
        o.release = options["release"] as? String
        o.service = options["service"] as? String
        if let endpoint = options["endpoint"] as? String, let url = URL(string: endpoint) { o.endpoint = url }
        o.enableAppHangs = (options["enableAppHangs"] as? Bool) ?? true
        o.enableNetwork = (options["enableNativeNetwork"] as? Bool) ?? false
        o.enableViewControllerBreadcrumbs = false // RN screens come from JS navigation breadcrumbs
        o.debug = (options["debug"] as? Bool) ?? false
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

    @objc(flush:rejecter:)
    func flush(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        DispatchQueue.global(qos: .utility).async {
            Trel.shared?.flush(timeout: 3)
            resolve(true)
        }
    }

    @objc(getInfo:rejecter:)
    func getInfo(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        resolve([
            "release": Trel.shared?.resourceRelease ?? "",
            "sessionId": Trel.sessionId ?? "",
            "platform": "ios",
        ])
    }

    private func parse(_ json: String) -> [String: Any]? {
        guard json != "{}", let data = json.data(using: .utf8) else { return nil }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }
}
