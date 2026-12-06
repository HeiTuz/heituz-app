#import <AVFoundation/AVFoundation.h>
#import <React/RCTViewManager.h>
#import <React/RCTView.h>
#import <UIKit/UIKit.h>

// Lightweight looping video surface: AVPlayer + AVPlayerLayer, props `uri` and `muted`.

@interface HeituzVideoView : RCTView
@property (nonatomic, copy) NSString *uri;
@property (nonatomic, assign) BOOL muted;
@end

@interface HeituzVideoView ()
@property (nonatomic, strong) AVQueuePlayer *heituzPlayer;
@property (nonatomic, strong) AVPlayerLooper *heituzLooper;
@property (nonatomic, strong) AVPlayerLayer *heituzLayer;
@end

@implementation HeituzVideoView

- (instancetype)initWithFrame:(CGRect)frame
{
  if ((self = [super initWithFrame:frame])) {
    _muted = YES;
    self.backgroundColor = UIColor.blackColor;
    self.clipsToBounds = YES;
    self.heituzLayer = [AVPlayerLayer layer];
    self.heituzLayer.videoGravity = AVLayerVideoGravityResizeAspectFill;
    [self.layer addSublayer:self.heituzLayer];
  }
  return self;
}

- (void)dealloc
{
  [self heituzTeardown];
}

- (void)layoutSubviews
{
  [super layoutSubviews];
  self.heituzLayer.frame = self.bounds;
}

- (void)willMoveToWindow:(UIWindow *)newWindow
{
  [super willMoveToWindow:newWindow];
  if (newWindow == nil) {
    [self.heituzPlayer pause];
  } else {
    [self.heituzPlayer play];
  }
}

- (void)setMuted:(BOOL)muted
{
  _muted = muted;
  self.heituzPlayer.muted = muted;
}

- (void)setUri:(NSString *)uri
{
  if ((_uri == uri) || [_uri isEqualToString:uri]) {
    return;
  }
  _uri = [uri copy];
  [self heituzTeardown];
  if (_uri.length == 0) {
    return;
  }
  NSURL *url = [_uri hasPrefix:@"/"] ? [NSURL fileURLWithPath:_uri] : [NSURL URLWithString:_uri];
  if (url == nil) {
    return;
  }
  AVPlayerItem *item = [AVPlayerItem playerItemWithURL:url];
  self.heituzPlayer = [AVQueuePlayer queuePlayerWithItems:@[]];
  self.heituzPlayer.muted = self.muted;
  self.heituzLooper = [AVPlayerLooper playerLooperWithPlayer:self.heituzPlayer templateItem:item];
  self.heituzLayer.player = self.heituzPlayer;
  if (self.window != nil) {
    [self.heituzPlayer play];
  }
}

- (void)heituzTeardown
{
  [self.heituzPlayer pause];
  [self.heituzLooper disableLooping];
  self.heituzLooper = nil;
  self.heituzLayer.player = nil;
  self.heituzPlayer = nil;
}

@end

@interface HeituzVideoViewManager : RCTViewManager
@end

@implementation HeituzVideoViewManager

RCT_EXPORT_MODULE(HeituzVideoView)

- (UIView *)view
{
  return [HeituzVideoView new];
}

RCT_EXPORT_VIEW_PROPERTY(uri, NSString)
RCT_EXPORT_VIEW_PROPERTY(muted, BOOL)

@end
