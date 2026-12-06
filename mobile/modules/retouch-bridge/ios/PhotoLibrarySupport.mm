#import "PhotoLibrarySupport.hpp"

#import <CommonCrypto/CommonDigest.h>
#import <Foundation/Foundation.h>
#import <Photos/Photos.h>
#import <UIKit/UIKit.h>

#include <atomic>
#include <cmath>
#include <cstdio>
#include <memory>
#include <string>

static std::atomic<uint64_t> gPhotoLibraryRevision{0};
static constexpr NSUInteger kAlbumThumbCacheSoftCap = 600;
static constexpr NSUInteger kAlbumThumbCachePruneTarget = 500;

static NSString* photoTempDirectory() {
  NSString* tmp = NSTemporaryDirectory();
  while ([tmp hasSuffix:@"/"]) tmp = [tmp substringToIndex:tmp.length - 1];
  return tmp.stringByStandardizingPath;
}

static NSRegularExpression* ownedImportNameExpression() {
  static NSRegularExpression* expression = nil;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    expression = [NSRegularExpression
        regularExpressionWithPattern:
            @"^HeiTuzPhotoLibrary-[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}\\."
            @"(jpg|jpeg|png|heic|heif|tif|tiff|gif|webp|bmp|avif|dat)$"
                             options:NSRegularExpressionCaseInsensitive
                               error:nil];
  });
  return expression;
}

static BOOL isOwnedImportFileName(NSString* name) {
  NSRegularExpression* expression = ownedImportNameExpression();
  if (expression == nil || name.length == 0) return NO;
  return [expression numberOfMatchesInString:name options:0 range:NSMakeRange(0, name.length)] == 1;
}

static NSString* ownedImportExtension(NSString* extension) {
  NSString* lower = extension.lowercaseString;
  NSSet<NSString*>* allowed = [NSSet setWithArray:@[
    @"jpg", @"jpeg", @"png", @"heic", @"heif", @"tif", @"tiff", @"gif", @"webp", @"bmp", @"avif"
  ]];
  return [allowed containsObject:lower] ? lower : @"dat";
}

NSString* heituzMakeOwnedImportPath(NSString* extension) {
  return [photoTempDirectory() stringByAppendingPathComponent:
      [NSString stringWithFormat:@"HeiTuzPhotoLibrary-%@.%@",
          NSUUID.UUID.UUIDString, ownedImportExtension(extension)]];
}

static NSString* resourceExtension(PHAssetResource* resource) {
  NSString* ext = resource.originalFilename.pathExtension;
  if (ext.length > 0) return ext;
  NSString* uti = resource.uniformTypeIdentifier;
  if ([uti isEqualToString:@"public.jpeg"]) return @"jpg";
  if ([uti isEqualToString:@"public.heic"]) return @"heic";
  if ([uti isEqualToString:@"public.heif"]) return @"heif";
  if ([uti isEqualToString:@"public.png"]) return @"png";
  if ([uti isEqualToString:@"public.tiff"]) return @"tif";
  if ([uti isEqualToString:@"com.compuserve.gif"]) return @"gif";
  if ([uti isEqualToString:@"org.webmproject.webp"]) return @"webp";
  return nil;
}

NSURL* heituzFileURLFromPath(const std::string& path) {
  NSString* nsPath = [NSString stringWithUTF8String:path.c_str()];
  if ([nsPath hasPrefix:@"/"]) return [NSURL fileURLWithPath:nsPath];
  NSURL* url = nsPath.length > 0 ? [NSURL URLWithString:nsPath] : nil;
  return url.isFileURL ? url : nil;
}

static BOOL isDeletableRegularFileURL(NSURL* url) {
  if (url == nil) return NO;
  NSNumber* link = nil;
  NSNumber* regular = nil;
  if (![url getResourceValue:&link forKey:NSURLIsSymbolicLinkKey error:nil] || link == nil || link.boolValue) return NO;
  if (![url getResourceValue:&regular forKey:NSURLIsRegularFileKey error:nil] || regular == nil || !regular.boolValue) return NO;
  return YES;
}

