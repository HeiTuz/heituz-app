#import <Foundation/Foundation.h>

#include "HybridObject.hpp"
#include "JSIConverter+Promise.hpp"
#include "Promise.hpp"
#include "Prototype.hpp"

#include <memory>
#include <stdexcept>
#include <string>

@interface HeituzStoreBillingSwift : NSObject
+ (void)fetchProducts:(NSString *)productIdsJson
           completion:(void (^)(NSString * _Nullable json, NSString * _Nullable errorCode))completion;
+ (void)purchase:(NSString *)productId
      completion:(void (^)(NSString * _Nullable json, NSString * _Nullable errorCode))completion;
+ (void)restorePurchases:(void (^)(NSString * _Nullable json, NSString * _Nullable errorCode))completion;
+ (void)finishTransaction:(NSString *)payloadJson
               completion:(void (^)(NSString * _Nullable json, NSString * _Nullable errorCode))completion;
@end

namespace heituz {

using margelo::nitro::Promise;

namespace {

void (^makePromiseCallback(const std::shared_ptr<Promise<std::string>>& promise))(NSString* _Nullable, NSString* _Nullable) {
  return ^(NSString* _Nullable json, NSString* _Nullable errorCode) {
    if (json != nil && errorCode == nil) {
      promise->resolve(std::string(json.UTF8String ?: ""));
      return;
    }
    std::string code = (errorCode != nil && errorCode.length > 0)
        ? std::string(errorCode.UTF8String ?: "STORE_BILLING_FAILED")
        : std::string("STORE_BILLING_FAILED");
    promise->reject(std::make_exception_ptr(std::runtime_error(code)));
  };
}

class StoreBillingIos final : public margelo::nitro::HybridObject {
public:
  StoreBillingIos() : HybridObject("HeiTuzStoreBilling") {}

  void loadHybridMethods() override {
    HybridObject::loadHybridMethods();
    registerHybrids(this, [](margelo::nitro::Prototype& prototype) {
      prototype.registerHybridMethod<StoreBillingIos>("fetchProducts", &StoreBillingIos::fetchProducts);
      prototype.registerHybridMethod<StoreBillingIos>("purchase", &StoreBillingIos::purchase);
      prototype.registerHybridMethod<StoreBillingIos>("restorePurchases", &StoreBillingIos::restorePurchases);
      prototype.registerHybridMethod<StoreBillingIos>("finishTransaction", &StoreBillingIos::finishTransaction);
    });
  }

  std::shared_ptr<Promise<std::string>> fetchProducts(const std::string& productIdsJson) {
    auto promise = Promise<std::string>::create();
    @autoreleasepool {
      NSString* json = [NSString stringWithUTF8String:productIdsJson.c_str()] ?: @"[]";
      [HeituzStoreBillingSwift fetchProducts:json completion:makePromiseCallback(promise)];
    }
    return promise;
  }

  std::shared_ptr<Promise<std::string>> purchase(const std::string& productId) {
    auto promise = Promise<std::string>::create();
    @autoreleasepool {
      NSString* nsProductId = [NSString stringWithUTF8String:productId.c_str()] ?: @"";
      [HeituzStoreBillingSwift purchase:nsProductId completion:makePromiseCallback(promise)];
    }
    return promise;
  }

  std::shared_ptr<Promise<std::string>> restorePurchases() {
    auto promise = Promise<std::string>::create();
    @autoreleasepool {
      [HeituzStoreBillingSwift restorePurchases:makePromiseCallback(promise)];
    }
    return promise;
  }

  std::shared_ptr<Promise<std::string>> finishTransaction(const std::string& payloadJson) {
    auto promise = Promise<std::string>::create();
    @autoreleasepool {
      NSString* json = [NSString stringWithUTF8String:payloadJson.c_str()] ?: @"{}";
      [HeituzStoreBillingSwift finishTransaction:json completion:makePromiseCallback(promise)];
    }
    return promise;
  }
};

} // namespace

std::shared_ptr<margelo::nitro::HybridObject> createIosStoreBilling() {
  return std::make_shared<StoreBillingIos>();
}

} // namespace heituz
