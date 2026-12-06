// iOS 저장 경로: 사진첩 접근 단계를 정하고, 전체 접근이면 HeiTuz 앨범에 넣는다.
// 사진 저장과 영상 저장이 같은 savePhoto를 쓰므로 앨범 처리도 여기 하나뿐이다.
// 앨범 조회부터 변경 완료까지는 직렬 큐 하나가 맡아 동시에 두 번 저장해도 앨범이 둘 생기지 않는다.

#import "PhotoLibrarySupport.hpp"

#import <Foundation/Foundation.h>
#import <Photos/Photos.h>

static NSString* const kAlbumTitle = @"HeiTuz";
static NSString* const kAlbumIdKey = @"HeiTuzAlbumLocalId";

static dispatch_queue_t albumSaveQueue() {
  static dispatch_queue_t queue = nil;
  static dispatch_once_t once;
  dispatch_once(&once, ^{ queue = dispatch_queue_create("com.heituz.photo-album-save", DISPATCH_QUEUE_SERIAL); });
  return queue;
}

static BOOL isRegularUserAlbum(PHAssetCollection* _Nullable collection) {
  return collection != nil && collection.assetCollectionType == PHAssetCollectionTypeAlbum
      && collection.assetCollectionSubtype == PHAssetCollectionSubtypeAlbumRegular
      && [collection canPerformEditOperation:PHCollectionEditOperationAddContent];
}

// 저장해 둔 id → 제목 순으로 찾는다. 추가할 수 없는 앨범(공유 앨범 등)은 없는 것으로 본다.
static PHAssetCollection* _Nullable findAlbum() {
  NSString* cached = [NSUserDefaults.standardUserDefaults stringForKey:kAlbumIdKey];
  if (cached.length > 0) {
    PHAssetCollection* found = [PHAssetCollection fetchAssetCollectionsWithLocalIdentifiers:@[ cached ] options:nil].firstObject;
    if (isRegularUserAlbum(found)) return found;
  }
  PHFetchOptions* options = [PHFetchOptions new];
  options.predicate = [NSPredicate predicateWithFormat:@"title = %@", kAlbumTitle];
  PHFetchResult<PHAssetCollection*>* titled = [PHAssetCollection fetchAssetCollectionsWithType:PHAssetCollectionTypeAlbum
      subtype:PHAssetCollectionSubtypeAlbumRegular options:options];
  for (PHAssetCollection* candidate in titled) {
    if (isRegularUserAlbum(candidate)) return candidate;
  }
  return nil;
}

static NSError* albumError(NSString* message) {
  return [NSError errorWithDomain:@"HeiTuzPhotoLibrary" code:5 userInfo:@{NSLocalizedDescriptionKey : message}];
}

// 한 번의 변경으로 파일을 새 사진·영상으로 만들고 album이 있으면 넣고, 없고 만들 수 있으면 만든다.
// 앨범 쪽에서 던져진 예외는 잡아서 앨범 없이 저장된 채로 끝낸다. 변경 블록은 Photos가 정한 곳에서 돌 수 있어 밖의 @try가 못 잡는다.
static BOOL saveOnce(NSURL* fileURL, PHAssetCollection* _Nullable album, BOOL createAlbum, NSError** error) {
  __block BOOL created = NO;
  __block NSString* newAlbumId = nil;
  BOOL committed = [PHPhotoLibrary.sharedPhotoLibrary performChangesAndWait:^{
    @try {
      PHAssetResourceCreationOptions* options = [PHAssetResourceCreationOptions new];
      options.originalFilename = fileURL.lastPathComponent;
      PHAssetCreationRequest* request = [PHAssetCreationRequest creationRequestForAsset];
      BOOL isVideo = [fileURL.pathExtension.lowercaseString isEqualToString:@"mp4"];
      [request addResourceWithType:(isVideo ? PHAssetResourceTypeVideo : PHAssetResourceTypePhoto) fileURL:fileURL options:options];
      created = YES;
      PHObjectPlaceholder* placeholder = request.placeholderForCreatedAsset;
      if (album != nil) {
        [[PHAssetCollectionChangeRequest changeRequestForAssetCollection:album] addAssets:@[ placeholder ]];
      } else if (createAlbum) {
        PHAssetCollectionChangeRequest* creation = [PHAssetCollectionChangeRequest creationRequestForAssetCollectionWithTitle:kAlbumTitle];
        [creation addAssets:@[ placeholder ]];
        newAlbumId = creation.placeholderForCreatedAssetCollection.localIdentifier;
      }
    } @catch (NSException* exception) {
      NSLog(@"HeiTuzPhotoLibrary: 사진 변경 요청에서 예외가 났어요: %@", exception.reason);
    }
  } error:error];
  if (committed && !created) {
    if (error != nil) *error = albumError(@"사진을 사진첩에 저장하지 못했어요.");
    return NO;
  }
  if (committed) {
    NSString* identifier = album.localIdentifier ?: newAlbumId;
    if (identifier.length > 0) [NSUserDefaults.standardUserDefaults setObject:identifier forKey:kAlbumIdKey];
  }
  return committed;
}