static void sweepImportedTemps() {
  NSString* directory = photoTempDirectory();
  if (directory.length == 0) return;
  NSArray<NSString*>* names = [NSFileManager.defaultManager contentsOfDirectoryAtPath:directory error:nil];
  for (NSString* name in names) {
    if (!isOwnedImportFileName(name)) continue;
    NSURL* url = [NSURL fileURLWithPath:[directory stringByAppendingPathComponent:name]];
    if (!isDeletableRegularFileURL(url)) continue;
    [NSFileManager.defaultManager removeItemAtURL:url error:nil];
  }
}

static void sweepCacheFolder(NSString* folder, NSString* pattern) {
  NSFileManager* files = NSFileManager.defaultManager;
  NSURL* caches = [files URLsForDirectory:NSCachesDirectory inDomains:NSUserDomainMask].firstObject;
  if (caches == nil) return;
  NSURL* directory = [caches URLByAppendingPathComponent:folder isDirectory:YES];
  NSNumber* isLink = nil;
  NSNumber* isDir = nil;
  if (![directory getResourceValue:&isLink forKey:NSURLIsSymbolicLinkKey error:nil] || isLink == nil || isLink.boolValue) return;
  if (![directory getResourceValue:&isDir forKey:NSURLIsDirectoryKey error:nil] || isDir == nil || !isDir.boolValue) return;
  NSRegularExpression* expression = [NSRegularExpression regularExpressionWithPattern:pattern options:0 error:nil];
  if (expression == nil) return;
  NSArray<NSURL*>* items = [files contentsOfDirectoryAtURL:directory
                                includingPropertiesForKeys:@[NSURLIsRegularFileKey, NSURLIsSymbolicLinkKey]
                                                   options:0
                                                     error:nil];
  for (NSURL* item in items) {
    NSString* name = item.lastPathComponent;
    if (name.length == 0 || [expression numberOfMatchesInString:name options:0 range:NSMakeRange(0, name.length)] != 1) continue;
    if (!isDeletableRegularFileURL(item)) continue;
    [files removeItemAtURL:item error:nil];
  }
}

void heituzSweepPhotoColdStart() {
  sweepCacheFolder(@"preview", @"^[0-9]+-[0-9]+\\.png$");
  sweepCacheFolder(@"photo-jpeg", @"^[0-9]+-[0-9]+\\.jpg$");
  sweepCacheFolder(@"album-thumb", @"^[0-9a-f]{32}-[0-9a-f]{16}\\.jpg$");
  sweepImportedTemps();
}

// edits/originals/(원본 사본)는 iCloud·기기 백업에서 뺀다. 폴더에 거는 표시라 안의 파일에도 적용되고, 이미 걸려 있어도 다시 걸어도 같다.
// JS가 이 폴더를 통째로 지우지 않도록 계정 삭제는 안의 파일만 지운다(지우면 새 폴더에는 표시가 없다).
void heituzExcludeOriginalsFromBackup() {
  NSFileManager* files = NSFileManager.defaultManager;
  NSURL* documents = [files URLsForDirectory:NSDocumentDirectory inDomains:NSUserDomainMask].firstObject;
  if (documents == nil) return;
  NSURL* directory = [[documents URLByAppendingPathComponent:@"edits" isDirectory:YES] URLByAppendingPathComponent:@"originals" isDirectory:YES];
  if (![files createDirectoryAtURL:directory withIntermediateDirectories:YES attributes:nil error:nil]) return;
  NSError* error = nil;
  if (![directory setResourceValue:@YES forKey:NSURLIsExcludedFromBackupKey error:&error]) {
    NSLog(@"HeiTuzPhotoLibrary: 원본 사본 폴더를 백업에서 빼지 못했어요: %@", error.localizedDescription);
  }
}

