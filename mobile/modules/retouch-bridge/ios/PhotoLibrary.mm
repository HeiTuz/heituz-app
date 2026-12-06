// Hand registration for the iOS photo system bridge: no Nitro codegen. The +load of the
// loader class registers the HybridObject constructor as soon as the app loads, before any
// JS calls NitroModules.createHybridObject('HeiTuzPhotoLibrary'). Picked up by the existing
// HeituzRetouchBridge.podspec glob over ios/**/*.mm, same as RetouchBridgeRegistration.mm.

#import <Foundation/Foundation.h>
#import <Photos/Photos.h>
#import <PhotosUI/PhotosUI.h>
#import <UIKit/UIKit.h>

#import "PhotoLibrarySupport.hpp"

#include "HybridObjectRegistry.hpp"
#include "HybridObject.hpp"
#include "JSIConverter+Promise.hpp"
#include "Promise.hpp"
#include "Prototype.hpp"

#include <atomic>
#include <memory>
#include <stdexcept>
#include <string>

namespace heituz {

using margelo::nitro::Promise;

/**
 * JS contract:
 * - pickPhoto() presents PHPicker without a library permission prompt, copies original bytes
 *   to NSTemporaryDirectory/HeiTuzPhotoLibrary-UUID.ext, and resolves "" on cancel.
 * - openAsset(id) copies the preferred PHAsset resource (FullSizePhoto -> Photo -> AlternatePhoto)
 *   to the same tmp naming on a background queue.
 * - releaseInput(path) deletes only a regular file with that name directly in this process tmp.
 * - savePhoto(path) asks read/write access on the first save. Full access saves into the HeiTuz album
 *   (found or created; photos and videos share it). Limited access saves without an album. Otherwise it
 *   retries with add-only access and saves to Recents; if that is refused too it rejects with
 *   HEITUZ_PHOTOS_ADD_DENIED. A missing file resolves false.
 * - getAccess/requestAccess resolve full, limited, denied, or undetermined.
 * - listPhotos resolves a JSON array of image assets, newest first.
 * - thumbnail resolves a file:// URI to a cached 256x256 JPEG under Caches/album-thumb/.
 * - manageLimited presents the system limited-library picker.
 * - getRevision is the change counter. The observer does not read assets without read access.
 */
class PhotoLibrary final : public margelo::nitro::HybridObject {
public:
  PhotoLibrary() : HybridObject("HeiTuzPhotoLibrary") {}

  void loadHybridMethods() override {
    HybridObject::loadHybridMethods();
    registerHybrids(this, [](margelo::nitro::Prototype& prototype) {
      prototype.registerHybridMethod<PhotoLibrary>("pickPhoto", &PhotoLibrary::pickPhoto);
      prototype.registerHybridMethod<PhotoLibrary>("savePhoto", &PhotoLibrary::savePhoto);
      prototype.registerHybridMethod<PhotoLibrary>("sharePhoto", &PhotoLibrary::sharePhoto);
      prototype.registerHybridMethod<PhotoLibrary>("getAccess", &PhotoLibrary::getAccess);
      prototype.registerHybridMethod<PhotoLibrary>("requestAccess", &PhotoLibrary::requestAccess);
      prototype.registerHybridMethod<PhotoLibrary>("listPhotos", &PhotoLibrary::listPhotos);
      prototype.registerHybridMethod<PhotoLibrary>("thumbnail", &PhotoLibrary::thumbnail);
      prototype.registerHybridMethod<PhotoLibrary>("openAsset", &PhotoLibrary::openAsset);
      prototype.registerHybridMethod<PhotoLibrary>("manageLimited", &PhotoLibrary::manageLimited);
      prototype.registerHybridMethod<PhotoLibrary>("getRevision", &PhotoLibrary::getRevision);
      prototype.registerHybridMethod<PhotoLibrary>("releaseInput", &PhotoLibrary::releaseInput);
    });
  }

