//
//  StiqWorkManager.m — Objective-C bridge exposing the Swift StiqWorkManager to React Native.
//
//  scheduleSync / cancelSync are fire-and-forget (no promise), matching the JS contract
//  in client/src/background/syncTask.ts where both return void.
//
#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(StiqWorkManager, NSObject)

RCT_EXTERN_METHOD(scheduleSync:(nonnull NSNumber *)intervalMinutes
                  flexMinutes:(nonnull NSNumber *)flexMinutes)

RCT_EXTERN_METHOD(cancelSync)

@end
