#import <React/RCTViewManager.h>
#import <React/RCTView.h>
#import <UIKit/UIKit.h>

#include <QuartzCore/QuartzCore.h>

// Hardware-key surface for the S4 editor. The view joins the normal responder chain only while
// enabled, attached to the key window, and not covered by a modal or a text input. It does not
// install a hidden text field, a global event tap, or a method swizzle.

static const CFTimeInterval kHeiTuzEditorKeyDedupeSeconds = 0.03;

static UIView *HeiTuzDeepFirstResponder(UIView *view)
{
  if (view.isFirstResponder) {
    return view;
  }
  for (UIView *subview in view.subviews) {
    UIView *found = HeiTuzDeepFirstResponder(subview);
    if (found != nil) {
      return found;
    }
  }
  return nil;
}

@interface HeiTuzEditorKeyView : RCTView
@property (nonatomic, assign) BOOL enabled;
@property (nonatomic, copy) RCTBubblingEventBlock onEditorKey;
@end

@interface HeiTuzEditorKeyView ()
@property (nonatomic, assign) BOOL heituzObserving;
@property (nonatomic, copy) NSString *heituzLastAction;
@property (nonatomic, assign) CFTimeInterval heituzLastActionTime;
@end

@implementation HeiTuzEditorKeyView

- (instancetype)initWithFrame:(CGRect)frame
{
  if ((self = [super initWithFrame:frame])) {
    self.backgroundColor = UIColor.clearColor;
    self.opaque = NO;
    self.pointerEvents = RCTPointerEventsBoxNone;
    self.accessibilityElementsHidden = YES;
    self.isAccessibilityElement = NO;
  }
  return self;
}

- (void)dealloc
{
  [[NSNotificationCenter defaultCenter] removeObserver:self];
}

- (void)setEnabled:(BOOL)enabled
{
  _enabled = enabled;
  if (!enabled) {
    [self resignFirstResponder];
    return;
  }
  [self heituzAcquireIfNeeded];
}

- (void)willMoveToWindow:(UIWindow *)newWindow
{
  [super willMoveToWindow:newWindow];
  if (newWindow == nil) {
    [self resignFirstResponder];
    [self heituzStopObserving];
  }
}

- (void)didMoveToWindow
{
  [super didMoveToWindow];
  if (self.window != nil) {
    [self heituzStartObserving];
    [self heituzAcquireIfNeeded];
  }
}

- (void)didSetProps:(NSArray<NSString *> *)changedProps
{
  if ([[HeiTuzEditorKeyView superclass] instancesRespondToSelector:@selector(didSetProps:)]) {
    [super didSetProps:changedProps];
  }
  self.pointerEvents = RCTPointerEventsBoxNone;
  if (self.enabled) {
    [self heituzAcquireIfNeeded];
  }
}

- (BOOL)canBecomeFirstResponder
{
  return [self heituzCanHandleKeys];
}

- (NSArray<UIKeyCommand *> *)keyCommands
{
  if (![self heituzCanHandleKeys]) {
    return @[];
  }
  return @[
    [self heituzKeyCommandWithInput:UIKeyInputLeftArrow
                      modifierFlags:0
                             action:@selector(heituzDecrement:)],
    [self heituzKeyCommandWithInput:UIKeyInputRightArrow
                      modifierFlags:0
                             action:@selector(heituzIncrement:)],
    [self heituzKeyCommandWithInput:@"z"
                      modifierFlags:UIKeyModifierCommand
                             action:@selector(heituzUndo:)],
    [self heituzKeyCommandWithInput:@"z"
                      modifierFlags:(UIKeyModifierCommand | UIKeyModifierShift)
                             action:@selector(heituzRedo:)],
  ];
}

- (void)pressesBegan:(NSSet<UIPress *> *)presses withEvent:(UIPressesEvent *)event
{
  if (![self heituzCanHandleKeys]) {
    if (self.isFirstResponder) {
      [self resignFirstResponder];
    }
    [super pressesBegan:presses withEvent:event];
    return;
  }

  BOOL handled = NO;
  for (UIPress *press in presses) {
    NSString *action = [self heituzActionForKey:press.key];
    if (action != nil) {
      [self heituzEmitAction:action];
      handled = YES;
    }
  }
  if (!handled) {
    [super pressesBegan:presses withEvent:event];
  }
}

- (UIViewController *)heituzOwningViewController
{
  UIResponder *responder = self;
  while (responder != nil) {
    if ([responder isKindOfClass:[UIViewController class]]) {
      return (UIViewController *)responder;
    }
    responder = responder.nextResponder;
  }
  return nil;
}

- (BOOL)heituzIsOnVisibleSurface
{
  UIWindow *window = self.window;
  if (window == nil || !window.isKeyWindow) {
    return NO;
  }
  UIViewController *top = window.rootViewController;
  if (top == nil) {
    UIViewController *owner = [self heituzOwningViewController];
    return owner == nil || owner.presentedViewController == nil;
  }
  while (top.presentedViewController != nil && !top.presentedViewController.isBeingDismissed) {
    top = top.presentedViewController;
  }
  return [self isDescendantOfView:top.view];
}

- (BOOL)heituzTextInputOwnsFocus
{
  UIWindow *window = self.window;
  if (window == nil) {
    return NO;
  }
  UIView *current = HeiTuzDeepFirstResponder(window);
  return current != nil && current != self && [current conformsToProtocol:@protocol(UIKeyInput)];
}