  std::shared_ptr<Promise<std::string>> pickPhoto();
  std::shared_ptr<Promise<bool>> savePhoto(const std::string& path);
  std::shared_ptr<Promise<bool>> sharePhoto(const std::string& path);
  std::shared_ptr<Promise<std::string>> getAccess();
  std::shared_ptr<Promise<std::string>> requestAccess();
  std::shared_ptr<Promise<std::string>> listPhotos();
  std::shared_ptr<Promise<std::string>> thumbnail(const std::string& assetId);
  std::shared_ptr<Promise<std::string>> openAsset(const std::string& assetId);
  std::shared_ptr<Promise<void>> manageLimited();
  double getRevision();
  void releaseInput(const std::string& path);
};

} // namespace heituz

@interface HeiTuzPhotoPickerDelegate : NSObject <PHPickerViewControllerDelegate>
@property (nonatomic, assign) BOOL busy;
@property (nonatomic, strong) PHPickerViewController* picker;
@property (nonatomic, copy) void (^completion)(NSString* _Nullable path, NSError* _Nullable error);
- (void)finishWithPath:(NSString* _Nullable)path error:(NSError* _Nullable)error;
@end

@implementation HeiTuzPhotoPickerDelegate

- (void)finishWithPath:(NSString* _Nullable)path error:(NSError* _Nullable)error {
  void (^completion)(NSString* _Nullable, NSError* _Nullable) = self.completion;
  self.completion = nil;
  self.picker = nil;
  self.busy = NO;
  if (completion != nil) completion(path, error);
}

- (void)copyPickedItemFromProvider:(NSItemProvider*)provider typeIdentifier:(NSString*)typeIdentifier {
  [provider loadFileRepresentationForTypeIdentifier:typeIdentifier
                                  completionHandler:^(NSURL* _Nullable url, NSError* _Nullable error) {
    if (url == nil) {
      NSError* loadError = error ?: [NSError errorWithDomain:@"HeiTuzPhotoLibrary" code:2
          userInfo:@{NSLocalizedDescriptionKey : @"고른 사진의 원본 파일을 가져오지 못했어요."}];
      dispatch_async(dispatch_get_main_queue(), ^{ [self finishWithPath:nil error:loadError]; });
      return;
    }
    NSString* destination = heituzMakeOwnedImportPath(url.pathExtension);
    NSError* copyError = nil;
    if ([NSFileManager.defaultManager copyItemAtURL:url toURL:[NSURL fileURLWithPath:destination] error:&copyError]) {
      dispatch_async(dispatch_get_main_queue(), ^{ [self finishWithPath:destination error:nil]; });
    } else {
      [NSFileManager.defaultManager removeItemAtPath:destination error:nil];
      NSError* finalError = copyError ?: [NSError errorWithDomain:@"HeiTuzPhotoLibrary" code:4
          userInfo:@{NSLocalizedDescriptionKey : @"고른 사진을 복사하지 못했어요."}];
      dispatch_async(dispatch_get_main_queue(), ^{ [self finishWithPath:nil error:finalError]; });
    }
  }];
}

- (void)picker:(PHPickerViewController*)picker didFinishPicking:(NSArray<PHPickerResult*>*)results {
  if (self.picker != picker) return;
  self.picker = nil;
  [picker dismissViewControllerAnimated:YES completion:nil];
  if (results.count == 0) {
    [self finishWithPath:nil error:nil];
    return;
  }
  NSItemProvider* provider = results.firstObject.itemProvider;
  NSString* typeIdentifier = provider.registeredTypeIdentifiers.firstObject;
  if (typeIdentifier.length == 0) {
    NSError* error = [NSError errorWithDomain:@"HeiTuzPhotoLibrary" code:1
        userInfo:@{NSLocalizedDescriptionKey : @"고른 사진의 원본 파일을 찾지 못했어요."}];
    [self finishWithPath:nil error:error];
    return;
  }
  [self copyPickedItemFromProvider:provider typeIdentifier:typeIdentifier];
}