const char* heituzReadAccessName(PHAuthorizationStatus status) {
  switch (status) {
    case PHAuthorizationStatusAuthorized: return "full";
    case PHAuthorizationStatusLimited: return "limited";
    case PHAuthorizationStatusDenied:
    case PHAuthorizationStatusRestricted: return "denied";
    case PHAuthorizationStatusNotDetermined:
    default: return "undetermined";
  }
}

BOOL heituzReadAccessGranted(PHAuthorizationStatus status) {
  return status == PHAuthorizationStatusAuthorized || status == PHAuthorizationStatusLimited;
}

PHAuthorizationStatus heituzCurrentReadAccess() {
  return [PHPhotoLibrary authorizationStatusForAccessLevel:PHAccessLevelReadWrite];
}

void heituzBumpPhotoLibraryRevision() {
  gPhotoLibraryRevision.fetch_add(1, std::memory_order_relaxed);
}

double heituzPhotoLibraryRevision() {
  return static_cast<double>(gPhotoLibraryRevision.load(std::memory_order_relaxed));
}

@interface HeiTuzPhotoLibraryObserver : NSObject <PHPhotoLibraryChangeObserver>
@end

@implementation HeiTuzPhotoLibraryObserver
- (void)photoLibraryDidChange:(PHChange*)changeInstance {
  (void)changeInstance;
  if (!heituzReadAccessGranted(heituzCurrentReadAccess())) return;
  heituzBumpPhotoLibraryRevision();
}
@end

void heituzEnsurePhotoLibraryObserver(PHAuthorizationStatus status) {
  if (!heituzReadAccessGranted(status)) return;
  static HeiTuzPhotoLibraryObserver* observer = nil;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    observer = [HeiTuzPhotoLibraryObserver new];
    [PHPhotoLibrary.sharedPhotoLibrary registerChangeObserver:observer];
  });
}

void heituzReleaseOwnedImport(const std::string& path) {
  NSURL* url = heituzFileURLFromPath(path);
  if (url == nil) return;
  NSString* standardized = url.path.stringByStandardizingPath;
  NSString* name = standardized.lastPathComponent;
  NSString* parent = standardized.stringByDeletingLastPathComponent.stringByStandardizingPath;
  if (![parent isEqualToString:photoTempDirectory()] || !isOwnedImportFileName(name)) return;
  NSURL* fileURL = [NSURL fileURLWithPath:standardized];
  if (!isDeletableRegularFileURL(fileURL)) return;
  [NSFileManager.defaultManager removeItemAtPath:standardized error:nil];
}

static void appendJsonEscapedString(std::string& out, const char* utf8) {
  out.push_back('"');
  for (const unsigned char* p = reinterpret_cast<const unsigned char*>(utf8); *p != '\0'; ++p) {
    const unsigned char c = *p;
    if (c == '"') out.append("\\\"");
    else if (c == '\\') out.append("\\\\");
    else if (c == '\b') out.append("\\b");
    else if (c == '\f') out.append("\\f");
    else if (c == '\n') out.append("\\n");
    else if (c == '\r') out.append("\\r");
    else if (c == '\t') out.append("\\t");
    else if (c < 0x20) {
      char buf[8];
      std::snprintf(buf, sizeof(buf), "\\u%04x", c);
      out.append(buf);
    } else {
      out.push_back(static_cast<char>(c));
    }
  }
  out.push_back('"');
}

