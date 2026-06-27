#import "AppDelegate.h"

#import <React/RCTBundleURLProvider.h>
#import <React/RCTLinkingManager.h>
#import <BackgroundTasks/BackgroundTasks.h>

// Must match StiqWorkManager.taskIdentifier and Info.plist BGTaskSchedulerPermittedIdentifiers.
static NSString *const kStiqSyncTaskIdentifier = @"com.stiq.client.sync";

@implementation AppDelegate

- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)launchOptions
{
  self.moduleName = @"stiq";
  // You can add your custom initial props in the dictionary below.
  // They will be passed down to the ViewController used by React Native.
  self.initialProps = @{};

  // Register the background-sync task (PLAN.md Obj. 4). The OS decides if/when it runs; the
  // handler re-submits the next request so the jittered cycle continues without the JS layer.
  // Driving the full React Native headless sync here is the documented iOS gap (docs/HANDOFF.md).
  if (@available(iOS 13.0, *)) {
    [[BGTaskScheduler sharedScheduler]
        registerForTaskWithIdentifier:kStiqSyncTaskIdentifier
                           usingQueue:nil
                        launchHandler:^(BGTask *_Nonnull task) {
                          [self scheduleNextSync];
                          [task setTaskCompletedWithSuccess:YES];
                        }];
  }

  return [super application:application didFinishLaunchingWithOptions:launchOptions];
}

// Re-submit a background-refresh request (~30 min out) so the cycle is self-sustaining.
- (void)scheduleNextSync
{
  if (@available(iOS 13.0, *)) {
    BGAppRefreshTaskRequest *request =
        [[BGAppRefreshTaskRequest alloc] initWithIdentifier:kStiqSyncTaskIdentifier];
    request.earliestBeginDate = [NSDate dateWithTimeIntervalSinceNow:30 * 60];
    [[BGTaskScheduler sharedScheduler] submitTaskRequest:request error:nil];
  }
}

// Deep links: organizer response QR is encoded as stiq://cred-resp?data=<b64>. The system
// camera opens it; RCTLinkingManager forwards it to JS (App.tsx Linking handler).
- (BOOL)application:(UIApplication *)application
            openURL:(NSURL *)url
            options:(NSDictionary<UIApplicationOpenURLOptionsKey, id> *)options
{
  return [RCTLinkingManager application:application openURL:url options:options];
}

- (BOOL)application:(UIApplication *)application
    continueUserActivity:(NSUserActivity *)userActivity
      restorationHandler:(void (^)(NSArray<id<UIUserActivityRestoring>> *_Nullable))restorationHandler
{
  return [RCTLinkingManager application:application
                  continueUserActivity:userActivity
                    restorationHandler:restorationHandler];
}

- (NSURL *)sourceURLForBridge:(RCTBridge *)bridge
{
  return [self bundleURL];
}

- (NSURL *)bundleURL
{
#if DEBUG
  return [[RCTBundleURLProvider sharedSettings] jsBundleURLForBundleRoot:@"index"];
#else
  return [[NSBundle mainBundle] URLForResource:@"main" withExtension:@"jsbundle"];
#endif
}

@end
