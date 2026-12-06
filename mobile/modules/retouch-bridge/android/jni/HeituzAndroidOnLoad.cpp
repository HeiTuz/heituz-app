#include "CameraAndroid.hpp"
#include "CloudAuthAndroid.hpp"
#include "DeviceAttestAndroid.hpp"
#include "PhotoLibraryAndroid.hpp"
#include "RetouchBridge.hpp"
#include "StoreBillingAndroid.hpp"
#include "VisionDetectorAndroid.hpp"

#include <NitroModules/HybridObjectRegistry.hpp>
#include <fbjni/fbjni.h>
#include <jni.h>

#include <memory>

JNIEXPORT jint JNICALL JNI_OnLoad(JavaVM* vm, void*) {
  return facebook::jni::initialize(vm, [] {
    margelo::nitro::HybridObjectRegistry::registerHybridObjectConstructor(
        "RetouchBridge",
        []() -> std::shared_ptr<margelo::nitro::HybridObject> {
          return std::make_shared<heituz::RetouchBridge>();
        });
    margelo::nitro::HybridObjectRegistry::registerHybridObjectConstructor(
        "HeiTuzPhotoLibrary",
        []() -> std::shared_ptr<margelo::nitro::HybridObject> {
          return heituz::createAndroidPhotoLibrary();
        });
    margelo::nitro::HybridObjectRegistry::registerHybridObjectConstructor(
        "HeiTuzCamera",
        []() -> std::shared_ptr<margelo::nitro::HybridObject> {
          return heituz::createAndroidCamera();
        });
    margelo::nitro::HybridObjectRegistry::registerHybridObjectConstructor(
        "HeiTuzCloudAuth",
        []() -> std::shared_ptr<margelo::nitro::HybridObject> {
          return heituz::createAndroidCloudAuth();
        });
    margelo::nitro::HybridObjectRegistry::registerHybridObjectConstructor(
        "HeiTuzDeviceAttest",
        []() -> std::shared_ptr<margelo::nitro::HybridObject> {
          return heituz::createAndroidDeviceAttest();
        });
    margelo::nitro::HybridObjectRegistry::registerHybridObjectConstructor(
        "HeiTuzStoreBilling",
        []() -> std::shared_ptr<margelo::nitro::HybridObject> {
          return heituz::createAndroidStoreBilling();
        });
    margelo::nitro::HybridObjectRegistry::registerHybridObjectConstructor(
        "VisionDetector",
        []() -> std::shared_ptr<margelo::nitro::HybridObject> {
          return heituz::createAndroidVisionDetector();
        });
  });
}
