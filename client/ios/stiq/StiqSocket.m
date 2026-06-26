//
//  StiqSocket.m — Objective-C bridge exposing the Swift StiqSocket to React Native.
//
#import <React/RCTBridgeModule.h>
#import <React/RCTEventEmitter.h>

@interface RCT_EXTERN_MODULE(StiqSocket, RCTEventEmitter)

RCT_EXTERN_METHOD(connect:(NSString *)url
                  socksHost:(NSString *)socksHost
                  socksPort:(nonnull NSNumber *)socksPort
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(send:(NSString *)message
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(close:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

@end
