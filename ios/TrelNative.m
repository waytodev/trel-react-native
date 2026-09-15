#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(TrelNative, NSObject)

RCT_EXTERN_METHOD(init:(NSDictionary *)options)
RCT_EXTERN_METHOD(enqueue:(NSString *)kind recordsJson:(NSString *)recordsJson)
RCT_EXTERN_METHOD(captureException:(NSString *)type
                  message:(NSString *)message
                  stacktrace:(NSString *)stacktrace
                  mechanism:(NSString *)mechanism
                  attributesJson:(NSString *)attributesJson
                  fatal:(BOOL)fatal)
RCT_EXTERN_METHOD(addBreadcrumb:(NSString *)message
                  category:(NSString *)category
                  level:(NSString *)level
                  dataJson:(NSString *)dataJson)
RCT_EXTERN_METHOD(setUser:(NSString * _Nullable)id
                  email:(NSString * _Nullable)email
                  name:(NSString * _Nullable)name)
RCT_EXTERN_METHOD(setTag:(NSString *)key value:(NSString * _Nullable)value)
RCT_EXTERN_METHOD(flush:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(getInfo:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)

+ (BOOL)requiresMainQueueSetup
{
  return NO;
}

@end
