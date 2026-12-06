// Hand registration for the iOS side: no Nitro codegen. The +load of this class registers the
// HybridObject constructor as soon as the app loads, before any JS calls
// NitroModules.createHybridObject('RetouchBridge'). The pod must link this file's static
// archive with the -ObjC flag so the class is pulled in and +load runs.
// Header search paths must cover the Nitro cpp/ headers and native/retouch-core/include.

#import <Foundation/Foundation.h>

#include "HybridObjectRegistry.hpp"
#include "RetouchBridge.hpp"

namespace heituz {
std::shared_ptr<margelo::nitro::HybridObject> createIosCloudAuth();
std::shared_ptr<margelo::nitro::HybridObject> createIosDeviceAttest();
std::shared_ptr<margelo::nitro::HybridObject> createIosStoreBilling();
}

// Reference the editor key view manager so its +load is linked into the same static archive
// object set as this already-included registration file. The podspec glob compiles the view,
// and this class symbol keeps the linker from dropping that object file.
@interface HeiTuzEditorKeyViewManager : NSObject
@end

@interface HeituzVideoViewManager : NSObject
@end

@interface HeituzRetouchBridgeLoader : NSObject
@end

@implementation HeituzRetouchBridgeLoader

+ (void)load {
  (void)[HeiTuzEditorKeyViewManager class];
  (void)[HeituzVideoViewManager class];
  margelo::nitro::HybridObjectRegistry::registerHybridObjectConstructor(
      "RetouchBridge",
      []() -> std::shared_ptr<margelo::nitro::HybridObject> { return std::make_shared<heituz::RetouchBridge>(); });
  margelo::nitro::HybridObjectRegistry::registerHybridObjectConstructor(
      "HeiTuzCloudAuth",
      []() -> std::shared_ptr<margelo::nitro::HybridObject> { return heituz::createIosCloudAuth(); });
  margelo::nitro::HybridObjectRegistry::registerHybridObjectConstructor(
      "HeiTuzDeviceAttest",
      []() -> std::shared_ptr<margelo::nitro::HybridObject> { return heituz::createIosDeviceAttest(); });
  margelo::nitro::HybridObjectRegistry::registerHybridObjectConstructor(
      "HeiTuzStoreBilling",
      []() -> std::shared_ptr<margelo::nitro::HybridObject> { return heituz::createIosStoreBilling(); });
}

@end
