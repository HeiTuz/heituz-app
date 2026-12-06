#include "VisionDetectorAndroid.hpp"

#include <NitroModules/ByteBufferArrayBuffer.hpp>
#include <NitroModules/JSIConverter+ArrayBuffer.hpp>
#include <NitroModules/JSIConverter+Promise.hpp>
#include <NitroModules/JSIConverter+Vector.hpp>
#include <NitroModules/Prototype.hpp>
#include <fbjni/ByteBuffer.h>
#include <fbjni/fbjni.h>

#include <memory>
#include <optional>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

namespace heituz {

namespace {

namespace jni = facebook::jni;
using margelo::nitro::ArrayBuffer;
using margelo::nitro::ByteBufferArrayBuffer;
using margelo::nitro::HybridObject;
using margelo::nitro::Promise;
using margelo::nitro::Prototype;

constexpr auto kHeituzVisionClass = "com/heituz/vision/HeituzVision";

jni::alias_ref<jni::JClass> heituzVisionClass() {
  static const auto cls = jni::findClassStatic(kHeituzVisionClass);
  return cls;
}

std::string describeJniException(const jni::JniException& ex, const char* fallback) {
  std::string message;
  try {
    auto throwable = ex.getThrowable();
    if (throwable) {
      auto jmsg = throwable->getMessage();
      if (jmsg) {
        message = jmsg->toStdString();
      }
    }
  } catch (...) {
  }
  if (message.empty()) {
    const char* what = ex.what();
    if (what != nullptr) {
      message = what;
    }
  }
  return message.empty() ? std::string(fallback) : message;
}

template <typename Fn>
auto runOnJni(const char* fallbackError, Fn&& fn) {
  using Result = decltype(fn());
  std::optional<Result> result;
  std::optional<std::string> error;

  jni::ThreadScope::WithClassLoader([&] {
    try {
      result.emplace(fn());
    } catch (const jni::JniException& ex) {
      error = describeJniException(ex, fallbackError);
    } catch (const std::exception& ex) {
      const char* what = ex.what();
      error = (what != nullptr && what[0] != '\0') ? std::string(what) : std::string(fallbackError);
    } catch (...) {
      error = std::string(fallbackError);
    }
  });

  if (error.has_value()) {
    throw std::runtime_error(*error);
  }
  return std::move(*result);
}

class VisionDetectorAndroid final : public HybridObject {
public:
  VisionDetectorAndroid() : HybridObject("VisionDetector") {}

  void loadHybridMethods() override {
    HybridObject::loadHybridMethods();
    registerHybrids(this, [](Prototype& prototype) {
      prototype.registerHybridMethod("detectImage", &VisionDetectorAndroid::detectImage);
      prototype.registerHybridMethod("prepareImage", &VisionDetectorAndroid::prepareImage);
#ifndef NDEBUG
      prototype.registerHybridMethod("runFixtures", &VisionDetectorAndroid::runFixtures);
#endif
    });
  }

  std::shared_ptr<Promise<std::shared_ptr<ArrayBuffer>>> detectImage(const std::string& path) {
    return Promise<std::shared_ptr<ArrayBuffer>>::async([path] {
      return runOnJni("검출 실패", [&]() -> std::shared_ptr<ArrayBuffer> {
        auto cls = heituzVisionClass();
        static const auto method =
            cls->getStaticMethod<jni::local_ref<jni::JByteBuffer>(jni::alias_ref<jni::JString>)>(
                "detectImage");
        auto jPath = jni::make_jstring(path);
        auto buffer = method(cls, jPath);
        if (!buffer || !buffer->isDirect()) {
          throw std::runtime_error("HeituzVision.detectImage returned an invalid ByteBuffer");
        }
        return std::make_shared<ByteBufferArrayBuffer>(buffer);
      });
    });
  }

  std::shared_ptr<Promise<std::vector<double>>> prepareImage(
      const std::string& path,
      const std::string& outputPath) {
    return Promise<std::vector<double>>::async([path, outputPath] {
      return runOnJni("작업 사진을 열지 못했습니다", [&]() -> std::vector<double> {
        auto cls = heituzVisionClass();
        static const auto method =
            cls->getStaticMethod<jni::local_ref<jni::JArrayInt>(
                jni::alias_ref<jni::JString>, jni::alias_ref<jni::JString>)>("prepareImage");
        auto jPath = jni::make_jstring(path);
        auto jOutputPath = jni::make_jstring(outputPath);
        auto sizes = method(cls, jPath, jOutputPath);
        if (!sizes) {
          throw std::runtime_error("HeituzVision.prepareImage returned null");
        }
        auto pinned = sizes->pin();
        std::vector<double> result;
        result.reserve(pinned.size());
        for (size_t i = 0; i < pinned.size(); ++i) {
          result.push_back(static_cast<double>(pinned[i]));
        }
        return result;
      });
    });
  }

#ifndef NDEBUG
  std::shared_ptr<Promise<double>> runFixtures() {
    return Promise<double>::async([] {
      return runOnJni("G3 검출 픽스처 실행 실패", []() -> double {
        auto cls = heituzVisionClass();
        static const auto method = cls->getStaticMethod<jint()>("runFixtures");
        return static_cast<double>(method(cls));
      });
    });
  }
#endif
};

} // namespace

std::shared_ptr<HybridObject> createAndroidVisionDetector() {
  return std::make_shared<VisionDetectorAndroid>();
}

} // namespace heituz
