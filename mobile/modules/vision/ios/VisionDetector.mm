#import <Foundation/Foundation.h>
#import <os/log.h>
#if DEBUG
#import <CommonCrypto/CommonDigest.h>
#endif

#include <NitroModules/HybridObjectRegistry.hpp>
#include <NitroModules/HybridObject.hpp>
#include "JSIConverter+ArrayBuffer.hpp"
#include "JSIConverter+Promise.hpp"
#include "JSIConverter+Vector.hpp"
#include "Prototype.hpp"
#include <stdexcept>
#include <vector>

@interface HeituzVision : NSObject
+ (NSData *)detectImage:(NSString *)path error:(NSError **)error;
+ (NSArray<NSNumber *> *)prepareImage:(NSString *)path outputPath:(NSString *)outputPath error:(NSError **)error;
@end

namespace {
using namespace margelo::nitro;

NSData *detect(NSString *path) {
  NSError *error = nil;
  NSData *bytes = [HeituzVision detectImage:path error:&error];
  if (!bytes) throw std::runtime_error(error.localizedDescription.UTF8String ?: "검출 실패");
  return bytes;
}

#if DEBUG
void writeModelManifest(NSURL *results) {
  NSMutableArray *models = [NSMutableArray array];
  for (NSString *name in @[@"face_landmarker.task", @"pose_landmarker_full.task", @"selfie_multiclass_256x256.tflite"]) {
    NSURL *url = [NSBundle.mainBundle URLForResource:name.stringByDeletingPathExtension withExtension:name.pathExtension];
    if (!url) throw std::runtime_error("검출 모델이 앱에 없습니다");
    NSError *error = nil;
    NSData *data = [NSData dataWithContentsOfURL:url options:NSDataReadingMappedIfSafe error:&error];
    if (!data) throw std::runtime_error(error.localizedDescription.UTF8String);
    unsigned char digest[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(data.bytes, (CC_LONG)data.length, digest);
    NSMutableString *hex = [NSMutableString stringWithCapacity:2 * sizeof(digest)];
    for (unsigned char value : digest) [hex appendFormat:@"%02x", value];
    [models addObject:@{@"path": [@"models" stringByAppendingPathComponent:name], @"sha256": hex}];
  }
  NSError *error = nil;
  NSData *manifest = [NSJSONSerialization dataWithJSONObject:@{@"header": @{@"models": models}} options:0 error:&error];
  if (!manifest || ![manifest writeToURL:[results URLByAppendingPathComponent:@"detect-manifest.json"] options:NSDataWritingAtomic error:&error]) {
    throw std::runtime_error(error.localizedDescription.UTF8String);
  }
}

// 시뮬레이터 골든 전용. 실제 검출 진입점은 호출자에게 메모리를 반환한다.
double runFixtures() {
  NSFileManager *fs = NSFileManager.defaultManager;
  NSURL *root = [[fs URLsForDirectory:NSCachesDirectory inDomains:NSUserDomainMask].firstObject URLByAppendingPathComponent:@"retouch-d1"];
  NSURL *inputs = [root URLByAppendingPathComponent:@"inputs"];
  NSURL *results = [root URLByAppendingPathComponent:@"results"];
  NSError *error = nil;
  NSArray<NSURL *> *files = [fs contentsOfDirectoryAtURL:inputs includingPropertiesForKeys:nil options:NSDirectoryEnumerationSkipsHiddenFiles error:&error];
  if (!files || files.count == 0) throw std::runtime_error("G3 입력이 없습니다");
  if (![fs createDirectoryAtURL:results withIntermediateDirectories:YES attributes:nil error:&error]) {
    throw std::runtime_error(error.localizedDescription.UTF8String);
  }
  writeModelManifest(results);
  os_log(OS_LOG_DEFAULT, "HTR_D1_BEGIN");
  for (NSURL *file in files) @autoreleasepool {
    NSData *bytes = detect(file.path);
    NSURL *result = [results URLByAppendingPathComponent:[file.lastPathComponent.stringByDeletingPathExtension stringByAppendingString:@".detect.bin"]];
    if (![bytes writeToURL:result options:NSDataWritingAtomic error:&error]) throw std::runtime_error(error.localizedDescription.UTF8String);
  }
  os_log(OS_LOG_DEFAULT, "HTR_D1_END");
  return files.count;
}
#endif

class VisionDetector final : public HybridObject {
public:
  VisionDetector() : HybridObject("VisionDetector") {}
  void loadHybridMethods() override {
    HybridObject::loadHybridMethods();
    registerHybrids(this, [](Prototype &p) {
      p.registerHybridMethod("detectImage", &VisionDetector::detectImage);
      p.registerHybridMethod("prepareImage", &VisionDetector::prepareImage);
#if DEBUG
      p.registerHybridMethod("runFixtures", &VisionDetector::fixtures);
#endif
    });
  }

  std::shared_ptr<Promise<std::shared_ptr<ArrayBuffer>>> detectImage(const std::string& path) {
    return Promise<std::shared_ptr<ArrayBuffer>>::async([path] {
      @autoreleasepool {
        NSData *bytes = detect([NSString stringWithUTF8String:path.c_str()]);
        return ArrayBuffer::copy(static_cast<const uint8_t *>(bytes.bytes), bytes.length);
      }
    });
  }

  std::shared_ptr<Promise<std::vector<double>>> prepareImage(const std::string& path, const std::string& output) {
    return Promise<std::vector<double>>::async([path, output] {
      @autoreleasepool {
        NSError *error = nil;
        NSArray<NSNumber *> *size = [HeituzVision prepareImage:[NSString stringWithUTF8String:path.c_str()]
                                                   outputPath:[NSString stringWithUTF8String:output.c_str()] error:&error];
        if (!size) throw std::runtime_error(error.localizedDescription.UTF8String ?: "작업 사진을 열지 못했습니다");
        std::vector<double> result;
        for (NSNumber *value in size) result.push_back(value.doubleValue);
        return result;
      }
    });
  }
#if DEBUG
  std::shared_ptr<Promise<double>> fixtures() {
    return Promise<double>::async([] { @autoreleasepool { return runFixtures(); } });
  }
#endif
};
}

@interface HeituzVisionLoader : NSObject
@end
@implementation HeituzVisionLoader
+ (void)load {
  margelo::nitro::HybridObjectRegistry::registerHybridObjectConstructor("VisionDetector", [] { return std::make_shared<VisionDetector>(); });
}
@end
