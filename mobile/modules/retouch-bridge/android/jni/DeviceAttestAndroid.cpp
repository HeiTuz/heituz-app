#include "DeviceAttestAndroid.hpp"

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

struct JHeituzDeviceAttest : jni::JavaClass<JHeituzDeviceAttest> {
  static constexpr auto kJavaDescriptor = "Lcom/heituz/attest/HeituzDeviceAttest;";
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
  return (what != nullptr && what[0] != '\0') ? std::string(what) : std::string("DEVICE_ATTEST_FAILED");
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
      failure = std::make_exception_ptr(std::runtime_error("DEVICE_ATTEST_FAILED"));
    }
  });
  if (failure) std::rethrow_exception(failure);
  return std::move(*output);
}

class DeviceAttestAndroid final : public margelo::nitro::HybridObject {
public:
  DeviceAttestAndroid() : HybridObject("HeiTuzDeviceAttest") {}

  void loadHybridMethods() override {
    HybridObject::loadHybridMethods();
    registerHybrids(this, [](margelo::nitro::Prototype& prototype) {
      prototype.registerHybridMethod<DeviceAttestAndroid>("attest", &DeviceAttestAndroid::attest);
      prototype.registerHybridMethod<DeviceAttestAndroid>("resetKey", &DeviceAttestAndroid::resetKey);
    });
  }

  std::shared_ptr<Promise<std::string>> attest(
      const std::string& nonce,
      bool forceNewKey,
      const std::string& cloudProjectNumber) {
    return Promise<std::string>::async([nonce, forceNewKey, cloudProjectNumber] {
      return runWithJni([&] {
        auto cls = JHeituzDeviceAttest::javaClassStatic();
        auto method = cls->getStaticMethod<jni::local_ref<jni::JString>(
            jni::alias_ref<jni::JString>, jboolean, jni::alias_ref<jni::JString>)>("attest");
        auto jNonce = jni::make_jstring(nonce);
        auto jProjectNumber = jni::make_jstring(cloudProjectNumber);
        auto result = method(cls, jNonce, forceNewKey ? JNI_TRUE : JNI_FALSE, jProjectNumber);
        return result ? result->toStdString() : std::string();
      });
    });
  }

  std::shared_ptr<Promise<bool>> resetKey() {
    return Promise<bool>::async([] {
      return runWithJni([] {
        auto cls = JHeituzDeviceAttest::javaClassStatic();
        auto method = cls->getStaticMethod<jboolean()>("resetKey");
        return method(cls) == JNI_TRUE;
      });
    });
  }
};

} // namespace

std::shared_ptr<margelo::nitro::HybridObject> createAndroidDeviceAttest() {
  return std::make_shared<DeviceAttestAndroid>();
}

} // namespace heituz
