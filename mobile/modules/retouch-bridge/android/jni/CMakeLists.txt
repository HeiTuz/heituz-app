cmake_minimum_required(VERSION 3.13)

# Keep React Native's default appmodules target name so ReactNative-application.cmake
# continues building libappmodules.so with autolinked RN modules intact when this file
# is configured as android.externalNativeBuild.cmake.path.
project(appmodules)

if(DEFINED REACT_ANDROID_DIR AND EXISTS "${REACT_ANDROID_DIR}/cmake-utils/default-app-setup/CMakeLists.txt")
  add_subdirectory(
    "${REACT_ANDROID_DIR}/cmake-utils/default-app-setup"
    "${CMAKE_CURRENT_BINARY_DIR}/rn-appmodules"
  )
endif()

find_package(react-native-nitro-modules REQUIRED CONFIG)
find_package(ReactAndroid REQUIRED CONFIG)
find_package(fbjni REQUIRED CONFIG)

add_library(retouch_core STATIC IMPORTED)
set_target_properties(retouch_core PROPERTIES
  IMPORTED_LOCATION "${CMAKE_CURRENT_LIST_DIR}/../libs/${ANDROID_ABI}/libretouch_core.a"
)

add_library(heituz_native SHARED
  "${CMAKE_CURRENT_LIST_DIR}/../../cpp/RetouchBridge.cpp"
  "${CMAKE_CURRENT_LIST_DIR}/../../cpp/RetouchSkin.cpp"
  "${CMAKE_CURRENT_LIST_DIR}/CameraAndroid.cpp"
  "${CMAKE_CURRENT_LIST_DIR}/CloudAuthAndroid.cpp"
  "${CMAKE_CURRENT_LIST_DIR}/DeviceAttestAndroid.cpp"
  "${CMAKE_CURRENT_LIST_DIR}/PhotoLibraryAndroid.cpp"
  "${CMAKE_CURRENT_LIST_DIR}/StoreBillingAndroid.cpp"
  "${CMAKE_CURRENT_LIST_DIR}/HeituzAndroidOnLoad.cpp"
  "${CMAKE_CURRENT_LIST_DIR}/../../../vision/android/jni/VisionDetectorAndroid.cpp"
)

# NitroModules Prefab exposes <prefix>/NitroModules/*.hpp, while shared RetouchBridge.hpp/.cpp
# includes flat header names ("HybridObject.hpp", "ArrayBuffer.hpp", etc.).
get_target_property(_nitro_include_dirs react-native-nitro-modules::NitroModules INTERFACE_INCLUDE_DIRECTORIES)
set(_nitro_inner_include_dirs "")
if(_nitro_include_dirs)
  foreach(_dir IN LISTS _nitro_include_dirs)
    list(APPEND _nitro_inner_include_dirs "${_dir}/NitroModules")
  endforeach()
endif()

target_include_directories(heituz_native PRIVATE
  "${CMAKE_CURRENT_LIST_DIR}/../../cpp"
  "${CMAKE_CURRENT_LIST_DIR}/../../include"
  "${CMAKE_CURRENT_LIST_DIR}"
  "${CMAKE_CURRENT_LIST_DIR}/../../../vision/android/jni"
  ${_nitro_inner_include_dirs}
)

target_compile_features(heituz_native PRIVATE cxx_std_20)
target_compile_options(heituz_native PRIVATE -fexceptions -frtti)
target_link_options(heituz_native PRIVATE -Wl,-z,max-page-size=16384)

target_link_libraries(heituz_native PRIVATE
  retouch_core
  react-native-nitro-modules::NitroModules
  ReactAndroid::jsi
  ReactAndroid::reactnative
  fbjni::fbjni
  log
  android
  m
  dl
)
