#include "StoreBillingAndroid.hpp"

#include <NitroModules/HybridObject.hpp>
#include <NitroModules/JSIConverter+Promise.hpp>
#include <NitroModules/Promise.hpp>
#include <NitroModules/Prototype.hpp>
#include <fbjni/fbjni.h>

#include <exception>
#include <memory>
#include <optional>
#include <stdexcept>
#include <string>
#include <type_traits>
#include <utility>

namespace heituz {

namespace {

namespace jni = facebook::jni;
using margelo::nitro::Promise;

struct JHeituzStoreBilling : jni::JavaClass<JHeituzStoreBilling> {
  static constexpr auto kJavaDescriptor = "Lcom/heituz/billing/HeituzStoreBilling;";
};

std::string extractJniErrorMessage(const jni::JniException& ex) {
  try {
    auto throwable = ex.getThrowable();
    if (throwable) {
      auto message = throwable->getMessage();
      if (message) {
        std::string text = message->toStdString();
        if (!text.empty()) return text;
      }
    }
  } catch (...) {
  }
  const char* what = ex.what();
  return (what != nullptr && what[0] != '\0') ? std::string(what) : std::string("STORE_BILLING_UNAVAILABLE");
}

template <typename Fn>
auto runWithJni(Fn&& fn) -> std::invoke_result_t<Fn> {
  using Result = std::invoke_result_t<Fn>;
  std::exception_ptr failure;
  std::optional<Result> output;
  jni::ThreadScope::WithClassLoader([&] {
    try {
      output.emplace(fn());
    } catch (const jni::JniException& ex) {
      failure = std::make_exception_ptr(std::runtime_error(extractJniErrorMessage(ex)));
    } catch (const std::exception& ex) {
      failure = std::make_exception_ptr(std::runtime_error(ex.what()));
    } catch (...) {
      failure = std::make_exception_ptr(std::runtime_error("STORE_BILLING_UNAVAILABLE"));
    }
  });
  if (failure) std::rethrow_exception(failure);
  return std::move(*output);
}

std::string callStaticStringNoArg(const char* methodName) {
  auto cls = JHeituzStoreBilling::javaClassStatic();
  auto method = cls->getStaticMethod<jni::local_ref<jni::JString>()>(methodName);
  auto result = method(cls);
  return result ? result->toStdString() : std::string();
}

std::string callStaticStringWithArg(const char* methodName, const std::string& arg) {
  auto cls = JHeituzStoreBilling::javaClassStatic();
  auto method = cls->getStaticMethod<jni::local_ref<jni::JString>(jni::alias_ref<jni::JString>)>(methodName);
  auto jArg = jni::make_jstring(arg);
  auto result = method(cls, jArg);
  return result ? result->toStdString() : std::string();
}

class StoreBillingAndroid final : public margelo::nitro::HybridObject {
public:
  StoreBillingAndroid() : HybridObject("HeiTuzStoreBilling") {}

  void loadHybridMethods() override {
    HybridObject::loadHybridMethods();
    registerHybrids(this, [](margelo::nitro::Prototype& prototype) {
      prototype.registerHybridMethod<StoreBillingAndroid>("fetchProducts", &StoreBillingAndroid::fetchProducts);
      prototype.registerHybridMethod<StoreBillingAndroid>("purchase", &StoreBillingAndroid::purchase);
      prototype.registerHybridMethod<StoreBillingAndroid>("restorePurchases", &StoreBillingAndroid::restorePurchases);
      prototype.registerHybridMethod<StoreBillingAndroid>("finishTransaction", &StoreBillingAndroid::finishTransaction);
    });
  }

  std::shared_ptr<Promise<std::string>> fetchProducts(const std::string& productIdsJson) {
    return Promise<std::string>::async([productIdsJson] {
      return runWithJni([&] { return callStaticStringWithArg("fetchProducts", productIdsJson); });
    });
  }

  std::shared_ptr<Promise<std::string>> purchase(const std::string& productId) {
    return Promise<std::string>::async([productId] {
      return runWithJni([&] { return callStaticStringWithArg("purchase", productId); });
    });
  }

  std::shared_ptr<Promise<std::string>> restorePurchases() {
    return Promise<std::string>::async([] {
      return runWithJni([] { return callStaticStringNoArg("restorePurchases"); });
    });
  }

  std::shared_ptr<Promise<std::string>> finishTransaction(const std::string& payloadJson) {
    return Promise<std::string>::async([payloadJson] {
      return runWithJni([&] { return callStaticStringWithArg("finishTransaction", payloadJson); });
    });
  }
};

} // namespace

std::shared_ptr<margelo::nitro::HybridObject> createAndroidStoreBilling() {
  return std::make_shared<StoreBillingAndroid>();
}

} // namespace heituz
