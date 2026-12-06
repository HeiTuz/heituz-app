#include "CameraAndroid.hpp"

#include "heituz_retouch.h"

#include <NitroModules/HybridObject.hpp>
#include <NitroModules/JSIConverter+Promise.hpp>
#include <NitroModules/Promise.hpp>
#include <NitroModules/Prototype.hpp>
#include <fbjni/fbjni.h>
#include <jni.h>

#include <cmath>
#include <cstdint>
#include <exception>
#include <memory>
#include <optional>
#include <stdexcept>
#include <string>
#include <utility>

namespace heituz {

namespace {

namespace jni = facebook::jni;
using margelo::nitro::Promise;

struct JHeituzCamera : jni::JavaClass<JHeituzCamera> {
  static constexpr auto kJavaDescriptor = "Lcom/heituz/camera/HeituzCamera;";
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
  return (what != nullptr && what[0] != '\0') ? std::string(what) : std::string("카메라 작업에 실패했어요.");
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
      failure = std::make_exception_ptr(std::runtime_error("카메라 작업에 실패했어요."));
    }
  });
  if (failure) std::rethrow_exception(failure);
  return std::move(*output);
}

std::string callStaticStringNoArg(const char* methodName) {
  auto cls = JHeituzCamera::javaClassStatic();
  auto method = cls->getStaticMethod<jni::local_ref<jni::JString>()>(methodName);
  auto result = method(cls);
  return result ? result->toStdString() : std::string();
}

class CameraAndroid final : public margelo::nitro::HybridObject {
public:
  CameraAndroid() : HybridObject("HeiTuzCamera") {}

  void loadHybridMethods() override {
    HybridObject::loadHybridMethods();
    registerHybrids(this, [](margelo::nitro::Prototype& prototype) {
      prototype.registerHybridMethod<CameraAndroid>("getAccess", &CameraAndroid::getAccess);
      prototype.registerHybridMethod<CameraAndroid>("requestAccess", &CameraAndroid::requestAccess);
      prototype.registerHybridMethod<CameraAndroid>("takePhoto", &CameraAndroid::takePhoto);
      prototype.registerHybridMethod<CameraAndroid>("pollFrame", &CameraAndroid::pollFrame);
      prototype.registerHybridMethod<CameraAndroid>("captureStill", &CameraAndroid::captureStill);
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

  std::shared_ptr<Promise<std::string>> takePhoto() {
    return Promise<std::string>::async([] {
      return runWithJni([] { return callStaticStringNoArg("takePhoto"); });
    });
  }

  std::string pollFrame(double cut) {
    const jint cutIndex = std::isfinite(cut) ? static_cast<jint>(cut) : 0;
    return runWithJni([cutIndex] {
      auto cls = JHeituzCamera::javaClassStatic();
      static const auto method = cls->getStaticMethod<jni::local_ref<jni::JString>(jint)>("pollFrame");
      auto result = method(cls, cutIndex);
      return result ? result->toStdString() : std::string();
    });
  }

  std::shared_ptr<Promise<std::string>> captureStill() {
    return Promise<std::string>::async([] {
      return runWithJni([] { return callStaticStringNoArg("captureStill"); });
    });
  }
};

} // namespace

std::shared_ptr<margelo::nitro::HybridObject> createAndroidCamera() {
  return std::make_shared<CameraAndroid>();
}

} // namespace heituz

extern "C" JNIEXPORT jdoubleArray JNICALL
Java_com_heituz_camera_HeituzCameraAnalyzer_nativeFrameQuality(
    JNIEnv* env,
    jobject /*thiz*/,
    jobject yBuffer,
    jint yLen,
    jint width,
    jint height,
    jint stride,
    jint left,
    jint top,
    jint right,
    jint bottom) {
  if (env == nullptr || yBuffer == nullptr) return nullptr;
  if (yLen <= 0 || width <= 0 || height <= 0 || stride < width) return nullptr;
  if (left < 0 || top < 0 || right <= left || bottom <= top) return nullptr;
  if (right > width || bottom > height) return nullptr;

  void* raw = env->GetDirectBufferAddress(yBuffer);
  const jlong capacity = env->GetDirectBufferCapacity(yBuffer);
  if (raw == nullptr || capacity < static_cast<jlong>(yLen)) return nullptr;

  HtrFrameQuality quality{};
  const int32_t rc = htr_frame_quality(
      static_cast<const uint8_t*>(raw),
      static_cast<size_t>(yLen),
      static_cast<uint32_t>(width),
      static_cast<uint32_t>(height),
      static_cast<size_t>(stride),
      static_cast<uint32_t>(left),
      static_cast<uint32_t>(top),
      static_cast<uint32_t>(right),
      static_cast<uint32_t>(bottom),
      &quality);
  if (rc != HTR_OK) return nullptr;

  jdoubleArray result = env->NewDoubleArray(2);
  if (result == nullptr) return nullptr;
  const jdouble values[2] = {quality.mean_y, quality.laplacian_variance};
  env->SetDoubleArrayRegion(result, 0, 2, values);
  return result;
}