@end

namespace heituz {

namespace {

std::atomic<bool> gManageLimitedBusy{false};

HeiTuzPhotoPickerDelegate* sharedPhotoPickerDelegate() {
  static HeiTuzPhotoPickerDelegate* delegate = nil;
  static dispatch_once_t once;
  dispatch_once(&once, ^{ delegate = [HeiTuzPhotoPickerDelegate new]; });
  return delegate;
}

UIWindow* _Nullable activeAppWindow() {
  UIWindow* best = nil;
  int bestRank = 0;
  for (UIScene* scene in UIApplication.sharedApplication.connectedScenes) {
    if (![scene isKindOfClass:[UIWindowScene class]]) continue;
    UIWindowScene* windowScene = (UIWindowScene*)scene;
    int sceneRank = 0;
    if (windowScene.activationState == UISceneActivationStateForegroundActive) sceneRank = 4;
    else if (windowScene.activationState == UISceneActivationStateForegroundInactive) sceneRank = 2;
    for (UIWindow* sceneWindow in windowScene.windows) {
      if (sceneWindow.hidden || sceneWindow.windowLevel != UIWindowLevelNormal) continue;
      if (sceneWindow.rootViewController == nil) continue;
      const int rank = sceneRank + (sceneWindow.isKeyWindow ? 1 : 0) + 1;
      if (rank == 6) return sceneWindow;
      if (rank > bestRank) { bestRank = rank; best = sceneWindow; }
    }
  }
  return best;
}

UIViewController* _Nullable topViewController() {
  UIViewController* presenter = activeAppWindow().rootViewController;
  while (presenter.presentedViewController != nil && !presenter.presentedViewController.isBeingDismissed) {
    presenter = presenter.presentedViewController;
  }
  return presenter;
}

void rejectWithError(const std::shared_ptr<Promise<std::string>>& promise, NSString* prefix, NSError* error) {
  NSString* reason = error.localizedDescription.length > 0 ? error.localizedDescription : @"알 수 없는 오류";
  promise->reject(std::make_exception_ptr(std::runtime_error(
      std::string(prefix.UTF8String ?: "") + (reason.UTF8String ?: ""))));
}

void rejectMessage(const std::shared_ptr<Promise<std::string>>& promise, const std::string& message) {
  promise->reject(std::make_exception_ptr(std::runtime_error(message)));
}

void rejectNSException(const std::shared_ptr<Promise<std::string>>& promise, const char* fallback, NSException* ex) {
  std::string message = fallback != nullptr ? fallback : "";
  const char* reason = ex.reason.UTF8String;
  if (reason != nullptr && reason[0] != '\0') {
    if (!message.empty()) message += " ";
    message += reason;
  }
  rejectMessage(promise, message);
}

void runBackgroundTask(const std::shared_ptr<Promise<std::string>>& promise, const char* fallback, void (^work)(void)) {
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    @autoreleasepool {
      try {
        @try { work(); } @catch (NSException* ex) { rejectNSException(promise, fallback, ex); }
      } catch (const std::exception& ex) {
        rejectMessage(promise, std::string(fallback) + " " + ex.what());
      } catch (...) {
        rejectMessage(promise, fallback);
      }
    }
  });
}

} // namespace

