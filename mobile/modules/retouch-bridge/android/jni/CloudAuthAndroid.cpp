#include "CloudAuthAndroid.hpp"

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

struct JHeituzCloudAuth : jni::JavaClass<JHeituzCloudAuth> {
  static constexpr auto kJavaDescriptor = "Lcom/heituz/auth/HeituzCloudAuth;";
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
  return (what != nullptr && what[0] != '\0') ? std::string(what) : std::string("로그인에 실패했어요.");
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
      failure = std::make_exception_ptr(std::runtime_error("로그인에 실패했어요."));
    }
  });
  if (failure) std::rethrow_exception(failure);
  return std::move(*output);
}

std::string callStaticStringWithArg(const char* methodName, const std::string& arg) {
  auto cls = JHeituzCloudAuth::javaClassStatic();
  auto method = cls->getStaticMethod<jni::local_ref<jni::JString>(jni::alias_ref<jni::JString>)>(methodName);
  auto jArg = jni::make_jstring(arg);
  auto result = method(cls, jArg);
  return result ? result->toStdString() : std::string();
}

class CloudAuthAndroid final : public margelo::nitro::HybridObject {
public:
  CloudAuthAndroid() : HybridObject("HeiTuzCloudAuth") {}

  void loadHybridMethods() override {
    HybridObject::loadHybridMethods();
    registerHybrids(this, [](margelo::nitro::Prototype& prototype) {
      prototype.registerHybridMethod<CloudAuthAndroid>("loginGoogle", &CloudAuthAndroid::loginGoogle);
      prototype.registerHybridMethod<CloudAuthAndroid>("loginApple", &CloudAuthAndroid::loginApple);
    });
  }

  std::shared_ptr<Promise<std::string>> loginGoogle(const std::string& cloudBaseUrl) {
    return Promise<std::string>::async([cloudBaseUrl] {
      return runWithJni([&] { return callStaticStringWithArg("loginGoogle", cloudBaseUrl); });
    });
  }

  std::shared_ptr<Promise<std::string>> loginApple(const std::string& cloudBaseUrl) {
    return Promise<std::string>::async([cloudBaseUrl] {
      return runWithJni([&] { return callStaticStringWithArg("loginApple", cloudBaseUrl); });
    });
  }
};

} // namespace

std::shared_ptr<margelo::nitro::HybridObject> createAndroidCloudAuth() {
  return std::make_shared<CloudAuthAndroid>();
}

} // namespace heituz
