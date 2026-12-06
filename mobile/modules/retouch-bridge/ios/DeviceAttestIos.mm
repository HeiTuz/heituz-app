#import <Foundation/Foundation.h>

#include "HybridObject.hpp"
#include "JSIConverter+Promise.hpp"
#include "Promise.hpp"
#include "Prototype.hpp"

#include <memory>
#include <stdexcept>
#include <string>

@interface HeituzDeviceAttestSwift : NSObject
+ (void)attest:(NSString *)nonce
   forceNewKey:(BOOL)forceNewKey
    completion:(void (^)(NSString * _Nullable json, NSString * _Nullable errorCode))completion;
+ (BOOL)resetKey;
@end

namespace heituz {

using margelo::nitro::Promise;

namespace {

class DeviceAttestIos final : public margelo::nitro::HybridObject {
public:
  DeviceAttestIos() : HybridObject("HeiTuzDeviceAttest") {}

  void loadHybridMethods() override {
    HybridObject::loadHybridMethods();
    registerHybrids(this, [](margelo::nitro::Prototype& prototype) {
      prototype.registerHybridMethod<DeviceAttestIos>("attest", &DeviceAttestIos::attest);
      prototype.registerHybridMethod<DeviceAttestIos>("resetKey", &DeviceAttestIos::resetKey);
    });
  }

  std::shared_ptr<Promise<std::string>> attest(
      const std::string& nonce,
      bool forceNewKey,
      const std::string& cloudProjectNumber) {
    (void)cloudProjectNumber;
    auto promise = Promise<std::string>::create();
    @autoreleasepool {
      NSString* nsNonce = [NSString stringWithUTF8String:nonce.c_str()] ?: @"";
      [HeituzDeviceAttestSwift attest:nsNonce
                          forceNewKey:(forceNewKey ? YES : NO)
                           completion:^(NSString* _Nullable json, NSString* _Nullable errorCode) {
        if (json != nil && errorCode == nil) {
          promise->resolve(std::string(json.UTF8String ?: ""));
          return;
        }
        std::string code = (errorCode != nil && errorCode.length > 0)
            ? std::string(errorCode.UTF8String ?: "DEVICE_ATTEST_FAILED")
            : std::string("DEVICE_ATTEST_FAILED");
        promise->reject(std::make_exception_ptr(std::runtime_error(code)));
      }];
    }
    return promise;
  }

  std::shared_ptr<Promise<bool>> resetKey() {
    auto promise = Promise<bool>::create();
    @autoreleasepool {
      promise->resolve([HeituzDeviceAttestSwift resetKey] == YES);
    }
    return promise;
  }
};

} // namespace

std::shared_ptr<margelo::nitro::HybridObject> createIosDeviceAttest() {
  return std::make_shared<DeviceAttestIos>();
}

} // namespace heituz