std::shared_ptr<Promise<std::string>> PhotoLibrary::pickPhoto() {
  auto promise = Promise<std::string>::create();
  dispatch_async(dispatch_get_main_queue(), ^{
    HeiTuzPhotoPickerDelegate* delegate = sharedPhotoPickerDelegate();
    if (delegate.busy || delegate.completion != nil) {
      promise->reject(std::make_exception_ptr(
          std::runtime_error("HeiTuzPhotoLibrary.pickPhoto(): 사진 선택기가 이미 열려 있어요.")));
      return;
    }
    UIViewController* presenter = topViewController();
    if (presenter == nil) {
      promise->reject(std::make_exception_ptr(
          std::runtime_error("HeiTuzPhotoLibrary.pickPhoto(): 사진을 열 화면이 없어요.")));
      return;
    }
    PHPickerConfiguration* configuration = [[PHPickerConfiguration alloc] init];
    configuration.filter = [PHPickerFilter imagesFilter];
    configuration.selectionLimit = 1;
    configuration.preferredAssetRepresentationMode = PHPickerConfigurationAssetRepresentationModeCurrent;
    PHPickerViewController* picker = [[PHPickerViewController alloc] initWithConfiguration:configuration];
    picker.delegate = delegate;
    delegate.busy = YES;
    delegate.picker = picker;
    delegate.completion = [promise](NSString* _Nullable path, NSError* _Nullable error) {
      if (error != nil) rejectWithError(promise, @"HeiTuzPhotoLibrary.pickPhoto(): ", error);
      else promise->resolve(path != nil ? std::string(path.UTF8String ?: "") : std::string());
    };
    [presenter presentViewController:picker animated:YES completion:^{
      if (delegate.picker == picker && picker.presentingViewController == nil) {
        [delegate finishWithPath:nil error:[NSError errorWithDomain:@"HeiTuzPhotoLibrary" code:3
            userInfo:@{NSLocalizedDescriptionKey : @"사진 선택기를 열지 못했어요."}]];
      }
    }];
  });
  return promise;
}

std::shared_ptr<Promise<bool>> PhotoLibrary::savePhoto(const std::string& path) {
  auto promise = Promise<bool>::create();
  NSURL* fileURL = heituzFileURLFromPath(path);
  if (fileURL == nil || ![[NSFileManager defaultManager] fileExistsAtPath:fileURL.path]) {
    promise->resolve(false);
    return promise;
  }
  dispatch_async(dispatch_get_main_queue(), ^{
    heituzResolveSaveAccess(^(HeituzSaveAccess access) {
      if (access == HeituzSaveAccessDenied) {
        promise->reject(std::make_exception_ptr(std::runtime_error(
            "HeiTuzPhotoLibrary.savePhoto(): HEITUZ_PHOTOS_ADD_DENIED 사진첩에 저장할 권한이 없어요.")));
        return;
      }
      if (access == HeituzSaveAccessUndetermined) {
        promise->reject(std::make_exception_ptr(std::runtime_error(
            "HeiTuzPhotoLibrary.savePhoto(): 사진첩 권한을 묻지 못했어요. 다시 시도해 주세요.")));
        return;
      }
      heituzSaveFile(fileURL, access == HeituzSaveAccessAlbum, ^(NSError* _Nullable error) {
        if (error == nil) {
          promise->resolve(true);
        } else {
          NSString* reason = error.localizedDescription.length > 0
              ? error.localizedDescription : @"사진을 사진첩에 저장하지 못했어요.";
          promise->reject(std::make_exception_ptr(std::runtime_error(
              std::string("HeiTuzPhotoLibrary.savePhoto(): ") + (reason.UTF8String ?: ""))));
        }
      });
    });
  });
  return promise;
}

