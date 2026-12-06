#pragma once

#import <Photos/Photos.h>
#import <UIKit/UIKit.h>

#include <string>

void heituzSweepPhotoColdStart();
void heituzExcludeOriginalsFromBackup();
void heituzEnsurePhotoLibraryObserver(PHAuthorizationStatus status);
void heituzBumpPhotoLibraryRevision();
double heituzPhotoLibraryRevision();
NSString* _Nonnull heituzMakeOwnedImportPath(NSString* _Nullable extension);
NSURL* _Nullable heituzFileURLFromPath(const std::string& path);
void heituzReleaseOwnedImport(const std::string& path);
const char* _Nonnull heituzReadAccessName(PHAuthorizationStatus status);
BOOL heituzReadAccessGranted(PHAuthorizationStatus status);
PHAuthorizationStatus heituzCurrentReadAccess();
typedef NS_ENUM(NSInteger, HeituzSaveAccess) { HeituzSaveAccessAlbum, HeituzSaveAccessPlain, HeituzSaveAccessDenied, HeituzSaveAccessUndetermined };
void heituzResolveSaveAccess(void (^ _Nonnull completion)(HeituzSaveAccess access));
void heituzSaveFile(NSURL* _Nonnull fileURL, BOOL withAlbum, void (^ _Nonnull completion)(NSError* _Nullable error));
std::string heituzImageAssetListJSON();
PHAsset* _Nullable heituzFetchImageAsset(NSString* _Nullable identifier);
PHAssetResource* _Nullable heituzPreferredImageResource(PHAsset* _Nonnull asset);
void heituzLoadOrCreateAlbumThumb(
    PHAsset* _Nonnull asset,
    void (^ _Nonnull completion)(NSString* _Nullable uri, NSString* _Nullable error));
void heituzWriteAssetResource(
    PHAssetResource* _Nonnull resource,
    void (^ _Nonnull completion)(NSString* _Nullable path, NSError* _Nullable error));