std::string heituzImageAssetListJSON() {
  PHFetchOptions* options = [PHFetchOptions new];
  options.sortDescriptors = @[ [NSSortDescriptor sortDescriptorWithKey:@"creationDate" ascending:NO] ];
  options.predicate = [NSPredicate predicateWithFormat:@"mediaType == %d", PHAssetMediaTypeImage];
  PHFetchResult<PHAsset*>* assets = [PHAsset fetchAssetsWithOptions:options];
  const NSUInteger total = assets.count;
  std::string out;
  out.reserve(total * 68 + 2);
  out.push_back('[');
  bool first = true;
  for (NSUInteger base = 0; base < total; base += 256) {
    @autoreleasepool {
      const NSUInteger end = (base + 256 < total) ? (base + 256) : total;
      for (NSUInteger index = base; index < end; ++index) {
        PHAsset* asset = assets[index];
        const char* ident = asset.localIdentifier.UTF8String;
        if (ident == nullptr || ident[0] == '\0') continue;
        long long createdAt = 0;
        if (asset.creationDate != nil) {
          const double ms = asset.creationDate.timeIntervalSince1970 * 1000.0;
          if (std::isfinite(ms)) createdAt = llround(ms);
        }
        if (!first) out.push_back(',');
        first = false;
        out.append("{\"id\":");
        appendJsonEscapedString(out, ident);
        out.append(",\"createdAt\":");
        out.append(std::to_string(createdAt));
        out.push_back('}');
      }
    }
  }
  out.push_back(']');
  return out;
}

PHAsset* heituzFetchImageAsset(NSString* identifier) {
  if (identifier.length == 0) return nil;
  PHAsset* asset = [PHAsset fetchAssetsWithLocalIdentifiers:@[ identifier ] options:nil].firstObject;
  if (asset == nil || asset.mediaType != PHAssetMediaTypeImage) return nil;
  return asset;
}

PHAssetResource* heituzPreferredImageResource(PHAsset* asset) {
  PHAssetResource* fullSize = nil;
  PHAssetResource* original = nil;
  PHAssetResource* alternate = nil;
  for (PHAssetResource* candidate in [PHAssetResource assetResourcesForAsset:asset]) {
    if (candidate.type == PHAssetResourceTypeFullSizePhoto && fullSize == nil) fullSize = candidate;
    else if (candidate.type == PHAssetResourceTypePhoto && original == nil) original = candidate;
    else if (candidate.type == PHAssetResourceTypeAlternatePhoto && alternate == nil) alternate = candidate;
  }
  return fullSize ?: (original ?: alternate);
}

static NSString* sha256HexPrefix(NSString* input, NSUInteger byteCount) {
  NSData* data = [input dataUsingEncoding:NSUTF8StringEncoding];
  unsigned char digest[CC_SHA256_DIGEST_LENGTH];
  CC_SHA256(data.bytes, static_cast<CC_LONG>(data.length), digest);
  const NSUInteger clamped = (byteCount < CC_SHA256_DIGEST_LENGTH) ? byteCount : CC_SHA256_DIGEST_LENGTH;
  NSMutableString* hex = [NSMutableString stringWithCapacity:clamped * 2];
  for (NSUInteger i = 0; i < clamped; ++i) [hex appendFormat:@"%02x", digest[i]];
  return hex;
}

static NSString* albumThumbFileName(PHAsset* asset, NSString* idHash) {
  long long createdMs = asset.creationDate != nil ? llround(asset.creationDate.timeIntervalSince1970 * 1000.0) : 0;
  long long modifiedMs = asset.modificationDate != nil ? llround(asset.modificationDate.timeIntervalSince1970 * 1000.0) : 0;
  NSString* versionInput = [NSString stringWithFormat:@"%lld|%lld|%lux%lu",
      createdMs, modifiedMs, static_cast<unsigned long>(asset.pixelWidth), static_cast<unsigned long>(asset.pixelHeight)];
  return [NSString stringWithFormat:@"%@-%@.jpg", idHash, sha256HexPrefix(versionInput, 8)];
}

static NSRegularExpression* albumThumbNameExpression() {
  static NSRegularExpression* expression = nil;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    expression = [NSRegularExpression regularExpressionWithPattern:@"^[0-9a-f]{32}-[0-9a-f]{16}\\.jpg$" options:0 error:nil];
  });
  return expression;
}

static dispatch_queue_t albumThumbIOQueue() {
  static dispatch_queue_t queue = nil;
  static dispatch_once_t once;
  dispatch_once(&once, ^{ queue = dispatch_queue_create("com.heituz.albumThumbIO", DISPATCH_QUEUE_SERIAL); });
  return queue;
}