std::shared_ptr<Promise<bool>> PhotoLibrary::sharePhoto(const std::string& path) {
  auto promise = Promise<bool>::create();
  NSURL* fileURL = heituzFileURLFromPath(path);
  if (fileURL == nil || ![[NSFileManager defaultManager] fileExistsAtPath:fileURL.path]) {
    promise->resolve(false);
    return promise;
  }
  dispatch_async(dispatch_get_main_queue(), ^{
    UIViewController* presenter = topViewController();
    if (presenter == nil) {
      promise->reject(std::make_exception_ptr(
          std::runtime_error("HeiTuzPhotoLibrary.sharePhoto(): 사진을 열 화면이 없어요.")));
      return;
    }
    UIActivityViewController* shareSheet =
        [[UIActivityViewController alloc] initWithActivityItems:@[ fileURL ] applicationActivities:nil];
    if (shareSheet.popoverPresentationController != nil) {
      shareSheet.popoverPresentationController.sourceView = presenter.view;
      shareSheet.popoverPresentationController.sourceRect = presenter.view.bounds;
    }
    auto settled = std::make_shared<std::atomic<bool>>(false);
    __weak UIActivityViewController* weakSheet = shareSheet;
    shareSheet.completionWithItemsHandler = ^(UIActivityType type, BOOL completed, NSArray* returnedItems, NSError* error) {
      (void)type;
      (void)returnedItems;
      UIActivityViewController* strongSheet = weakSheet;
      if (strongSheet != nil) strongSheet.completionWithItemsHandler = nil;
      bool expected = false;
      if (!settled->compare_exchange_strong(expected, true)) return;
      if (error != nil) promise->reject(std::make_exception_ptr(std::runtime_error("사진을 공유하지 못했어요.")));
      else promise->resolve(completed);
    };
    [presenter presentViewController:shareSheet animated:YES completion:^{
      if (shareSheet.presentingViewController != nil) return;
      shareSheet.completionWithItemsHandler = nil;
      bool expected = false;
      if (settled->compare_exchange_strong(expected, true)) {
        promise->reject(std::make_exception_ptr(
            std::runtime_error("HeiTuzPhotoLibrary.sharePhoto(): 사진을 열 화면이 없어요.")));
      }
    }];
  });
  return promise;
}

std::shared_ptr<Promise<std::string>> PhotoLibrary::getAccess() {
  auto promise = Promise<std::string>::create();
  const auto status = heituzCurrentReadAccess();
  heituzEnsurePhotoLibraryObserver(status);
  promise->resolve(heituzReadAccessName(status));
  return promise;
}

std::shared_ptr<Promise<std::string>> PhotoLibrary::requestAccess() {
  auto promise = Promise<std::string>::create();
  [PHPhotoLibrary requestAuthorizationForAccessLevel:PHAccessLevelReadWrite handler:^(PHAuthorizationStatus status) {
    heituzEnsurePhotoLibraryObserver(status);
    promise->resolve(heituzReadAccessName(status));
  }];
  return promise;
}

std::shared_ptr<Promise<std::string>> PhotoLibrary::listPhotos() {
  auto promise = Promise<std::string>::create();
  if (!heituzReadAccessGranted(heituzCurrentReadAccess())) {
    rejectMessage(promise, "사진첩 접근이 거부되어 사진을 불러올 수 없어요.");
    return promise;
  }
  runBackgroundTask(promise, "사진 목록을 불러오지 못했어요.", ^{
    promise->resolve(heituzImageAssetListJSON());
  });
  return promise;
}

std::shared_ptr<Promise<std::string>> PhotoLibrary::thumbnail(const std::string& assetId) {
  auto promise = Promise<std::string>::create();
  if (!heituzReadAccessGranted(heituzCurrentReadAccess())) {
    rejectMessage(promise, "사진첩 접근이 거부되어 미리보기를 만들 수 없어요.");
    return promise;
  }
  NSString* identifier = [NSString stringWithUTF8String:assetId.c_str()];
  if (identifier.length == 0) {
    rejectMessage(promise, "사진을 찾지 못했어요.");
    return promise;
  }
  runBackgroundTask(promise, "미리보기를 만들지 못했어요.", ^{
    PHAsset* asset = heituzFetchImageAsset(identifier);
    if (asset == nil) {
      rejectMessage(promise, "사진을 찾지 못했어요.");
      return;
    }
    heituzLoadOrCreateAlbumThumb(asset, ^(NSString* _Nullable uri, NSString* _Nullable error) {
      if (uri.length > 0) promise->resolve(std::string(uri.UTF8String ?: ""));
      else rejectMessage(promise, error.UTF8String ?: "미리보기를 만들지 못했어요.");
    });
  });
  return promise;
}

