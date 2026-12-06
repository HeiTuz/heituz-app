#include "PhotoLibraryAndroid.hpp"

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

struct JHeituzPhotoLibrary : jni::JavaClass<JHeituzPhotoLibrary> {
  static constexpr auto kJavaDescriptor = "Lcom/heituz/photo/HeituzPhotoLibrary;";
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
  return (what != nullptr && what[0] != '\0') ? std::string(what) : std::string("사진첩 작업에 실패했어요.");
}

template <typename Fn>
auto runWithJni(Fn&& fn) -> std::invoke_result_t<Fn> {
  using Result = std::invoke_result_t<Fn>;
  std::exception_ptr failure;
  if constexpr (std::is_void_v<Result>) {
    jni::ThreadScope::WithClassLoader([&] {
      try {
        fn();
      } catch (const jni::JniException& ex) {
        failure = std::make_exception_ptr(std::runtime_error(extractJniErrorMessage(ex)));
      } catch (const std::exception& ex) {
        failure = std::make_exception_ptr(std::runtime_error(ex.what()));
      } catch (...) {
        failure = std::make_exception_ptr(std::runtime_error("사진첩 작업에 실패했어요."));
      }
    });
    if (failure) std::rethrow_exception(failure);
  } else {
    std::optional<Result> output;
    jni::ThreadScope::WithClassLoader([&] {
      try {
        output.emplace(fn());
      } catch (const jni::JniException& ex) {
        failure = std::make_exception_ptr(std::runtime_error(extractJniErrorMessage(ex)));
      } catch (const std::exception& ex) {
        failure = std::make_exception_ptr(std::runtime_error(ex.what()));
      } catch (...) {
        failure = std::make_exception_ptr(std::runtime_error("사진첩 작업에 실패했어요."));
      }
    });
    if (failure) std::rethrow_exception(failure);
    return std::move(*output);
  }
}

std::string callStaticStringNoArg(const char* methodName) {
  auto cls = JHeituzPhotoLibrary::javaClassStatic();
  auto method = cls->getStaticMethod<jni::local_ref<jni::JString>()>(methodName);
  auto result = method(cls);
  return result ? result->toStdString() : std::string();
}

std::string callStaticStringWithArg(const char* methodName, const std::string& arg) {
  auto cls = JHeituzPhotoLibrary::javaClassStatic();
  auto method = cls->getStaticMethod<jni::local_ref<jni::JString>(jni::alias_ref<jni::JString>)>(methodName);
  auto jArg = jni::make_jstring(arg);
  auto result = method(cls, jArg);
  return result ? result->toStdString() : std::string();
}

bool callStaticBoolWithArg(const char* methodName, const std::string& arg) {
  auto cls = JHeituzPhotoLibrary::javaClassStatic();
  auto method = cls->getStaticMethod<jboolean(jni::alias_ref<jni::JString>)>(methodName);
  auto jArg = jni::make_jstring(arg);
  return method(cls, jArg) == JNI_TRUE;
}

class PhotoLibraryAndroid final : public margelo::nitro::HybridObject {
public:
  PhotoLibraryAndroid() : HybridObject("HeiTuzPhotoLibrary") {}

  void loadHybridMethods() override {
    HybridObject::loadHybridMethods();
    registerHybrids(this, [](margelo::nitro::Prototype& prototype) {
      prototype.registerHybridMethod<PhotoLibraryAndroid>("pickPhoto", &PhotoLibraryAndroid::pickPhoto);
      prototype.registerHybridMethod<PhotoLibraryAndroid>("savePhoto", &PhotoLibraryAndroid::savePhoto);
      prototype.registerHybridMethod<PhotoLibraryAndroid>("sharePhoto", &PhotoLibraryAndroid::sharePhoto);
      prototype.registerHybridMethod<PhotoLibraryAndroid>("getAccess", &PhotoLibraryAndroid::getAccess);
      prototype.registerHybridMethod<PhotoLibraryAndroid>("requestAccess", &PhotoLibraryAndroid::requestAccess);
      prototype.registerHybridMethod<PhotoLibraryAndroid>("listPhotos", &PhotoLibraryAndroid::listPhotos);
      prototype.registerHybridMethod<PhotoLibraryAndroid>("thumbnail", &PhotoLibraryAndroid::thumbnail);
      prototype.registerHybridMethod<PhotoLibraryAndroid>("openAsset", &PhotoLibraryAndroid::openAsset);
      prototype.registerHybridMethod<PhotoLibraryAndroid>("manageLimited", &PhotoLibraryAndroid::manageLimited);
      prototype.registerHybridMethod<PhotoLibraryAndroid>("getRevision", &PhotoLibraryAndroid::getRevision);
      prototype.registerHybridMethod<PhotoLibraryAndroid>("releaseInput", &PhotoLibraryAndroid::releaseInput);
    });
  }

  std::shared_ptr<Promise<std::string>> pickPhoto() {
    return Promise<std::string>::async([] {
      return runWithJni([] { return callStaticStringNoArg("pickPhoto"); });
    });
  }

  std::shared_ptr<Promise<bool>> savePhoto(const std::string& path) {
    return Promise<bool>::async([path] {
      return runWithJni([&] { return callStaticBoolWithArg("savePhoto", path); });
    });
  }

  std::shared_ptr<Promise<bool>> sharePhoto(const std::string& path) {
    return Promise<bool>::async([path] {
      return runWithJni([&] { return callStaticBoolWithArg("sharePhoto", path); });
    });
  }

  std::shared_ptr<Promise<std::string>> getAccess() {
    return Promise<std::string>::async([] {
      return runWithJni([] { return callStaticStringNoArg("getAccess"); });
    });
  }

  std::shared_ptr<Promise<std::string>> requestAccess() {
    return Promise<std::string>::async([] {
      return runWithJni([] { return callStaticStringNoArg("requestAccess"); });
    });
  }

  std::shared_ptr<Promise<std::string>> listPhotos() {
    return Promise<std::string>::async([] {
      return runWithJni([] { return callStaticStringNoArg("listPhotos"); });
    });
  }

  std::shared_ptr<Promise<std::string>> thumbnail(const std::string& assetId) {
    return Promise<std::string>::async([assetId] {
      return runWithJni([&] { return callStaticStringWithArg("thumbnail", assetId); });
    });
  }

  std::shared_ptr<Promise<std::string>> openAsset(const std::string& assetId) {
    return Promise<std::string>::async([assetId] {
      return runWithJni([&] { return callStaticStringWithArg("openAsset", assetId); });
    });
  }

  std::shared_ptr<Promise<void>> manageLimited() {
    return Promise<void>::async([] {
      runWithJni([] {
        auto cls = JHeituzPhotoLibrary::javaClassStatic();
        auto method = cls->getStaticMethod<void()>("manageLimited");
        method(cls);
      });
    });
  }

  double getRevision() {
    return runWithJni([] {
      auto cls = JHeituzPhotoLibrary::javaClassStatic();
      static const auto method = cls->getStaticMethod<jlong()>("getRevision");
      return static_cast<double>(method(cls));
    });
  }

  void releaseInput(const std::string& path) {
    runWithJni([&] {
      auto cls = JHeituzPhotoLibrary::javaClassStatic();
      static const auto method = cls->getStaticMethod<void(jni::alias_ref<jni::JString>)>("releaseInput");
      auto jPath = jni::make_jstring(path);
      method(cls, jPath);
    });
  }
};

} // namespace

std::shared_ptr<margelo::nitro::HybridObject> createAndroidPhotoLibrary() {
  return std::make_shared<PhotoLibraryAndroid>();
}

} // namespace heituz