static NSURL* albumThumbDirectoryURL(BOOL createIfMissing) {
  NSFileManager* files = NSFileManager.defaultManager;
  NSURL* caches = [files URLsForDirectory:NSCachesDirectory inDomains:NSUserDomainMask].firstObject;
  if (caches == nil) return nil;
  NSURL* dir = [caches URLByAppendingPathComponent:@"album-thumb" isDirectory:YES];
  NSNumber* isLink = nil;
  if ([dir getResourceValue:&isLink forKey:NSURLIsSymbolicLinkKey error:nil]) {
    if (isLink != nil && isLink.boolValue) return nil;
    NSNumber* isDir = nil;
    if (![dir getResourceValue:&isDir forKey:NSURLIsDirectoryKey error:nil] || isDir == nil || !isDir.boolValue) return nil;
    return dir;
  }
  if (!createIfMissing) return nil;
  return [files createDirectoryAtURL:dir withIntermediateDirectories:YES attributes:nil error:nil] ? dir : nil;
}

static void pruneAlbumThumbCache(NSURL* dir, NSString* keepName, NSString* idPrefix) {
  NSFileManager* files = NSFileManager.defaultManager;
  NSRegularExpression* regex = albumThumbNameExpression();
  if (regex == nil) return;
  NSArray<NSURL*>* items = [files contentsOfDirectoryAtURL:dir
      includingPropertiesForKeys:@[NSURLIsRegularFileKey, NSURLIsSymbolicLinkKey, NSURLContentModificationDateKey]
      options:0 error:nil];
  NSMutableArray<NSURL*>* valid = [NSMutableArray arrayWithCapacity:items.count];
  for (NSURL* item in items) {
    NSString* name = item.lastPathComponent;
    if (name.length == 0 || [regex numberOfMatchesInString:name options:0 range:NSMakeRange(0, name.length)] != 1) continue;
    if (!isDeletableRegularFileURL(item)) continue;
    if (![name isEqualToString:keepName] && [name hasPrefix:idPrefix]) {
      [files removeItemAtURL:item error:nil];
      continue;
    }
    [valid addObject:item];
  }
  if (valid.count <= kAlbumThumbCacheSoftCap) return;
  [valid sortUsingComparator:^NSComparisonResult(NSURL* a, NSURL* b) {
    NSDate* dateA = nil;
    NSDate* dateB = nil;
    [a getResourceValue:&dateA forKey:NSURLContentModificationDateKey error:nil];
    [b getResourceValue:&dateB forKey:NSURLContentModificationDateKey error:nil];
    return [(dateA ?: NSDate.distantPast) compare:(dateB ?: NSDate.distantPast)];
  }];
  NSUInteger toRemove = valid.count - kAlbumThumbCachePruneTarget;
  for (NSUInteger i = 0; i < valid.count && toRemove > 0; ++i) {
    if ([valid[i].lastPathComponent isEqualToString:keepName]) continue;
    [files removeItemAtURL:valid[i] error:nil];
    --toRemove;
  }
}

static NSString* cachedAlbumThumbURI(PHAsset* asset) {
  if (asset.localIdentifier.length == 0) return nil;
  NSString* fileName = albumThumbFileName(asset, sha256HexPrefix(asset.localIdentifier, 16));
  __block NSString* resultURI = nil;
  dispatch_sync(albumThumbIOQueue(), ^{
    NSURL* dir = albumThumbDirectoryURL(NO);
    if (dir == nil) return;
    NSURL* target = [dir URLByAppendingPathComponent:fileName isDirectory:NO];
    NSNumber* size = nil;
    if (!isDeletableRegularFileURL(target)) return;
    if (![target getResourceValue:&size forKey:NSURLFileSizeKey error:nil] || size == nil || size.unsignedLongLongValue == 0) return;
    [target setResourceValue:NSDate.date forKey:NSURLContentModificationDateKey error:nil];
    resultURI = [NSURL fileURLWithPath:target.path].absoluteString;
  });
  return resultURI;
}