std::shared_ptr<Promise<std::string>> PhotoLibrary::openAsset(const std::string& assetId) {
  auto promise = Promise<std::string>::create();
  if (!heituzReadAccessGranted(heituzCurrentReadAccess())) {
    rejectMessage(promise, "사진첩 접근이 거부되어 원본을 가져올 수 없어요.");
    return promise;
  }
  NSString* identifier = [NSString stringWithUTF8String:assetId.c_str()];
  if (identifier.length == 0) {
    rejectMessage(promise, "사진을 찾지 못했어요.");
    return promise;
  }
  runBackgroundTask(promise, "사진을 가져오지 못했어요.", ^{
    PHAsset* asset = heituzFetchImageAsset(identifier);
    if (asset == nil) {
      rejectMessage(promise, "사진을 찾지 못했어요.");
      return;
    }
    PHAssetResource* resource = heituzPreferredImageResource(asset);
    if (resource == nil) {
      rejectMessage(promise, "사진 원본을 찾지 못했어요.");
      return;
    }
    heituzWriteAssetResource(resource, ^(NSString* _Nullable path, NSError* _Nullable error) {
      if (error != nil) rejectWithError(promise, @"HeiTuzPhotoLibrary.openAsset(): ", error);
      else promise->resolve(std::string(path.UTF8String ?: ""));
    });
  });
  return promise;
}

std::shared_ptr<Promise<void>> PhotoLibrary::manageLimited() {
  auto promise = Promise<void>::create();
  bool expected = false;
  if (!gManageLimitedBusy.compare_exchange_strong(expected, true)) {
    promise->reject(std::make_exception_ptr(std::runtime_error("선택한 사진 관리 화면이 이미 열려 있어요.")));
    return promise;
  }
  dispatch_async(dispatch_get_main_queue(), ^{
    if (heituzCurrentReadAccess() != PHAuthorizationStatusLimited) {
      gManageLimitedBusy.store(false);
      promise->reject(std::make_exception_ptr(std::runtime_error("선택한 사진 관리는 제한된 접근에서만 열 수 있어요.")));
      return;
    }
    UIViewController* presenter = topViewController();
    if (presenter == nil || presenter.presentedViewController != nil) {
      gManageLimitedBusy.store(false);
      promise->reject(std::make_exception_ptr(std::runtime_error("선택한 사진을 관리할 화면이 없어요.")));
      return;
    }
    @try {
      [PHPhotoLibrary.sharedPhotoLibrary presentLimitedLibraryPickerFromViewController:presenter
          completionHandler:^(NSArray<NSString*>* identifiers) {
        (void)identifiers;
        gManageLimitedBusy.store(false);
        heituzBumpPhotoLibraryRevision();
        promise->resolve();
      }];
    } @catch (NSException* ex) {
      gManageLimitedBusy.store(false);
      NSString* reason = ex.reason.length > 0 ? ex.reason : @"선택한 사진 관리를 열지 못했어요.";
      promise->reject(std::make_exception_ptr(std::runtime_error(reason.UTF8String ?: "")));
    }
  });
  return promise;
}

double PhotoLibrary::getRevision() {
  return heituzPhotoLibraryRevision();
}

void PhotoLibrary::releaseInput(const std::string& path) {
  heituzReleaseOwnedImport(path);
}

} // namespace heituz

@interface HeituzPhotoLibraryLoader : NSObject
@end

@implementation HeituzPhotoLibraryLoader

+ (void)load {
  heituzSweepPhotoColdStart();
  heituzExcludeOriginalsFromBackup();
  margelo::nitro::HybridObjectRegistry::registerHybridObjectConstructor(
      "HeiTuzPhotoLibrary",
      []() -> std::shared_ptr<margelo::nitro::HybridObject> { return std::make_shared<heituz::PhotoLibrary>(); });
}

@end
