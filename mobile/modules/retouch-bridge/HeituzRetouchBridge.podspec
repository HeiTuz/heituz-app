# Local pod that links the Rust retouch core into the app target. The device +
# simulator xcframework and the public header are staged next to this podspec by
# scripts/prepare-staticlib.sh; the bridge C++ sources land under cpp/ and the
# iOS registration sources under ios/ and are picked up by the globs below.
Pod::Spec.new do |s|
  s.name = 'HeituzRetouchBridge'
  s.version = '0.1.0'
  s.summary = 'Static-link bridge to the HeiTuz Rust retouch core.'
  s.homepage = 'https://github.com/HeiTuz/heituz-desktop'
  s.license = { :type => 'UNLICENSED' }
  s.author = 'HeiTuz'
  s.source = { :git => 'https://github.com/HeiTuz/heituz-desktop.git' }
  s.platforms = { :ios => '16.4' }
  s.swift_version = '5.9'

  s.source_files = [
    'cpp/**/*.{h,hpp,c,cpp,cc}',
    'ios/**/*.{h,hpp,m,mm,swift}',
    'include/heituz_retouch.h',
  ]
  s.public_header_files = [
    'cpp/**/*.h',
    'ios/**/*.h',
    'include/heituz_retouch.h',
  ]

  s.vendored_frameworks = 'lib/HeituzRetouchCore.xcframework'
  s.frameworks = ['Photos', 'PhotosUI', 'AVFoundation', 'AuthenticationServices', 'DeviceCheck', 'StoreKit']
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'HEADER_SEARCH_PATHS' => '$(inherited) "$(PODS_TARGET_SRCROOT)/include" "${PODS_ROOT}/Headers/Public/NitroModules" "${PODS_ROOT}/Headers/Public/React-jsi" "${PODS_ROOT}/Headers/Public/React-callinvoker" "${PODS_ROOT}/Headers/Public/React-Core"',
    'CLANG_CXX_LANGUAGE_STANDARD' => 'c++20',
    'OTHER_CPLUSPLUSFLAGS' => '$(inherited) -DHEITUZ_RETOUCH_STATIC_LINK',
  }

  s.dependency 'NitroModules'
  s.dependency 'React-jsi'
  s.dependency 'React-Core'
end