static NSString* saveAlbumThumbJPEG(UIImage* image, PHAsset* asset) {
  if (image == nil || asset.localIdentifier.length == 0) return nil;
  NSData* jpeg = UIImageJPEGRepresentation(image, 0.7);
  if (jpeg.length == 0) return nil;
  NSString* idHash = sha256HexPrefix(asset.localIdentifier, 16);
  NSString* fileName = albumThumbFileName(asset, idHash);
  NSString* idPrefix = [idHash stringByAppendingString:@"-"];
  __block NSString* resultURI = nil;
  dispatch_sync(albumThumbIOQueue(), ^{
    NSURL* dir = albumThumbDirectoryURL(YES);
    if (dir == nil) return;
    NSURL* target = [dir URLByAppendingPathComponent:fileName isDirectory:NO];
    if (![jpeg writeToURL:target options:NSDataWritingAtomic error:nil]) return;
    pruneAlbumThumbCache(dir, fileName, idPrefix);
    resultURI = [NSURL fileURLWithPath:target.path].absoluteString;
  });
  return resultURI;
}

void heituzLoadOrCreateAlbumThumb(
    PHAsset* asset,
    void (^completion)(NSString* _Nullable uri, NSString* _Nullable error)) {
  NSString* cachedURI = cachedAlbumThumbURI(asset);
  if (cachedURI.length > 0) {
    completion(cachedURI, nil);
    return;
  }
  PHImageRequestOptions* options = [PHImageRequestOptions new];
  options.networkAccessAllowed = YES;
  options.deliveryMode = PHImageRequestOptionsDeliveryModeHighQualityFormat;
  options.resizeMode = PHImageRequestOptionsResizeModeFast;
  options.version = PHImageRequestOptionsVersionCurrent;
  auto settled = std::make_shared<std::atomic<bool>>(false);
  [[PHImageManager defaultManager] requestImageForAsset:asset
      targetSize:CGSizeMake(256, 256) contentMode:PHImageContentModeAspectFit options:options
      resultHandler:^(UIImage* result, NSDictionary* info) {
    NSError* error = info[PHImageErrorKey];
    BOOL cancelled = [info[PHImageCancelledKey] boolValue];
    if (!cancelled && error == nil && [info[PHImageResultIsDegradedKey] boolValue]) return;
    bool expected = false;
    if (!settled->compare_exchange_strong(expected, true)) return;
    if (cancelled || error != nil || result == nil) {
      NSString* message = error.localizedDescription.length > 0
          ? [@"미리보기를 만들지 못했어요. " stringByAppendingString:error.localizedDescription]
          : @"미리보기를 만들지 못했어요.";
      completion(nil, message);
      return;
    }
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
      @autoreleasepool {
        @try {
          NSString* uri = saveAlbumThumbJPEG(result, asset);
          completion(uri.length > 0 ? uri : nil, uri.length > 0 ? nil : @"미리보기를 만들지 못했어요.");
        } @catch (NSException*) {
          completion(nil, @"미리보기를 만들지 못했어요.");
        }
      }
    });
  }];
}

void heituzWriteAssetResource(
    PHAssetResource* resource,
    void (^completion)(NSString* _Nullable path, NSError* _Nullable error)) {
  NSString* destination = heituzMakeOwnedImportPath(resourceExtension(resource));
  PHAssetResourceRequestOptions* options = [PHAssetResourceRequestOptions new];
  options.networkAccessAllowed = YES;
  auto settled = std::make_shared<std::atomic<bool>>(false);
  [[PHAssetResourceManager defaultManager] writeDataForAssetResource:resource
      toFile:[NSURL fileURLWithPath:destination] options:options
      completionHandler:^(NSError* _Nullable error) {
    bool expected = false;
    if (!settled->compare_exchange_strong(expected, true)) return;
    if (error != nil) {
      [NSFileManager.defaultManager removeItemAtPath:destination error:nil];
      completion(nil, error);
      return;
    }
    completion(destination, nil);
  }];
}