- (BOOL)heituzCanHandleKeys
{
  if (!self.enabled || self.hidden || self.window == nil) {
    return NO;
  }
  if (UIApplication.sharedApplication.applicationState != UIApplicationStateActive) {
    return NO;
  }
  if (![self heituzIsOnVisibleSurface] || [self heituzTextInputOwnsFocus]) {
    return NO;
  }
  return YES;
}

- (void)heituzAcquireIfNeeded
{
  if (![self heituzCanHandleKeys]) {
    if (self.isFirstResponder) {
      [self resignFirstResponder];
    }
    return;
  }
  if (!self.isFirstResponder) {
    [self becomeFirstResponder];
  }
}

- (void)heituzStartObserving
{
  if (self.heituzObserving) {
    return;
  }
  self.heituzObserving = YES;
  NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
  [center addObserver:self
             selector:@selector(heituzWindowKeyChanged:)
                 name:UIWindowDidBecomeKeyNotification
               object:nil];
  [center addObserver:self
             selector:@selector(heituzWindowKeyChanged:)
                 name:UIWindowDidResignKeyNotification
               object:nil];
  [center addObserver:self
             selector:@selector(heituzAppActivationChanged:)
                 name:UIApplicationDidBecomeActiveNotification
               object:nil];
  [center addObserver:self
             selector:@selector(heituzAppActivationChanged:)
                 name:UIApplicationWillResignActiveNotification
               object:nil];
}

- (void)heituzStopObserving
{
  if (!self.heituzObserving) {
    return;
  }
  self.heituzObserving = NO;
  NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
  [center removeObserver:self name:UIWindowDidBecomeKeyNotification object:nil];
  [center removeObserver:self name:UIWindowDidResignKeyNotification object:nil];
  [center removeObserver:self name:UIApplicationDidBecomeActiveNotification object:nil];
  [center removeObserver:self name:UIApplicationWillResignActiveNotification object:nil];
}

- (void)heituzWindowKeyChanged:(NSNotification *)notification
{
  if (notification.object != self.window) {
    return;
  }
  if ([notification.name isEqualToString:UIWindowDidResignKeyNotification]) {
    [self resignFirstResponder];
    return;
  }
  [self heituzAcquireIfNeeded];
}

- (void)heituzAppActivationChanged:(NSNotification *)notification
{
  if ([notification.name isEqualToString:UIApplicationWillResignActiveNotification]) {
    [self resignFirstResponder];
    return;
  }
  [self heituzAcquireIfNeeded];
}

- (UIKeyCommand *)heituzKeyCommandWithInput:(NSString *)input
                              modifierFlags:(UIKeyModifierFlags)flags
                                     action:(SEL)action
{
  UIKeyCommand *command = [UIKeyCommand keyCommandWithInput:input modifierFlags:flags action:action];
  command.wantsPriorityOverSystemBehavior = YES;
  return command;
}

- (NSString *)heituzActionForKey:(UIKey *)key
{
  if (key == nil) {
    return nil;
  }
  NSString *characters = key.charactersIgnoringModifiers;
  if (characters.length == 0) {
    characters = key.characters;
  }
  UIKeyModifierFlags modifiers = key.modifierFlags &
      (UIKeyModifierShift | UIKeyModifierControl | UIKeyModifierAlternate | UIKeyModifierCommand);
  if (modifiers == 0 && [characters isEqualToString:UIKeyInputLeftArrow]) {
    return @"decrement";
  }
  if (modifiers == 0 && [characters isEqualToString:UIKeyInputRightArrow]) {
    return @"increment";
  }
  if (characters.length != 1 || [characters caseInsensitiveCompare:@"z"] != NSOrderedSame) {
    return nil;
  }
  if (modifiers == UIKeyModifierCommand) {
    return @"undo";
  }
  if (modifiers == (UIKeyModifierCommand | UIKeyModifierShift)) {
    return @"redo";
  }
  return nil;
}

- (void)heituzEmitAction:(NSString *)action
{
  CFTimeInterval now = CACurrentMediaTime();
  if ([action isEqualToString:self.heituzLastAction] &&
      (now - self.heituzLastActionTime) < kHeiTuzEditorKeyDedupeSeconds) {
    return;
  }
  self.heituzLastAction = action;
  self.heituzLastActionTime = now;
  if (self.onEditorKey != nil) {
    self.onEditorKey(@{@"action" : action});
  }
}

- (void)heituzDecrement:(id)sender
{
  [self heituzEmitAction:@"decrement"];
}

- (void)heituzIncrement:(id)sender
{
  [self heituzEmitAction:@"increment"];
}

- (void)heituzUndo:(id)sender
{
  [self heituzEmitAction:@"undo"];
}

- (void)heituzRedo:(id)sender
{
  [self heituzEmitAction:@"redo"];
}

@end

@interface HeiTuzEditorKeyViewManager : RCTViewManager
@end

@implementation HeiTuzEditorKeyViewManager

RCT_EXPORT_MODULE(HeiTuzEditorKeyView)

+ (BOOL)requiresMainQueueSetup
{
  return YES;
}

- (UIView *)view
{
  return [[HeiTuzEditorKeyView alloc] initWithFrame:CGRectZero];
}

RCT_EXPORT_VIEW_PROPERTY(enabled, BOOL)
RCT_EXPORT_VIEW_PROPERTY(onEditorKey, RCTBubblingEventBlock)

@end