void heituzSaveFile(NSURL* fileURL, BOOL withAlbum, void (^completion)(NSError* _Nullable error)) {
  dispatch_async(albumSaveQueue(), ^{
    @autoreleasepool {
      NSError* error = nil;
      PHAssetCollection* album = withAlbum ? findAlbum() : nil;
      BOOL ok = saveOnce(fileURL, album, withAlbum, &error);
      // 앨범을 끼운 변경이 실패하면 앨범 없이 한 번 더 저장한다. 변경은 한 덩어리로 반영된다고 보지만 문서로 확인한 것은 아니다.
      if (!ok && withAlbum) {
        error = nil;
        ok = saveOnce(fileURL, nil, NO, &error);
      }
      completion(ok ? nil : (error ?: albumError(@"사진을 사진첩에 저장하지 못했어요.")));
    }
  });
}

static HeituzSaveAccess accessFor(PHAuthorizationStatus status) {
  if (status == PHAuthorizationStatusAuthorized) return HeituzSaveAccessAlbum;
  if (status == PHAuthorizationStatusLimited) return HeituzSaveAccessPlain;
  // 프롬프트를 못 띄워 NotDetermined로 돌아온 것은 사용자가 거부한 것이 아니다. 설정 안내가 뜨지 않게 따로 둔다.
  if (status == PHAuthorizationStatusNotDetermined) return HeituzSaveAccessUndetermined;
  return HeituzSaveAccessDenied;
}

// 저장 단계: 첫 저장에서 전체 접근을 묻고, full이면 앨범, limited면 앨범 없이 저장한다.
// 거부(또는 제한된 기기)면 추가 전용 권한으로 한 번 더 시도해 최근 항목에 저장하고, 그것도 안 되면 Denied.
void heituzResolveSaveAccess(void (^completion)(HeituzSaveAccess access)) {
  void (^decide)(PHAuthorizationStatus) = ^(PHAuthorizationStatus status) {
    heituzEnsurePhotoLibraryObserver(status);
    const HeituzSaveAccess access = accessFor(status);
    if (access != HeituzSaveAccessDenied) {
      completion(access);
      return;
    }
    [PHPhotoLibrary requestAuthorizationForAccessLevel:PHAccessLevelAddOnly handler:^(PHAuthorizationStatus addStatus) {
      const HeituzSaveAccess addAccess = accessFor(addStatus);
      // AddOnly로 Authorized가 오면 앨범은 못 만드니 앨범 없이 저장한다. Limited는 이 수준에서 오지 않지만 같은 취급이다.
      completion(addAccess == HeituzSaveAccessAlbum ? HeituzSaveAccessPlain : addAccess);
    }];
  };
  const PHAuthorizationStatus current = heituzCurrentReadAccess();
  if (current == PHAuthorizationStatusNotDetermined) {
    [PHPhotoLibrary requestAuthorizationForAccessLevel:PHAccessLevelReadWrite handler:decide];
  } else {
    decide(current);
  }
}
